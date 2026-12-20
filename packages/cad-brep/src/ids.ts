// Fresh ids for rows made without one: every row of a table with an id column whose id is 0 (a row no source entity
// stands behind: a poly loop's side, a curve-bounded surface's vertices and coedges, healing's vertices and fitted
// p-curves) given the next id above every id the model has, its copy table's included, so it takes no source entity's
// id nor any other row's; except an item of a body, curve, surface or face, which takes its row's id (as an importer
// gives it: in STEP the item is that entity, and backends report an item by its id, else its row's). The builder
// applies it to every model it finishes and healing to every model it returns.
// The model's counter (`part.nextId`, layout.ts) is raised past every id given, so an edit that keeps it (every writer
// copies the part row) gives no id a removed row had; it saturates at 2^32 - 1 (exhausted: no more fresh ids).
// A builder keeps no ids it gave: finishing again gives the same rows the same ids, but rows added in between can move
// the fresh ids of rows in later tables (they're given in table order). A finished model's ids are in its buffer, and
// JSON and a rebuild from it keep them.
import { type BrepData, openBrep, rowCount } from './data.ts';
import { ITEM_KIND } from './layout.ts';

/** The tables whose rows have an id (layout.ts), in buffer order: the order fresh ids are given in. */
export const ID_TABLES = ['curve', 'surface', 'vertex', 'edge', 'coedge', 'loop', 'face', 'shell', 'body', 'item'] as
  const;

/** The largest id in a model: its rows' and its copy table's (ids and sources). */
export function largestId(d: BrepData): number {
  let top = 0;
  for (const t of ID_TABLES) for (const x of d[t].id) if (x > top) top = x;
  for (let k = 0; k < rowCount(d, 'copy'); k++) top = Math.max(top, d.copy.id[k]!, d.copy.source[k]!);
  return top;
}

/** The table an item of each kind refers to, for those that refer to a row with an id. */
export const ITEM_TABLE: Partial<Record<number, typeof ID_TABLES[number]>> = { [ITEM_KIND.body]: 'body',
  [ITEM_KIND.curve]: 'curve', [ITEM_KIND.surface]: 'surface', [ITEM_KIND.face]: 'face' };

/**
 * The model with every row without an id given a fresh one, in table then row order, from one above its largest id
 * (and at least its counter and `firstFreshId`, a source file's largest id + 1, so none is another entity's there),
 * its counter then the next; the model itself where none lacks one and its counter is that already; an item of a
 * row with an id that row's id (the row's own or fresh: items are the last table). `given` how many were given;
 * `left` how many stayed without, the ids having run out at 2^32 - 1 (validateBrep then says each).
 */
export function withFreshIds(d: BrepData, firstFreshId = 1): { model: BrepData; given: number; left: number } {
  let zeros = 0;
  for (const t of ID_TABLES) for (const x of d[t].id) if (!x) zeros++;
  const counter = d.part.nextId[0]!, from = Math.min(Math.max(largestId(d) + 1, firstFreshId, counter), 2 ** 32);
  if (!zeros && counter === Math.min(from, 0xffffffff)) return { model: d, given: 0, left: 0 };
  const out = openBrep(d.buffer.slice(0));
  let next = from, given = 0;
  for (const t of ID_TABLES) {
    const ids = out[t].id;
    for (let r = 0; r < ids.length; r++) {
      if (ids[r]) continue;
      const of = t === 'item' ? ITEM_TABLE[out.item.kind[r]!] : undefined;
      const own = of ? out[of].id[out.item.ref[r]!] ?? 0 : 0;
      if (own) ids[r] = own;
      else if (next > 0xffffffff) continue;
      else ids[r] = next++;
      given++;
    }
  }
  out.part.nextId[0] = Math.min(next, 0xffffffff);
  return { model: out, given, left: zeros - given };
}

