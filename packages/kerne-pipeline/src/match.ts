// The node matcher: a fragment made again (or an import matched against a text's anchors) given the earlier ids of
// the nodes it matches, in tiers, so the numbers later operations hold keep naming the same things; what it did as
// counts and as kerne-optree's ledger report, with the candidates each lost id tied with. Nothing is paired by its
// order in the file, which a revision can change: a key matches only where it is unique on both sides, and a tie
// matches nothing. Everything by sorted keys and typed arrays (no Map or Set keyed per node: a scene's nodes may pass
// their 2^24), the work counted for tests of its growth.

import { type Scene, sceneNodes } from '@ncotb/cad-scene';
import type { LedgerReport } from '@ncotb/kerne-optree';

/**
 * A node's keys: its first source (`source`); the id its file keeps across revisions (`persistent`); a definition's
 * kind (`def`) and its kind and name (`path`); a placement's place (`place`: a child or a part reference, its parent
 * definition's index among the keys (-1 the top), its own name, else its target's, its target's index, its transform's
 * numbers, and its file's own id for the use).
 */
export interface NodeKeys {
  id: number;
  def?: 'part' | 'component';
  source?: string;
  persistent?: string;
  path?: string;
  place?: { kind: string; parent: number; name: string; target: number; transform: string; occurrence?: string };
}

/**
 * Each node of a scene (sceneNodes' order) with its keys (NodeKeys). Names are whole, never numbered among those
 * alike: a number by file order is what a revision changes.
 */
export function nodeKeys(s: Scene, count: { work: number }): NodeKeys[] {
  const out: NodeKeys[] = [];
  const src = (kind: string, n: { sources?: { format: string; id: number }[] }) => {
    const f = n.sources?.[0];
    return f ? { source: `${kind}\u0000${f.format}\u0000${f.id}` } : {};
  };
  const pid = (kind: string, n: { persistentId?: string }) => (n.persistentId !== undefined
    ? { persistent: `${kind}\u0000${n.persistentId}` } : {});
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
  const occ = (n: { occurrenceId?: string }) => (n.occurrenceId !== undefined ? { occurrence: n.occurrenceId } : {});
  // (A target index past its table: -1, never matched by place.)
  const refsOf = (parent: number, refs: NonNullable<Scene['rootParts']>) => {
    for (const r of refs) out.push({ id: r.id!, ...pid('r', r), place: { kind: 'r', parent,
      name: r.name ?? s.parts[r.part]?.name ?? '', target: partAt[r.part] ?? -1, transform: tf(r.transform),
      ...occ(r) } });
  };
  const childrenOf = (parent: number, children: typeof s.roots) => {
    for (const o of children) out.push({ id: o.id!, ...src('occurrence', o), ...pid('o', o), place: { kind: 'o',
      parent, name: o.name ?? s.components[o.component]?.name ?? '', target: compAt[o.component] ?? -1,
      transform: tf(o.transform), ...occ(o) } });
  };
  for (const m of s.materials) out.push({ id: m.id!, ...src('material', m), path: path('material', m) });
  for (const l of s.layers) out.push({ id: l.id!, path: path('layer', l) });
  for (const p of s.parts) out.push({ id: p.id!, def: 'part', ...src('part', p), ...pid('part', p),
    path: path('part', p) });
  for (const c of s.components) {
    const me = out.length;
    out.push({ id: c.id!, def: 'component', ...src('component', c), ...pid('component', c),
      path: path('component', c) });
    refsOf(me, c.parts);
    childrenOf(me, c.children);
  }
  // (sceneNodes' order: a component's part references before its children; at the top, roots first.)
  childrenOf(-1, s.roots);
  refsOf(-1, s.rootParts ?? []);
  count.work += out.length;
  return out;
}

/**
 * What carryIds did: how many nodes took an earlier id by each tier, how many a fresh one, the earlier ids none took;
 * `work` the steps taken.
 */
