// Ids back to their sources: a copy's fresh id (the builder's baked copies, rule 12's second halves, healing's split
// pieces) to the source id it copies, by the copy table; consumers that show or report ids (picking, diagnostics)
// show the source's, while rows keep their own ids apart.
import type { BrepData } from './data.ts';

/**
 * A function from a model's ids to their sources': a fresh id in the copy table to the source id it copies, any other
 * id to itself. A sort of the table, no hash (a part's copies can be many).
 */
export function brepSourceOf(d: BrepData): (id: number) => number {
  const n = d.copy.id.length, order = new Uint32Array(n);
  for (let k = 0; k < n; k++) order[k] = k;
  order.sort((a, b) => d.copy.id[a]! - d.copy.id[b]!);
  const ids = Uint32Array.from(order, (k) => d.copy.id[k]!), source = Uint32Array.from(order, (k) => d.copy.source[k]!);
  return (id) => {
    let lo = 0, hi = n;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (ids[mid]! < id) lo = mid + 1; else hi = mid;
    }
    return lo < n && ids[lo] === id ? source[lo]! : id;
  };
}
