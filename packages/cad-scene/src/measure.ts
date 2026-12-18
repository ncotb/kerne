// A part's face measures without meshing it: the area oracle's areas and perimeters of its model (Part.measures, as
// tessellateScene keeps them from a result's `oracle` where the backend gave none), naming the model and analysis
// they're of (Measures.sourceBrepHash). For the parts a tessellation leaves alone (their meshes from the file) whose
// measures are still wanted. The oracle's time grows with the model, so with a pool it runs in the pool's workers
// (measureJob, poolMeasurer), whose threads have the oracle loaded; without one, here.

import { type BrepData, openBrep } from '@ncotb/cad-brep';
import { oracleMeasures } from './area-oracle.ts';
import { coded } from './codes.ts';
import type { Diagnostic, FaceMeasures, Measures, Scene } from './scene.ts';
import { sha256 } from './sha256.ts';
import { faceUses } from './tessellate.ts';
import type { WorkMeter } from './tessellator.ts';

/** Measures' `by` where the area oracle measured every face. */
export const ORACLE_MEASURED = 'area oracle';

/**
 * A part's model and analysis as `sourceBrepHash` names them (Mesh's and Measures'): SHA-256 in hex over the model's
 * buffer's digest then, where it has one, the analysis buffer's (digests of fixed length, so neither can be read as
 * the other's).
 */
export async function sourceBrepHash(model: Uint8Array, analysis?: Uint8Array): Promise<string> {
  const m = await sha256(model as BufferSource), a = analysis?.length ? await sha256(analysis as BufferSource)
    : undefined;
  const all = new Uint8Array(m.length + (a?.length ?? 0));
  all.set(m);
  if (a) all.set(a, m.length);
  let hex = '';
  for (const b of await sha256(all)) hex += b.toString(16).padStart(2, '0');
  return hex;
}

/** What a measure request is given: a part's model and its analysis (the buffers' bytes). */
export interface MeasureRequest {
  /** The part's B-rep model's buffer. */
  model: Uint8Array;
  /** Its analysis buffer, where it has one: the oracle reads it, and the hash covers it. */
  analysis?: Uint8Array;
}

/**
 * The model's faces measured by the area oracle (each face it measures: its area and perimeter, `valid`, `uses` where
 * several shells use it, and its error estimate where it gives one), named by the model and analysis
 * (`sourceBrepHash`). Needs the area oracle on this thread (cad-oracle's, or cad-scene's own).
 */
export async function measureHere(d: BrepData, req: MeasureRequest): Promise<Measures> {
  const uses = faceUses(d), faces = new Map<number, FaceMeasures>();
  for (const o of oracleMeasures(d, req.analysis)) {
    const n = uses.get(o.entityId) ?? 1;
    faces.set(o.entityId, { area: o.area, perimeter: o.perimeter, valid: true, ...(n > 1 ? { uses: n } : {}),
      ...(Number.isFinite(o.error) ? { oracle: { area: o.area, error: o.error! } } : {}) });
  }
  return { by: ORACLE_MEASURED, faces, sourceBrepHash: await sourceBrepHash(req.model, req.analysis) };
}

/** measureHere as a pool's job (kerne-workers' `run`): the request's model opened in the worker. */
export function measureJob(req: MeasureRequest): Promise<Measures> {
  return measureHere(openBrep(req.model), req);
}

/** What poolMeasurer needs of a pool: kerne-workers' KernePool, its `run` and its limits. */
export interface MeasureRunner {
  /** Runs `job` on `input` in a worker (KernePoolBase's run). */
  run<T>(job: { module: string; export: string }, input: unknown,
    opts?: { meter?: WorkMeter; timeoutMs?: number; cpuTimeoutMs?: number }): Promise<T>;
  /** Its requests' limit on wall time (ms, 0 none), which a measuring runs under too. */
  readonly timeoutMs?: number;
  /** Its requests' limit on CPU time (ms, 0 none), which a measuring runs under too. */
  readonly cpuTimeoutMs?: number;
}

/** Measures a part somewhere (measureJob's work, the same output); rejects where it fails or times out there. */
export type PartMeasurer = (req: MeasureRequest, meter?: WorkMeter) => Promise<Measures>;

/**
 * A PartMeasurer running measureJob in `pool`'s workers under the pool's limits; `module` the specifier the workers
 * import cad-scene by (as poolTidier's). Its errors are the pool's PoolErrors.
 */
export function poolMeasurer(pool: MeasureRunner, module: string): PartMeasurer {
  const job = { module, export: 'measureJob' };
  return (req, meter) => pool.run<Measures>(job, req, { ...(meter ? { meter } : {}),
    ...(pool.timeoutMs ? { timeoutMs: pool.timeoutMs } : {}), ...(pool.cpuTimeoutMs ? { cpuTimeoutMs:
    pool.cpuTimeoutMs } : {}) });
}

/** measureScene's options. */
export interface MeasureSceneOptions {
  /** The parts to measure, by index (those with a B-rep among them); default every part with a B-rep. */
  parts?: number[];
  /** Where each part is measured: default here (measureJob's work on this thread). */
  measurer?: PartMeasurer;
  /** How many parts are measured at once (with a measurer elsewhere: in parallel). Default 1. */
  concurrency?: number;
  /** Measure a part that has measures of its current model and analysis again too. Default false. */
  again?: boolean;
}

/**
 * Measures the scene's B-rep parts (the named ones) without meshing them, each into its `measures`, after healing
 * where healing is wanted (cad-heal's healScene with the same `parts`: the measures are of the model as it is). A
 * part whose measures name its current model and analysis is left as it is unless `again`; one whose measuring
 * fails keeps what it had, with a `pool.measureFailed` warning in the scene's diagnostics. Returns how many parts
 * were measured.
 */
export async function measureScene(scene: Scene, opts: MeasureSceneOptions = {}): Promise<number> {
  const measure = opts.measurer ?? ((req) => measureJob(req));
  const parts = (opts.parts ?? scene.parts.map((_, i) => i)).filter((i) => !!scene.parts[i]?.brep);
  const said: Diagnostic[][] = [];
  let next = 0, measured = 0;
  const run = async () => {
    while (next < parts.length) {
      const k = next++, part = scene.parts[parts[k]!]!, brep = part.brep!, source = part.sources[0];
      const req: MeasureRequest = { model: new Uint8Array(brep.model.buffer),
        ...(brep.analysis ? { analysis: new Uint8Array(brep.analysis.buffer) } : {}) };
      if (!opts.again && part.measures?.sourceBrepHash !== undefined
        && part.measures.sourceBrepHash === await sourceBrepHash(req.model, req.analysis)) continue;
      try {
        part.measures = await measure(req);
        measured++;
      } catch (e) {
        // (The error's own code where it has one: a pool's timeout, a lost worker.)
        const code = (e as { code?: unknown } | null)?.code;
        said[k] = [{ ...coded('warning', 'pool.measureFailed', { error: `${(e as Error)?.message ?? e}`,
          ...(typeof code === 'string' ? { code } : {}) }), ...(source ? { source } : {}) }];
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(Math.floor(opts.concurrency ?? 1), parts.length)) },
    run));
  for (const d of said) if (d) for (const x of d) scene.diagnostics.push(x);
  return measured;
}