export interface Carried {
  /** Nodes matched by their first source (only where both fragments come from the same source bytes). */
  source: number;
  /** Nodes matched by the id their file keeps across revisions (`persistentId`), by kind. */
  persistent: number;
  /**
   * Nodes matched by content: a definition whose subtree's geometry and placements are unchanged, what is placed
   * below it, and a container most of whose children are matched.
   */
  content: number;
  /**
   * Whether the content tier's upward pass ended at its budget (`UPWARD_WORK_PER_NODE`): the containers it hadn't
   * reached left to tiers 4 and 5, so fewer matched, never a wrong one.
   */
  upwardEnded: boolean;
  /**
   * Nodes matched by a key unique on both sides: a definition's kind and name; a placement's file id for the use, else
   * its own name (else its target's), under its parent as matched.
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
  /**
   * The same as the run's ledger report: the ids each tier gave, the ids lost, and for each lost id the ids it tied
   * with (nodes given fresh ids that a tier couldn't tell from others for it), ascending.
   */
  ledger: LedgerReport;
}

/** The ledger report's names of the tiers, by their number. */
export const TIERS = ['', 'source', 'persistent', 'content', 'path', 'placement'] as const;

/**
 * The content tier's upward pass's budget, in pairs made and children compared per node of both sides. Matching every
 * container once costs about 3 per node (its pair made from a child, then each side's children compared); the rest is
 * room for a container judged again in later rounds as more of its children match, and for a few containers alike.
 * Past it the round under way is dropped (a pairing judged on part of the candidates could look unique when it isn't)
 * and the pass ends: what it would have matched goes on to tiers 4 and 5.
 */
export const UPWARD_WORK_PER_NODE = 16;

/** A growing Int32Array (no number[] that can pass 2^27). */
class Ints {
  a = new Int32Array(16);
  n = 0;
  push(v: number): void {
    if (this.n === this.a.length) {
      const b = new Int32Array(this.a.length * 2);
      b.set(this.a);
      this.a = b;
    }
    this.a[this.n++] = v;
  }
  view(): Int32Array {
    return this.a.subarray(0, this.n);
  }
}

/** Indices 0..n-1 ordered by `key` (strings compared as code units), ties by index. */
function orderBy(n: number, key: (i: number) => string): Int32Array {
  const keys = new Array<string>(n);
  for (let i = 0; i < n; i++) keys[i] = key(i);
  return Int32Array.from({ length: n }, (_, i) => i).sort((x, y) => cmp(keys[x]!, keys[y]!) || x - y);
}
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** The placements of each node among `keys` (its children, CSR: `at[k]..at[k+1]` into `list`), by parent or target. */
function placementsBy(keys: readonly NodeKeys[], which: 'parent' | 'target'): { at: Int32Array; list: Int32Array } {
  const at = new Int32Array(keys.length + 1);
  for (const k of keys) {
    const p = k.place?.[which] ?? -1;
    if (p >= 0) at[p + 1]!++;
  }
  for (let i = 0; i < keys.length; i++) at[i + 1]! += at[i]!;
  const fill = at.slice(0, keys.length), list = new Int32Array(at[keys.length]!);
  keys.forEach((k, i) => {
    const p = k.place?.[which] ?? -1;
    if (p >= 0) list[fill[p]!++] = i;
  });
  return { at, list };
}

/**
 * Each definition's content class on both sides at once (the same number where the content is the same; -1 where it
 * can't be told): a part's its geometry key; a component's its placements' kinds, targets' classes and transforms,
 * sorted (names left out, so a renamed unchanged subtree still matches). By height, each height's components' content
 * sorted together; and each definition's weight (its subtree's nodes, a shared one counted per use).
 */
