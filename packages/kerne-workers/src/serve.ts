// The worker side: load the backend, then answer requests one at a time, transferring the result's buffers; and run
// jobs (protocol.ts), transferring their outputs' buffers. A backend's or job's module is imported by its specifier,
// unless the worker's entry imported it already and passes it in `modules`: a bundler (the viewer's Vite build) can
// only bundle modules imported statically.

import { openBrep } from '@ncotb/cad-brep';
import { coded, edgeAngle, faceRecords, NO_AREA_ORACLE, NO_MESH_JUDGE, type RecordInputs, setAreaOracle,
  setMeshJudge, sha256, TessellationError, type TessellationRequest, type TessellationResult, type Tessellator,
  type TessellatorInfo } from '@ncotb/cad-scene';
import { AREA_ORACLE_ID, areaOracle, init as initOracle, meshJudge } from '@ncotb/cad-oracle';
import { Geometry, geomModule, init as initGeom } from '@ncotb/cad-geom';
import { KerneTessellator } from '@ncotb/tess-kerne';
import type { WorkerPort } from './protocol.ts';

// oracleHere's load, started once per thread.
let oracle: Promise<string | undefined> | undefined;

/**
 * cad-oracle as this thread's area oracle and mesh judge (cad-scene's setAreaOracle and setMeshJudge), so every
 * backend's adapter gives its areas in results with measures and records judge every backend's faces, about 1 MB of
 * WebAssembly loaded once a thread: a worker's on the first request asking for measures or records, or the first job
 * (a tidy re-records the faces it fills); any other thread that records or tidies results (a pool's caller tidying
 * itself, a backend run without a pool) before it does, else those throw MeshJudgeError (and AreaOracleError where
 * areas are asked). Where it fails to load, the area oracle is NO_AREA_ORACLE (no areas: faces unverified) and the
 * judge NO_MESH_JUDGE (the faces CHECK.noJudge); returns the error's words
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

/** A pool without a backend's info: it only runs jobs. */
export const NO_BACKEND: TessellatorInfo = { name: 'none', version: '', license: '', formats: [],
  supportsFaceIds: false, supportsEdges: false, supportsCurves: false };

const message = (e: unknown) => (e instanceof Error ? `${e.name}: ${e.message}` : String(e));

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
    r.outlinePositions, r.splitOf]) if (
    a && a.buffer instanceof ArrayBuffer) out.add(a.buffer);
  if (r.records) for (const a of Object.values(r.records)) if (ArrayBuffer.isView(a) && a.buffer instanceof ArrayBuffer)
    out.add(a.buffer);
  return [...out];
}

/** What tess-kerne gives a face's record (h): each face's expected count, for a request. */
interface RecordHelper {
  expectedCounts(req: Pick<TessellationRequest, 'data' | 'linearDeflection' | 'angularDeflection'
    | 'edgeAngularDeflection' | 'minAngle' | 'maxEdge' | 'elementaryStretchCap' | 'elementaryWidthSize'
    | 'freeFormStretchCap' | 'elementaryStretchBudget' | 'freeFormStretchBudget' | 'analysis'>): Map<number, number>;
}
const isHelper = (t: unknown): t is RecordHelper => typeof (t as RecordHelper | undefined)?.expectedCounts
  === 'function';

/**
 * tess-kerne with its defaults, for the expected counts in another backend's records: its module instantiated on the
 * first request asking for them (recordExpected; only then: it's a few MB of WebAssembly; importing the package loads
 * none). tess-kerne's own results report theirs. Imported
 * statically: the viewer's worker bundles tess-kerne anyway, and a dynamic import there is a build warning.
 */
let helper: Promise<RecordHelper> | undefined;
const recordHelper = (tess: Tessellator) => isHelper(tess) ? Promise.resolve(tess) : helper ??= (async () => {
  const t: Tessellator = new KerneTessellator();
  await t.init();
  if (!isHelper(t)) throw new Error('tess-kerne has no expectedCounts');
  return t;
})();

/**
 * The last parts' record inputs by a hash of their payload, analysis and the request's deflections and meshing limits
 * (minAngle, maxEdge, elementaryStretchCap, elementaryWidthSize, freeFormStretchCap, the budgets: the expected counts
 * depend on them): a part meshed by a primary and then a fallback (two pools, each its own workers, so per worker only
 * when one worker meshes it twice) or asked again counted once.
 */
const inputsCache = new Map<string, RecordInputs>();
const INPUTS_KEPT = 8;

/**
 * The result's triage records (cad-scene's records.ts) for its request: crit-longest-edge by cad-geom's partSize (the
 * one module every thread takes it from, so records made here and on a pool's calling thread agree to the bit),
 * crit-triangles by tess-kerne.
 */
