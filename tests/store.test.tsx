/*
 * The app's copy of the annotations while the daemon's answers are slow. The
 * daemon here reads or writes when a request reaches it, but each answer waits
 * until the test lets it through.
 */

import assert from "node:assert/strict";
import { beforeEach, it, mock } from "node:test";
import { AnnotationStore } from "../client/store";
import type { Annotation } from "../shared/annotations";

const AGENT = "agent-coordinator";
const OTHER = "agent-worker";

const note = (id: string, agentId = AGENT): Annotation => ({
  id,
  agentId,
  quote: "the marked passage",
  code: null,
  anchorText: "the marked passage",
  anchor: null,
  comment: `Comment ${id}`,
  status: "pending",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
});

interface Request {
  name: string;
  /** Lets the answer through. */
  answer(): Promise<void>;
  /** The daemon never got it. */
  fail(): Promise<void>;
}

let saved: Map<string, Annotation>;
let requests: Request[];
let store: AnnotationStore;

const settled = () => new Promise<void>((resolve) => setTimeout(resolve, 5));

function rpc({ name }: { name: string }, input: { annotations?: Annotation[]; ids?: string[] }) {
  const before = new Map(saved);
  for (const annotation of input.annotations ?? []) saved.set(annotation.id, annotation);
  for (const id of input.ids ?? []) saved.delete(id);
  const result = name === "annotations.list" ? { annotations: [...saved.values()] } : {};
  return new Promise((resolve, reject) => {
    requests.push({
      name: name.replace("annotations.", ""),
      answer: () => (resolve(result), settled()),
      fail() {
        saved = before;
        reject(new Error("Disconnected"));
        return settled();
      },
    });
  });
}

const names = () => requests.map((request) => request.name);
const show = (agentId = AGENT) => store.get(agentId).map(({ id, status }) => `${id} ${status}`);

beforeEach(async () => {
  mock.method(console, "error", () => {});
  saved = new Map(["a1", "a2"].map((id) => [id, note(id)]));
  saved.set("b1", note("b1", OTHER));
  requests = [];
  store = new AnnotationStore(rpc as unknown as ConstructorParameters<typeof AnnotationStore>[0]);
  const loaded = store.load();
  await requests.shift()!.answer();
  await loaded;
});

it("asks again when annotations were sent, added and removed before the answer came", async () => {
  const loaded = store.load();
  const changes = [
    store.markSent(AGENT, ["a1"]),
    store.add({ ...note("new"), agentId: AGENT }),
    store.remove(OTHER, ["b1"]),
  ];
  assert.deepEqual(names(), ["list", "save", "save", "remove"]);
  const [list, ...writes] = requests.splice(0);
  for (const write of writes) await write.answer();
  await Promise.all(changes);
  // Read by the daemon before any of that.
  await list!.answer();
  const added = store.get(AGENT)[2]!.id;
  const expected = ["a1 sent", "a2 pending", `${added} pending`];
  assert.deepEqual([show(), show(OTHER)], [expected, []]);
  assert.deepEqual(store.sendable(AGENT).map(({ id }) => id), ["a2", added]);

  assert.deepEqual(names(), ["list"]);
  await requests.shift()!.answer();
  await loaded;
  assert.deepEqual([show(), show(OTHER)], [expected, []]);
  assert.deepEqual(names(), []);
});

it("waits for every save under way before it asks", async () => {
  const first = store.markSent(AGENT, ["a1"]);
  const second = store.markSent(AGENT, ["a2"]);
  const loaded = store.load();
  assert.deepEqual(names(), ["save", "save"]);
  const [one, two] = requests.splice(0);
  await two!.answer();
  assert.deepEqual(names(), []);
  await one!.answer();
  await Promise.all([first, second]);
  assert.deepEqual(names(), ["list"]);
  await requests.shift()!.answer();
  await loaded;
  assert.deepEqual(show(), ["a1 sent", "a2 sent"]);
});

it("keeps one save's change when another one fails and reloads", async () => {
  const good = store.markSent(AGENT, ["a2"]);
  const bad = assert.rejects(store.setComment(store.get(OTHER)[0]!, "Edited"), /Disconnected/);
  const [first, second] = requests.splice(0);
  await second!.fail();
  await bad;
  assert.deepEqual(names(), []);
  await first!.answer();
  await good;
  await requests.shift()!.answer();
  assert.deepEqual(show(), ["a1 pending", "a2 sent"]);
  assert.equal(store.get(OTHER)[0]?.comment, "Comment b1");
});

it("starts a new load for a listener that asks for one", async () => {
  const loaded = store.load();
  let again: Promise<void> | null = null;
  store.subscribe(() => void (again ??= store.load()));
  await requests.shift()!.answer();
  await loaded;
  saved.set("a3", note("a3"));
  assert.deepEqual(names(), ["list"]);
  await requests.shift()!.answer();
  await again;
  // And one that failed does not block the next.
  const failing = store.load();
  await requests.shift()!.fail();
  await failing;
  const last = store.load();
  await requests.shift()!.answer();
  await last;
  assert.deepEqual(show(), ["a1 pending", "a2 pending", "a3 pending"]);
});

it("asks again when a second load is called for before the first answer", async () => {
  const first = store.load();
  // The daemon puts something back after it has read the list for the first load.
  saved.set("a3", note("a3"));
  const second = store.load();
  await requests.shift()!.answer();
  assert.deepEqual(names(), ["list"]);
  await requests.shift()!.answer();
  await Promise.all([first, second]);
  assert.deepEqual(show(), ["a1 pending", "a2 pending", "a3 pending"]);
  assert.deepEqual(names(), []);
});
