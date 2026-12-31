import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { AnnotationStore } from "./store";

type PaseoApi = PluginServerContext["paseo"];

export interface QueueFollower {
  /** Call after saving annotations that went into a queue. */
  check(): void;
  dispose(): void;
}

/**
 * Follows the queued messages that carry annotations until they are delivered.
 * Paseo drops an archived agent's queue without a word, so those annotations
 * go back to waiting. This runs on the daemon because the app may be closed.
 */
export function followQueues(paseo: PaseoApi, store: AnnotationStore): QueueFollower {
  const following = new Map<string, () => void>();
  let disposed = false;
  let work: Promise<void> = Promise.resolve();

  const settle = async (agentId: string, messageIds: ReadonlySet<string>) => {
    const agent = paseo.agents.ref(agentId);
    // Read the queue first: Paseo saves that an agent is archived before it drops the queue.
    const waiting = await agent.queue.list().then(
      ({ items }) => new Set(items.map((item) => item.id)),
      () => null,
    );
    const archived = Boolean((await agent.refresh())?.agent.archivedAt);
    if (archived) return store.settle(messageIds, "pending");
    // Unreadable for now; the subscription reports the next change.
    if (!waiting) return;
    const left = new Set([...messageIds].filter((id) => !waiting.has(id)));
    // Delivered, or taken back by the user in Paseo's queue.
    if (left.size > 0) await store.settle(left, "sent");
  };

  const queuedByAgent = async () => {
    const byAgent = new Map<string, Set<string>>();
    for (const { agentId, queuedAs } of await store.queued()) {
      byAgent.set(agentId, (byAgent.get(agentId) ?? new Set()).add(queuedAs!));
    }
    return byAgent;
  };

  const run = async () => {
    for (const [agentId, messageIds] of await queuedByAgent()) {
      if (disposed) return;
      await settle(agentId, messageIds).catch((error: unknown) => report(agentId, error));
    }
    const left = await queuedByAgent();
    if (disposed) return;
    for (const [agentId, stop] of following) {
      if (left.has(agentId)) continue;
      stop();
      following.delete(agentId);
    }
    for (const agentId of left.keys()) {
      if (following.has(agentId)) continue;
      // Reports the current queue as well, so nothing is missed since `settle` read it.
      following.set(agentId, paseo.agents.ref(agentId).queue.subscribe(check, { onError: check }));
    }
  };

  /** One at a time; the queue is read again each time, whatever the change was. */
  const check = () => {
    if (disposed) return;
    work = work.then(run).catch((error: unknown) => report("all agents", error));
  };

  check();
  return {
    check,
    dispose() {
      disposed = true;
      for (const stop of following.values()) stop();
      following.clear();
    },
  };
}

function report(what: string, error: unknown): void {
  console.error(`[annotations] Could not follow queued annotations (${what})`, error);
}
