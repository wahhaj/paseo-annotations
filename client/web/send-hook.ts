/*
 * Pending annotations join the next message sent from the agent's composer.
 *
 * Paseo has no hook before a message is sent, so this listens in the capture
 * phase, ahead of the composer: on Enter, or a press of the send button, the
 * annotations are appended to that composer's text. The composer then reads its
 * live text and sends it. Once the press has been handled the outcome is
 * visible: an emptied composer means the message went out; the block still in
 * place means the key did something else (a newline on a narrow layout, an
 * autocomplete pick, a busy composer) and it is taken out again.
 *
 * Every step works on the composer that was pressed, never on "the agent's
 * composer": one agent can be open in an embedded chat and in a tab at once.
 */

import type { Annotation } from "../../shared/annotations";
import { formatAnnotations, paragraphAfter } from "../format";
import { logError } from "../log";
import type { AnnotationStore } from "../store";
import {
  COMPOSER,
  COMPOSER_ROOT,
  agentIdAround,
  composerText,
  elementOf,
  isEditable,
  readComposerSendShortcut,
  web,
  type ComposerText,
  type DomButton,
  type DomElement,
  type DomKeyboardEvent,
  type DomListener,
} from "./dom";

/** What browsers report for a key an input method is handling, even just after composing. */
const IME_KEY_CODE = 229;

/** A press whose outcome has not been read yet. */
interface Attempt {
  composer: ComposerText;
  agentId: string;
  annotations: Annotation[];
  block: string;
  timer: number;
}

export function installSendHook(store: AnnotationStore): () => void {
  let attempt: Attempt | null = null;

  const attach = (input: DomElement, press: "key" | "button") => {
    if (!isEditable(input)) return;
    const agentId = agentIdAround(input);
    if (!agentId) return;
    const annotations = store.sendable(agentId);
    if (annotations.length === 0) return;
    const composer = composerText(input);
    if (!composer) {
      logError("Annotations stay pending", new Error("This Paseo version's message box is not supported."));
      return;
    }
    const text = composer.read();
    // Without text the same button is Stop or voice mode.
    if (press === "button" && !text.trim()) return;
    // Slash commands run in the app and never reach the agent.
    if (text.trimStart().startsWith("/")) return;
    const block = paragraphAfter(text, formatAnnotations(annotations));
    if (!composer.append(block)) return;
    attempt = { composer, agentId, annotations, block, timer: web.window.setTimeout(settle, 0) };
  };

  /**
   * Reads what the last press did. Runs one task later, or at the next press if
   * that comes first: a second Enter must not find the same annotations waiting,
   * nor text typed since then in the emptied composer.
   */
  const settle = () => {
    if (!attempt) return;
    const { composer, agentId, annotations, block, timer } = attempt;
    attempt = null;
    web.window.clearTimeout(timer);
    if (composer.remove(block)) return;
    // Rewritten without the block but not emptied: nothing was sent, so they keep waiting.
    if (composer.read().trim()) return;
    const ids = annotations.map((annotation) => annotation.id);
    store.markSent(agentId, ids).catch((error: unknown) => logError("Could not mark annotations sent", error));
  };

  const onKeyDown: DomListener = (raw) => {
    settle();
    const event = raw as DomKeyboardEvent;
    if (event.key !== "Enter" || event.shiftKey || event.altKey || event.repeat) return;
    if (event.isComposing || event.keyCode === IME_KEY_CODE) return;
    const input = elementOf(event.target)?.closest(COMPOSER);
    if (!input) return;
    // With Cmd/Ctrl+Enter as the send shortcut, Enter alone is a newline.
    if (readComposerSendShortcut() === "mod-enter" && !event.metaKey && !event.ctrlKey) return;
    attach(input, "key");
  };

  /** The send button is the composer's last button, shown only while it holds text. */
  const onClick: DomListener = (event) => {
    settle();
    const pressed = elementOf(event.target)?.closest("button") as DomButton | null;
    const root = pressed?.closest(COMPOSER_ROOT);
    if (!pressed || !root || pressed.disabled) return;
    const buttons = root.querySelectorAll("button");
    if (buttons[buttons.length - 1] !== pressed) return;
    const input = root.querySelector(COMPOSER);
    if (input) attach(input, "button");
  };

  web.document.addEventListener("keydown", onKeyDown, true);
  web.document.addEventListener("click", onClick, true);
  return () => {
    settle();
    web.document.removeEventListener("keydown", onKeyDown, true);
    web.document.removeEventListener("click", onClick, true);
  };
}