async function withRecords(tess: Tessellator, req: TessellationRequest, r: TessellationResult): Promise<void> {
  if (req.format !== 'cad-brep') return;
  const data = new Uint8Array(req.data);
  const model = openBrep(data.buffer);
  const hex = async (u: Uint8Array) => Array.from(await sha256(new Uint8Array(u)), (x) => x.toString(16)
    .padStart(2, '0')).join('');
  const key = `${isHelper(tess) ? 'own' : 'helper'}:${req.recordExpected ? 1 : 0}:${req.linearDeflection},`
    + `${req.angularDeflection},${edgeAngle(req)},${req.minAngle ?? ''},${req.maxEdge ?? ''},`
    + `${req.elementaryStretchCap ?? ''},${req.elementaryWidthSize ?? ''},${req.freeFormStretchCap ?? ''},`
    + `${req.elementaryStretchBudget ?? ''},${req.freeFormStretchBudget ?? ''}:`
    + `${await hex(data)}:${req.analysis ? await hex(req.analysis) : ''}`;
  let inputs = inputsCache.get(key);
  if (!inputs) {
    try {
      // (tess-kerne's own results: crit-triangles the counts it capped by, which it reports; another backend's only
      // where the request pays for tess-kerne's first meshing, recordExpected, else unmeasured here.)
      await initGeom();
      let partSize: number;
      {
        using g = new Geometry(geomModule(), data);
        partSize = g.partSize();
      }
      inputs = isHelper(tess) || !req.recordExpected ? { partSize }
        : { partSize, expected: (await recordHelper(tess)).expectedCounts(req) };
    } catch (e) {
      r.diagnostics.push(coded('warning', 'pool.recordInputsFailed', { error: message(e) }));
      inputs = {};
    }
    inputsCache.set(key, inputs);
    if (inputsCache.size > INPUTS_KEPT) inputsCache.delete(inputsCache.keys().next().value!);
  }
  r.records = faceRecords(req, r, model, inputs);
}

/**
 * A backend run on the calling thread (no pool) whose results' triage records are measured as a pool's worker measures
 * them (crit-longest-edge's part size and crit-triangles' counts by tess-kerne), so a part is judged alike here and in
 * a pool; without it, tessellateScene records here without the part's size, and crit-longest-edge goes unchecked. The
 * thread needs its mesh judge (oracleHere) first. `own`, where `inner` wraps the backend (to pass it init options):
 * the backend itself, so a tess-kerne backend measures with its own instance rather than this thread loading a second
 * (the records are the same either way).
 */
export class RecordedHere implements Tessellator {
  private readonly inner: Tessellator;
  private readonly own: Tessellator;
  constructor(inner: Tessellator, own: Tessellator = inner) {
    this.inner = inner;
    this.own = own;
  }

  /** The backend's info. */
  get info(): TessellatorInfo { return this.inner.info; }
  /** The backend's init. */
  init(options?: Record<string, unknown>): Promise<void> { return this.inner.init(options); }

  /** The backend's result, with its records measured where the request asks for them. */
  async tessellate(req: TessellationRequest, onProgress?: Parameters<Tessellator['tessellate']>[1]):
    Promise<TessellationResult> {
    const r = await this.inner.tessellate(req, onProgress);
    if (req.records) await withRecords(this.own, req, r);
    return r;
  }

  /** The backend's dispose. */
  dispose(): void { this.inner.dispose(); }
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
      if (!msg.backend) {
        port.post({ type: 'ready', info: NO_BACKEND }, []);
        return;
      }
      try {
        const mod = await load(msg.backend);
        const C = mod[msg.backend.export] as (new () => Tessellator) | undefined;
        if (typeof C !== 'function') throw new Error(`${msg.backend.module} has no export '${msg.backend.export}'`);
        const t = tess = new C();
        await t.init(msg.backend.options);
        // (Its results' areas are cad-oracle's, so a cache keyed on the version misses when those change.)
        const info = { ...tess.info, version: `${tess.info.version}, area oracle ${AREA_ORACLE_ID}` };
        port.post({ type: 'ready', info }, []);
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
        port.post({ type: 'output', id, output }, outputBuffers(output));
      } catch (e) {
        port.post({ type: 'error', id, message: message(e), code: 'jobFailed' }, []);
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
      if (msg.req.records) await withRecords(tess, msg.req, result);
      const memory = tess.memoryBytes?.();
      port.post({ type: 'result', id: msg.id, result, ...(memory === undefined ? {} : { memory }), ...cpu() },
        buffers(result));
    } catch (e) {
      const code = e instanceof TessellationError ? e.code : e instanceof WebAssembly.RuntimeError ? 'trap'
        : 'jobFailed';
      const timeoutMs = e instanceof TessellationError ? e.timeoutMs : undefined;
      port.post({ type: 'error', id: msg.id, message: message(e), code,
        ...(timeoutMs === undefined ? {} : { timeoutMs }) }, []);
    }
  });
}
