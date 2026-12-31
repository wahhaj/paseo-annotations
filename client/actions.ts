import type { PluginClientContext } from "@getpaseo/plugin/client";
import { buildNewChatSystemPrompt, excerpt, type ChatTurn } from "./format";

type PaseoApi = PluginClientContext["paseo"];

/** Settings → Sending → Default send: what sending does while the agent runs. */
export type SendBehavior = "interrupt" | "steer" | "queue";

// Paseo provides `crypto` on every platform.
declare const crypto: { randomUUID(): string };

/**
 * Ids of messages the host did not confirm queueing, by content. It may have
 * one all the same, when only its answer got lost. It delivers an id once, so
 * trying again under the same id cannot deliver the message twice.
 */
export type Unconfirmed = Map<string, string>;

/**
 * Sends `text` as an ordinary user message, the way the composer would with
 * the user's Default send setting; resolves once the host has accepted it. A
 * queued message is in Paseo's own queue by then, and its id is returned: it
 * survives a reload and shows above the message box. Hosts before 0.18.2 have
 * no such queue and refuse it. An archived agent gets no message, because
 * Paseo would unarchive it to deliver one.
 */
export async function sendMessage(
  paseo: PaseoApi,
  agentId: string,
  { key, text }: { key: string; text: string },
  behavior: SendBehavior,
  unconfirmed: Unconfirmed,
): Promise<{ queuedAs?: string }> {
  const agent = paseo.agents.ref(agentId);
  const snapshot = (await agent.refresh())?.agent;
  if (snapshot?.archivedAt) throw new Error("This agent is archived. Unarchive it to send the annotations.");
  const running = snapshot?.status === "running" || snapshot?.status === "initializing";
  const earlier = unconfirmed.get(key);
  // The same id must come with the same request, so a retry is queued even if the turn has ended.
  if (behavior === "queue" && (running || earlier)) {
    const messageId = earlier ?? crypto.randomUUID();
    unconfirmed.set(key, messageId);
    await agent.send(text, { activeTurnBehavior: "queue", messageId });
    unconfirmed.delete(key);
    return { queuedAs: messageId };
  }
  await agent.send(text, { activeTurnBehavior: behavior === "steer" ? "steer" : "interrupt" });
  return {};
}

export interface NewChat {
  agentId: string;
  workspaceId: string;
}

/**
 * Creates an idle agent beside `sourceAgentId`: same workspace, provider,
 * model, mode, and thinking level. It sends nothing; the recent conversation
 * travels as instructions so the annotation the user sends later has context.
 */
export async function startNewChat(
  paseo: PaseoApi,
  input: { sourceAgentId: string; anchorText: string; comment: string },
): Promise<NewChat> {
  const source = paseo.agents.ref(input.sourceAgentId);
  const [refetched, turns] = await Promise.all([
    source.refresh(),
    readTurns(paseo, input.sourceAgentId, 120),
  ]);
  const snapshot = refetched?.agent ?? source.current();
  if (!snapshot) throw new Error("The original chat is not available.");
  const workspaceId = snapshot.workspaceId;
  if (!workspaceId) throw new Error("The original chat has no workspace.");

  const model = snapshot.model ?? snapshot.runtimeInfo?.model ?? null;
  const created = await paseo.workspaces.ref(workspaceId).agents.create({
    config: {
      provider: model ? `${snapshot.provider}/${model}` : snapshot.provider,
      modeId: snapshot.currentModeId ?? undefined,
      thinkingOptionId: snapshot.thinkingOptionId ?? undefined,
      systemPrompt: buildNewChatSystemPrompt(turns, input.anchorText),
    },
    title: excerpt(input.comment || input.anchorText, 48),
  });
  return { agentId: created.id, workspaceId };
}

/**
 * The conversation as user and assistant turns. The projected timeline merges
 * streamed chunks; text split by tool calls is joined back into one turn.
 */
async function readTurns(paseo: PaseoApi, agentId: string, limit: number): Promise<ChatTurn[]> {
  const page = await paseo.agents
    .ref(agentId)
    .timeline.refetch({ direction: "tail", limit, projection: "projected" });
  const turns: ChatTurn[] = [];
  for (const { item } of page.entries) {
    if (item.type !== "user_message" && item.type !== "assistant_message") continue;
    const role = item.type === "user_message" ? "user" : "assistant";
    const last = turns[turns.length - 1];
    if (last && last.role === role) last.text = `${last.text}\n\n${item.text}`;
    else turns.push({ role, text: item.text });
  }
  return turns;
}
