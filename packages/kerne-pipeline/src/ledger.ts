// An import's ledger beside its fragments: the matching of a fragment made again against an earlier one (carryIds),
// or against the anchors a text keeps of its nodes (carryAnchors), by the node matcher (match.ts); and the anchors a
// save writes of the names something refers to (anchorsOfFragment, anchorsToSave).

import type { Scene } from '@ncotb/cad-scene';
import { type Anchor, anchorMaker, isProblem, leaves, list, num, numberOf,
  type Optree, type Ref, refOf, refsIn, str, type Value, word } from '@ncotb/kerne-optree/text';
import type { Fragment, Fragments } from './fragment.ts';
import { decodeImport } from './import-op.ts';
import { type Carried, carryKeys, type NodeKeys, nodeKeys } from './match.ts';


/**
 * Gives a fragment made again (`next`, its ids as its import gave them) the ids of the earlier fragment's nodes it
 * matches (the node matcher's tiers, match.ts's carryKeys): by source only where `sameSource` (both fragments from the
 * same source bytes: a source's entity numbers, STEP's `#n`, say nothing across two files); by the ids the file keeps;
 * by content where both fragments' part keys are given (`partKeys`: `next`'s, in its parts' order); by a definition's
 * kind and name, a placement's file id for the use or its name under its parent as matched; a placement by its parent,
 * target and transform. Nodes alike (twelve bolts named the same) are never paired by their order: a tie matches
 * nothing, and a missed match is better than a wrong one. The others get fresh ids from the earlier fragment's
 * counter, so a number once given (even to a node dropped since) never goes to another.
 */
export function carryIds(next: Scene, earlier: Scene | Fragment, sameSource: boolean,
  partKeys?: readonly string[]): Carried {
  const count = { work: 0 };
  const scene = 'scene' in earlier ? earlier.scene : earlier;
  const parts = partKeys && 'partKeys' in earlier ? { was: earlier.partKeys, now: partKeys } : undefined;
  return carryKeys(next, nodeKeys(scene, count), scene.nextId ?? 1, sameSource, count, parts);
}

/** A placement's kind in its keys (`o`, `r`) and in an anchor. */
const PLACE_KIND: Record<string, string> = { o: 'occurrence', r: 'partRef' };
const PLACE_KEY: Record<string, string> = { occurrence: 'o', partRef: 'r' };

/**
 * The anchors of an import's nodes numbered `numbers` (those something refers to) in its fragment, with what they
 * need to be matched by (a placement's parent and target, theirs too): each node's keys as values. A definition:
 * `kind` and `name`; a placement: `kind` (`occurrence`, `partRef`), `name`, `parent` (a name, or `root`), `target`, `t`
 * (its transform's sixteen numbers); and, where `withSource` (the fragment made from the bytes its import's line
 * names, so a source's entity numbers still mean what they did), `format` and `entity`, its first source's. Numbers
 * no node has are left out.
 */
export function anchorsOfFragment(operation: string, fragment: Scene, numbers: Iterable<number>,
  withSource: boolean): Anchor[] {
  const keys = nodeKeys(fragment, { work: 0 });
  const wanted = new Set(numbers), include = new Uint8Array(keys.length), todo: number[] = [];
  for (let i = 0; i < keys.length; i++) if (wanted.has(keys[i]!.id)) { include[i] = 1; todo.push(i); }
  while (todo.length) {
    const p = keys[todo.pop()!]!.place;
    if (!p) continue;
    for (const k of [p.parent, p.target]) if (k >= 0 && !include[k]) { include[k] = 1; todo.push(k); }
  }
  const name = (k: number) => word(`${operation}.${keys[k]!.id}`);
  const out: Anchor[] = [];
  for (let i = 0; i < keys.length; i++) {
    if (!include[i]) continue;
    const k = keys[i]!, values: [string, Value][] = [];
    if (k.place) {
      values.push(['kind', word(PLACE_KIND[k.place.kind]!)], ['name', str(k.place.name)],
        ['parent', k.place.parent < 0 ? word('root') : name(k.place.parent)]);
      if (k.place.target >= 0) values.push(['target', name(k.place.target)]);
      if (k.place.transform) values.push(['t', list(k.place.transform.split(',').map((x) => num(Number(x))))]);
    } else if (k.path) {
      const [kind, text] = k.path.split('\u0000') as [string, string];
      values.push(['kind', word(kind)], ['name', str(text)]);
    }
    if (withSource && k.source) {
      const [, format, entity] = k.source.split('\u0000') as [string, string, string];
      values.push(['format', str(format)], ['entity', num(Number(entity))]);
    }
    out.push({ names: [{ operation, number: k.id }], values });
  }
  return out;
}

/** An anchor's value by key. */
const valueOf = (a: Anchor, key: string): Value | undefined => a.values.find((p) => p[0] === key)?.[1];
const textOf = (v: Value | undefined): string | undefined => (v && v.kind !== 'list' ? v.text : undefined);

/**
 * The keys an import's anchors (its nodes', one name each, as anchorsOfFragment writes them) say of the nodes they
 * anchor, as carryIds reads a fragment's; a placement whose parent isn't anchored has no place (it can't be matched
 * by it), one whose target isn't, none by target. Anchors of other operations, below a part, or of no known kind are
 * left out.
 */
