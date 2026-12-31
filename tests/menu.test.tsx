import { menu, settled, startApp, type AppOptions } from "./fixtures/app";
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { formatAnnotations } from "../client/format";
import { createPlacement, nearest } from "../client/placement";
import type { Annotation } from "../shared/annotations";
import { toasts } from "./fixtures/plugin-ui";

const COORDINATOR = "agent-coordinator";
const WORKER = "agent-worker";
const SEND = "Send the annotations now";
const CLEAR = "Remove all annotations";

type App = Awaited<ReturnType<typeof startApp>>;
let app: App;

const note = (id: string, agentId: string, comment = `Comment ${id}`): Annotation => ({
  id,
  agentId,
  quote: "the marked passage",
  code: null,
  anchorText: "the marked passage",
  anchor: { messageId: "message-1", role: "assistant" },
  comment,
  status: "pending",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
});

async function start(annotations: Annotation[], options: Partial<AppOptions> = {}): Promise<App> {
  app = await startApp([COORDINATOR, WORKER], { annotations, ...options });
  return app;
}

const status = (id: string) => app.saved.get(id)?.status;

afterEach(() => {
  app?.stop();
  toasts.length = 0;
});

describe("the annotations control", () => {
  const both = [note("a1", COORDINATOR), note("a2", COORDINATOR)];

  it("appears once in a workspace tab, as the composer pill", async () => {
    const { Tab, show } = await start(both);
    await show(<Tab agentId={COORDINATOR} surface="tab" />);
    assert.deepEqual(menu("tab").controls(), ["2 annotations"]);
    assert.equal(menu("tab").expanded(), null);
  });

  it("appears once in an embedded chat, with the count and whether it is open", async () => {
    const { Embed, show } = await start(both);
    await show(<Embed agentId={COORDINATOR} surface="embed" />);
    const { controls, expanded, toggle, has } = menu("embed");
    assert.deepEqual(controls(), ["2 annotations"]);
    assert.equal(expanded(), "false");
    await toggle();
    assert.equal(expanded(), "true");
    assert.ok(has(SEND) && has(CLEAR));
    await toggle();
    assert.equal(expanded(), "false");
    assert.ok(!has(SEND));
  });

  for (const order of ["tab first", "embed first"]) {
    it(`appears once in each chat of one agent (${order})`, async () => {
      const { Tab, Embed, show } = await start(both);
      const tab = <Tab key="tab" agentId={COORDINATOR} surface="tab" />;
      const embed = <Embed key="embed" agentId={COORDINATOR} surface="embed" />;
      await show(<main>{order === "tab first" ? [tab, embed] : [embed, tab]}</main>);
      assert.deepEqual(menu("tab").controls(), ["2 annotations"]);
      assert.deepEqual(menu("embed").controls(), ["2 annotations"]);
      await menu("embed").toggle();
      assert.equal(menu("embed").expanded(), "true");
      assert.equal(document.querySelector("[data-popover]"), null);
    });
  }

  it("stays right as chats open and close", async () => {
    const { Tab, Embed, show } = await start(both);
    const tab = <Tab key="tab" agentId={COORDINATOR} surface="tab" />;
    const embed = <Embed key="embed" agentId={COORDINATOR} surface="embed" />;
    await show(<main>{[embed]}</main>);
    await show(<main>{[embed, tab]}</main>);
    assert.deepEqual([menu("embed").controls().length, menu("tab").controls().length], [1, 1]);
    await show(<main>{[tab]}</main>);
    assert.equal(menu("tab").controls().length, 1);
    await show(<main>{[embed]}</main>);
    assert.equal(menu("embed").controls().length, 1);
  });

  for (const [when, first] of [
    ["before the embed opened", { hidden: true, loading: true }],
    ["while the embed was open", { loading: true }],
  ] as const) {
    it(`stays in the embed when the agent's tab was hidden without its history, ${when}`, async () => {
      const { Tab, Embed, show } = await start(both);
      const embed = <Embed key="embed" agentId={COORDINATOR} surface="embed" />;
      const tab = (props: { hidden?: boolean; loading?: boolean }) => (
        <Tab key="tab" agentId={COORDINATOR} surface="tab" {...props} />
      );
      await show(<main>{[tab({ loading: true })]}</main>);
      await show(<main>{[tab(first), embed]}</main>);
      // The history arrives while the tab is hidden, and frozen.
      await show(<main>{[tab({ hidden: true, loading: true }), embed]}</main>);
      await show(<main>{[tab({ hidden: true }), embed]}</main>);
      assert.deepEqual(menu("embed").controls(), ["2 annotations"]);
      assert.deepEqual(menu("tab").controls(), []);
      await show(<main>{[tab({}), embed]}</main>);
      assert.deepEqual([menu("tab").controls().length, menu("embed").controls().length], [1, 1]);
    });
  }

  it("is absent for an archived agent until it is unarchived", async () => {
    const { Tab, Embed, show, archive, unarchive } = await start([...both, note("b1", WORKER)], { archived: [WORKER] });
    await show([
      <Tab key="1" agentId={COORDINATOR} surface="tab" />,
      <Embed key="2" agentId={COORDINATOR} surface="embed" />,
      <Embed key="3" agentId={WORKER} surface="worker" />,
    ]);
    const counts = () => ["tab", "embed", "worker"].map((surface) => menu(surface).controls().length);
    assert.deepEqual(counts(), [1, 1, 0]);
    await menu("embed").toggle();
    await archive(COORDINATOR);
    assert.deepEqual(counts(), [0, 0, 0]);
    assert.ok(!menu("embed").has(SEND));
    assert.deepEqual([status("a1"), status("a2"), status("b1")], ["pending", "pending", "pending"]);
    await unarchive(COORDINATOR);
    assert.deepEqual(counts(), [1, 1, 0]);
  });

  it("is absent where nothing waits", async () => {
    const { Tab, Embed, show } = await start([note("a1", COORDINATOR)]);
    await show([
      <Embed key="1" agentId={WORKER} surface="worker" />,
      <Tab key="2" agentId={WORKER} surface="worker-tab" />,
      <Embed key="3" agentId={COORDINATOR} surface="embed" />,
    ]);
    assert.deepEqual(menu("worker").controls(), []);
    assert.deepEqual(menu("worker-tab").controls(), []);
    assert.deepEqual(menu("embed").controls(), ["1 annotation"]);
  });

  it("keeps the composer pill on apps without footer items", async () => {
    const { Tab, show } = await start(both, { withoutFooterItems: true });
    await show(<Tab agentId={COORDINATOR} surface="tab" />);
    assert.deepEqual(menu("tab").controls(), ["2 annotations"]);
  });
});

