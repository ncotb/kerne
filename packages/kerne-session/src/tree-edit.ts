// The optree's edits as a session's commands and events carry them, applied: one function for the session and for
// every client, so the same edits on the same tree give the same tree (the ids made included) on each.

import { change, copies, group, insert, leaves, move, moveBar, OPTREE_VERSION, parseOptree, printStatement, refer,
  refOf, remove, renameGroup, suppress, ungroup, type Node, type Optree, type Place, type Problem }
  from '@ncotb/kerne-optree/text';
import type { Json, Override, OverrideChange, TreeEdit, TreePlace } from './types.ts';

/** Why an edit can't be made (the refusal `session.edit`'s data). */
export interface EditFault {
  /** Which of the edits. */
  index: number;
  /** What kind of reason. */
  why: 'optree' | 'notNodes' | 'empty' | 'notOperation' | 'notDetail';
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
    case 'refer':
      return refer(tree, edit.from, edit.to);
    case 'detail':
      // (The tree's operations name no details: the edit is of keys alone, rekey's.)
      return refOf(edit.part) && isDetail(edit.from) && isDetail(edit.to) ? tree : { why: 'notDetail' };
  }
}

/** Whether a text can be a key's detail: not empty, and not starting with a stable name (that would be a name). */
function isDetail(text: string): boolean {
  if (!text.length) return false;
  const to = text.indexOf('/');
  return !refOf(to < 0 ? text : text.slice(0, to));
}

/** A key as its leading stable names and the detail after them ('' where none). */
function splitKey(key: string): { names: string[]; detail: string } {
  const names: string[] = [];
  let from = 0;
  while (from < key.length) {
    let to = key.indexOf('/', from);
    if (to < 0) to = key.length;
    const word = key.slice(from, to);
    if (!refOf(word)) break;
    names.push(word);
    from = to + 1;
  }
  return { names, detail: from < key.length ? key.slice(from) : '' };
}

/**
 * An override's or a selection's key as some edits leave it: `refer` rewrites its names, `detail` its detail where
 * its last name is the part and its detail the one named, each edit in order; the other edits leave keys alone.
 */
export function rekey(key: string, edits: readonly TreeEdit[]): string {
  let split: { names: string[]; detail: string } | undefined, changed = false;
  for (const e of edits) {
    if (e.op !== 'refer' && e.op !== 'detail') continue;
    split ??= splitKey(key);
    if (e.op === 'refer') {
      for (let i = 0; i < split.names.length; i++) {
        if (split.names[i] === e.from && e.from !== e.to) split.names[i] = e.to, changed = true;
      }
    } else if (split.detail === e.from && e.from !== e.to && split.names[split.names.length - 1] === e.part) {
      split.detail = e.to;
      changed = true;
    }
  }
  // (A key nothing rewrote comes back as it is, whatever its form.)
  if (!split || !changed) return key;
  const names = split.names.join('/');
  return split.detail ? `${names}/${split.detail}` : names;
}

/**
 * What some edits' rewriting of keys (rekey) changes among overrides: each key that moves removed, each key moved to
 * set. Where keys meet, the one already there (not itself moving) stays and takes the slots it lacks from those
 * that come, the first by key before the later.
 */
export function rekeyOverrides(overrides: ReadonlyMap<string, Override>, edits: readonly TreeEdit[]):
  OverrideChange[] {
  return movedOverrides(overrides, (key) => rekey(key, edits));
}

/**
 * A run's rewrites (its `ran` event's `rewrites`): details below parts whose ids changed with their import's
 * source, each a part's stable name, the detail before and the detail after.
 */
export type Rewrite = [part: string, before: string, after: string];

/** A `ran` event's rewrites read; undefined where there are none or they aren't triples of strings. */
export function rewritesOf(v: Json | undefined): Rewrite[] | undefined {
  if (!Array.isArray(v)) return undefined;
  for (const t of v) {
    if (!Array.isArray(t) || t.length !== 3) return undefined;
    for (const x of t) if (typeof x !== 'string') return undefined;
  }
  return v as Rewrite[];
}

/**
 * How keys read under some rewrites, all at once (a detail that one rewrite gives is not taken on by another, so a
 * swap swaps): a key whose last name is a rewrite's part and whose detail is its `before` gets its `after`.
 */
export function rewriter(rewrites: readonly Rewrite[]): (key: string) => string {
  const byPart = new Map<string, Map<string, string>>();
  for (const [part, before, after] of rewrites) {
    let m = byPart.get(part);
    if (!m) byPart.set(part, m = new Map());
    m.set(before, after);
  }
  return (key) => {
    const { names, detail } = splitKey(key);
    const after = detail && names.length ? byPart.get(names[names.length - 1]!)?.get(detail) : undefined;
    return after === undefined || after === detail ? key : `${names.join('/')}/${after}`;
  };
}

/** What a rewriting of keys changes among overrides (rekeyOverrides says how keys meet). */
export function movedOverrides(overrides: ReadonlyMap<string, Override>, keyOf: (key: string) => string):
  OverrideChange[] {
  const moved: [from: string, to: string][] = [];
  for (const key of overrides.keys()) {
    const to = keyOf(key);
    if (to !== key) moved.push([key, to]);
  }
  if (!moved.length) return [];
  moved.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const leaving = new Set<string>();
  for (const m of moved) leaving.add(m[0]);
  const next = new Map<string, Override>();
  for (const [from, to] of moved) {
    const there = next.get(to) ?? (leaving.has(to) ? undefined : overrides.get(to));
    next.set(to, there ? { ...overrides.get(from)!, ...there } : overrides.get(from)!);
  }
  const out: OverrideChange[] = [];
  // (A key both left and come to is removed, then set: the changes apply in order.)
  for (const [from] of moved) out.push([from, null]);
  for (const [to, o] of next) out.push([to, o]);
  return out;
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
