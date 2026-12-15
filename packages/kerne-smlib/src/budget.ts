// The part's memory budget for SMLib, which has no point cap of its own and runs out of memory inside one call for a
// shell: the part's memory estimated before meshing from the expected triangles the request carries (tess-kerne's
// counts from its own meshing of the part, which FallbackTessellator passes on: TessellationRequest's
// expectedTriangles), scaled to SMLib's by surface kind and to bytes. Past the budget the part's linear deflection
// is coarsened once, by the 1/d rule, or the part refused where even the coarsest deflection (a hundredth of the
// part's size) wouldn't fit by that rule. A part without a count for every face and surface item has no budget.

import { type BrepData, ITEM_KIND, SURFACE_KIND } from '@ncotb/cad-brep';
import type { Diagnostic, ExpectedTriangles, TessellationRequest } from '@ncotb/cad-scene';
import { coded } from '@ncotb/cad-scene';

/** WebAssembly's 4 GB less half a GB, as tess-kerne's default (its tess_kerne_api.cpp). */
export const DEFAULT_MEMORY_BUDGET = 3.5 * 2 ** 30;

/**
 * The bytes SMLib's module holds at a part's peak, over what it holds after init, per triangle of the estimate (each
 * face's expected triangles times its kind's ratio, which is what it multiplies): the largest measured on the parts
 * of 100 MB or more of a sample of the corpus (39 files, the medium profile: dev-notes.md), rounded up, so the
 * estimate errs high. Per SMLib triangle it would be lower; the estimate's own spread per part needs the margin.
 */
export const BYTES_PER_TRIANGLE = 14000;

/**
 * SMLib's triangles per tess-kerne expected triangle, by surface kind (cad-brep's SURFACE_KIND): each kind's sum over
 * the same sample's faces (2,207 parts, the medium profile: dev-notes.md); kinds it had none of, and faces without
 * a kind, UNMEASURED_RATIO.
 */
export const KIND_RATIO: Partial<Record<number, number>> = {
  [SURFACE_KIND.plane]: 1.26, [SURFACE_KIND.cylinder]: 1.37, [SURFACE_KIND.cone]: 1.11, [SURFACE_KIND.sphere]: 2.79,
  [SURFACE_KIND.torus]: 1.93, [SURFACE_KIND.bspline]: 1.76, [SURFACE_KIND.extrusion]: 0.51,
  [SURFACE_KIND.revolution]: 1.65,
};

/** The ratio of a kind KIND_RATIO doesn't have: its largest, so an unmeasured kind errs high. */
export const UNMEASURED_RATIO = Object.values(KIND_RATIO).reduce<number>((a, b) => Math.max(a, b ?? 0), 0);

/** The coarsest linear deflection the budget may ask for, as a fraction of the part's size. */
export const COARSEST = 0.01;

/**
 * The deflection's growth past the 1/d rule's fit: triangles go a little slower than 1/d where the boundary's
 * samples count, so a little coarser.
 */
const MARGIN = 1.05;

/** How SMLib meshes a request under the part's memory budget (planBudget). */
export interface BudgetPlan {
  /** The linear deflection to mesh at: the request's, or coarser. */
  linearDeflection: number;
  /** The estimate (bytes) at it; 0 where none was made. */
  estimate: number;
  /** smlib.memoryCoarsened (a warning) or smlib.memoryRefused (an error: mesh nothing); none where it fits as asked. */
  diagnostic?: Diagnostic;
  /** True where the part is refused: nothing is meshed, and the result holds only `diagnostic`. */
  refused?: boolean;
}

/**
 * Each face's and surface item's surface kind (cad-brep's SURFACE_KIND) by the id tess-kerne counts it under: a face's
 * own; a surface item's, else its surface's (tess_kerne_api.cpp's SurfaceFaces).
 */
export function surfaceKinds(m: BrepData): Map<number, number> {
  const kinds = new Map<number, number>();
  for (let f = 0; f < m.face.id.length; f++) kinds.set(m.face.id[f]!, m.surface.kind[m.face.surface[f]!]!);
  for (let i = 0; i < m.item.kind.length; i++) {
    if (m.item.kind[i] !== ITEM_KIND.surface) continue;
    const s = m.item.ref[i]!;
    kinds.set(m.item.id[i] || m.surface.id[s]!, m.surface.kind[s]!);
  }
  return kinds;
}

/**
 * The counts' bytes at the request's deflection: each face's expected triangles times its kind's ratio, times the
 * bytes a triangle; undefined where a face or surface item of `kinds` has no count (none given, NaN, or id 0).
 */
function bytesOf(e: ExpectedTriangles, kinds: ReadonlyMap<number, number>): number | undefined {
  const count = new Map<number, number>();
  for (let k = 0; k < e.entityId.length; k++) count.set(e.entityId[k]!, e.expected[k]!);
  let tris = 0;
  for (const [id, kind] of kinds) {
    const n = count.get(id);
    if (!id || n === undefined || !(n >= 0)) return undefined;
    tris += n * (KIND_RATIO[kind] ?? UNMEASURED_RATIO);
  }
  return tris * BYTES_PER_TRIANGLE;
}

/**
 * The deflection SMLib meshes `req` at under `budget` bytes (0: none), its faces' and surface items' kinds `kinds`
 * (surfaceKinds): the request's where its estimate fits, or where it has no count for each of them; else coarser by
 * how far the estimate is over (expected triangles go about as 1/d where the chord height rules; MARGIN more), at
 * most the coarsest; refused where the 1/d rule puts the estimate there past the budget. One round, not estimated
 * again: where the angle rules a face's count, coarsening leaves it, and SMLib meshes past the budget.
 */
export function planBudget(req: TessellationRequest, budget: number, kinds: ReadonlyMap<number, number>):
  BudgetPlan {
  const from = req.linearDeflection, asAsked = { linearDeflection: from, estimate: 0 };
  const e = req.expectedTriangles;
  if (!(budget > 0) || !e) return asAsked;
  const bytes = bytesOf(e, kinds);
  if (bytes === undefined) return asAsked;
  if (bytes <= budget) return { linearDeflection: from, estimate: bytes };
  // (A coarsest below the request's deflection, or none known: nothing coarser, refused at the request's.)
  const coarsest = COARSEST * e.partSize;
  const lin = coarsest > from ? Math.min(coarsest, from * (bytes / budget) * MARGIN) : from;
  const at = bytes * from / lin;
  if (at <= budget) {
    return { linearDeflection: lin, estimate: at,
      diagnostic: coded('warning', 'smlib.memoryCoarsened', { budget, estimate: at, from, to: lin }) };
  }
  return { linearDeflection: from, estimate: at, refused: true,
    diagnostic: coded('error', 'smlib.memoryRefused', { budget, estimate: at, linearDeflection: lin }) };
}