describe("the panel's actions with one agent in a tab and an embed, and another embedded", () => {
  const annotations = [note("a1", COORDINATOR), note("a2", COORDINATOR), note("b1", WORKER)];

  async function open(): Promise<void> {
    const { Tab, Embed, show } = await start(annotations);
    await show([
      <Tab key="1" agentId={COORDINATOR} surface="tab" />,
      <Embed key="2" agentId={COORDINATOR} surface="embed" />,
      <Embed key="3" agentId={WORKER} surface="worker" />,
    ]);
  }

  for (const surface of ["tab", "embed"]) {
    it(`Send now in the ${surface} sends once, to its own agent`, async () => {
      await open();
      await menu(surface).toggle();
      await menu(surface).press(SEND, 2);
      assert.deepEqual(app.sent, [{ agentId: COORDINATOR, text: formatAnnotations(annotations.slice(0, 2)) }]);
      assert.deepEqual([status("a1"), status("a2"), status("b1")], ["sent", "sent", "pending"]);
      assert.deepEqual(["tab", "embed", "worker"].map((name) => menu(name).controls().length), [0, 0, 1]);
    });

    it(`Clear all in the ${surface} removes only its own agent's annotations`, async () => {
      await open();
      await menu(surface).toggle();
      await menu(surface).press(CLEAR);
      assert.deepEqual([...app.saved.keys()], ["b1"]);
      assert.deepEqual(app.sent, []);
    });
  }

  it("shows and sends another agent's annotations in that agent's chat", async () => {
    await open();
    await menu("worker").toggle();
    assert.ok(menu("worker").has("Annotation 1: Comment b1"));
    await menu("worker").press(SEND);
    assert.deepEqual(app.sent, [{ agentId: WORKER, text: formatAnnotations(annotations.slice(2)) }]);
    assert.deepEqual([status("a1"), status("a2"), status("b1")], ["pending", "pending", "sent"]);
  });

  it("sends once when Send now is pressed in both of the agent's open panels", async () => {
    await open();
    await menu("tab").toggle();
    const [inTab] = document.querySelectorAll<HTMLElement>(`[data-popover] [aria-label="${SEND}"]`);
    await menu("embed").toggle();
    const [inEmbed] = menu("embed").section.querySelectorAll<HTMLElement>(`[aria-label="${SEND}"]`);
    inTab!.click();
    inEmbed!.click();
    await settled();
    assert.equal(app.sent.length, 1);
  });

  it("sends nothing to an agent archived a moment ago", async () => {
    await open();
    await menu("embed").toggle();
    await app.archive(COORDINATOR, { unheard: true });
    await menu("embed").press(SEND);
    assert.deepEqual(app.sent, []);
    assert.deepEqual([status("a1"), status("a2")], ["pending", "pending"]);
  });

  it("deletes one annotation and keeps the panel open for the rest", async () => {
    await open();
    await menu("embed").toggle();
    await menu("embed").press("Delete annotation 1");
    assert.deepEqual([...app.saved.keys()], ["a2", "b1"]);
    assert.deepEqual(menu("tab").controls(), ["1 annotation"]);
    assert.equal(menu("embed").expanded(), "true");
  });

  for (const surface of ["tab", "embed"]) {
    it(`opens an annotation in the ${surface} it was pressed in`, async () => {
      await open();
      const scrolled: (string | undefined)[] = [];
      const original = Element.prototype.scrollIntoView;
      Element.prototype.scrollIntoView = function scrollIntoView(this: Element) {
        scrolled.push(this.closest<HTMLElement>("[data-surface]")?.dataset.surface);
      };
      try {
        await menu(surface).toggle();
        await menu(surface).press("Annotation 2: Comment a2");
      } finally {
        Element.prototype.scrollIntoView = original;
      }
      assert.deepEqual(scrolled, [surface]);
      assert.equal(menu(surface).has(SEND), surface === "embed", "a popover gives way to the card, an inline panel stays");
    });
  }
});

