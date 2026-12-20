// The triage job a pool's worker runs: cad-scene's triagePart with tess-kerne's expectedCountsJob counting
// crit-triangles' expected triangles where the mesh's backend reported none. A worker imports this module by its
// specifier (`@ncotb/kerne-workers/triage-job`, or the key its entry passes it by in `modules`); the calling side
// uses poolTriage (triage.ts), which doesn't import tess-kerne.

import { type TriageInput, type TriageOutput, triagePart } from '@ncotb/cad-scene';
import { expectedCountsJob } from '@ncotb/tess-kerne';

/**
 * One part's faces classed under its target, in a pool's worker (triagePart): the backend's reported counts where
 * given, else tess-kerne's, counted in this worker (kept per thread for a part judged again under the same
 * parameters). Its output's typed arrays come back transferred.
 */
export function triageJob(input: TriageInput): Promise<TriageOutput> {
  return triagePart(input, expectedCountsJob);
}
