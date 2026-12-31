/*
 * The app around the annotations menu, with made-up agents. It copies where
 * Paseo 0.23.2 puts plugin content (packages/app/src):
 *
 * - A workspace tab shows an agent's composer pills above its message box, and
 *   a pill's popover outside the chat.
 * - A chat embedded by another plugin has no pills.
 * - Chat footer items close the conversation in both, with nothing in their
 *   props to tell the two apart.
 */

import "./page";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { useState, useSyncExternalStore, type ComponentType, type ReactNode } from "react";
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

export interface AppOptions {
  annotations: readonly Annotation[];
  /** An app from before chat footer items. */
  withoutFooterItems?: boolean;
}

/** Starts the plugin; `show` puts chats on screen. */
export async function startApp(agentIds: readonly string[], { annotations, withoutFooterItems }: AppOptions) {
  const saved = new Map(annotations.map((annotation) => [annotation.id, annotation]));
  const sent: { agentId: string; text: string }[] = [];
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
          subscribe: ({ snapshot }: { snapshot(page: unknown): void }) =>
            snapshot({ entries: agentIds.map((id) => ({ agent: { id, workspaceId: "workspace" } })) }),
        },
      }),
      ref: (agentId: string) => ({
        refresh: async () => ({ agent: { status: "idle" } }),
        send: async (text: string) => void sent.push({ agentId, text }),
      }),
    },
  };
  const client = {
    paseo,
    async rpc({ name }: { name: string }, input: { annotations?: Annotation[]; ids?: string[] }) {
      for (const annotation of input.annotations ?? []) saved.set(annotation.id, annotation);
      for (const id of input.ids ?? []) saved.delete(id);
      return name === "annotations.list" ? { annotations: [...saved.values()] } : {};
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

  function Conversation({ agentId }: { agentId: string }) {
    useApp();
    const Footer = footer;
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

  const Tab = ({ agentId, surface }: { agentId: string; surface: string }) => (
    <section data-surface={surface}>
      <Conversation agentId={agentId} />
      <div>
        <Pills agentId={agentId} />
        <div data-testid="message-input-root" />
      </div>
    </section>
  );
  const Embed = ({ agentId, surface }: { agentId: string; surface: string }) => (
    <section data-surface={surface}>
      <Conversation agentId={agentId} />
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
  const pills = () => buttons(section, /^\d+ annotations?$/);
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
