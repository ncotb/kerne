// The worker side: load the backend, then answer requests one at a time, transferring the result's buffers; and run
// jobs (protocol.ts), transferring their outputs' buffers. A backend's or job's module is imported by its specifier,
// unless the worker's entry imported it already and passes it in `modules`: a bundler (the viewer's Vite build) can
// only bundle modules imported statically.

import { openBrep } from '@ncotb/cad-brep';
import { AreaOracleError, coded, faceRecords, MeshJudgeError, sourceBrepHash, NO_AREA_ORACLE, NO_MESH_JUDGE,
  type RecordInputs, setAreaOracle, setMeshJudge, sha256, TessellationError, type TessellationRequest,
  type TessellationResult, type Tessellator, type TessellatorInfo } from '@ncotb/cad-scene';
import { AREA_ORACLE_ID, areaOracle, init as initOracle, meshJudge } from '@ncotb/cad-oracle';
import { Geometry, geomModule, init as initGeom } from '@ncotb/cad-geom';
import type { ModuleBuilds, ThrownCode, WorkerPort } from './protocol.ts';

// oracleHere's load, started once per thread.
let oracle: Promise<string | undefined> | undefined;

/**
 * cad-oracle as this thread's area oracle and mesh judge (cad-scene's setAreaOracle and setMeshJudge), so every
 * backend's adapter gives its areas in results with measures and records judge every backend's faces, about 1 MB of
 * WebAssembly loaded once a thread: a worker's on the first request asking for measures or records, or the first job
 * (a tidy re-records the faces it fills); any other thread that records or tidies results (a pool's caller tidying
 * itself, a backend run without a pool) before it does, else those throw MeshJudgeError (and AreaOracleError where
 * areas are asked). Where it fails to load, the area oracle is NO_AREA_ORACLE (no areas: faces unverified) and the
 * judge NO_MESH_JUDGE (the faces CHECK.unmeasured); returns the error's words
 * then (a worker says them in each result: pool.oracleFailed), else undefined. cad-geom's module is loaded with it
 * (geomModule: judging areas measures faces' chord bulges by its searches); where that fails, its words are returned.
 */
export const oracleHere = (): Promise<string | undefined> => oracle ??= Promise.all([initOracle().then((m) => {
  setAreaOracle(areaOracle(m));
  setMeshJudge(meshJudge(m));
  return undefined;
}, (e: unknown) => {
  setAreaOracle(NO_AREA_ORACLE);
  setMeshJudge(NO_MESH_JUDGE);
  return message(e);
}), initGeom().then(() => undefined, (e: unknown) => message(e))]).then(([a, b]) => a ?? b);

/** Loads cad-geom's and cad-oracle's modules as `builds` asks, each one named; the build each loaded as. */
async function loadBuilds(builds: ModuleBuilds | undefined): Promise<ModuleBuilds | undefined> {
  if (!builds) return undefined;
  const out: ModuleBuilds = {};
  if (builds.geom) out.geom = (await initGeom({ runAs: builds.geom })).ranAs;
  if (builds.oracle) out.oracle = (await initOracle({ runAs: builds.oracle })).ranAs;
  return out;
}

/**
 * A backend's version as a thread that measures and judges its results names it: its own, then the area oracle's
 * (cad-oracle's AREA_ORACLE_ID), whose areas and records the results carry. A pool's workers and a backend run on the
 * calling thread (oracleHere) name it alike, so the same input gives the same records either way.
 */
export function withOracleVersion(version: string): string {
  return `${version}, area oracle ${AREA_ORACLE_ID}`;
}

/** A pool without a backend's info: it only runs jobs. */
export const NO_BACKEND: TessellatorInfo = { name: 'none', version: '', license: '', formats: [],
  supportsFaceIds: false, supportsEdges: false, supportsCurves: false };

const message = (e: unknown) => (e instanceof Error ? `${e.name}: ${e.message}` : String(e));

/** What a job or request threw, as data where it had a code (ThrownCode), for its 'error' message. */
function thrownOf(e: unknown): { thrown?: ThrownCode } {
  const code = (e as { code?: unknown } | null | undefined)?.code;
  if (typeof code !== 'string') return {};
  const c = e instanceof MeshJudgeError ? 'MeshJudgeError' as const : e instanceof AreaOracleError
    ? 'AreaOracleError' as const : undefined;
  return { thrown: { ...(c ? { class: c } : {}), code } };
}

