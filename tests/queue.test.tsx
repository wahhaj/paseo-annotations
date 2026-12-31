/*
 * The daemon side, against a stand-in for Paseo's queue. It copies what
 * Paseo 0.23.2 does (packages/server/src/server): archiving an agent saves that
 * first and then empties its queue, and an archived agent's queue can't be read.
 */

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, it } from "node:test";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { Annotation } from "../shared/annotations";

const home = mkdtempSync(join(tmpdir(), "annotations-test-"));
let contribute: typeof import("../index.server").default;
before(async () => {
  // Read when the store's module loads, so the plugin is imported after this.
  process.env.PASEO_HOME = home;
  contribute = (await import("../index.server")).default;
});
after(() => rmSync(home, { recursive: true, force: true }));

const AGENT = "agent-worker";
const file = join(home, "plugin-data", "annotations", "annotations.json");
const settled = () => new Promise<void>((resolve) => setTimeout(resolve, 40));

const note = (id: string, queuedAs?: string): Annotation => ({
  id,
  agentId: AGENT,
  quote: "the marked passage",
  code: null,
  anchorText: "the marked passage",
  anchor: null,
  comment: `Comment ${id}`,
  status: queuedAs ? "sent" : "pending",
  queuedAs,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
});

/** Outlives the plugin, like the host. */
let queue: string[];
let archived: boolean;
const listeners = new Set<() => void>();
let handlers: Map<string, (input: unknown) => Promise<unknown>>;
let stop: () => void;

const paseo = {
  agents: {
    ref: () => ({
      queue: {
        async list() {
          if (archived) throw new Error("Agent is archived");
          return { held: false, items: queue.map((id) => ({ id })) };
        },
        subscribe(listener: () => void) {
          listeners.add(listener);
          listener();
          return () => listeners.delete(listener);
        },
      },
      refresh: async () => ({ agent: { archivedAt: archived ? "2026-01-01T00:00:00.000Z" : null } }),
    }),
  },
};

function startPlugin(): void {
  handlers = new Map();
  const handle = ({ name }: { name: string }, handler: (input: unknown) => Promise<unknown>) =>
    void handlers.set(name, handler);
  stop = contribute({ paseo, handle } as unknown as PluginServerContext) as () => void;
}

const save = (...annotations: Annotation[]) => handlers.get("annotations.save")!({ annotations });
const setQueue = async (...ids: string[]) => {
  queue = ids;
  for (const listener of [...listeners]) listener();
  await settled();
};
/** Each annotation's status, and the queued message it is still tied to. */
const state = () =>
  Object.fromEntries(
    (JSON.parse(readFileSync(file, "utf8")) as { annotations: Annotation[] }).annotations.map(
      ({ id, status, queuedAs }) => [id, queuedAs ? `${status} in ${queuedAs}` : status],
    ),
  );

beforeEach(async () => {
  rmSync(file, { force: true });
  queue = [];
  archived = false;
  startPlugin();
  // Its first look finds nothing; what a test saves has to be noticed by itself.
  await settled();
});
afterEach(() => {
  stop();
  assert.equal(listeners.size, 0);
});

it("follows a queued message until it is delivered, and leaves its annotations sent", async () => {
  queue = ["m1", "m2"];
  await save(note("a1", "m1"), note("a2", "m2"), note("a3"));
  await settled();
  assert.deepEqual(state(), { a1: "sent in m1", a2: "sent in m2", a3: "pending" });
  await setQueue("m2");
  assert.deepEqual(state(), { a1: "sent", a2: "sent in m2", a3: "pending" });
  await setQueue();
  assert.deepEqual(state(), { a1: "sent", a2: "sent", a3: "pending" });
  assert.equal(listeners.size, 0);
  // Archiving it later brings nothing back.
  archived = true;
  await setQueue();
  assert.deepEqual(state(), { a1: "sent", a2: "sent", a3: "pending" });
});

it("puts back only what an archived agent's queue still held", async () => {
  queue = ["m1", "m2"];
  await save(note("a1", "m1"), note("a2", "m2"));
  await setQueue("m2");
  archived = true;
  await setQueue();
  assert.deepEqual(state(), { a1: "sent", a2: "pending" });
});

it("notices a message that was delivered before its annotations were saved", async () => {
  await save(note("a1", "m1"));
  await settled();
  assert.deepEqual(state(), { a1: "sent" });
});

it("follows a second message queued while it follows the first", async () => {
  queue = ["m1"];
  await save(note("a1", "m1"));
  await settled();
  queue = ["m1", "m2"];
  await save(note("a2", "m2"));
  await settled();
  assert.deepEqual(state(), { a1: "sent in m1", a2: "sent in m2" });
  archived = true;
  await setQueue();
  assert.deepEqual(state(), { a1: "pending", a2: "pending" });
});

it("finds out after a restart that the agent was archived meanwhile", async () => {
  queue = ["m1"];
  await save(note("a1", "m1"));
  await settled();
  stop();
  archived = true;
  queue = [];
  startPlugin();
  await settled();
  assert.deepEqual(state(), { a1: "pending" });
});
