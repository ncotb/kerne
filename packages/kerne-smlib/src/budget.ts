// The part's memory budget for SMLib, which has no point cap of its own and runs out of memory inside one call for a
// shell: the part's memory estimated before meshing from tess-kerne's expected triangles (an injected
// TriangleEstimator: kerne-workers' worker's), scaled to SMLib's by surface kind and to bytes; past the budget the
// part's linear deflection grows until the estimate fits, or the part is refused where even the coarsest deflection
// (a hundredth of the part's size) doesn't fit.

import type { Diagnostic, TessellationRequest, TriangleEstimate, TriangleEstimator } from '@ncotb/cad-scene';
import { coded } from '@ncotb/cad-scene';
import { SURFACE_KIND } from '@ncotb/cad-brep';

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

/** The rounds of re-estimating at a coarser deflection before giving up on fitting. */
const ROUNDS = 6;

export interface BudgetPlan {
  /** The linear deflection to mesh at: the request's, or coarser. */
  linearDeflection: number;
  /** The estimate (bytes) at it; 0 where none was made. */
  estimate: number;
  /** smlib.memoryCoarsened (a warning) or smlib.memoryRefused (an error: mesh nothing); none where it fits as asked. */
  diagnostic?: Diagnostic;
  refused?: boolean;
}

/** An estimate's bytes: each face's expected triangles times its kind's ratio, times the bytes a triangle. */
function bytesOf(e: TriangleEstimate): number {
  let tris = 0;
  for (const f of e.faces) tris += f.expected * (KIND_RATIO[f.surfaceKind] ?? UNMEASURED_RATIO);
  return tris * BYTES_PER_TRIANGLE;
}

/**
 * The deflection SMLib meshes `req` at under `budget` bytes (0: none): the request's where its estimate fits, or
 * where the part can't be estimated; else coarser, each round growing it by how far the estimate is over (expected
 * triangles go about as 1/d where the chord height rules; 5 % more, to fit in one round where they go a little
 * slower), at most the coarsest, until it fits; else refused.
 */
export async function planBudget(req: TessellationRequest, budget: number, estimate: TriangleEstimator):
  Promise<BudgetPlan> {
  const from = req.linearDeflection, asAsked = { linearDeflection: from, estimate: 0 };
  if (!(budget > 0)) return asAsked;
  const first = await estimate(req);
  if (!first) return asAsked;
  let lin = from, bytes = bytesOf(first);
  if (bytes <= budget) return { linearDeflection: from, estimate: bytes };
  // (A coarsest below the request's deflection: nothing coarser tried, refused at the request's.)
  const coarsest = COARSEST * first.partSize;
  for (let round = 0; round < ROUNDS && bytes > budget && lin < coarsest; round++) {
    lin = Math.min(coarsest, lin * (bytes / budget) * 1.05);
    const e = await estimate({ ...req, linearDeflection: lin });
    if (!e) return asAsked;
    bytes = bytesOf(e);
  }
  if (bytes <= budget) {
    return { linearDeflection: lin, estimate: bytes,
      diagnostic: coded('warning', 'smlib.memoryCoarsened', { budget, estimate: bytes, from, to: lin }) };
  }
  return { linearDeflection: from, estimate: bytes, refused: true,
    diagnostic: coded('error', 'smlib.memoryRefused', { budget, estimate: bytes, linearDeflection: lin }) };
}