function contentClasses(sides: readonly { keys: readonly NodeKeys[]; parts: readonly string[] }[],
  count: { work: number }): { cls: Float64Array; weight: Float64Array }[] {
  const out = sides.map((s) => ({ cls: new Float64Array(s.keys.length).fill(-1),
    weight: new Float64Array(s.keys.length) }));
  const kids = sides.map((s) => placementsBy(s.keys, 'parent'));
  // Parts: by geometry key, both sides sorted together.
  const rows: { side: number; k: number; key: string }[] = [];
  sides.forEach((s, side) => {
    let p = 0;
    s.keys.forEach((k, i) => {
      if (k.def === 'part' && p < s.parts.length) rows.push({ side, k: i, key: s.parts[p++]! });
    });
  });
  let next = 0;
  const assign = (list: typeof rows) => {
    list.sort((x, y) => cmp(x.key, y.key));
    count.work += list.length;
    for (let i = 0; i < list.length; i++) {
      if (i > 0 && list[i]!.key !== list[i - 1]!.key) next++;
      out[list[i]!.side]!.cls[list[i]!.k] = next;
    }
    if (list.length) next++;
  };
  assign(rows);
  for (const r of rows) out[r.side]!.weight[r.k] = 1;
  // Components' heights: 1 above their highest child definition (parts 0), iteratively (a deep chain is no stack);
  // one on a cycle or with a child not in the scene none (-1).
  const heights = sides.map((s, side) => {
    const h = new Float64Array(s.keys.length).fill(-2), { at, list } = kids[side]!;
    const stack = new Ints();
    s.keys.forEach((k, i) => {
      if (k.def === 'part') h[i] = 0;
    });
    for (let i = 0; i < s.keys.length; i++) {
      if (s.keys[i]!.def !== 'component' || h[i] !== -2) continue;
      stack.push(i);
      h[i] = -3;
      while (stack.n) {
        const c = stack.a[stack.n - 1]!;
        let pending = false, top = 0, bad = false;
        for (let j = at[c]!; j < at[c + 1]!; j++) {
          const t = s.keys[list[j]!]!.place!.target;
          count.work++;
          if (t < 0 || !s.keys[t]!.def) { bad = true; continue; }
          if (h[t] === -2) { h[t] = -3; stack.push(t); pending = true; break; }
          if (h[t] === -3 || h[t] === -1) bad = true;
          else if (h[t]! + 1 > top) top = h[t]! + 1;
        }
        if (pending) continue;
        stack.n--;
        h[c] = bad ? -1 : Math.max(top, 1);
      }
    }
    return h;
  });
  // Each height in turn, both sides' components of it sorted together by their content.
  const byHeight: { side: number; k: number; h: number }[] = [];
  heights.forEach((h, side) => h.forEach((v, k) => {
    if (v >= 1) byHeight.push({ side, k, h: v });
  }));
  byHeight.sort((x, y) => x.h - y.h);
  for (let i = 0; i < byHeight.length;) {
    let j = i;
    while (j < byHeight.length && byHeight[j]!.h === byHeight[i]!.h) j++;
    const level: typeof rows = [];
    for (let m = i; m < j; m++) {
      const { side, k } = byHeight[m]!, { at, list } = kids[side]!, keys = sides[side]!.keys;
      const parts: string[] = [];
      let weight = 1, known = true;
      for (let q = at[k]!; q < at[k + 1]!; q++) {
        const p = keys[list[q]!]!.place!, c = out[side]!.cls[p.target]!;
        count.work++;
        if (c < 0) { known = false; break; }
        parts.push(`${p.kind}\u0001${c}\u0001${p.transform}`);
        weight += 1 + out[side]!.weight[p.target]!;
      }
      if (!known) continue;
      out[side]!.weight[k] = weight;
      level.push({ side, k, key: parts.sort().join('\u0002') });
    }
    assign(level);
    i = j;
  }
  return out;
}

/**
 * Matches `now`'s nodes (a fragment made again, `next`) to the earlier ones' keys (`was`, with their ids) and gives
 * them their ids, the others fresh ones above both counters (`wasNext` the earlier one). Tiers in order, a node
 * matched in one closed to the later ones: 1 by source, only where `sameSource`; 2 by the id the file keeps; 3 by
 * content, where both sides' part geometry keys are given (`parts`, the keys of each side's parts in their order);
 * 4 a definition by its kind and name, a placement under its parent as matched by its file's id for the use, then by
 * its name; 5 a placement by its parent, target and transform.
 */
