// The optree as the optree pane shows it (optree-panel.ts): a row per node with its state, the rollback bar a row
// among them, and the edits its actions make (kerne-session's TreeEdit). No DOM here.

import type { Outcome } from '@ncotb/kerne-optree';
import { move, printOptree, printStatement, type Node, type Operation, type Optree, type Problem }
  from '@ncotb/kerne-optree/text';
import type { TreeEdit, TreePlace } from '@ncotb/kerne-session';

/**
 * What became of a node: it ran, failed, is suppressed (itself or a group above it), is below the rollback bar, or
 * no run has said (`unrun`: the tree changed and its run hasn't ended).
 */
export type RowState = 'ran' | 'failed' | 'suppressed' | 'rolledBack' | 'unrun';

/** A row of the pane. */
export interface OptreeRow {
  /** What it is. */
  kind: 'operation' | 'group' | 'bar';
  /** The node's id; the bar's is empty. */
  id: string;
  /** How deep it is nested: 0 at the top level. */
  depth: number;
  /** The group it is in; none at the top level. */
  parent?: string;
  /** Its index among that group's (or the top level's) nodes. */
  index: number;
  /** An operation's type, `group` or `bar`. */
  type: string;
  /** What it says of itself: an import's source, a group's name, else an operation's values as its line has them. */
  text: string;
  /** What became of it; a group's from what it holds (failed where any of it did). */
  state: RowState;
  /** Why it failed. */
  problem?: Problem;
  /** A group's: how many nodes it holds, and whether its rows are folded away. */
  children?: number;
  folded?: boolean;
  /** The bar's, where the tree has none: shown at the end, where it runs everything. */
  implied?: boolean;
}

/** An operation's text in its row: an import's source's name, else its values as its line writes them. */
export function operationText(op: Operation): string {
  const first = op.args[0];
  if (op.type === 'import' && first?.kind === 'string') return first.text;
  return printStatement({ suppressed: false, type: '', args: op.args, named: op.named }).trim();
}

/**
 * The pane's rows for a tree, in its order: groups in `folded` without what they hold; each operation's state from
 * the tree (suppressed, below the bar) and, where it runs, from the last run's outcomes (none for it: `unrun`).
 * The bar is a row where it stands, or the last where the tree has none.
 */
export function optreeRows(tree: Optree, outcomes: readonly Outcome[] | undefined,
  folded: ReadonlySet<string> = new Set()): OptreeRow[] {
  const said = new Map<string, Outcome>();
  for (const o of outcomes ?? []) said.set(o.operation, o);
  const rows: OptreeRow[] = [];
  let below = false, barred = false;
  /** The rows of some nodes, where shown; returns the states of the operations among and beneath them. */
  const walk = (nodes: Node[], depth: number, parent: string | undefined, suppressed: boolean, shown: boolean):
    RowState[] => {
    const states: RowState[] = [];
    for (let index = 0; index < nodes.length; index++) {
      const n = nodes[index]!, at = { depth, index, ...(parent !== undefined ? { parent } : {}) };
      if (n.kind === 'bar') {
        below = barred = true;
        if (shown) rows.push({ kind: 'bar', id: '', type: 'bar', text: '', state: 'ran', ...at });
      } else if (n.kind === 'operation') {
        const o = said.get(n.id);
        const state: RowState = below ? 'rolledBack' : suppressed || n.suppressed ? 'suppressed'
          : o?.status === 'ran' || o?.status === 'failed' ? o.status : 'unrun';
        states.push(state);
        if (shown) {
          rows.push({ kind: 'operation', id: n.id, type: n.type, text: operationText(n), state, ...at,
            ...(state === 'failed' && o?.problem ? { problem: o.problem } : {}) });
        }
      } else {
        const row: OptreeRow = { kind: 'group', id: n.id, type: 'group', text: n.name, state: 'unrun', ...at,
          children: n.children.length, folded: folded.has(n.id) };
        const wasBelow = below;
        if (shown) rows.push(row);
        const inside = walk(n.children, depth + 1, n.id, suppressed || n.suppressed, shown && !row.folded);
        // (Below the bar where it is suppressed too, as a run's outcomes have it.)
        row.state = wasBelow ? 'rolledBack' : suppressed || n.suppressed ? 'suppressed'
          : inside.includes('failed') ? 'failed'
            : inside.length > 0 && inside.every((s) => s === 'rolledBack') ? 'rolledBack'
              : inside.includes('unrun') ? 'unrun' : 'ran';
        for (const s of inside) states.push(s);
      }
    }
    return states;
  };
  walk(tree.nodes, 0, undefined, false, true);
  if (!barred) {
    rows.push({ kind: 'bar', id: '', type: 'bar', text: '', state: 'ran', depth: 0, index: tree.nodes.length,
      implied: true });
  }
  return rows;
}

/**
 * The place a drop in the gap above row `gap` names: that row's, among its group's nodes; past the last row, the
 * top level's end.
 */
export function gapPlace(tree: Optree, rows: readonly OptreeRow[], gap: number): TreePlace {
  const r = rows[gap];
  if (!r) return { index: tree.nodes.length };
  return { index: r.index, ...(r.parent !== undefined ? { parent: r.parent } : {}) };
}

/** The place at the end of a group (a drop on its row). */
export function intoPlace(group: OptreeRow): TreePlace {
  return { parent: group.id, index: group.children ?? 0 };
}

