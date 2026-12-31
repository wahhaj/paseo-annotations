/*
 * The app around the annotations menu, with made-up agents. It copies where
 * Paseo 0.23.2 puts plugin content (packages/app/src):
 *
 * - A workspace tab shows an agent's composer pills above its message box, and
 *   a pill's popover outside the chat.
 * - A chat embedded by another plugin has no pills.
 * - Chat footer items close the conversation in both, with nothing in their
 *   props to tell the two apart. They need the chat's history; pills don't.
 * - A hidden tab stays mounted under `display: none`, and the web app then
 *   freezes it (`panels/retained-chat-content.web.tsx`).
 * - An archived agent leaves the host's agent list, and its chats lose their
 *   pills and message box but keep the footer items. A message unarchives it.
 * - A send resolves once the host has accepted the message, also into its queue.
 *   The host delivers a message id once, and refuses it with another request.
 */

import "./page";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { Suspense, useEffect, useState, useSyncExternalStore, type ComponentType, type ReactNode } from "react";
import { createPortal, flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import contribute from "../../index.client";
import type { Annotation } from "../../shared/annotations";
import { providePaseo } from "./plugin-client";

// Not in jsdom.
window.Element.prototype.scrollIntoView = () => {};

interface Button {
  title: string;
  label: string;
  visible: boolean;
  icon: ComponentType<Record<string, unknown>>;
  behavior: { Content: ComponentType<Record<string, unknown>> };
}

interface Pill {
  workspaceId: string;
  agentId: string;
  button: Button;
}

const theme = {
  colors: Object.fromEntries(
    ["foreground", "foregroundMuted", "border", "surface1", "surface2", "accent", "accentForeground"].map((name) => [name, name]),
  ),
};

const never = new Promise<never>(() => {});

function Suspended({ when, children }: { when: boolean; children: ReactNode }) {
  if (when) throw never;
  return children;
}

/** Like Paseo's `RetainedPanel` with a web `RetainedChatContent` in it. */
function Retained({ active, children }: { active: boolean; children: ReactNode }) {
  const [frozen, setFrozen] = useState(!active);
  useEffect(() => setFrozen(!active), [active]);
  return (
    <div style={{ display: active ? "flex" : "none" }}>
      <Suspense fallback={null}>
        <Suspended when={!active && frozen}>{children}</Suspended>
      </Suspense>
    </div>
  );
}

interface ChatProps {
  agentId: string;
  surface: string;
  hidden?: boolean;
  /** The history has not arrived. */
  loading?: boolean;
}

export interface AppOptions {
  /** Agents that are archived from the start. */
  archived?: readonly string[];
  annotations: readonly Annotation[];
  /** An app from before chat footer items. */
  withoutFooterItems?: boolean;
}

/** Starts the plugin; `show` puts chats on screen. */
export async function startApp(agentIds: readonly string[], { annotations, withoutFooterItems, archived: alreadyArchived = [] }: AppOptions) {
  const saved = new Map(annotations.map((annotation) => [annotation.id, annotation]));
  const archived = new Set(alreadyArchived);
  /** What the host does with messages; `accepting` holds its answers back. */
  const host = {
    status: "idle",
    refuses: false,
    /** The host takes the message, but its answer never arrives. */
    losesAnswers: false,
    /** Saving annotations fails. */
    cannotSave: false,
    accepting: Promise.resolve(),
    /** Holds back the daemon's answers to a list request; it reads the annotations before. */
    listing: Promise.resolve(),
    behaviors: [] as (string | undefined)[],
  };
  const describe = (id: string) => ({
    id,
    workspaceId: "workspace",
    status: host.status,
    archivedAt: archived.has(id) ? "2026-01-01T00:00:00.000Z" : null,
  });
  let update = (_message: unknown) => {};
  const sent: { agentId: string; text: string }[] = [];
  const accepted = new Map<string, string>();
  const pills = new Set<Pill>();
  let footer: ComponentType<Record<string, unknown>> | null = null;
  let version = 0;
  const listeners = new Set<() => void>();
  const changed = () => {
    version += 1;
    for (const listener of [...listeners]) listener();
  };

  const paseo = {
    agents: {
      list: async () => ({
        subscription: {
          subscribe(observer: { snapshot(page: unknown): void; update(message: unknown): void }) {
            update = observer.update;
            const listed = agentIds.filter((id) => !archived.has(id));
            observer.snapshot({ entries: listed.map((id) => ({ agent: describe(id) })) });
          },
        },
      }),
      ref: (agentId: string) => ({
        refresh: async () => ({ agent: describe(agentId) }),
        async send(text: string, options?: { activeTurnBehavior?: string; messageId?: string }) {
          await host.accepting;
          if (host.refuses) throw new Error("The host refused the message.");
          const request = JSON.stringify([agentId, text, options?.activeTurnBehavior]);
          const messageId = options?.messageId ?? `unnamed-${sent.length}`;
          if ((accepted.get(messageId) ?? request) !== request) throw new Error("agent_request_key_conflict");
          if (!accepted.has(messageId)) {
            accepted.set(messageId, request);
            sent.push({ agentId, text });
            host.behaviors.push(options?.activeTurnBehavior);
          }
          if (host.losesAnswers) throw new Error("Timeout waiting for message");
        },
      }),
    },
  };
  const client = {
    paseo,
    async rpc({ name }: { name: string }, input: { annotations?: Annotation[]; ids?: string[] }) {
      if (host.cannotSave && input.annotations) throw new Error("Could not save.");
      for (const annotation of input.annotations ?? []) saved.set(annotation.id, annotation);
      for (const id of input.ids ?? []) saved.delete(id);
      if (name !== "annotations.list") return {};
      const answer = { annotations: [...saved.values()] };
      await host.listing;
      return answer;
    },
    addComposerPill(pill: Pill) {
      pills.add(pill);
      changed();
      return {
        update(patch: Partial<Button>) {
          pill.button = { ...pill.button, ...patch };
          changed();
        },
        remove() {
          pills.delete(pill);
          changed();
        },
      };
    },
    addChatFooterItem: withoutFooterItems
      ? undefined
      : ({ Component }: { Component: ComponentType<Record<string, unknown>> }) => {
          footer = Component;
          changed();
          return () => {
            footer = null;
            changed();
          };
        },
  };
  providePaseo(paseo);

  const useApp = () =>
    useSyncExternalStore((listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }, () => version);

  function Conversation({ agentId, loading }: { agentId: string; loading?: boolean }) {
    useApp();
    const Footer = footer;
    if (loading) return null;
    return (
      <div data-testid="agent-chat-scroll">
        <div data-message-id="message-1">Some text, the marked passage, and more text.</div>
        {Footer ? <Footer agentId={agentId} theme={theme} /> : null}
      </div>
    );
  }

  function Pills({ agentId }: { agentId: string }) {
    useApp();
    const [open, setOpen] = useState(false);
    const context = { context: "agent", agentId, workspaceId: "workspace", theme };
    return [...pills]
      .filter((pill) => pill.agentId === agentId && pill.button.visible)
      .map(({ button: { title, label, icon: PillIcon, behavior } }) => (
        <div key="annotations">
          <button aria-label={title} onClick={() => setOpen(!open)}>
            <PillIcon {...context} size={14} color="" />
            {label}
          </button>
          {open
            ? createPortal(
                <div data-popover={agentId}>
                  <behavior.Content {...context} close={() => setOpen(false)} />
                </div>,
                document.body,
              )
            : null}
        </div>
      ));
  }

  const Tab = ({ agentId, surface, hidden = false, loading }: ChatProps) => (
    <section data-surface={surface}>
      <Retained active={!hidden}>
        <Conversation agentId={agentId} loading={loading} />
        <div>
          <Pills agentId={agentId} />
          <div data-testid="message-input-root" />
        </div>
      </Retained>
    </section>
  );
  const Embed = ({ agentId, surface, loading }: ChatProps) => (
    <section data-surface={surface}>
      <Conversation agentId={agentId} loading={loading} />
      <div data-testid="message-input-root" />
    </section>
  );

  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const stop = contribute(client as unknown as PluginClientContext) as () => void;
  await settled();
  return {
    Tab,
    Embed,
    sent,
    saved,
    host,
    /** Archives the agent; with `unheard`, the plugin has not been told yet. */
    async archive(agentId: string, { unheard = false } = {}) {
      archived.add(agentId);
      if (!unheard) update({ type: "agent_update", payload: { kind: "remove", agentId } });
      await settled();
    },
    async unarchive(agentId: string) {
      archived.delete(agentId);
      update({ type: "agent_update", payload: { kind: "upsert", agent: describe(agentId) } });
      await settled();
    },
    async show(content: ReactNode) {
      flushSync(() => root.render(content));
      await settled();
    },
    stop() {
      flushSync(() => root.unmount());
      stop();
      container.remove();
    },
  };
}

/** Lets effects, timers and the next frame run. */
export const settled = () => new Promise<void>((resolve) => setTimeout(resolve, 60));

const buttons = (scope: ParentNode, name: string | RegExp) =>
  [...scope.querySelectorAll("button")].filter((button) => {
    const label = button.getAttribute("aria-label") ?? "";
    return typeof name === "string" ? label === name : name.test(label);
  });

/** One chat's annotations control and the panel it opens. */
export function menu(surface: string) {
  const section = document.querySelector<HTMLElement>(`[data-surface="${surface}"]`)!;
  const pills = () => buttons(section, /^\d+ annotations?$/).filter((pill) => pill.getClientRects().length > 0);
  const panel = (): ParentNode =>
    section.querySelector("[data-scroll]") ? section : (document.querySelector("[data-popover]") ?? section);
  return {
    section,
    panel,
    /** The names screen readers get, one per control. */
    controls: () => pills().map((pill) => pill.getAttribute("aria-label")),
    expanded: () => pills()[0]!.getAttribute("aria-expanded"),
    async toggle() {
      pills()[0]!.click();
      await settled();
    },
    has: (name: string) => buttons(panel(), name).length > 0,
    async press(name: string, times = 1) {
      const [button] = buttons(panel(), name);
      for (let press = 0; press < times; press += 1) button!.click();
      await settled();
    },
  };
}