export function carryKeys(next: Scene, was: readonly NodeKeys[], wasNext: number, sameSource: boolean,
  count: { work: number }, parts?: { was: readonly string[]; now: readonly string[] }): Carried {
  const now = nodeKeys(next, count);
  // Each side's match, by index into the other (-1 none), and the tier each of now's matched by.
  const wasMatch = new Int32Array(was.length).fill(-1), nowMatch = new Int32Array(now.length).fill(-1);
  const tier = new Uint8Array(now.length);
  const match = (i: number, j: number, t: number) => {
    wasMatch[i] = j;
    nowMatch[j] = i;
    tier[j] = t;
  };
  // Ties, as groups: each member's index and its group's number, per side.
  const tieWas = new Ints(), tieWasGroup = new Ints(), tieNow = new Ints(), tieNowGroup = new Ints();
  let groups = 0;
  const tie = (ws: ArrayLike<number>, ns: ArrayLike<number>) => {
    for (let k = 0; k < ws.length; k++) tieWas.push(ws[k]!), tieWasGroup.push(groups);
    for (let k = 0; k < ns.length; k++) tieNow.push(ns[k]!), tieNowGroup.push(groups);
    groups++;
  };
  // One pass per kind of key: each side's unmatched nodes with a key, sorted by it, walked beside each other; a key
  // matches where it occurs once on each side, and ties where it occurs on both, more than once on one.
  const pass = (t: number, wasKey: (i: number) => string | undefined, nowKey: (i: number) => string | undefined) => {
    const keyed = (n: number, matched: Int32Array, key: (i: number) => string | undefined) => {
      const rows: { i: number; k: string }[] = [];
      for (let i = 0; i < n; i++) {
        if (matched[i]! >= 0) continue;
        const k = key(i);
        if (k !== undefined) rows.push({ i, k });
      }
      return rows.sort((x, y) => cmp(x.k, y.k));
    };
    const a = keyed(was.length, wasMatch, wasKey), b = keyed(now.length, nowMatch, nowKey);
    count.work += a.length + b.length;
    let i = 0;
    for (let j = 0; j < b.length;) {
      const key = b[j]!.k;
      let j2 = j + 1;
      while (j2 < b.length && b[j2]!.k === key) j2++, count.work++;
      while (i < a.length && cmp(a[i]!.k, key) < 0) i++, count.work++;
      let i2 = i;
      while (i2 < a.length && a[i2]!.k === key) i2++, count.work++;
      if (j2 - j === 1 && i2 - i === 1) match(a[i]!.i, b[j]!.i, t);
      else if (i2 > i) tie(a.slice(i, i2).map((r) => r.i), b.slice(j, j2).map((r) => r.i));
      i = i2;
      j = j2;
    }
  };
  if (sameSource) pass(1, (i) => was[i]!.source, (i) => now[i]!.source);
  pass(2, (i) => was[i]!.persistent, (i) => now[i]!.persistent);
  const upwardEnded = parts ? contentTier(was, now, parts, wasMatch, nowMatch, match, tie, count) : false;
  pass(4, (i) => was[i]!.path, (i) => now[i]!.path);
  // A placement's keys need its parent matched (and its place, its target): their ids then the same on both sides
  // (the earlier side's index), the top's -1. Its parent and its target are definitions, all matched or not by now.
  const parentOf = (p: NodeKeys['place'], side: 'was' | 'now') => {
    if (!p) return undefined;
    if (p.parent < 0) return -1;
    const m = side === 'was' ? p.parent : nowMatch[p.parent]!;
    return m >= 0 ? m : undefined;
  };
  const underKey = (p: NodeKeys['place'], side: 'was' | 'now', what: string | undefined) => {
    const parent = parentOf(p, side);
    return parent === undefined || what === undefined ? undefined : `${p!.kind}\u0000${parent}\u0000${what}`;
  };
  const placeKey = (p: NodeKeys['place'], side: 'was' | 'now') => {
    const parent = parentOf(p, side);
    if (parent === undefined || p!.target < 0) return undefined;
    const target = side === 'was' ? p!.target : nowMatch[p!.target]!;
    return target < 0 ? undefined : `${p!.kind}\u0000${parent}\u0000${target}\u0000${p!.transform}`;
  };
  pass(4, (i) => underKey(was[i]!.place, 'was', was[i]!.place?.occurrence),
    (i) => underKey(now[i]!.place, 'now', now[i]!.place?.occurrence));
  pass(4, (i) => underKey(was[i]!.place, 'was', was[i]!.place?.name),
    (i) => underKey(now[i]!.place, 'now', now[i]!.place?.name));
  pass(5, (i) => placeKey(was[i]!.place, 'was'), (i) => placeKey(now[i]!.place, 'now'));
  // Fresh ids above both counters.
  let fresh = Math.max(wasNext, 1);
  for (const k of was) if (k.id >= fresh) fresh = k.id + 1;
  const by = [0, 0, 0, 0, 0, 0], ids = new Float64Array(now.length);
  let made = 0, at = 0;
  for (const { node } of sceneNodes(next)) {
    const m = nowMatch[at]!;
    if (m >= 0) node.id = was[m]!.id, by[tier[at]!]!++;
    else node.id = fresh++, made++;
    ids[at++] = node.id;
  }
  // Each tier's ids, ascending: filled by a second pass over the tiers counted.
  const tierIds = by.map((n) => new Int32Array(n)), filled = [0, 0, 0, 0, 0, 0];
  for (let j = 0; j < now.length; j++) {
    const t = tier[j]!;
    if (t) tierIds[t]![filled[t]!++] = ids[j]!;
  }
  const carried: LedgerReport['carried'] = [];
  for (let t = 1; t < TIERS.length; t++) {
    if (tierIds[t]!.length) carried.push({ tier: TIERS[t]!, numbers: tierIds[t]!.sort() });
  }
  next.nextId = fresh;
  const lostAt = new Ints();
  for (let i = 0; i < was.length; i++) if (wasMatch[i]! < 0) lostAt.push(i);
  const order = lostAt.view().slice().sort((x, y) => was[x]!.id - was[y]!.id);
  const lost = Array.from(order, (i) => was[i]!.id);
  count.work += was.length;
  const { candidateAt, candidates } = candidatesOf(order, { tieWas, tieWasGroup, tieNow, tieNowGroup, groups },
    (j) => (nowMatch[j]! < 0 ? ids[j]! : -1), was.length, count);
  const ledger: LedgerReport = { carried, lost: Int32Array.from(lost), candidateAt, candidates };
  return { source: by[1]!, persistent: by[2]!, content: by[3]!, upwardEnded, path: by[4]!, placement: by[5]!,
    fresh: made, lost, work: count.work, ledger };
}

