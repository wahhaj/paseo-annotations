import { chat, EmbeddedChat, host, openScreen, settled, WorkspacePane, type Screen } from "./fixtures/paseo";
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import type { ReactNode } from "react";
import { formatAnnotations } from "../client/format";
import { AnnotationStore } from "../client/store";
import { installSendHook } from "../client/web/send-hook";
import type { Annotation } from "../shared/annotations";

const COORDINATOR = "agent-coordinator";
const WORKER = "agent-worker";

let store: AnnotationStore;
let screen: Screen | null = null;
let removeHook: () => void;
/** The daemon fails to save annotations. */
let cannotSave = false;

/** The daemon side, in memory. */
function createStore(): AnnotationStore {
  const saved = new Map<string, Annotation>();
  const rpc = async (contract: { name: string }, input: { annotations?: Annotation[]; ids?: string[] }) => {
    if (cannotSave && input.annotations) throw new Error("Could not save.");
    for (const annotation of input.annotations ?? []) saved.set(annotation.id, annotation);
    for (const id of input.ids ?? []) saved.delete(id);
    return contract.name === "annotations.list" ? { annotations: [...saved.values()] } : {};
  };
  return new AnnotationStore(rpc as unknown as ConstructorParameters<typeof AnnotationStore>[0]);
}

async function annotate(agentId: string, comment: string): Promise<string> {
  const quote = `Passage for ${comment}`;
  const annotation = await store.add({ agentId, quote, code: null, anchorText: quote, anchor: null, comment });
  return formatAnnotations([annotation]);
}

function open(content: ReactNode): Screen {
  screen = openScreen(content);
  return screen;
}

const waiting = (agentId: string) => store.pending(agentId).map((annotation) => annotation.comment);

beforeEach(() => {
  host.reset();
  localStorage.clear();
  cannotSave = false;
  store = createStore();
  removeHook = installSendHook(store);
});

afterEach(() => {
  removeHook();
  screen?.close();
  screen = null;
  mock.restoreAll();
});

const surfaces = [
  ["an embedded chat", EmbeddedChat],
  ["a workspace pane", WorkspacePane],
] as const;

for (const [name, Chat] of surfaces) {
  describe(name, () => {
    it("adds waiting annotations to the message Enter sends", async () => {
      const block = await annotate(COORDINATOR, "shorter");
      open(<Chat agentId={COORDINATOR} surface="main" />);
      chat("main").type("Please revise");
      chat("main").key("Enter");
      await settled();

      assert.deepEqual(host.sent, [
        { agentId: COORDINATOR, surface: "main", text: `Please revise\n\n${block}` },
      ]);
      assert.equal(chat("main").text(), "");
      assert.deepEqual(waiting(COORDINATOR), []);
    });

    it("adds them to the message the send button sends", async () => {
      const block = await annotate(COORDINATOR, "shorter");
      open(<Chat agentId={COORDINATOR} surface="main" running />);
      chat("main").type("Please revise");
      await settled();
      chat("main").press("Send");
      await settled();

      assert.deepEqual(host.sent.map((message) => message.text), [`Please revise\n\n${block}`]);
      assert.deepEqual(waiting(COORDINATOR), []);
    });

    it("sends them alone when Enter is pressed in an empty message box", async () => {
      const block = await annotate(COORDINATOR, "shorter");
      open(<Chat agentId={COORDINATOR} surface="main" />);
      chat("main").key("Enter");
      await settled();

      assert.deepEqual(host.sent.map((message) => message.text), [block]);
      assert.deepEqual(waiting(COORDINATOR), []);
    });

    it("sends a message as typed when nothing waits", async () => {
      open(<Chat agentId={COORDINATOR} surface="main" />);
      chat("main").type("Hello");
      chat("main").key("Enter");
      await settled();

      assert.deepEqual(host.sent.map((message) => message.text), ["Hello"]);
    });
  });
}

it("leaves out annotations that Send now is delivering, until that fails", async () => {
  const first = await annotate(COORDINATOR, "shorter");
  const release = store.hold(store.pending(COORDINATOR).map((annotation) => annotation.id));
  const second = await annotate(COORDINATOR, "clearer");
  open(<EmbeddedChat agentId={COORDINATOR} surface="main" />);
  chat("main").type("Meanwhile");
  chat("main").key("Enter");
  await settled();
  assert.deepEqual(host.sent.map((message) => message.text), [`Meanwhile\n\n${second}`]);
  assert.deepEqual(waiting(COORDINATOR), ["shorter"]);

  chat("main").type("Still busy");
  chat("main").key("Enter");
  await settled();
  assert.equal(host.sent[1]?.text, "Still busy");

  release();
  chat("main").type("Now");
  chat("main").key("Enter");
  await settled();
  assert.equal(host.sent[2]?.text, `Now\n\n${first}`);
  assert.deepEqual(waiting(COORDINATOR), []);
});