/**
 * This thread's CPU time in milliseconds (Node's process.threadCpuUsage: a worker's own, not the process's), or
 * undefined where the host has none (browsers).
 */
const threadCpu: (() => number) | undefined = (() => {
  const p = (globalThis as { process?: { threadCpuUsage?: () => { user: number; system: number } } }).process;
  const f = p?.threadCpuUsage;
  return typeof f === 'function' ? () => {
    const u = f.call(p);
    return (u.user + u.system) / 1000;
  } : undefined;
})();

function buffers(r: TessellationResult): ArrayBuffer[] {
  const out = new Set<ArrayBuffer>();
  for (const a of [r.positions, r.normals, r.indices, r.edgePositions, r.curvePositions, r.points,
    r.outlinePositions, r.splitOf, r.reportedEdges?.entityId, r.reportedEdges?.bound]) if (
    a && a.buffer instanceof ArrayBuffer) out.add(a.buffer);
  if (r.records) for (const a of [...Object.values(r.records), ...Object.values(r.records.edges ?? {})]) {
    if (ArrayBuffer.isView(a) && a.buffer instanceof ArrayBuffer) out.add(a.buffer);
  }
  return [...out];
}

/**
 * The last parts' sizes by a hash of their payload: a part meshed by a primary and then a fallback (two pools, each its
 * own workers, so per worker only when one worker meshes it twice) or asked again measured once.
 */
const sizeCache = new Map<string, RecordInputs>();
const SIZES_KEPT = 8;

/**
 * The result's triage records (cad-scene's records.ts) for its request: crit-longest-edge by cad-geom's partSize (the
 * one module every thread takes it from, so records made here and on a pool's calling thread agree to the bit).
 * crit-triangles' expected counts are triage's (cad-scene's triage.ts, the pool's triage job), not the records'.
 */
async function withRecords(req: TessellationRequest, r: TessellationResult): Promise<void> {
  if (req.format !== 'cad-brep') return;
  const data = new Uint8Array(req.data);
  const model = openBrep(data.buffer);
  const key = Array.from(await sha256(new Uint8Array(data)), (x) => x.toString(16).padStart(2, '0')).join('');
  let inputs = sizeCache.get(key);
  if (!inputs) {
    try {
      await initGeom();
      using g = new Geometry(geomModule(), data);
      inputs = { partSize: g.partSize() };
    } catch (e) {
      r.diagnostics.push(coded('warning', 'pool.recordInputsFailed', { error: message(e) }));
      inputs = {};
    }
    sizeCache.set(key, inputs);
    if (sizeCache.size > SIZES_KEPT) sizeCache.delete(sizeCache.keys().next().value!);
  }
  r.records = faceRecords(req, r, model, inputs);
}