/**
 * For each lost earlier node (`lost`, indices in the order of their ids), the fresh ids of the nodes it tied with in
 * any tier (`freshId`: -1 for a node matched since), ascending, each once; as the ledger's offsets and list (both
 * empty where no lost node has any).
 */
function candidatesOf(lost: Int32Array, t: { tieWas: Ints; tieWasGroup: Ints; tieNow: Ints; tieNowGroup: Ints;
  groups: number }, freshId: (j: number) => number, wasCount: number,
  count: { work: number }): { candidateAt: Int32Array; candidates: Int32Array } {
  // Each group's now members (CSR by group), each earlier node's groups (CSR by node).
  const csr = (n: number, keys: Int32Array, vals: Int32Array) => {
    const at = new Int32Array(n + 1);
    for (let k = 0; k < keys.length; k++) at[keys[k]! + 1]!++;
    for (let k = 0; k < n; k++) at[k + 1]! += at[k]!;
    const fill = at.slice(0, n), list = new Int32Array(keys.length);
    for (let k = 0; k < keys.length; k++) list[fill[keys[k]!]!++] = vals[k]!;
    return { at, list };
  };
  const members = csr(t.groups, t.tieNowGroup.view(), t.tieNow.view());
  const groupsOf = csr(wasCount, t.tieWas.view(), t.tieWasGroup.view());
  const candidateAt = new Int32Array(lost.length + 1), list = new Ints();
  for (let k = 0; k < lost.length; k++) {
    const i = lost[k]!, start = list.n;
    for (let g = groupsOf.at[i]!; g < groupsOf.at[i + 1]!; g++) {
      const group = groupsOf.list[g]!;
      for (let m = members.at[group]!; m < members.at[group + 1]!; m++) {
        const id = freshId(members.list[m]!);
        count.work++;
        if (id >= 0) list.push(id);
      }
    }
    const mine = list.a.subarray(start, list.n).sort();
    let w = 0;
    for (let r = 0; r < mine.length; r++) if (r === 0 || mine[r] !== mine[r - 1]) mine[w++] = mine[r]!;
    list.n = start + w;
    candidateAt[k + 1] = list.n;
  }
  return list.n ? { candidateAt, candidates: list.view().slice() } : { candidateAt: new Int32Array(0),
    candidates: new Int32Array(0) };
}

