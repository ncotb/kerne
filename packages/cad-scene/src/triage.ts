// Triage of one part's mesh under a target, as a job a pool's worker runs (kerne-workers' triage job): crit-triangles'
// expected counts made there by tess-kerne's size metric (the caller's `count`, which cad-scene can't import), then
// every face classed. Plain data in and out, so it crosses a worker's boundary.

import { type Criterion, classifyAll, type ClassifyContext, type FaceClass, type FaceClasses, type Target }
  from './targets.ts';
import type { FaceRecords, TessellationRequest } from './tessellator.ts';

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
}

/** Counts a part's faces' expected triangles: tess-kerne's expectedCountsJob where a worker has it. */
export type CountExpected = (req: TriageRequest) => Promise<TriageCounts>;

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
  return { faces, counts, ...(expected ? { expected } : {}) };
}
