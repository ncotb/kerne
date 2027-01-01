// An import's ledger: what each node it made is known by among its fragment's nodes (its keys), and the matching of
// a fragment made again against an earlier one's keys, or against the anchors a text keeps of them, so the numbers
// later operations hold keep naming the same things (carryIds, carryAnchors); and the anchors a save writes of the
// names something refers to (anchorsOfFragment).

import { type Scene, sceneNodes } from '@ncotb/cad-scene';
import { type Anchor, anchorMaker, isProblem, leaves, list, num, numberOf,
  type Optree, type Ref, refOf, refsIn, str, type Value, word } from '@ncotb/kerne-optree/text';
import type { LedgerReport } from '@ncotb/kerne-optree';
import type { Fragments } from './fragment.ts';
import { decodeImport } from './import-op.ts';

/**
 * A node's keys for carryIds: by its first source; a definition's by its kind and name (`path`); a placement's by
 * where it is (`place`: a child or a part reference, its parent definition's index among the keys (-1 the top), its
 * own name, else its target's, its target's index, and its transform's numbers).
 */
interface NodeKeys {
  id: number;
  source?: string;
  path?: string;
  place?: { kind: string; parent: number; name: string; target: number; transform: string };
}

/**
 * Each node of a scene (sceneNodes' order) with its keys (NodeKeys). Names are whole, never numbered among those
 * alike: a number by file order is what a revision changes.
 */
function nodeKeys(s: Scene, count: { work: number }): NodeKeys[] {
  const out: NodeKeys[] = [];
  const src = (kind: string, n: { sources?: { format: string; id: number }[] }) => {
    const f = n.sources?.[0];
    return f ? `${kind}\u0000${f.format}\u0000${f.id}` : undefined;
  };
  const path = (kind: string, n: { name?: string }) => `${kind}\u0000${n.name ?? ''}`;
  // Where each part and component lands among the keys (a component's placements follow it).
  const partAt = new Float64Array(s.parts.length), compAt = new Float64Array(s.components.length);
  let at = s.materials.length + s.layers.length;
  for (let i = 0; i < s.parts.length; i++) partAt[i] = at++;
  s.components.forEach((c, i) => {
    compAt[i] = at;
    at += 1 + c.parts.length + c.children.length;
  });
  const tf = (t: ArrayLike<number> | undefined) => (t ? Array.from(t).join(',') : '');
  // (A target index past its table: -1, never matched by place.)
  const refsOf = (parent: number,
    refs: readonly { id?: number; name?: string; part: number; transform?: ArrayLike<number> }[]) => {
    for (const r of refs) out.push({ id: r.id!, place: { kind: 'r', parent, name: r.name ?? s.parts[r.part]?.name ?? '',
      target: partAt[r.part] ?? -1, transform: tf(r.transform) } });
  };
  const childrenOf = (parent: number, children: typeof s.roots) => {
    for (const o of children) out.push({ id: o.id!, ...opt(src('occurrence', o)), place: { kind: 'o', parent,
      name: o.name ?? s.components[o.component]?.name ?? '', target: compAt[o.component] ?? -1,
      transform: tf(o.transform) } });
  };
  for (const m of s.materials) out.push({ id: m.id!, ...opt(src('material', m)), path: path('material', m) });
  for (const l of s.layers) out.push({ id: l.id!, path: path('layer', l) });
  for (const p of s.parts) out.push({ id: p.id!, ...opt(src('part', p)), path: path('part', p) });
  for (const c of s.components) {
    const me = out.length;
    out.push({ id: c.id!, ...opt(src('component', c)), path: path('component', c) });
    refsOf(me, c.parts);
    childrenOf(me, c.children);
  }
  // (sceneNodes' order: a component's part references before its children; at the top, roots first.)
  childrenOf(-1, s.roots);
  refsOf(-1, s.rootParts ?? []);
  count.work += out.length;
  return out;
}
const opt = (source: string | undefined) => (source === undefined ? {} : { source });

/**
 * What carryIds did: how many nodes took an earlier id by each kind of match, how many a fresh one, the earlier ids
 * none took; `work` the steps taken.
 */
export interface Carried {
  /** Nodes matched by their first source (only where both fragments come from the same source bytes). */
  source: number;
  /**
   * Nodes matched by a path unique on both sides: a definition's kind and name; a placement's own name (else its
   * target's) under its parent as matched.
   */
  path: number;
  /** Placements matched by their parent, their target and their transform, unique on both sides. */
  placement: number;
  /** Nodes given a fresh id. */
  fresh: number;
  /** The earlier fragment's ids that no node took, ascending: retired, never given again. */
  lost: number[];
  /** Keys compared and nodes visited: what a test of its growth counts. */
  work: number;
  /** The same as the run's ledger report: the ids each tier gave (`source`, `path`, `placement`), the ids lost. */
  ledger: LedgerReport;
}

/** The ledger report's names of carryIds' tiers, by their number. */
const TIERS = ['', 'source', 'path', 'placement'] as const;

/**
 * Gives a fragment made again (`next`, its ids as its import gave them) the ids of the earlier fragment's nodes it
 * matches, each earlier id taken once, a node matched by one kind of key closed to the later ones: by source first (a
 * node's kind and its first source's format and id), only where `sameSource` (both fragments from the same source
 * bytes: a source's entity numbers, STEP's `#n`, say nothing across two files); then a definition by its kind and
 * name; then a placement by its name (its own, else its target's) under its parent as matched; then a placement by
 * its place (its parent's and its target's ids as matched, and its transform, exactly). A key matches only where it is
 * unique among the unmatched nodes on both sides: nodes alike (twelve bolts named the same) are never paired by their
 * order, which a revision can change; those the place can't tell apart stay unmatched. A missed match is better than
 * a wrong one. The others get fresh ids from the earlier fragment's counter, so a number once given (even to a node
 * dropped since) never goes to another. By sorted keys, not a search per node.
 */