/**
 * Tier 3, by content: definitions whose content class is unique on both sides, heaviest first, then what they place,
 * children paired by their kind, their target's class and their transform (those alike a tie); then upward, an
 * unmatched container matched to an earlier one where more than half the children of each place what the other's
 * children place, as matched, and the pairing is unique both ways, to a fixed point, each round from the containers
 * of the definitions matched in the last: for each, its distinct unmatched containers on each side paired, within a
 * budget (`UPWARD_WORK_PER_NODE`; true returned where it ended the pass).
 */
function contentTier(was: readonly NodeKeys[], now: readonly NodeKeys[],
  parts: { was: readonly string[]; now: readonly string[] }, wasMatch: Int32Array, nowMatch: Int32Array,
  match: (i: number, j: number, t: number) => void, tie: (ws: ArrayLike<number>, ns: ArrayLike<number>) => void,
  count: { work: number }): boolean {
  const [w, n] = contentClasses([{ keys: was, parts: parts.was }, { keys: now, parts: parts.now }], count) as [
    { cls: Float64Array; weight: Float64Array }, { cls: Float64Array; weight: Float64Array }];
  const wasKids = placementsBy(was, 'parent'), nowKids = placementsBy(now, 'parent');
  // Definitions unmatched, by class; a class once on each side a pair.
  const defs = (keys: readonly NodeKeys[], m: Int32Array, cls: Float64Array) => {
    const out = new Ints();
    for (let i = 0; i < keys.length; i++) if (keys[i]!.def && m[i]! < 0 && cls[i]! >= 0) out.push(i);
    const v = out.view().slice();
    count.work += v.length;
    return v.sort((x, y) => cls[x]! - cls[y]! || x - y);
  };
  const a = defs(was, wasMatch, w.cls), b = defs(now, nowMatch, n.cls);
  const pairs: [number, number][] = [];
  let i = 0;
  for (let j = 0; j < b.length;) {
    const c = n.cls[b[j]!]!;
    let j2 = j + 1;
    while (j2 < b.length && n.cls[b[j2]!] === c) j2++, count.work++;
    while (i < a.length && w.cls[a[i]!]! < c) i++, count.work++;
    let i2 = i;
    while (i2 < a.length && w.cls[a[i2]!] === c) i2++, count.work++;
    if (j2 - j === 1 && i2 - i === 1) pairs.push([a[i]!, b[j]!]);
    else if (i2 > i) tie(a.subarray(i, i2), b.subarray(j, j2));
    i = i2;
    j = j2;
  }
  pairs.sort((x, y) => w.weight[y[0]]! - w.weight[x[0]]! || x[0] - y[0]);
  // What a matched pair of components places, paired (iteratively: a deep chain is no stack).
  const stack = new Ints();
  const descend = () => {
    while (stack.n) {
      const j = stack.a[--stack.n]!, i = stack.a[--stack.n]!;
      const key = (keys: readonly NodeKeys[], cls: Float64Array, k: number) => {
        const p = keys[k]!.place!;
        return `${p.kind}\u0000${cls[p.target] ?? -1}\u0000${p.transform}`;
      };
      const side = (keys: readonly NodeKeys[], kids: { at: Int32Array; list: Int32Array }, m: Int32Array,
        cls: Float64Array, d: number) => {
        const rows: { k: number; key: string }[] = [];
        for (let q = kids.at[d]!; q < kids.at[d + 1]!; q++) {
          const k = kids.list[q]!;
          if (m[k]! < 0 && keys[k]!.place!.target >= 0) rows.push({ k, key: key(keys, cls, k) });
        }
        count.work += rows.length;
        return rows.sort((x, y) => cmp(x.key, y.key));
      };
      const ra = side(was, wasKids, wasMatch, w.cls, i), rb = side(now, nowKids, nowMatch, n.cls, j);
      let x = 0;
      for (let y = 0; y < rb.length;) {
        const k = rb[y]!.key;
        let y2 = y + 1;
        while (y2 < rb.length && rb[y2]!.key === k) y2++;
        while (x < ra.length && cmp(ra[x]!.key, k) < 0) x++;
        let x2 = x;
        while (x2 < ra.length && ra[x2]!.key === k) x2++;
        count.work += y2 - y + x2 - x;
        if (y2 - y === 1 && x2 - x === 1) {
          const ci = ra[x]!.k, cj = rb[y]!.k;
          match(ci, cj, 3);
          const ti = was[ci]!.place!.target, tj = now[cj]!.place!.target;
          if (wasMatch[ti]! < 0 && nowMatch[tj]! < 0 && w.cls[ti]! >= 0 && w.cls[ti] === n.cls[tj]) {
            match(ti, tj, 3);
            stack.push(ti);
            stack.push(tj);
          }
        } else if (x2 > x) tie(ra.slice(x, x2).map((r) => r.k), rb.slice(y, y2).map((r) => r.k));
        x = x2;
        y = y2;
      }
    }
  };
  for (const [pi, pj] of pairs) {
    if (wasMatch[pi]! >= 0 || nowMatch[pj]! >= 0) continue;
    match(pi, pj, 3);
    stack.push(pi);
    stack.push(pj);
    descend();
  }
  // Upward: from each definition matched (by any tier so far), the unmatched containers placing it on each side.
  const wasUses = placementsBy(was, 'target'), nowUses = placementsBy(now, 'target');
  let frontier = new Ints();
  for (let j = 0; j < now.length; j++) if (now[j]!.def && nowMatch[j]! >= 0) frontier.push(j);
  // A container's children as what they place as matched (the earlier side's index) with their kind, sorted.
  const placed = (keys: readonly NodeKeys[], kids: { at: Int32Array; list: Int32Array }, d: number,
    toWas: (t: number) => number) => {
    const out = new Float64Array(kids.at[d + 1]! - kids.at[d]!);
    let k = 0;
    for (let q = kids.at[d]!; q < kids.at[d + 1]!; q++) {
      const p = keys[kids.list[q]!]!.place!, t = p.target >= 0 ? toWas(p.target) : -1;
      out[k++] = t >= 0 ? t * 2 + (p.kind === 'o' ? 1 : 0) : -1;
    }
    count.work += out.length;
    return out.sort();
  };
  // A definition's distinct unmatched containers on one side, ascending.
  const parentsOf = (keys: readonly NodeKeys[], uses: { at: Int32Array; list: Int32Array }, m: Int32Array,
    d: number) => {
    const out = new Ints();
    for (let u = uses.at[d]!; u < uses.at[d + 1]!; u++) {
      const p = keys[uses.list[u]!]!.place!.parent;
      if (p >= 0 && m[p]! < 0) out.push(p);
    }
    const v = out.view().sort();
    let k = 0;
    for (let r = 0; r < v.length; r++) if (r === 0 || v[r] !== v[r - 1]) v[k++] = v[r]!;
    count.work += v.length;
    return v.subarray(0, k);
  };
  const budget = UPWARD_WORK_PER_NODE * (was.length + now.length);
  let spent = 0;
  while (frontier.n) {
    const cand = new Ints();
    for (let f = 0; f < frontier.n; f++) {
      const j = frontier.a[f]!;
      const pns = parentsOf(now, nowUses, nowMatch, j), pws = parentsOf(was, wasUses, wasMatch, nowMatch[j]!);
      spent += pns.length + pws.length;
      if (spent + cand.n / 2 + pns.length * pws.length > budget) return true;
      for (const pn of pns) for (const pw of pws) cand.push(pn), cand.push(pw);
    }
    count.work += cand.n / 2;
    spent += cand.n / 2;
    // Each (now, earlier) candidate once, judged: more than half of each side's children shared.
    const m = cand.n / 2, idx = Int32Array.from({ length: m }, (_, k) => k);
    const c = cand.a;
    idx.sort((x, y) => c[2 * x]! - c[2 * y]! || c[2 * x + 1]! - c[2 * y + 1]!);
    // The round's cost judged before it's begun: each distinct pair's children on both sides.
    for (let k = 0; k < m; k++) {
      const x = idx[k]!;
      if (k > 0 && c[2 * x] === c[2 * idx[k - 1]!] && c[2 * x + 1] === c[2 * idx[k - 1]! + 1]) continue;
      spent += nowKids.at[c[2 * x]! + 1]! - nowKids.at[c[2 * x]!]! + wasKids.at[c[2 * x + 1]! + 1]!
        - wasKids.at[c[2 * x + 1]!]!;
    }
    count.work += m;
    if (spent > budget) return true;
    const good = new Ints();
    for (let k = 0; k < m; k++) {
      const x = idx[k]!;
      if (k > 0 && c[2 * x] === c[2 * idx[k - 1]!] && c[2 * x + 1] === c[2 * idx[k - 1]! + 1]) continue;
      const pn = c[2 * x]!, pw = c[2 * x + 1]!;
      const sn = placed(now, nowKids, pn, (t) => nowMatch[t]!), sw = placed(was, wasKids, pw, (t) => t);
      let shared = 0;
      for (let p = 0, q = 0; p < sn.length && q < sw.length;) {
        count.work++;
        if (sn[p]! < 0) p++;
        else if (sn[p] === sw[q]) shared++, p++, q++;
        else if (sn[p]! < sw[q]!) p++;
        else q++;
      }
      if (2 * shared > sn.length && 2 * shared > sw.length) good.push(pn), good.push(pw);
    }
    // Unique both ways: a container in one good pair only, on each side; the others ties.
    const g = good.a, gm = good.n / 2;
    const countOf = (side: 0 | 1) => {
      const o = Int32Array.from({ length: gm }, (_, k) => k).sort((x, y) => g[2 * x + side]! - g[2 * y + side]!);
      const once = new Uint8Array(gm);
      for (let k = 0; k < gm;) {
        let k2 = k + 1;
        while (k2 < gm && g[2 * o[k2]! + side] === g[2 * o[k]! + side]) k2++;
        if (k2 - k === 1) once[o[k]!] = 1;
        k = k2;
      }
      count.work += gm;
      return once;
    };
    const onceNow = countOf(0), onceWas = countOf(1);
    const nextFrontier = new Ints();
    for (let k = 0; k < gm; k++) {
      const pn = g[2 * k]!, pw = g[2 * k + 1]!;
      if (onceNow[k] && onceWas[k]) {
        match(pw, pn, 3);
        nextFrontier.push(pn);
      } else tie([pw], [pn]);
    }
    frontier = nextFrontier;
  }
  return false;
}