/** The buffers of the typed arrays in a job's output (plain objects and arrays, walked), once each. */
export function outputBuffers(output: unknown): ArrayBuffer[] {
  const out = new Set<ArrayBuffer>(), seen = new Set<object>();
  const walk = (v: unknown) => {
    if (typeof v !== 'object' || v === null || seen.has(v)) return;
    seen.add(v);
    if (ArrayBuffer.isView(v)) {
      if (v.buffer instanceof ArrayBuffer) out.add(v.buffer);
    } else if (v instanceof ArrayBuffer) out.add(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (Object.getPrototypeOf(v) === Object.prototype) Object.values(v).forEach(walk);
  };
  walk(output);
  return [...out];
}

type JobFunction = (input: unknown, progress: (message: string, data?: unknown) => void) => unknown;

/** Answers the pool's requests on `port`. `modules`: backend modules already imported, by specifier. */
export function serve(port: WorkerPort, modules: Record<string, Record<string, unknown>> = {}): void {
  let tess: Tessellator | undefined;
  const load = async (spec: { module: string }) =>
    modules[spec.module] ?? (await import(spec.module)) as Record<string, unknown>;
  port.onMessage(async (msg) => {
    if (msg.type === 'init') {
      // (The builds asked first: each package's plain init() answers its thread's first module from then on.)
      let ranAs: ModuleBuilds | undefined;
      try {
        ranAs = await loadBuilds(msg.builds);
      } catch (e) {
        port.post({ type: 'initError', message: message(e) }, []);
        return;
      }
      if (!msg.backend) {
        port.post({ type: 'ready', info: NO_BACKEND, ...(ranAs ? { ranAs } : {}) }, []);
        return;
      }
      try {
        const mod = await load(msg.backend);
        const C = mod[msg.backend.export] as (new () => Tessellator) | undefined;
        if (typeof C !== 'function') throw new Error(`${msg.backend.module} has no export '${msg.backend.export}'`);
        const t = tess = new C();
        await t.init(msg.backend.options);
        // (Its results' areas are cad-oracle's, and its records judged by cad-oracle and cad-geom, so a cache keys on
        // their version and builds: loaded now, not at the first request that measures, so 'ready' can name them.
        // Each is this thread's first module, what the plain loads measuring and judging answer; one that failed to
        // load measures nothing, so names no build.)
        await oracleHere();
        const here: Record<string, 'native' | 'wasm'> = {};
        for (const [name, init] of [['cad-geom', initGeom], ['cad-oracle', initOracle]] as const) {
          const ranAs = await init().then((m) => m.ranAs, () => undefined);
          if (ranAs) here[name] = ranAs;
        }
        const info = { ...tess.info, version: withOracleVersion(tess.info.version),
          builds: { ...tess.info.builds, ...here } };
        port.post({ type: 'ready', info, ...(ranAs ? { ranAs } : {}) }, []);
      } catch (e) {
        port.post({ type: 'initError', message: message(e) }, []);
      }
      return;
    }
    if (msg.type === 'run') {
      const id = msg.id;
      try {
        const f = (await load(msg.job))[msg.job.export] as JobFunction | undefined;
        if (typeof f !== 'function') throw new Error(`${msg.job.module} has no function '${msg.job.export}'`);
        await oracleHere();
        const t0 = threadCpu?.();
        const output = await f(msg.input, (message, data) => port.post({ type: 'jobProgress', id, message,
          ...(data === undefined ? {} : { data }), ...(t0 === undefined ? {} : { cpuMs: threadCpu!() - t0 }) }, []));
        const memory = tess?.memoryBytes?.();
        port.post({ type: 'output', id, output, ...(memory === undefined ? {} : { memory }) }, outputBuffers(output));
      } catch (e) {
        port.post({ type: 'error', id, message: message(e), code: 'jobFailed', ...thrownOf(e) }, []);
      }
      return;
    }
    try {
      if (!tess) throw new Error('worker: no backend loaded');
      const id = msg.id;
      const t0 = threadCpu?.();
      const cpu = () => (t0 === undefined ? {} : { cpuMs: threadCpu!() - t0 });
      const failed = msg.req.measures || msg.req.records ? await oracleHere() : undefined;
      const result = await tess.tessellate(msg.req, (progress) => port.post({ type: 'progress', id, progress,
        ...cpu() }, []));
      if (failed) result.diagnostics.push(coded('warning', 'pool.oracleFailed', { error: failed }));
      if (msg.req.records) await withRecords(msg.req, result);
      // (Hashed here, as the work grows with the part: tessellateScene names its mesh's model by it.)
      if (msg.req.format === 'cad-brep') result.sourceBrepHash = await sourceBrepHash(msg.req.data, msg.req.analysis);
      const memory = tess.memoryBytes?.();
      port.post({ type: 'result', id: msg.id, result, ...(memory === undefined ? {} : { memory }), ...cpu() },
        buffers(result));
    } catch (e) {
      const code = e instanceof TessellationError ? e.code : e instanceof WebAssembly.RuntimeError ? 'trap'
        : 'jobFailed';
      const timeoutMs = e instanceof TessellationError ? e.timeoutMs : undefined;
      port.post({ type: 'error', id: msg.id, message: message(e), code,
        ...(timeoutMs === undefined ? {} : { timeoutMs }), ...(code === 'jobFailed' ? thrownOf(e) : {}) }, []);
    }
  });
}
