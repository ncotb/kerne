// Triage of one part's mesh under a target, as a job a pool's worker runs (kerne-workers' triage job): crit-triangles'
// expected counts made there by tess-kerne's size metric (the caller's `count`, which cad-scene can't import), then
// every face classed. Plain data in and out, so it crosses a worker's boundary.

import { type Criterion, classifyAll, type ClassifyContext, type FaceClass, type FaceClasses, type Target }
  from './targets.ts';
import type { FaceRecords, TessellationRequest, TessellationResult } from './tessellator.ts';

/** The part's model and the parameters its mesh was made under: what its expected counts are counted for. */
export type TriageRequest = Pick<TessellationRequest, 'data' | 'analysis' | 'linearDeflection' | 'angularDeflection'
  | 'edgeAngularDeflection' | 'minAngle' | 'maxEdge' | 'elementaryStretchCap' | 'elementaryWidthSize'
  | 'freeFormStretchCap' | 'elementaryStretchBudget' | 'freeFormStretchBudget'>;

/** Each counted face's id and expected triangles, in the same order (tess-kerne's ExpectedCounts). */
export interface TriageCounts {
  /** The counted faces' entity ids. */
  entityId: Float64Array;
  /** Their expected triangles. */
  count: Float64Array;
}

/** What triagePart takes. */
export interface TriageInput {
  /** The part's model and its mesh's parameters. */
  request: TriageRequest;
  /** The mesh's face records (TessellationResult.records). */
  records: FaceRecords;
  /** The target classing it. */
  target: Target;
  /** The deflections it's judged against (classify's). */
  context: Pick<ClassifyContext, 'linearDeflection' | 'angularDeflection'>;
  /** Counts the mesh's own backend reported for these parameters (tess-kerne's), taken instead of counting again. */
  reported?: TriageCounts;
}

/** What triagePart returns. */
export interface TriageOutput {
  /** Each face of the records classed, in the records' order. */
  faces: FaceClasses[];
  /** Faces per criterion and class. */
  counts: Record<Criterion, Record<FaceClass, number>>;
  /** The expected counts the faces were classed by (none where nothing counted them). */
  expected?: TriageCounts;
  /** Where `expected` came from. */
  expectedFrom: ExpectedFrom;
}

/**
 * Where triage's expected counts came from: the backend's reported counts (those it capped its mesh by),
 * counted for triage (a pool's triage job, tess-kerne's expectedCountsJob), or none (crit-triangles then by the
 * records' own).
 */
export type ExpectedFrom = 'reported' | 'counted' | 'none';

/** Counts a part's faces' expected triangles: tess-kerne's expectedCountsJob where a worker has it. */
export type CountExpected = (req: TriageRequest) => Promise<TriageCounts>;

/**
 * Where a part is triaged: a pool's triage job (triagePart in a worker, counting there), or triagePart on this thread
 * without a count (the backend's reported counts, else the records' own).
 */
export type Triage = (input: TriageInput) => Promise<TriageOutput>;

/** A request's fields triage counts under. */
export function triageRequestOf(req: TessellationRequest): TriageRequest {
  const out: TriageRequest = { data: req.data, linearDeflection: req.linearDeflection,
    angularDeflection: req.angularDeflection };
  const keys = ['analysis', 'edgeAngularDeflection', 'minAngle', 'maxEdge', 'elementaryStretchCap',
    'elementaryWidthSize', 'freeFormStretchCap', 'elementaryStretchBudget', 'freeFormStretchBudget'] as const;
  for (const k of keys) if (req[k] !== undefined) (out as Record<string, unknown>)[k] = req[k];
  return out;
}

/** The expected counts a result's backend reported (TessellationResult.reported's, 0 meaning none); none: undefined. */
export function reportedCounts(r: Pick<TessellationResult, 'reported'>): TriageCounts | undefined {
  const had = (r.reported ?? []).filter((x) => x.expected > 0);
  if (!had.length) return undefined;
  return { entityId: Float64Array.from(had, (x) => x.entityId), count: Float64Array.from(had, (x) => x.expected) };
}

/**
 * One part's faces classed under `input.target`, crit-triangles by expected counts: the backend's reported ones where
 * given, else `count`'s; with neither, the records' own (until they're removed).
 */
export async function triagePart(input: TriageInput, count?: CountExpected): Promise<TriageOutput> {
  const expected = input.reported ?? (count ? await count(input.request) : undefined);
  let byId: Map<number, number> | undefined;
  if (expected) {
    byId = new Map();
    for (let k = 0; k < expected.entityId.length; k++) byId.set(expected.entityId[k]!, expected.count[k]!);
  }
  const { faces, counts } = classifyAll(input.records, input.target,
    { ...input.context, ...(byId ? { expected: byId } : {}) });
  const expectedFrom: ExpectedFrom = input.reported ? 'reported' : expected ? 'counted' : 'none';
  return { faces, counts, ...(expected ? { expected } : {}), expectedFrom };
}