it("does not add them to the next message when marking them sent fails", async () => {
  const block = await annotate(COORDINATOR, "shorter");
  mock.method(console, "error", () => {});
  open(<EmbeddedChat agentId={COORDINATOR} surface="main" />);
  cannotSave = true;
  for (const text of ["Please revise", "And then"]) {
    chat("main").type(text);
    chat("main").key("Enter");
    await settled();
  }
  assert.deepEqual(host.sent.map((message) => message.text), [`Please revise\n\n${block}`, "And then"]);
  assert.deepEqual(waiting(COORDINATOR), ["shorter"]);
});

describe("one agent open in an embedded chat and in a workspace pane", () => {
  const embedded = <EmbeddedChat key="embedded" agentId={COORDINATOR} surface="embedded" />;
  const native = <WorkspacePane key="native" agentId={COORDINATOR} surface="native" />;

  for (const [order, content] of [
    ["embedded chat mounted last", [native, embedded]],
    ["pane mounted last", [embedded, native]],
  ] as const) {
    for (const [pressed, other] of [
      ["embedded", "native"],
      ["native", "embedded"],
    ] as const) {
      it(`sends once, from the ${pressed} chat that was pressed (${order})`, async () => {
        const block = await annotate(COORDINATOR, "shorter");
        open(content);
        chat(other).type("Another draft");
        chat(pressed).type("Please revise");
        chat(pressed).key("Enter");
        await settled();

        assert.deepEqual(host.sent, [
          { agentId: COORDINATOR, surface: pressed, text: `Please revise\n\n${block}` },
        ]);
        assert.equal(chat(other).text(), "Another draft");
        assert.deepEqual(waiting(COORDINATOR), []);

        chat(other).key("Enter");
        await settled();
        assert.deepEqual(host.sent.slice(1), [
          { agentId: COORDINATOR, surface: other, text: "Another draft" },
        ]);
      });
    }
  }

  it("still sends from the chat that stays open after the other closes", async () => {
    const block = await annotate(COORDINATOR, "shorter");
    open([embedded, native]).show([embedded]);
    chat("embedded").type("Please revise");
    chat("embedded").key("Enter");
    await settled();

    assert.deepEqual(host.sent.map((message) => message.text), [`Please revise\n\n${block}`]);
  });
});

describe("several agents", () => {
  it("sends each agent only its own annotations", async () => {
    const forCoordinator = await annotate(COORDINATOR, "for the coordinator");
    const forWorker = await annotate(WORKER, "for the worker");
    open([
      <EmbeddedChat key="1" agentId={COORDINATOR} surface="embedded" />,
      <WorkspacePane key="2" agentId={WORKER} surface="native" />,
    ]);
    chat("embedded").key("Enter");
    await settled();
    assert.deepEqual(host.sent, [{ agentId: COORDINATOR, surface: "embedded", text: forCoordinator }]);
    assert.deepEqual(waiting(WORKER), ["for the worker"]);

    chat("native").key("Enter");
    await settled();
    assert.deepEqual(host.sent.slice(1), [{ agentId: WORKER, surface: "native", text: forWorker }]);
  });

  for (const [name, Chat] of surfaces) {
    it(`follows a mounted message box to the next agent in ${name}`, async () => {
      await annotate(COORDINATOR, "for the coordinator");
      const { show } = open(<Chat agentId={COORDINATOR} surface="main" />);
      show(<Chat agentId={WORKER} surface="main" />);
      chat("main").type("Hello worker");
      chat("main").key("Enter");
      await settled();

      assert.deepEqual(host.sent, [{ agentId: WORKER, surface: "main", text: "Hello worker" }]);
      assert.deepEqual(waiting(COORDINATOR), ["for the coordinator"]);

      const forWorker = await annotate(WORKER, "for the worker");
      chat("main").key("Enter");
      await settled();
      assert.deepEqual(host.sent.slice(1), [{ agentId: WORKER, surface: "main", text: forWorker }]);
    });
  }

  it("does not take the agent from a tab elsewhere on the page", async () => {
    await annotate(COORDINATOR, "for the coordinator");
    open([
      <WorkspacePane key="1" agentId={COORDINATOR} surface="native" />,
      <EmbeddedChat key="2" agentId="" surface="embedded" />,
    ]);
    chat("embedded").type("Hello");
    chat("embedded").key("Enter");
    await settled();

    assert.deepEqual(host.sent.map((message) => message.text), ["Hello"]);
    assert.deepEqual(waiting(COORDINATOR), ["for the coordinator"]);
  });
});