/** The nodes of a tree by id, each with the group it is in and its index there. */
function placed(tree: Optree): Map<string, { node: Node; parent?: string; index: number }> {
  const out = new Map<string, { node: Node; parent?: string; index: number }>();
  const walk = (nodes: Node[], parent?: string) => {
    for (let index = 0; index < nodes.length; index++) {
      const node = nodes[index]!;
      if (node.kind === 'bar') continue;
      out.set(node.id, { node, index, ...(parent !== undefined ? { parent } : {}) });
      if (node.kind === 'group') walk(node.children, node.id);
    }
  };
  walk(tree.nodes);
  return out;
}

/** A place with a node of the same group, standing before it, taken out (as a move's and the bar's are counted). */
const without = (to: TreePlace, parent: string | undefined, index: number): TreePlace =>
  (to.parent === parent && index < to.index ? { ...to, index: to.index - 1 } : to);

/**
 * The edit that moves a node to a place (a place as the tree stands, the node still in it); undefined where that is
 * no move: the node unknown, the place where it stands already, or within the node itself (a group into itself).
 */
export function moveEdit(tree: Optree, id: string, to: TreePlace): TreeEdit | undefined {
  const all = placed(tree), from = all.get(id);
  if (!from) return undefined;
  for (let p = to.parent; p !== undefined; p = all.get(p)?.parent) if (p === id) return undefined;
  const at = without(to, from.parent, from.index);
  if (at.parent === from.parent && at.index === from.index) return undefined;
  return { op: 'move', id, at };
}

/**
 * The edits that move several nodes to a place (as the tree stands, the nodes still in it), together there in the
 * tree's order: those of `ids` not within another of them, the first to the place, each other after the one before
 * it. None where the place is within one of them, or all stand there already. Where the tree refuses one (an
 * operation would pass one it needs), the edits end with that one, for the session to refuse with its reason.
 */
export function movesEdit(tree: Optree, ids: readonly string[], to: TreePlace): TreeEdit[] {
  const moved = topmost(tree, ids), chosen = new Set(moved), all = placed(tree), out: TreeEdit[] = [];
  for (let p = to.parent; p !== undefined; p = all.get(p)?.parent) if (chosen.has(p)) return [];
  // (All together already, the place among or beside them: no move, where one by one they'd swap and swap back.)
  const first = moved.length ? all.get(moved[0]!)! : undefined;
  if (first && first.parent === to.parent && to.index >= first.index && to.index <= first.index + moved.length &&
    moved.every((id, k) => all.get(id)!.parent === first.parent && all.get(id)!.index === first.index + k)) return [];
  let now = tree, at = to;
  for (const id of moved) {
    const edit = moveEdit(now, id, at);
    if (edit?.op === 'move') {
      out.push(edit);
      const next = move(now, id, edit.at);
      if ('code' in next) return out;
      now = next;
    }
    const stands = placed(now).get(id)!;
    at = { index: stands.index + 1, ...(stands.parent !== undefined ? { parent: stands.parent } : {}) };
  }
  return out;
}

/**
 * The edit that moves the rollback bar to a place (as the tree stands, the bar still in it); at the top level's end
 * the bar is taken away (everything runs). Undefined where that is no move.
 */
export function barEdit(tree: Optree, to: TreePlace): TreeEdit | undefined {
  let from: TreePlace | undefined;
  const find = (nodes: Node[], parent?: string) => {
    for (let index = 0; index < nodes.length; index++) {
      const n = nodes[index]!;
      if (n.kind === 'bar') from = { index, ...(parent !== undefined ? { parent } : {}) };
      else if (n.kind === 'group') find(n.children, n.id);
    }
  };
  find(tree.nodes);
  const at = from ? without(to, from.parent, from.index) : to;
  const end = at.parent === undefined && at.index >= tree.nodes.length - (from && from.parent === undefined ? 1 : 0);
  if (end) return from ? { op: 'bar' } : undefined;
  if (from && at.parent === from.parent && at.index === from.index) return undefined;
  return { op: 'bar', at };
}

/** Of some nodes' ids, those not within another of them, in the tree's order (unknown ids left out). */
export function topmost(tree: Optree, ids: readonly string[]): string[] {
  const want = new Set(ids), out: string[] = [];
  const walk = (nodes: Node[]) => {
    for (const n of nodes) {
      if (n.kind === 'bar') continue;
      if (want.has(n.id)) out.push(n.id);
      else if (n.kind === 'group') walk(n.children);
    }
  };
  walk(tree.nodes);
  return out;
}

/**
 * Some nodes as the text language's lines, with no header line (what a copy holds and an insert takes): those of
 * `ids` not within another of them, in the tree's order, groups with everything in them.
 */
export function linesOf(tree: Optree, ids: readonly string[]): string {
  const all = placed(tree);
  const nodes = topmost(tree, ids).map((id) => all.get(id)!.node);
  const text = printOptree({ version: tree.version, nextId: tree.nextId, nodes, records: [] });
  return text.slice(text.indexOf('\n') + 1);
}

/** Whether every one of some nodes is suppressed itself (what Suppress then undoes); false for none. */
export function allSuppressed(tree: Optree, ids: readonly string[]): boolean {
  const all = placed(tree);
  const known = ids.map((id) => all.get(id)?.node).filter((n) => n !== undefined);
  return known.length > 0 && known.every((n) => n.kind !== 'bar' && n.suppressed);
}