function anchorKeys(operation: string, anchors: readonly Anchor[]): NodeKeys[] {
  const mine = anchors.filter((a) => a.at === undefined && a.names.length === 1 && a.names[0]!.operation === operation);
  // (Their numbers sorted, for a name's index by a binary search: no Map keyed per node.)
  const order = mine.map((a, i) => ({ n: a.names[0]!.number, i })).sort((x, y) => x.n - y.n);
  const indexOf = (v: Value | undefined): number | undefined => {
    const t = textOf(v), ref = v?.kind === 'word' && t ? refOf(t) : undefined;
    if (!ref || ref.operation !== operation) return undefined;
    let lo = 0, hi = order.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (order[mid]!.n < ref.number) lo = mid + 1;
      else hi = mid;
    }
    return lo < order.length && order[lo]!.n === ref.number ? order[lo]!.i : undefined;
  };
  return mine.map((a): NodeKeys => {
    const kind = textOf(valueOf(a, 'kind')) ?? '', name = textOf(valueOf(a, 'name')) ?? '';
    const format = textOf(valueOf(a, 'format')), entity = numberOf(valueOf(a, 'entity'));
    const placeKind = PLACE_KEY[kind];
    const srcKind = placeKind === 'r' ? undefined : kind;
    const source = srcKind && format !== undefined && entity !== undefined
      ? { source: `${srcKind}\u0000${format}\u0000${entity}` } : {};
    const id = a.names[0]!.number;
    if (!placeKind) return { id, ...source, ...(kind ? { path: `${kind}\u0000${name}` } : {}) };
    const p = valueOf(a, 'parent'), parent = textOf(p) === 'root' ? -1 : indexOf(p);
    const t = valueOf(a, 't');
    const transform = t?.kind === 'list' ? t.items.map((x) => String(numberOf(x))).join(',') : '';
    return { id, ...source, ...(parent === undefined ? {} : { place: { kind: placeKind, parent, name,
      target: indexOf(valueOf(a, 'target')) ?? -1, transform } }) };
  });
}

/**
 * carryIds against an import's anchors in its text, for an import with no earlier fragment at hand (a text loaded
 * without its binary): the anchored numbers go to the nodes matching what they say, by the same tiers (by source
 * only where the anchors say one: they do only where made from the bytes the import's line names); the others take
 * numbers above every anchored one.
 */
export function carryAnchors(next: Scene, operation: string, anchors: readonly Anchor[]): Carried {
  const count = { work: 0 };
  const was = anchorKeys(operation, anchors);
  return carryKeys(next, was, 1, true, count);
}

/**
 * A key (an override's or the selection's: `a1.6/a1.9/faces/face#2`) as its leading stable names and the detail after
 * them ('' where none).
 */
export function splitKey(key: string): { names: Ref[]; detail: string } {
  const names: Ref[] = [];
  let from = 0;
  while (from < key.length) {
    let to = key.indexOf('/', from);
    if (to < 0) to = key.length;
    const ref = refOf(key.slice(from, to));
    if (!ref) break;
    names.push(ref);
    from = to + 1;
  }
  return { names, detail: key.slice(Math.min(from, key.length)) };
}

/**
 * The anchors a save writes: for each import whose latest fragment is at hand, its nodes that the tree's operations
 * (running or not), its records, or `keys` (the overrides' and the selection's) name (anchorsOfFragment, by source
 * where the fragment was made from the bytes its line names), and the earlier anchors of the names held that
 * no node of it has now (a lost name keeps what it was known by); for an import with none at hand, the earlier
 * anchors of it. `earlier`: the anchors last read or written (the session's tree keeps no records).
 */
export function anchorsToSave(tree: Optree, keys: Iterable<string>, fragments: Pick<Fragments, 'latest'
  | 'latestSource'>, earlier: readonly Anchor[]): Anchor[] {
  const held = new Map<string, Set<number>>();
  const add = (r: Ref) => {
    const s = held.get(r.operation);
    if (s) s.add(r.number);
    else held.set(r.operation, new Set([r.number]));
  };
  const all = leaves(tree.nodes);
  for (const { operation } of all) for (const r of refsIn(operation)) add(r);
  for (const r of tree.records) for (const ref of refsIn(r)) add(ref);
  for (const k of keys) for (const r of splitKey(k).names) add(r);
  const out: Anchor[] = [], made = new Set<string>(), covered = new Map<string, Set<number>>();
  for (const { operation: op } of all) {
    if (op.type !== 'import') continue;
    const f = fragments.latest(op.id);
    if (!f) continue;
    made.add(op.id);
    const numbers = held.get(op.id);
    if (!numbers) continue;
    const p = decodeImport(op, tree.version);
    const same = !isProblem(p) && fragments.latestSource(op.id) === p.source.sha256;
    const mine = new Set<number>();
    for (const a of anchorsOfFragment(op.id, f.scene, numbers, same)) {
      out.push(a);
      mine.add(a.names[0]!.number);
    }
    covered.set(op.id, mine);
  }
  for (const a of earlier) {
    const m = anchorMaker(a);
    if (!made.has(m)) { out.push(a); continue; }
    const n = a.names.length === 1 && a.at === undefined ? a.names[0]!.number : undefined;
    if (n !== undefined && held.get(m)?.has(n) && !covered.get(m)?.has(n)) out.push(a);
  }
  return out;
}
