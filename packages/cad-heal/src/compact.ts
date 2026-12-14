// compactCurves: every curve row nothing references dropped, as cad-brep's builder's `finish` drops them (its rule 13),
// so a healed model is canonical: a rebuild through JSON gives its bytes. References are the builder's: edges'
// curves, coedges' p-curves, curve items, surfaces' swept curves and directrices (every surface's), and from those
// curves their bases and segments. The rows kept keep their order, and each row's pool data is its slice from its
// offsets to the next row's, so the pools must be in row order (the builder writes them so, and ModelEdit appends).

import { type BrepData, type ColumnSpec, CURVE_KIND, ITEM_KIND, rowCount, SURFACE_CURVES, writeBrep } from
  '@ncotb/cad-brep';

/** The curve rows a curve row references (a trimmed or offset curve's basis, a composite's segments). */
function bases(m: BrepData, k: number): number[] {
  const I = m.pool.curveInt, at = m.curve.int[k]!;
  switch (m.curve.kind[k]) {
    case CURVE_KIND.trimmed: case CURVE_KIND.offset: return [I[at]!];
    case CURVE_KIND.composite: return Array.from({ length: I[at]! }, (_, j) => I[at + 2 + 3 * j]!);
    default: return [];
  }
}

/** The model without its unreferenced curve rows (itself where there are none), references renumbered. */
export function compactCurves(m: BrepData): BrepData {
  const n = rowCount(m, 'curve');
  if (!n) return m;
  const live = new Uint8Array(n), stack: number[] = [];
  const reach = (k: number) => {
    if (k >= 0 && !live[k]) live[k] = 1, stack.push(k);
  };
  for (const k of m.coedge.pcurve) reach(k);
  for (const k of m.edge.curve) reach(k);
  for (let k = 0; k < rowCount(m, 'item'); k++) if (m.item.kind[k] === ITEM_KIND.curve) reach(m.item.ref[k]!);
  const sInts = m.pool.surfaceInt;
  for (let k = 0; k < rowCount(m, 'surface'); k++) {
    for (const j of SURFACE_CURVES[m.surface.kind[k]!] ?? []) reach(sInts[m.surface.int[k]! + j]!);
  }
  while (stack.length) for (const b of bases(m, stack.pop()!)) reach(b);
  if (live.every(Boolean)) return m;
  const R = m.pool.curveReal, I = m.pool.curveInt;
  const realEnd = (k: number) => k + 1 < n ? m.curve.real[k + 1]! : R.length;
  const intEnd = (k: number) => k + 1 < n ? m.curve.int[k + 1]! : I.length;
  const to = new Int32Array(n).fill(-1);
  let kept = 0, nr = 0, ni = 0;
  for (let k = 0; k < n; k++) {
    if (realEnd(k) < m.curve.real[k]! || intEnd(k) < m.curve.int[k]!) {
      throw new Error(`cad-heal: curve row ${k}'s pool data not after row ${k - 1}'s`);
    }
    if (!live[k]) continue;
    to[k] = kept++, nr += realEnd(k) - m.curve.real[k]!, ni += intEnd(k) - m.curve.int[k]!;
  }
  const kind = new Uint8Array(kept), dim = new Uint8Array(kept), id = new Uint32Array(kept);
  const real = new Int32Array(kept), int = new Int32Array(kept), reals = new Float64Array(nr);
  const ints = new Int32Array(ni);
  let r = 0, i = 0;
  for (let k = 0; k < n; k++) {
    const j = to[k]!;
    if (j < 0) continue;
    kind[j] = m.curve.kind[k]!, dim[j] = m.curve.dim[k]!, id[j] = m.curve.id[k]!, real[j] = r, int[j] = i;
    reals.set(R.subarray(m.curve.real[k]!, realEnd(k)), r);
    ints.set(I.subarray(m.curve.int[k]!, intEnd(k)), i);
    if (kind[j] === CURVE_KIND.trimmed || kind[j] === CURVE_KIND.offset) ints[i] = to[ints[i]!]!;
    else if (kind[j] === CURVE_KIND.composite) {
      for (let s = 0; s < ints[i]!; s++) ints[i + 2 + 3 * s] = to[ints[i + 2 + 3 * s]!]!;
    }
    r += realEnd(k) - m.curve.real[k]!, i += intEnd(k) - m.curve.int[k]!;
  }
  const renumbered = (xs: Int32Array, which?: (k: number) => boolean) =>
    Int32Array.from(xs, (k, at) => (k >= 0 && (!which || which(at)) ? to[k]! : k));
  const surfaceInt = sInts.slice();
  for (let k = 0; k < rowCount(m, 'surface'); k++) {
    for (const j of SURFACE_CURVES[m.surface.kind[k]!] ?? []) {
      const at = m.surface.int[k]! + j;
      surfaceInt[at] = to[surfaceInt[at]!]!;
    }
  }
  const columns: Record<string, ArrayLike<number>> = {
    'curve.kind': kind, 'curve.dim': dim, 'curve.real': real, 'curve.int': int, 'curve.id': id,
    'pool.curveReal': reals, 'pool.curveInt': ints, 'pool.surfaceInt': surfaceInt,
    'coedge.pcurve': renumbered(m.coedge.pcurve), 'edge.curve': renumbered(m.edge.curve),
    'item.ref': renumbered(m.item.ref, (k) => m.item.kind[k] === ITEM_KIND.curve),
  };
  return writeBrep((c: ColumnSpec) => columns[`${c.table}.${c.column}`]
    ?? (m as unknown as Record<string, Record<string, ArrayLike<number>>>)[c.table]![c.column]!);
}