describe("a press that sends nothing", () => {
  async function unchanged(input: { press: () => void; text: string; caret?: number }) {
    input.press();
    await settled();
    assert.deepEqual(host.sent, []);
    assert.equal(chat("main").text(), input.text);
    if (input.caret !== undefined) assert.equal(chat("main").caret(), input.caret);
    assert.deepEqual(waiting(COORDINATOR), ["shorter"]);
  }

  beforeEach(async () => {
    await annotate(COORDINATOR, "shorter");
  });

  it("keeps the draft and the caret while the message box is busy", async () => {
    open(<EmbeddedChat agentId={COORDINATOR} surface="main" busy />);
    chat("main").write("First line\nsecond line", 5);
    await unchanged({ press: () => chat("main").key("Enter"), text: "First line\nsecond line", caret: 5 });
  });

  it("adds nothing to the undo history", async () => {
    open(<EmbeddedChat agentId={COORDINATOR} surface="main" busy />);
    chat("main").type("Draft");
    // The editor joins edits made within half a second into one undo step, which would hide the block's.
    await new Promise((resolve) => setTimeout(resolve, 600));
    await unchanged({ press: () => chat("main").key("Enter"), text: "Draft" });
    chat("main").undo();
    assert.equal(chat("main").text(), "");
  });

  it("goes out with the next message once the message box is free", async () => {
    const { show } = open(<EmbeddedChat agentId={COORDINATOR} surface="main" busy />);
    chat("main").type("Draft");
    await unchanged({ press: () => chat("main").key("Enter"), text: "Draft" });
    show(<EmbeddedChat agentId={COORDINATOR} surface="main" />);
    chat("main").key("Enter");
    await settled();
    assert.equal(host.sent.length, 1);
    assert.equal(host.sent[0]!.text.split("<chat-selection>").length, 2);
    assert.deepEqual(waiting(COORDINATOR), []);
  });

  it("keeps the newline Enter inserts on a touch layout", async () => {
    open(<EmbeddedChat agentId={COORDINATOR} surface="main" enterSends={false} />);
    chat("main").type("Draft");
    await unchanged({ press: () => chat("main").key("Enter"), text: "Draft\n", caret: 6 });
  });

  it("keeps a suggestion picked with Enter", async () => {
    open(<EmbeddedChat agentId={COORDINATOR} surface="main" suggestion={(text) => text.replace("@fi", "@file.ts ")} />);
    chat("main").type("See @fi");
    await unchanged({ press: () => chat("main").key("Enter"), text: "See @file.ts " });
  });

  it("keeps annotations waiting when a suggestion replaces the whole text", async () => {
    open(<EmbeddedChat agentId={COORDINATOR} surface="main" suggestion={() => "See @file.ts "} />);
    chat("main").type("See @fi");
    await unchanged({ press: () => chat("main").key("Enter"), text: "See @file.ts " });
  });

  it("gives the text back without the annotations when the host refuses it", async () => {
    open(<EmbeddedChat agentId={COORDINATOR} surface="main" sendFails />);
    chat("main").type("Draft");
    await unchanged({ press: () => chat("main").key("Enter"), text: "Draft" });
  });

  it("ignores Shift+Enter, a held Enter, and Enter from an input method", async () => {
    open(<EmbeddedChat agentId={COORDINATOR} surface="main" busy />);
    chat("main").type("Draft");
    const seen: string[] = [];
    chat("main").input.addEventListener("keydown", () => seen.push(chat("main").text()), true);
    for (const init of [{ shiftKey: true }, { repeat: true }, { isComposing: true }, { keyCode: 229 }]) {
      chat("main").key("Enter", init);
      await settled();
    }
    assert.equal(seen.length, 4);
    assert.ok(seen.every((text) => !text.includes("<chat-selection>")));
    assert.deepEqual(waiting(COORDINATOR), ["shorter"]);
  });

  it("leaves Stop and other buttons alone", async () => {
    open(<EmbeddedChat agentId={COORDINATOR} surface="main" running />);
    await unchanged({ press: () => chat("main").press("Stop"), text: "" });
    assert.equal(host.stopped, 1);
    chat("main").type("Draft");
    await unchanged({ press: () => chat("main").press("Attach"), text: "Draft" });
  });

  it("leaves a locked message box alone", async () => {
    open(<EmbeddedChat agentId={COORDINATOR} surface="main" locked />);
    await unchanged({ press: () => chat("main").key("Enter"), text: "" });
  });
});