/** How an edit broke the id rule (idEdits), with the row and ids it concerns. */
export type IdEditProblem =
  /** The counter went down: `before` and `after` the model's `part.nextId`. */
  | { kind: 'counterLowered'; before: number; after: number }
  /**
   * A row's id below the old counter that no row of the old model had: a removed row's id given again (or one never
   * given, which is no fresh id either).
   */
  | { kind: 'reused'; table: typeof ID_TABLES[number] | 'copy'; row: number; id: number }
  /** A row's id another table's row had in the old model: an id moved to another kind of row. */
  | { kind: 'moved'; table: typeof ID_TABLES[number]; row: number; id: number; was: typeof ID_TABLES[number] }
  /**
   * A new copy row (its id fresh) whose source no row or copy of the old model had, nor any row of the new one: a
   * fresh row said to come from nothing there was.
   */
  | { kind: 'unsourced'; row: number; id: number; source: number };

/**
 * The ways `after`, an edit of `before`, breaks the rule that edits keep ids (cad-brep's README): its counter never
 * lowered; every id a row of `after` holds either one a row of the same table held in `before` (a surviving row, or a
 * split's first piece) or fresh, at least `before`'s counter (a new row, or a split's other pieces); a copy row's id
 * one `before`'s copy table had or fresh, a fresh one's source an id of `before` or `after` (a kept copy row may name
 * a source since removed: what the copy came from stays said). An item holding the id of the row it names is left
 * out (its row's id is checked); one with any other id is held to the rule as an item, so an item keeping a row's id
 * after it names another row is said. Empty where the edit keeps the rule. By sorts of the ids, not a hash per row.
 */
export function idEdits(before: BrepData, after: BrepData): IdEditProblem[] {
  const out: IdEditProblem[] = [];
  const next = before.part.nextId[0]!, now = after.part.nextId[0]!;
  if (now < next) out.push({ kind: 'counterLowered', before: next, after: now });
  const tables = ID_TABLES;
  /** Whether a row's id is its own: every row's but an item's holding the id of the row it names. */
  const own = (d: BrepData, t: typeof ID_TABLES[number], row: number) => {
    if (t !== 'item') return true;
    const of = ITEM_TABLE[d.item.kind[row]!];
    return !of || d[of].id[d.item.ref[row]!] !== d.item.id[row];
  };
  // The old ids with their tables (a table's index in `tables`; copies as -1), sorted by id: (id * 16 + table + 1).
  const keyed = (d: BrepData, copies: boolean) => {
    let n = copies ? rowCount(d, 'copy') : 0;
    for (const t of tables) n += d[t].id.length;
    const keys = new Float64Array(n);
    let k = 0;
    tables.forEach((t, i) => { d[t].id.forEach((x, r) => { if (own(d, t, r)) keys[k++] = x * 16 + i + 1; }); });
    if (copies) for (let r = 0; r < rowCount(d, 'copy'); r++) keys[k++] = d.copy.id[r]! * 16;
    return keys.subarray(0, k).sort();
  };
  const old = keyed(before, true), fresh = keyed(after, false);
  /** The tables `id` had rows in, in `keys` (bit i + 1 table i, bit 0 a copy). */
  const holders = (keys: Float64Array, id: number): number => {
    let lo = 0, hi = keys.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (keys[mid]! < id * 16) lo = mid + 1;
      else hi = mid;
    }
    let bits = 0;
    for (let k = lo; k < keys.length && Math.floor(keys[k]! / 16) === id; k++) bits |= 1 << (keys[k]! % 16);
    return bits;
  };
  tables.forEach((t, i) => {
    const ids = after[t].id;
    for (let row = 0; row < ids.length; row++) {
      const id = ids[row]!;
      if (!id || id >= next || !own(after, t, row)) continue;
      const was = holders(old, id) >> 1;
      if (was & (1 << i)) continue;
      if (!was) out.push({ kind: 'reused', table: t, row, id });
      else out.push({ kind: 'moved', table: t, row, id, was: tables[31 - Math.clz32(was & -was)]! });
    }
  });
  for (let row = 0; row < rowCount(after, 'copy'); row++) {
    const id = after.copy.id[row]!, source = after.copy.source[row]!;
    if (id < next) {
      if (!(holders(old, id) & 1)) out.push({ kind: 'reused', table: 'copy', row, id });
    } else if (!holders(old, source) && !holders(fresh, source)) out.push({ kind: 'unsourced', row, id, source });
  }
  return out;
}