describe("Send now while the agent works, with Queue as the default send", () => {
  const annotations = [note("a1", COORDINATOR), note("a2", COORDINATOR)];

  async function open(): Promise<void> {
    const { Tab, Embed, show, host } = await start(annotations);
    localStorage.setItem("@paseo:app-settings", JSON.stringify({ sendBehavior: "queue" }));
    host.status = "running";
    await show([
      <Tab key="1" agentId={COORDINATOR} surface="tab" />,
      <Embed key="2" agentId={COORDINATOR} surface="embed" />,
    ]);
    await menu("embed").toggle();
  }

  afterEach(() => localStorage.clear());

  it("puts the message in Paseo's queue, and marks the annotations sent once that has it", async () => {
    await open();
    let accept = () => {};
    app.host.accepting = new Promise((resolve) => (accept = resolve));
    await menu("embed").press(SEND);
    assert.deepEqual([app.sent.length, status("a1"), status("a2")], [0, "pending", "pending"]);
    assert.deepEqual(menu("tab").controls(), ["2 annotations"]);
    accept();
    await settled();
    assert.deepEqual(app.sent, [{ agentId: COORDINATOR, text: formatAnnotations(annotations) }]);
    assert.deepEqual(app.host.behaviors, ["queue"]);
    assert.deepEqual([status("a1"), status("a2")], ["sent", "sent"]);
    const [first, second] = ["a1", "a2"].map((id) => app.saved.get(id)?.queuedAs);
    assert.ok(first && first === second, "the daemon is told which message to follow");
  });

  it("delivers them once when only the host's answer got lost, even if the turn ended since", async () => {
    await open();
    app.host.losesAnswers = true;
    await menu("embed").press(SEND);
    assert.deepEqual([app.sent.length, status("a1"), status("a2")], [1, "pending", "pending"]);
    assert.match(toasts.join(), /Timeout/);
    app.host.losesAnswers = false;
    app.host.status = "idle";
    await menu("embed").press(SEND);
    assert.deepEqual([app.sent.length, status("a1"), status("a2")], [1, "sent", "sent"]);
    assert.equal(toasts.length, 1);
  });

  it("can send them again after the daemon put them back because the agent was archived", async () => {
    await open();
    await menu("embed").press(SEND);
    await app.archive(COORDINATOR);
    for (const id of ["a1", "a2"]) app.saved.set(id, note(id, COORDINATOR));
    await app.unarchive(COORDINATOR);
    assert.deepEqual(menu("embed").controls(), ["2 annotations"]);
    await menu("embed").toggle();
    await menu("embed").press(SEND);
    assert.equal(app.sent.length, 2);
    assert.deepEqual([status("a1"), status("a2")], ["sent", "sent"]);
  });

  it("keeps the annotations when the host refuses the message, and can send them again", async () => {
    await open();
    app.host.refuses = true;
    await menu("embed").press(SEND);
    assert.deepEqual([status("a1"), status("a2")], ["pending", "pending"]);
    assert.deepEqual(toasts, ["The host refused the message."]);
    app.host.refuses = false;
    await menu("embed").press(SEND);
    assert.equal(app.sent.length, 1);
    assert.deepEqual([status("a1"), status("a2")], ["sent", "sent"]);
  });

  it("does not send them again when the host has the message but marking them sent fails", async () => {
    await open();
    app.host.cannotSave = true;
    await menu("embed").press(SEND);
    assert.deepEqual([app.sent.length, status("a1"), status("a2")], [1, "pending", "pending"]);
    assert.match(toasts.join(), /were sent, but/);
    app.host.cannotSave = false;
    // They left the menu and came back, which closed it.
    await menu("embed").toggle();
    await menu("embed").press(SEND);
    assert.equal(app.sent.length, 1);
    // Pressing again says why nothing happens.
    assert.equal(toasts.length, 2);
    assert.equal(toasts[1], toasts[0]);
  });

  it("does not send them again when another agent comes back from the archive meanwhile", async () => {
    await open();
    await app.archive(WORKER);
    let answer = () => {};
    app.host.listing = new Promise((resolve) => (answer = resolve));
    await app.unarchive(WORKER);
    await menu("embed").press(SEND);
    assert.deepEqual([status("a1"), status("a2")], ["sent", "sent"]);
    // The daemon's list from before the send arrives only now.
    answer();
    await settled();
    assert.deepEqual([...menu("tab").controls(), ...menu("embed").controls()], []);
    assert.equal(app.sent.length, 1);
  });

  it("queues nothing for an archived agent", async () => {
    await open();
    await app.archive(COORDINATOR, { unheard: true });
    await menu("embed").press(SEND);
    assert.deepEqual(app.sent, []);
    assert.deepEqual([status("a1"), status("a2")], ["pending", "pending"]);
    assert.match(toasts.join(), /archived/);
  });

  it("starts a turn right away when the agent is idle", async () => {
    await open();
    app.host.status = "idle";
    await menu("embed").press(SEND);
    assert.deepEqual(app.host.behaviors, ["interrupt"]);
    assert.equal(app.saved.get("a1")?.queuedAs, undefined);
  });
});