describe("the message", () => {
  it("runs a slash command without the annotations", async () => {
    await annotate(COORDINATOR, "shorter");
    open(<EmbeddedChat agentId={COORDINATOR} surface="main" />);
    chat("main").type("/clear");
    chat("main").key("Enter");
    await settled();
    chat("main").type("  /compact now");
    await settled();
    chat("main").press("Send");
    await settled();

    assert.deepEqual(host.commands, ["/clear", "/compact now"]);
    assert.deepEqual(host.sent, []);
    assert.deepEqual(waiting(COORDINATOR), ["shorter"]);
  });

  it("follows the Cmd/Ctrl+Enter send shortcut", async () => {
    await annotate(COORDINATOR, "shorter");
    localStorage.setItem("@paseo:app-settings", JSON.stringify({ sendShortcut: "mod-enter" }));
    open(<EmbeddedChat agentId={COORDINATOR} surface="main" sendShortcut="mod-enter" />);
    chat("main").type("Draft");
    chat("main").key("Enter");
    await settled();
    assert.equal(chat("main").text(), "Draft\n");
    assert.deepEqual(waiting(COORDINATOR), ["shorter"]);

    chat("main").key("Enter", { metaKey: true });
    await settled();
    assert.equal(host.sent.length, 1);
    assert.deepEqual(waiting(COORDINATOR), []);
  });

  it("carries the annotations once when Enter is pressed twice in a row", async () => {
    const block = await annotate(COORDINATOR, "shorter");
    open(<EmbeddedChat agentId={COORDINATOR} surface="main" />);
    chat("main").type("Please revise");
    chat("main").key("Enter");
    chat("main").key("Enter");
    await settled();

    assert.deepEqual(host.sent.map((message) => message.text), [`Please revise\n\n${block}`]);
    assert.equal(chat("main").text(), "");
    assert.deepEqual(waiting(COORDINATOR), []);
  });

  it("counts as sent when the user types on at once", async () => {
    await annotate(COORDINATOR, "shorter");
    open(<EmbeddedChat agentId={COORDINATOR} surface="main" />);
    chat("main").type("Please revise");
    chat("main").key("Enter");
    chat("main").key("n");
    chat("main").type("n");
    await settled();

    assert.equal(host.sent.length, 1);
    assert.equal(chat("main").text(), "n");
    assert.deepEqual(waiting(COORDINATOR), []);
  });

  it("goes out alone, with an error logged, when the message box is not supported", async () => {
    const logged = mock.method(console, "error", () => {});
    await annotate(COORDINATOR, "shorter");
    open(<EmbeddedChat agentId={COORDINATOR} surface="main" unknownHandle />);
    // The stand-in cannot empty its editor without the handle, so only the hook is checked.
    chat("main").key("Enter");
    await settled();

    assert.equal(logged.mock.callCount(), 1);
    assert.deepEqual(waiting(COORDINATOR), ["shorter"]);
  });
});

describe("the textarea of Paseo 0.22 and earlier", () => {
  function fill(text: string) {
    (chat("main").input as HTMLTextAreaElement).value = text;
  }

  it("adds waiting annotations to the message Enter sends", async () => {
    const block = await annotate(COORDINATOR, "shorter");
    open(<WorkspacePane agentId={COORDINATOR} surface="main" textArea />);
    fill("Please revise");
    chat("main").key("Enter");
    await settled();

    assert.deepEqual(host.sent.map((message) => message.text), [`Please revise\n\n${block}`]);
    assert.deepEqual(waiting(COORDINATOR), []);
  });

  it("keeps the draft while the message box is busy", async () => {
    await annotate(COORDINATOR, "shorter");
    open(<WorkspacePane agentId={COORDINATOR} surface="main" textArea busy />);
    fill("Draft");
    chat("main").key("Enter");
    await settled();

    assert.deepEqual(host.sent, []);
    assert.equal(chat("main").text(), "Draft");
    assert.deepEqual(waiting(COORDINATOR), ["shorter"]);
  });
});
