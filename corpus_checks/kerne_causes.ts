// Reading tess-kerne's failed faces and kept defects as data, for the checks that classify the faces ours fails
// (kerne_corpus.ts, coverage_corpus.ts, kerne_models.ts, kerne_cases.ts): tess-kerne's own readers (its causes.ts),
// which the viewer shares; which causes say the input is beyond repair (the user's rule,
// packages/tess-kerne/docs/dev-notes.md), not our failure; and a thrown error's class by the pool's code.
import { type Diagnostic, type FaceDefect, hasCode, poolErrorIs } from '../packages/cad-scene/src/index.ts';

export { failedCauses, failedKinds, keptDefects } from '../packages/tess-kerne/src/causes.ts';

/**
 * Each failed face's id to what its cause tallies by: its status and kind from mesh.causes' data ("status: kind",
 * "(no kind)" where none is given), never the cause's words.
 */
export function failedCauseKeys(r: { readonly diagnostics: readonly Diagnostic[] }): Map<number, string> {
  const out = new Map<number, string>();
  for (const x of r.diagnostics) {
    if (!hasCode(x, 'mesh.causes')) continue;
    for (const c of x.data.causes) out.set(c.face, `${c.status}: ${c.kind ?? '(no kind)'}`);
  }
  return out;
}

/** A failed face's cause as mesh.causes gives it in data: its status, and its kind where one is given. */
export interface CauseData {
  /** The face's status. */
  status: string;
  /** The cause's kind (tess-kerne's FaceCause by name), absent where none is given. */
  kind?: string;
}

/** Each failed face's id to its cause's status and kind, from mesh.causes' data (the last entry where several). */
export function failedCauseData(r: { readonly diagnostics: readonly Diagnostic[] }): Map<number, CauseData> {
  const out = new Map<number, CauseData>();
  for (const x of r.diagnostics) {
    if (!hasCode(x, 'mesh.causes')) continue;
    for (const c of x.data.causes) out.set(c.face, c.kind === undefined ? { status: c.status }
      : { status: c.status, kind: c.kind });
  }
  return out;
}

/** The faces kept with defects, as data: the result's `defects`, else its mesh.keptDefects diagnostics'. */
export const defectsOf = (r: { readonly diagnostics: readonly Diagnostic[]; readonly defects?: readonly FaceDefect[] }):
  readonly FaceDefect[] => r.defects
  ?? r.diagnostics.flatMap((x) => (hasCode(x, 'mesh.keptDefects') ? x.data.defects : []));

/** Cause kinds (tess-kerne's FaceCause by name, as failedKinds gives them) beyond repair. */
export const BEYOND_REPAIR: ReadonlySet<string> = new Set(['edgeOffSurface']);
/** Whether a face's cause kind says its input is beyond repair. */
export const beyondRepair = (kind: string | undefined) => kind !== undefined && BEYOND_REPAIR.has(kind);

/**
 * A thrown error's class, by its code (kerne-workers' PoolError, cad-scene's TessellationError): a limit on CPU time,
 * on wall time, a worker lost or a backend's trap, or anything else (a backend's or job's error, the pool disposed, an
 * error without a code).
 */
export type Thrown = 'cpuTimeout' | 'timeout' | 'crash' | 'error';
export const thrownClass = (e: unknown): Thrown => poolErrorIs(e, 'cpuTimeout') ? 'cpuTimeout'
  : poolErrorIs(e, 'timeout') ? 'timeout' : poolErrorIs(e, 'workerLost', 'trap') ? 'crash' : 'error';