describe("the panel's layout", () => {
  const styleOf = (element: Element) => JSON.parse(element.getAttribute("data-style") ?? "{}") as Record<string, number>;

  for (const surface of ["tab", "embed"]) {
    it(`stays inside its surface and keeps the footer whole (${surface})`, async () => {
      const long = "A long comment. ".repeat(60).trim();
      const { Tab, Embed, show } = await start([note("a1", COORDINATOR, long), note("a2", COORDINATOR, "")]);
      const Chat = surface === "tab" ? Tab : Embed;
      await show(<Chat agentId={COORDINATOR} surface={surface} />);
      await menu(surface).toggle();
      const list = menu(surface).panel().querySelector("[data-scroll]")!;
      const panel = list.parentElement!;
      const footer = panel.lastElementChild!;

      for (const element of [panel, ...panel.querySelectorAll("[data-style]")]) {
        for (const [name, value] of Object.entries(styleOf(element))) {
          if (name.startsWith("margin")) assert.ok(value >= 0, `${name}: ${value}`);
        }
      }
      assert.equal(styleOf(panel).flexShrink, 1);
      assert.equal(styleOf(list).flexShrink, 1);
      assert.equal(styleOf(footer).flexShrink, 0);
      assert.ok(styleOf(footer).padding! >= 8);
      assert.ok(styleOf(list.firstElementChild!).padding! >= 8);
      assert.deepEqual([...footer.querySelectorAll("button")].map((button) => button.textContent), ["Clear all", "Send now"]);
      assert.equal(list.getAttribute("data-nested-scroll"), "true", "Android scrolls the conversation around it otherwise");
      // A popover bounds its content; the inline panel has to bound its own list.
      assert.equal(styleOf(list).maxHeight !== undefined, surface === "embed");

      // Comment first and in full text color, the quote below it and muted; without a comment, only the quote.
      const [first, second] = [...list.querySelectorAll('[aria-label^="Annotation "]')].map((row) =>
        [...row.querySelectorAll("[data-lines]")].map((text) => [text.textContent, (styleOf(text) as Record<string, unknown>).color]),
      );
      assert.deepEqual(first, [[long, "foreground"], ["the marked passage", "foregroundMuted"]]);
      assert.deepEqual(second, [["the marked passage", "foregroundMuted"]]);
      assert.equal(panel.querySelectorAll("button button").length, 0);
    });
  }
});

