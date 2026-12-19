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
