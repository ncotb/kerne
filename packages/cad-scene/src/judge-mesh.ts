// A mesh not made here (a file's: Part.meshesFromFile) given its triage records, as a backend's result gets them: each
// face's row measured against the part's model where it has one (the area oracle's areas, the mesh judge's distance
// and angle, the part's size by cad-geom, the edges wound against another face's), the shell check's defect faces
// beside them. Its time grows with the mesh, so with a pool it runs in the pool's workers (judgeMeshJob, poolJudge),
// whose threads have the area oracle, the mesh judge and cad-geom loaded; without one, on the calling thread
// (judgeMeshHere), which must have them too. Classing the records (triage) and withholding stay the caller's.

import { type BrepData, openBrep } from '@ncotb/cad-brep';
import { oracleMeasures } from './area-oracle.ts';
import type { Diagnostic, Mesh } from './scene.ts';
import type { PlainMesh } from './thin-mesh.ts';
import { shellDefects } from './manifold.ts';
import { sourceBrepHash } from './brep-hash.ts';
import { faceRecords, partSizeHere, recordAcross } from './records.ts';
import type { FaceRecords, TessellationResult, WorkMeter } from './tessellator.ts';

/** What a judge request is given: the mesh, the part's model where it has one, and the deflection to judge at. */
export interface JudgeMeshRequest {
  /** The part's B-rep model (its buffer's bytes); none for a part without one (the mesh is the shape). */
  model?: Uint8Array;
  /** The model's analysis buffer (cad-brep's analysis-layout.ts), where it has one: the area oracle reads it. */
  analysis?: Uint8Array;
  /** The mesh, with plain arrays (fatMesh): its faces' `source` the model's face ids. */
  mesh: Pick<PlainMesh, 'origin' | 'positions' | 'normals' | 'indices' | 'faces' | 'edges' | 'edgePositions'
    | 'splitOf' | 'splitOfBy'>;
  /**
   * The linear deflection the records are measured at (crit-area's slack for the chords' bulge, as for a backend's
   * mesh its request's): the mesh's own (`Mesh.tessParams`) where it has one, else the one in effect.
   */
  deflection: number;
  /**
   * The angular deflection, radians, the mesh judge leaves crit-angle's loose corners out by (MeshJudge.judge's
   * `angle`): the mesh's own (`Mesh.tessParams`) where it has one, else the one in effect; absent, none left out.
   */
  angularDeflection?: number;
}

/** A judged mesh: its records, and the faces at a defect of its closed shells (shellDefects; none without a model). */
export interface JudgedMesh {
  /** Each face's triage record. */
  records: FaceRecords;
  /** The faces (ids, ascending) at a defect of the model's closed shells (shellDefects); empty without a model. */
  defectFaces: number[];
  /** What measuring it said (`pool.recordInputsFailed` where cad-geom gave no part size). */
  diagnostics: Diagnostic[];
  /** The model and analysis it was judged against (Mesh.sourceBrepHash); judgeMeshJob's, where it was given a model. */
  sourceBrepHash?: string;
}

/**
 * The request's mesh judged here, on model `d` where it has one: a row for every face of the model (a face the mesh
 * has no triangles for, 0 triangles, crit-complete's error) and every face of the mesh, measured as a pool's worker
 * measures a backend's result (faceRecords with the part's size, then recordAcross); without a model, the faces' own
 * checks, distance and angle not applicable.
 */
export function judgeMeshHere(d: BrepData | undefined, req: JudgeMeshRequest): JudgedMesh {
  const m = req.mesh;
  const r: TessellationResult = { origin: m.origin, positions: m.positions, indices: m.indices,
    splitOfBy: m.splitOfBy ?? 'position', diagnostics: [],
    faces: m.faces.map((f) => ({ entityId: f.source, start: f.start, count: f.count })),
    ...(m.normals ? { normals: m.normals } : {}), ...(m.splitOf ? { splitOf: m.splitOf } : {}),
    ...(m.edges && m.edgePositions ? { edgePositions: m.edgePositions, edges: m.edges.map((e) => ({
      entityId: e.source, start: e.start, count: e.count, kind: e.kind,
      ...(e.dihedral !== undefined ? { dihedral: e.dihedral } : {}) })) } : {}),
    ...(d ? { oracle: oracleMeasures(d, req.analysis) } : {}) };
  const diagnostics: Diagnostic[] = [];
  const partSize = d ? partSizeHere(d, diagnostics) : undefined;
  let records = faceRecords({ linearDeflection: req.deflection, ...(req.angularDeflection !== undefined
    ? { angularDeflection: req.angularDeflection } : {}) }, r, d, partSize !== undefined ? { partSize } : {});
  if (d) records = recordAcross(records, d, r);
  const defectFaces = d ? shellDefects(d, r).faces.map(([f]) => f).sort((x, y) => x - y) : [];
  return { records, defectFaces, diagnostics };
}

/**
 * judgeMeshHere as a pool's job (kerne-workers' `run`): the request's model opened in the worker, and named
 * (`sourceBrepHash`) where it's given one.
 */
export async function judgeMeshJob(req: JudgeMeshRequest): Promise<JudgedMesh> {
  const j = judgeMeshHere(req.model ? openBrep(req.model) : undefined, req);
  return req.model ? { ...j, sourceBrepHash: await sourceBrepHash(req.model, req.analysis) } : j;
}

/** What poolJudge needs of a pool: kerne-workers' KernePool, its `run` and its limits. */
export interface JudgeRunner {
  /** Runs `job` on `input` in a worker (KernePoolBase's run). */
  run<T>(job: { module: string; export: string }, input: unknown,
    opts?: { meter?: WorkMeter; timeoutMs?: number; cpuTimeoutMs?: number }): Promise<T>;
  /** Its requests' limit on wall time (ms, 0 none), which a judging runs under too. */
  readonly timeoutMs?: number;
  /** Its requests' limit on CPU time (ms, 0 none), which a judging runs under too. */
  readonly cpuTimeoutMs?: number;
}

/**
 * Judges meshes somewhere (judgeMeshJob's work, the same output); rejects where it fails or times out there (the
 * mesh then unjudged: never judged on the calling thread instead).
 */
export type MeshJudger = (req: JudgeMeshRequest, meter?: WorkMeter) => Promise<JudgedMesh>;

/**
 * A MeshJudger running judgeMeshJob in `pool`'s workers under the pool's limits; `module` the specifier the workers
 * import cad-scene by (as poolTidier's). Its errors are the pool's PoolErrors.
 */
export function poolJudge(pool: JudgeRunner, module: string): MeshJudger {
  const job = { module, export: 'judgeMeshJob' };
  return (req, meter) => pool.run<JudgedMesh>(job, req, { ...(meter ? { meter } : {}),
    ...(pool.timeoutMs ? { timeoutMs: pool.timeoutMs } : {}), ...(pool.cpuTimeoutMs ? { cpuTimeoutMs:
    pool.cpuTimeoutMs } : {}) });
}
