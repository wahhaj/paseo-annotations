import type { PluginClientContext } from "@getpaseo/plugin/client";
import {
  listAnnotations,
  removeAnnotations,
  saveAnnotations,
  type Annotation,
} from "../shared/annotations";
import { logError } from "./log";

type Rpc = PluginClientContext["rpc"];

const EMPTY: readonly Annotation[] = [];

export type NewAnnotation = Pick<
  Annotation,
  "agentId" | "quote" | "code" | "anchorText" | "anchor" | "comment"
>;

/**
 * The client's copy of the daemon's annotations, grouped by agent.
 *
 * Changes apply locally first, so the composer pill and the chat markers follow
 * at once, then persist on the daemon. A failed write reloads from the daemon
 * and rethrows for the caller to report.
 */
export class AnnotationStore {
  private byAgent = new Map<string, readonly Annotation[]>();
  private readonly listeners = new Set<() => void>();
  private loading: Promise<void> | null = null;
  /** Annotations no other message may carry: one under way has them, or one already delivered them. */
  private readonly held = new Set<string>();
  /** Annotations that went out, but could not be saved as sent. */
  private readonly unrecorded = new Set<string>();
  /** Writes the daemon has not answered yet. */
  private readonly writes = new Set<Promise<unknown>>();
  /** Goes up whenever an answer still on its way becomes out of date. */
  private version = 0;

  constructor(private readonly rpc: Rpc) {}

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** The agent's annotations, oldest first. The array is replaced on every change. */
  get(agentId: string): readonly Annotation[] {
    return this.byAgent.get(agentId) ?? EMPTY;
  }

  /** Annotations still waiting to go out with the agent's next message. */
  pending(agentId: string): Annotation[] {
    return this.get(agentId).filter((annotation) => annotation.status === "pending");
  }

  /** The pending annotations a new message may carry. */
  sendable(agentId: string): Annotation[] {
    return this.pending(agentId).filter((annotation) => !this.held.has(annotation.id));
  }

  /** Keeps annotations out of other messages while one carries them; returns their release. */
  hold(ids: readonly string[]): () => void {
    for (const id of ids) this.held.add(id);
    return () => {
      for (const id of ids) this.held.delete(id);
    };
  }

  /** Whether the agent shows annotations as waiting that already went out. */
  hasUnrecorded(agentId: string): boolean {
    return this.pending(agentId).some((annotation) => this.unrecorded.has(annotation.id));
  }

  /** Reads every annotation from the daemon; concurrent calls share the result. */
  load(): Promise<void> {
    // The daemon may have answered a load under way before what this call is about.
    this.version += 1;
    this.loading ??= this.read().catch((error: unknown) => {
      this.loading = null;
      logError("Could not load annotations", error);
    });
    return this.loading;
  }

  /** Takes over an answer only if it includes every local change; else it would undo them here. */
  private async read(): Promise<void> {
    for (;;) {
      while (this.writes.size > 0) await Promise.allSettled(this.writes);
      const { version } = this;
      const { annotations } = await this.rpc(listAnnotations, {});
      if (version !== this.version) continue;
      const byAgent = new Map<string, Annotation[]>();
      for (const annotation of annotations) {
        const list = byAgent.get(annotation.agentId);
        if (list) list.push(annotation);
        else byAgent.set(annotation.agentId, [annotation]);
      }
      this.byAgent = byAgent;
      // Before anyone hears of it, so that a load they call for is a new one.
      this.loading = null;
      this.notify();
      return;
    }
  }

  async add(input: NewAnnotation): Promise<Annotation> {
    const now = new Date().toISOString();
    const annotation: Annotation = {
      ...input,
      id: randomId(),
      status: "pending",
      createdAt: now,
      updatedAt: now,
    };
    this.set(input.agentId, [...this.get(input.agentId), annotation]);
    await this.persist(() => this.rpc(saveAnnotations, { annotations: [annotation] }));
    return annotation;
  }

  async setComment(annotation: Annotation, comment: string): Promise<void> {
    if (annotation.comment === comment) return;
    await this.replace(annotation.agentId, [annotation.id], (current) => ({ ...current, comment }));
  }

  /**
   * They went out, or wait in Paseo's queue as message `queuedAs`. If this
   * cannot be saved they show as pending again, but stay held.
   */
  async markSent(agentId: string, ids: readonly string[], queuedAs?: string): Promise<void> {
    const release = this.hold(ids);
    try {
      await this.replace(agentId, ids, (current) => ({ ...current, status: "sent", queuedAs }));
    } catch (error) {
      for (const id of ids) this.unrecorded.add(id);
      throw error;
    }
    // The daemon puts them back if the agent is archived first; they can be sent again then.
    release();
  }

  async remove(agentId: string, ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    const drop = new Set(ids);
    this.set(
      agentId,
      this.get(agentId).filter((annotation) => !drop.has(annotation.id)),
    );
    await this.persist(() => this.rpc(removeAnnotations, { ids: [...ids] }));
  }

  private async replace(
    agentId: string,
    ids: readonly string[],
    change: (annotation: Annotation) => Annotation,
  ): Promise<void> {
    const targets = new Set(ids);
    const updatedAt = new Date().toISOString();
    const changed: Annotation[] = [];
    const next = this.get(agentId).map((annotation) => {
      if (!targets.has(annotation.id)) return annotation;
      const updated = { ...change(annotation), updatedAt };
      changed.push(updated);
      return updated;
    });
    if (changed.length === 0) return;
    this.set(agentId, next);
    await this.persist(() => this.rpc(saveAnnotations, { annotations: changed }));
  }

  private async persist(write: () => Promise<unknown>): Promise<void> {
    const written = write();
    this.writes.add(written);
    try {
      await written.finally(() => this.writes.delete(written));
    } catch (error) {
      void this.load();
      throw error;
    }
  }

  private set(agentId: string, annotations: readonly Annotation[]): void {
    const next = new Map(this.byAgent);
    next.set(agentId, annotations);
    this.byAgent = next;
    this.version += 1;
    this.notify();
  }

  private notify(): void {
    for (const listener of [...this.listeners]) listener();
  }
}

// Annotations are only created from a chat selection, on the web, where `crypto` exists.
declare const crypto: { getRandomValues(array: Uint8Array): Uint8Array };

function randomId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return `ann_${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}
