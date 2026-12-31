/*
 * A stand-in for the parts of Paseo 0.23.2 the send hook meets, with made-up
 * agents. It runs on real React and the Tiptap version Paseo ships, and copies
 * these behaviors from Paseo's source (packages/app/src):
 *
 * - `rich-text/engine/prompt-editor.web.tsx`: Tiptap makes the editor's element,
 *   so React keeps nothing on it.
 * - `composer/input/input.tsx`: `MessageInput` gives its owner a handle with
 *   `getInputSnapshot` and `replaceText`; Enter and the last button send the
 *   editor's live text; a busy composer ignores Enter.
 * - `panels/agent-panel.tsx`: showing another agent rebinds the mounted composer.
 * - `composer/submit.ts`: sending empties the composer at once, and a send that
 *   fails puts the text back.
 */

import "./page";
import { Editor } from "@tiptap/core";
import { splitBlock } from "@tiptap/pm/commands";
import { Fragment, Slice, type Node as DocumentNode } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import { StarterKit } from "@tiptap/starter-kit";
import { forwardRef, memo, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";

export interface SentMessage {
  agentId: string;
  /** Which of the mounted chats sent it. */
  surface: string;
  text: string;
}

export interface ChatOptions {
  agentId: string;
  surface: string;
  /** The agent is working: without text the last button is Stop. */
  running?: boolean;
  /** A send is in flight or a file uploads: the composer accepts text but does not send. */
  busy?: boolean;
  /** The editor takes no text, as while dictating. */
  locked?: boolean;
  /** Touch layouts insert a newline on Enter. */
  enterSends?: boolean;
  sendShortcut?: "enter" | "mod-enter";
  /** An open suggestion list: Enter turns the text into this. */
  suggestion?: (text: string) => string;
  /** The host refuses the message right away. */
  sendFails?: boolean;
  /** A Paseo version whose message input has no handle the plugin knows. */
  unknownHandle?: boolean;
}

/** What reached the agents, the app's own commands, and the Stop button. */
export const host = {
  sent: [] as SentMessage[],
  commands: [] as string[],
  stopped: 0,
  reset() {
    this.sent = [];
    this.commands = [];
    this.stopped = 0;
  },
};

interface Selection {
  start: number;
  end: number;
}

const textOf = (doc: DocumentNode, to = doc.content.size) => doc.textBetween(0, to, "\n");

function positionOf(doc: DocumentNode, offset: number): number {
  let remaining = offset;
  let position = 0;
  for (let index = 0; index < doc.childCount; index += 1) {
    const line = doc.child(index);
    if (remaining <= line.textContent.length) return position + 1 + remaining;
    remaining -= line.textContent.length + 1;
    position += line.nodeSize;
  }
  return doc.content.size - 1;
}

/** Like Paseo's `PromptSession.replace`: only the part of the text that differs changes. */
function replaceText(editor: Editor, text: string, selection: Selection, undoable: boolean): void {
  const { state, view } = editor;
  const transaction = state.tr;
  const current = textOf(state.doc);
  let start = 0;
  while (start < current.length && start < text.length && current[start] === text[start]) start += 1;
  let kept = 0;
  while (kept < Math.min(current.length, text.length) - start && current.at(-1 - kept) === text.at(-1 - kept)) kept += 1;
  if (current !== text) {
    const lines = text
      .slice(start, text.length - kept)
      .split("\n")
      .map((line) => state.schema.nodes.paragraph!.create(null, line ? state.schema.text(line) : null));
    const [from, to] = [positionOf(state.doc, start), positionOf(state.doc, current.length - kept)];
    transaction.replace(from, to, new Slice(Fragment.from(lines), 1, 1));
  }
  if (!undoable) transaction.setMeta("addToHistory", false);
  const at = (offset: number) => positionOf(transaction.doc, offset);
  view.dispatch(transaction.setSelection(TextSelection.create(transaction.doc, at(selection.start), at(selection.end))));
}

interface MessageInputHandle {
  getInputSnapshot(): { text: string; selection: Selection };
  replaceText(text: string, selection?: Selection, options?: { undoable?: boolean }): void;
}

interface MessageInputProps extends Omit<ChatOptions, "agentId" | "surface" | "sendFails"> {
  onSubmit(text: string): void;
}

const MessageInput = memo(
  forwardRef<MessageInputHandle, MessageInputProps>(function MessageInput(props, ref) {
    const latest = useRef(props);
    latest.current = props;
    const mount = useRef<HTMLDivElement>(null);
    const editor = useRef<Editor | null>(null);
    const [hasText, setHasText] = useState(false);

    const send = () => {
      const text = textOf(editor.current!.state.doc).trim();
      if (text) latest.current.onSubmit(text);
    };

    useLayoutEffect(() => {
      const created = new Editor({
        element: mount.current!,
        extensions: [StarterKit.configure({ trailingNode: false })],
        editable: !props.locked,
        editorProps: {
          attributes: { "data-prompt-editor": "" },
          handleKeyDown: (view, event) => {
            if (event.key !== "Enter" || event.isComposing || event.keyCode === 229) return false;
            const { suggestion, enterSends = true, sendShortcut = "enter", busy } = latest.current;
            if (suggestion) {
              const text = suggestion(textOf(view.state.doc));
              replaceText(created, text, { start: text.length, end: text.length }, true);
              return true;
            }
            const sends = enterSends && !event.shiftKey && (sendShortcut === "enter" || event.metaKey || event.ctrlKey);
            if (!sends) return splitBlock(view.state, view.dispatch);
            if (!busy) send();
            return true;
          },
        },
        onTransaction: ({ editor: changed }) => setHasText(textOf(changed.state.doc).trim() !== ""),
      });
      editor.current = created;
      return () => {
        editor.current = null;
        created.destroy();
      };
    }, []);

    useImperativeHandle(ref, () => {
      if (props.unknownHandle) return {} as MessageInputHandle;
      return {
        getInputSnapshot() {
          const { doc, selection } = editor.current!.state;
          return {
            text: textOf(doc),
            selection: { start: textOf(doc, selection.from).length, end: textOf(doc, selection.to).length },
          };
        },
        replaceText: (text, selection = { start: text.length, end: text.length }, options) =>
          replaceText(editor.current!, text, selection, options?.undoable !== false),
      };
    });

    return (
      <div data-testid="message-input-root">
        <div ref={mount} />
        <button type="button">Attach</button>
        {hasText ? (
          <button type="button" disabled={props.busy} onClick={send}>
            Send
          </button>
        ) : (
          <button type="button" onClick={() => (props.running ? (host.stopped += 1) : undefined)}>
            {props.running ? "Stop" : "Voice mode"}
          </button>
        )}
      </div>
    );
  }),
);

function Composer({ agentId, surface, sendFails, ...input }: ChatOptions) {
  const handle = useRef<MessageInputHandle>(null);
  const submit = async (text: string) => {
    handle.current!.replaceText("");
    if (text.startsWith("/")) {
      host.commands.push(text);
      return;
    }
    try {
      if (sendFails) throw new Error("The host is not connected.");
      host.sent.push({ agentId, surface, text });
    } catch {
      await Promise.resolve();
      handle.current!.replaceText(text);
    }
  };
  return <MessageInput ref={handle} {...input} onSubmit={(text) => void submit(text)} />;
}

/** Paseo 0.22 and earlier. */
function TextAreaComposer({ agentId, surface, busy }: ChatOptions) {
  const input = useRef<HTMLTextAreaElement>(null);
  return (
    <div data-testid="message-input-root" data-agent={agentId}>
      <textarea
        ref={input}
        data-composer-input=""
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          const text = input.current!.value.trim();
          if (busy || !text) return;
          host.sent.push({ agentId, surface, text });
          input.current!.value = "";
        }}
      />
    </div>
  );
}

