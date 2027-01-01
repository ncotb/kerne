// The optree's edits as a session's commands and events carry them, applied: one function for the session and for
// every client, so the same edits on the same tree give the same tree (the ids made included) on each.

import { change, copies, group, insert, leaves, move, moveBar, OPTREE_VERSION, parseOptree, printStatement, refOf,
  remove, renameGroup, suppress, ungroup, type Node, type Optree, type Place, type Problem }
  from '@ncotb/kerne-optree/text';
import type { Json, TreeEdit, TreePlace } from './types.ts';

/** Why an edit can't be made (the refusal `session.edit`'s data). */
export interface EditFault {
  /** Which of the edits. */
  index: number;
  /** What kind of reason. */
  why: 'optree' | 'notNodes' | 'empty' | 'notOperation';
  /** The optree's own problem, where that is the reason. */
  problem?: Json;
}

/** Whether a result of applyEdits is a fault, not a tree. */
export const isEditFault = (r: Optree | EditFault): r is EditFault => 'why' in r;

const placeOf = (at: TreePlace): Place => (at.parent === undefined ? { index: at.index }
  : { parent: at.parent, index: at.index });

/** Where the bar stands; undefined where the tree has none. */
function barPlace(nodes: Node[], parent?: string): Place | undefined {
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i]!;
    if (n.kind === 'bar') return parent === undefined ? { index: i } : { parent, index: i };
    if (n.kind === 'group') {
      const p = barPlace(n.children, n.id);
      if (p) return p;
    }
  }
  return undefined;
}

function holdsBar(nodes: Node[]): boolean {
  for (const n of nodes) if (n.kind === 'bar' || (n.kind === 'group' && holdsBar(n.children))) return true;
  return false;
}

/** The nodes some lines write, or why they can't be taken. */
function nodesOf(text: string): Node[] | Omit<EditFault, 'index'> {
  const parsed = parseOptree(`kerne ${OPTREE_VERSION}\n${text}`);
  if (parsed.problems.length) return { why: 'optree', problem: parsed.problems[0] as unknown as Json };
  if (parsed.optree.records.length || holdsBar(parsed.optree.nodes)) return { why: 'notNodes' };
  return parsed.optree.nodes.length ? parsed.optree.nodes : { why: 'empty' };
}

function one(tree: Optree, edit: TreeEdit): Optree | Problem | Omit<EditFault, 'index'> {
  switch (edit.op) {
    case 'insert': {
      const nodes = nodesOf(edit.text);
      if (!Array.isArray(nodes)) return nodes;
      const made = copies(tree, nodes);
      const at = edit.at ? placeOf(edit.at) : barPlace(tree.nodes) ?? { index: tree.nodes.length };
      return insert(made.optree, made.nodes, at);
    }
    case 'remove': {
      let out: Optree | Problem = tree;
      for (let i = 0; i < edit.ids.length && !('code' in out); i++) out = remove(out, edit.ids[i]!);
      return out;
    }
    case 'move':
      return move(tree, edit.id, placeOf(edit.at));
    case 'change': {
      const nodes = nodesOf(edit.text);
      if (!Array.isArray(nodes)) return nodes.why === 'empty' ? { why: 'notOperation' } : nodes;
      const node = nodes[0]!;
      return nodes.length === 1 && node.kind === 'operation' ? change(tree, node) : { why: 'notOperation' };
    }
    case 'suppress': {
      let out: Optree | Problem = tree;
      for (let i = 0; i < edit.ids.length && !('code' in out); i++) out = suppress(out, edit.ids[i]!, edit.suppressed);
      return out;
    }
    case 'group': {
      const made = group(tree, edit.ids, edit.name);
      return 'code' in made ? made : made.optree;
    }
    case 'ungroup':
      return ungroup(tree, edit.id);
    case 'rename':
      return renameGroup(tree, edit.id, edit.name);
    case 'bar':
      return moveBar(tree, edit.at ? placeOf(edit.at) : undefined);
  }
}

/** A tree with every edit made, in order; or the first that can't be, the tree then as it was. */
export function applyEdits(tree: Optree, edits: readonly TreeEdit[]): Optree | EditFault {
  let out = tree;
  for (let index = 0; index < edits.length; index++) {
    const r = one(out, edits[index]!);
    if ('why' in r) return { index, ...r };
    if ('code' in r) return { index, why: 'optree', problem: r as unknown as Json };
    out = r;
  }
  return out;
}

/**
 * What a run of a tree depends on: the operations that run, in order, each as its id and line. Two trees with the
 * same one run to the same scene (groups, their names, and what is suppressed or below the bar don't count).
 */
export function runLines(tree: Optree): string[] {
  const out: string[] = [];
  for (const leaf of leaves(tree.nodes)) {
    if (leaf.runs) out.push(`${leaf.operation.id} ${printStatement(leaf.operation)}`);
  }
  return out;
}

/** Whether two trees run to the same scene (runLines). */
export function sameRun(a: Optree, b: Optree): boolean {
  if (a === b) return true;
  const x = runLines(a), y = runLines(b);
  if (x.length !== y.length) return false;
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
  return true;
}

/** The ids of the operations a key names the making of: those of its leading stable names (`a1.3/a1.57/...`). */
export function operationsOf(key: string): string[] {
  const out: string[] = [];
  let from = 0;
  while (from <= key.length) {
    let to = key.indexOf('/', from);
    if (to < 0) to = key.length;
    const ref = refOf(key.slice(from, to));
    if (!ref) break;
    out.push(ref.operation);
    from = to + 1;
  }
  return out;
}

/**
 * The keys among some that name the making of an operation `before` has and `after` lacks: what goes with an
 * operation deleted.
 */
export function goneKeys(keys: Iterable<string>, before: Optree, after: Optree): string[] {
  if (before === after) return [];
  const still = new Set<string>(), gone = new Set<string>();
  for (const leaf of leaves(after.nodes)) still.add(leaf.operation.id);
  for (const leaf of leaves(before.nodes)) if (!still.has(leaf.operation.id)) gone.add(leaf.operation.id);
  const out: string[] = [];
  if (!gone.size) return out;
  for (const key of keys) {
    const ops = operationsOf(key);
    for (let i = 0; i < ops.length; i++) if (gone.has(ops[i]!)) { out.push(key); break; }
  }
  return out;
}
