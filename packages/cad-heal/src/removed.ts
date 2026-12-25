// The faces healing removed from a part (a sliver, a fin, a flat piece, a face merged away), by id: what a scene's
// per-face data keyed by face id (Part.faceMaterials, an override's) must drop, so nothing names a face the healed
// model lacks. Taken from the ids, not from each fix's record, so it covers every removal, said or not.

import type { BrepData } from '@ncotb/cad-brep';

/**
 * The ids of `given`'s faces that `healed` has no face with, ascending, each once; faces without an id (0) left out.
 * By two sorted copies of the id columns, so near linear at any size.
 */
export function facesRemoved(given: BrepData, healed: BrepData): number[] {
  const a = Uint32Array.from(given.face.id).sort(), b = Uint32Array.from(healed.face.id).sort(), out: number[] = [];
  for (let i = 0, j = 0; i < a.length; i++) {
    const x = a[i]!;
    if (!x || (i && a[i - 1] === x)) continue;
    while (j < b.length && b[j]! < x) j++;
    if (j < b.length && b[j] === x) continue;
    out.push(x);
  }
  return out;
}

/** Whether face id `face` is in `removed` (ascending, as facesRemoved gives), by a binary search. */
export function faceRemoved(removed: readonly number[], face: number): boolean {
  let lo = 0, hi = removed.length;
  while (lo < hi) {
    const m = (lo + hi) >>> 1;
    if (removed[m]! < face) lo = m + 1;
    else hi = m;
  }
  return removed[lo] === face;
}