/** A chat outside the workspace, as a plugin embeds it: no pane, no tab, no pill. */
export function EmbeddedChat(props: ChatOptions) {
  return (
    <section data-surface={props.surface}>
      <div data-testid="agent-chat-scroll" />
      <Composer {...props} />
    </section>
  );
}

/** A workspace pane with the agent's tab selected. */
export function WorkspacePane(props: ChatOptions & { textArea?: boolean }) {
  const { textArea, ...chat } = props;
  return (
    <section data-surface={props.surface} data-testid={`workspace-pane-${props.surface}`}>
      <div data-testid={`workspace-tab-agent_${props.agentId}`} aria-selected="true" />
      <div data-testid="agent-chat-scroll" />
      {textArea ? <TextAreaComposer {...chat} /> : <Composer {...chat} />}
    </section>
  );
}

export interface Screen {
  show(content: ReactNode): void;
  close(): void;
}

export function openScreen(content: ReactNode): Screen {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const show = (next: ReactNode) => flushSync(() => root.render(next));
  show(content);
  return {
    show,
    close() {
      flushSync(() => root.unmount());
      container.remove();
    },
  };
}

/** Drives one mounted chat the way a user does. */
export function chat(surface: string) {
  const section = document.querySelector(`[data-surface="${surface}"]`)!;
  const input = section.querySelector<HTMLElement>("[data-prompt-editor], textarea")!;
  const editor = () => (input as HTMLElement & { editor: Editor }).editor;
  return {
    input,
    type: (text: string) => editor().view.dispatch(editor().state.tr.insertText(text)),
    /** Puts the text in, one paragraph per line, with the caret at `caret`. */
    write: (text: string, caret = text.length) => replaceText(editor(), text, { start: caret, end: caret }, true),
    text: () => (input instanceof window.HTMLTextAreaElement ? input.value : textOf(editor().state.doc)),
    caret: () => textOf(editor().state.doc, editor().state.selection.from).length,
    undo: () => editor().commands.undo(),
    key: (key: string, init: KeyboardEventInit = {}) =>
      input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init })),
    press: (label: string) =>
      Array.from(section.querySelectorAll("button"))
        .find((button) => button.textContent === label)!
        .click(),
  };
}

/** Lets the task after a key press or click run. */
export const settled = () => new Promise<void>((resolve) => setTimeout(resolve, 5));