export function carryIds(next: Scene, earlier: Scene, sameSource: boolean): Carried {
  const count = { work: 0 };
  return carryKeys(next, nodeKeys(earlier, count), earlier.nextId ?? 1, sameSource, count);
}

/** carryIds against the earlier nodes' keys (`was`, with their ids) and the earlier counter (`wasNext`). */
function carryKeys(next: Scene, was: readonly NodeKeys[], wasNext: number, sameSource: boolean,
  count: { work: number }): Carried {
  const now = nodeKeys(next, count);
  // (By index into `was`, not a Set of ids: a scene's nodes may pass a Set's 2^24.)
  const taken = new Uint8Array(was.length);
  const give = new Float64Array(now.length);
  // The kind of key each of next's nodes matched by: 1 source, 2 path, 3 place.
  const tier = new Uint8Array(now.length);
  // One pass per kind of key: each side's unmatched nodes with a key, sorted by it, walked beside each other; a key
  // matches where it occurs once on each side.
  const pass = (t: number, wasKey: (i: number) => string | undefined, nowKey: (i: number) => string | undefined) => {
    const keyed = (n: number, skip: (i: number) => boolean, key: (i: number) => string | undefined) => {
      const rows: { i: number; k: string }[] = [];
      for (let i = 0; i < n; i++) {
        if (skip(i)) continue;
        const k = key(i);
        if (k !== undefined) rows.push({ i, k });
      }
      return rows.sort((x, y) => cmp(x.k, y.k));
    };
    const a = keyed(was.length, (i) => taken[i] === 1, wasKey);
    const b = keyed(now.length, (i) => give[i] !== 0, nowKey);
    count.work += a.length + b.length;
    let i = 0;
    for (let j = 0; j < b.length;) {
      const key = b[j]!.k;
      let j2 = j + 1;
      while (j2 < b.length && b[j2]!.k === key) j2++, count.work++;
      while (i < a.length && cmp(a[i]!.k, key) < 0) i++, count.work++;
      let i2 = i;
      while (i2 < a.length && a[i2]!.k === key) i2++, count.work++;
      if (j2 - j === 1 && i2 - i === 1) {
        give[b[j]!.i] = was[a[i]!.i]!.id;
        taken[a[i]!.i] = 1;
        tier[b[j]!.i] = t;
      }
      i = i2;
      j = j2;
    }
  };
  if (sameSource) pass(1, (i) => was[i]!.source, (i) => now[i]!.source);
  pass(2, (i) => was[i]!.path, (i) => now[i]!.path);
  // A placement's keys need its parent matched (and its place, its target): their ids then the same on both sides,
  // the top's 0. Its parent and its target are definitions, all matched or not by now.
  const nameKey = (p: NodeKeys['place'], idOf: (k: number) => number) => {
    if (!p) return undefined;
    const parent = p.parent < 0 ? 0 : idOf(p.parent);
    return p.parent >= 0 && !parent ? undefined : `${p.kind}\u0000${parent}\u0000${p.name}`;
  };
  const placeKey = (p: NodeKeys['place'], idOf: (k: number) => number) => {
    if (!p || p.target < 0) return undefined;
    const parent = p.parent < 0 ? 0 : idOf(p.parent), target = idOf(p.target);
    if ((p.parent >= 0 && !parent) || !target) return undefined;
    return `${p.kind}\u0000${parent}\u0000${target}\u0000${p.transform}`;
  };
  const wasId = (k: number) => was[k]!.id, nowId = (k: number) => give[k]!;
  pass(2, (i) => nameKey(was[i]!.place, wasId), (i) => nameKey(now[i]!.place, nowId));
  pass(3, (i) => placeKey(was[i]!.place, wasId), (i) => placeKey(now[i]!.place, nowId));
  // Fresh ids above both counters.
  let fresh = Math.max(wasNext, 1);
  for (const k of was) if (k.id >= fresh) fresh = k.id + 1;
  const by = [0, 0, 0, 0];
  let made = 0, at = 0;
  for (const { node } of sceneNodes(next)) {
    const id = give[at]!;
    if (id) node.id = id, by[tier[at]!]!++;
    else node.id = fresh++, made++;
    at++;
  }
  // Each tier's ids, ascending: filled by a second pass over the tiers counted.
  const ids = [0, 1, 2, 3].map((t) => new Int32Array(by[t]!)), filled = [0, 0, 0, 0];
  for (let i = 0; i < now.length; i++) {
    const t = tier[i]!;
    if (t) ids[t]![filled[t]!++] = give[i]!;
  }
  const carried: LedgerReport['carried'] = [];
  for (let t = 1; t <= 3; t++) if (ids[t]!.length) carried.push({ tier: TIERS[t]!, numbers: ids[t]!.sort() });
  next.nextId = fresh;
  const lost: number[] = [];
  for (let i = 0; i < was.length; i++) if (!taken[i]) lost.push(was[i]!.id);
  lost.sort((x, y) => x - y);
  count.work += was.length;
  // (Candidates, the ties a lost id had, are the node matcher's to give: none here.)
  const ledger: LedgerReport = { carried, lost: Int32Array.from(lost), candidateAt: new Int32Array(0),
    candidates: new Int32Array(0) };
  return { source: by[1]!, path: by[2]!, placement: by[3]!, fresh: made, lost, work: count.work, ledger };
}
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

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
  let top = 1;
  for (const k of was) if (k.id >= top) top = k.id + 1;
  count.work += was.length;
  return carryKeys(next, was, top, true, count);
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
