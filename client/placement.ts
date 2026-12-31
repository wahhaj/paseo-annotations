/*
 * Which chats already show the annotations pill.
 *
 * Paseo puts composer pills above the message box of a workspace tab, but not
 * in a chat another plugin embeds. Chat footer items appear in both, and
 * nothing in their props says which one they are in. The plugin's own elements
 * do: a tab's footer and its pill sit close together, in the same chat. So each
 * pill claims the nearest footer of its agent, and a footer that no pill
 * claimed belongs to a chat without a pill.
 *
 * Paseo keeps hidden tabs mounted, and a tab hidden before its history arrived
 * has a pill but no footer. So a pill on screen claims only footers on screen,
 * and a hidden one only hidden footers.
 *
 * Only elements this plugin rendered are compared; no host markup is read.
 */

/** The part of a DOM element used here. Views in older mobile apps have none of it. */
interface TreeNode {
  readonly parentElement: TreeNode | null;
  getBoundingClientRect?(): { readonly width: number; readonly height: number };
}

export interface Placement {
  /** A pill is on screen for the agent; returns its removal. */
  addPill(agentId: string, node: unknown): () => void;
  /** A footer is mounted in one of the agent's chats; returns its removal. */
  addFooter(agentId: string, node: unknown): () => void;
  /** Whether the footer's chat has no pill. False until the page has settled. */
  needsControl(node: unknown): boolean;
  /** An element of the plugin was shown or hidden. */
  changed(): void;
  /** The agent's pills, in the order they appeared. */
  pills(agentId: string): readonly unknown[];
  subscribe(listener: () => void): () => void;
  dispose(): void;
}

export function createPlacement(): Placement {
  const pills = new Map<unknown, string>();
  const footers = new Map<unknown, string>();
  const listeners = new Set<() => void>();
  let unclaimed: ReadonlySet<unknown> = new Set();
  let timer: ReturnType<typeof setTimeout> | null = null;

  const of = (nodes: ReadonlyMap<unknown, string>, agentId: string) =>
    [...nodes].filter(([, owner]) => owner === agentId).map(([node]) => node);

  const settle = () => {
    timer = null;
    const next = new Set(footers.keys());
    for (const [pill, agentId] of pills) {
      const candidates = of(footers, agentId).filter((footer) => canShareChat(pill, footer));
      if (hasParents(pill)) next.delete(nearest(pill, candidates));
      // Without a tree to compare, a phone shows one chat at a time and the pill is enough.
      else for (const footer of candidates) next.delete(footer);
    }
    unclaimed = next;
    for (const listener of [...listeners]) listener();
  };

  // Pill and footer mount separately, so a footer waits a turn before it shows anything.
  const changed = () => {
    timer ??= setTimeout(settle, 0);
  };

  const add = (nodes: Map<unknown, string>, agentId: string, node: unknown) => {
    nodes.set(node, agentId);
    changed();
    return () => {
      nodes.delete(node);
      changed();
    };
  };

  return {
    addPill: (agentId, node) => add(pills, agentId, node),
    addFooter: (agentId, node) => add(footers, agentId, node),
    needsControl: (node) => unclaimed.has(node),
    changed,
    pills: (agentId) => of(pills, agentId),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    dispose() {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      listeners.clear();
    },
  };
}

function hasParents(node: unknown): node is TreeNode {
  return typeof node === "object" && node !== null && "parentElement" in node;
}

/** One chat's elements are shown and hidden together. Where that cannot be measured, any two may share one. */
function canShareChat(one: unknown, other: unknown): boolean {
  const [first, second] = [isShown(one), isShown(other)];
  return first === null || second === null || first === second;
}

/** Hidden elements measure nothing at all; an empty one that is shown still has its width. */
function isShown(node: unknown): boolean | null {
  if (!hasParents(node) || !node.getBoundingClientRect) return null;
  const { width, height } = node.getBoundingClientRect();
  return width > 0 || height > 0;
}

/** The candidate that shares the deepest ancestor with `from`; null when none shares any. */
export function nearest<Candidate>(from: unknown, candidates: readonly Candidate[]): Candidate | null {
  const depths = new Map<TreeNode, number>();
  const path = ancestry(from);
  path.forEach((node, index) => depths.set(node, path.length - index));
  let best: Candidate | null = null;
  let bestDepth = 0;
  for (const candidate of candidates) {
    const shared = ancestry(candidate).find((node) => depths.has(node));
    const depth = shared ? depths.get(shared)! : 0;
    if (depth > bestDepth) {
      best = candidate;
      bestDepth = depth;
    }
  }
  return best;
}

function ancestry(node: unknown): TreeNode[] {
  const path: TreeNode[] = [];
  for (let at = hasParents(node) ? node : null; at; at = at.parentElement) path.push(at);
  return path;
}