describe("telling chats apart", () => {
  it("picks the candidate that shares the deepest ancestor", () => {
    const tree = document.createElement("div");
    tree.innerHTML = "<p><b><i></i></b><u></u></p><p><s></s></p>";
    const [from, near, far] = ["i", "u", "s"].map((name) => tree.querySelector(name)!);
    assert.equal(nearest(from, [far, near]), near);
    assert.equal(nearest(from, [far]), far);
    assert.equal(nearest(from, []), null);
    assert.equal(nearest(from, [document.createElement("a")]), null);
    assert.equal(nearest(undefined, [near]), null);
  });

  it("pairs hidden pills with hidden footers only, and again when that changes", async () => {
    // As on a phone, where hidden tabs are not frozen.
    const placement = createPlacement();
    const screen = document.body.appendChild(document.createElement("div"));
    screen.innerHTML = "<p><i></i></p><p><s></s></p>";
    const tab = screen.querySelector("p")!;
    const [pill, embedded] = [screen.querySelector("i"), screen.querySelector("s")];
    placement.addPill(COORDINATOR, pill);
    placement.addFooter(COORDINATOR, embedded);
    await settled();
    assert.equal(placement.needsControl(embedded), false);
    tab.style.display = "none";
    placement.changed();
    await settled();
    assert.equal(placement.needsControl(embedded), true);
    const own = tab.appendChild(document.createElement("u"));
    placement.addFooter(COORDINATOR, own);
    tab.style.display = "";
    placement.changed();
    await settled();
    assert.deepEqual([placement.needsControl(own), placement.needsControl(embedded)], [false, true]);
    placement.dispose();
    screen.remove();
  });

  it("without a DOM, shows the footer control only while the agent has no pill", async () => {
    const placement = createPlacement();
    const [pill, footer, other] = [{}, {}, {}];
    placement.addFooter(COORDINATOR, footer);
    placement.addFooter(WORKER, other);
    assert.equal(placement.needsControl(footer), false, "undecided until the page has settled");
    const removePill = placement.addPill(COORDINATOR, pill);
    await settled();
    assert.deepEqual([placement.needsControl(footer), placement.needsControl(other)], [false, true]);
    removePill();
    await settled();
    assert.equal(placement.needsControl(footer), true);
    placement.dispose();
  });
});
