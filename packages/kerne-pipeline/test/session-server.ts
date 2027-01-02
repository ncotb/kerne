// A session and its pipeline in this thread, as a server joins them, over a stand-in tessellation and a blob store in
// memory: for the tests of what a pipeline says (pipeline.test.ts) and of its events decoded (client-events.test.ts).
import assert from 'node:assert/strict';
import { openBrep } from '@ncotb/cad-brep';
import { sha256, type TessellationResult, type Tessellator } from '@ncotb/cad-scene';
import { isRefused, Session, type Command, type Json, type SessionEvent, type WorkEvent, type WorkHost }
  from '@ncotb/kerne-session';
import { createPipeline, type PipelineOptions } from '../src/pipeline.ts';
import type { TessellationSettings } from '../src/settings.ts';

/**
 * A stand-in tessellation: a triangle per request, after `delay` ms, with an edge along it where `edges`; its pool's
 * jobs run here, each kept in `jobs` (its module and export); the workers each `get` asks, in `workerCounts`;
 * disposals counted; `version`, its info's.
 */
export function fake(delay = 0, edges = false, version = '1') {
  const disposed = { count: 0 };
  const jobs: { module: string; export: string }[] = [];
  const workerCounts: number[] = [];
  const pool = { run: async <T>(job: { module: string; export: string }, input: unknown,
    o: { onProgress?: (m: string) => void } = {}): Promise<T> => {
    jobs.push({ module: job.module, export: job.export });
    const mod = await import(job.module);
    return (mod as Record<string, (i: unknown, p: (m: string) => void) => Promise<T>>)[job.export]!(
      input, o.onProgress ?? (() => {}));
  } };
  const tess: Tessellator = {
    info: { name: 'fake', version, license: 'MIT', formats: ['cad-brep'], supportsFaceIds: true,
      supportsEdges: true, supportsCurves: false },
    init: async () => {},
    dispose: () => {},
    tessellate: async (req): Promise<TessellationResult> => {
      await new Promise((r) => setTimeout(r, delay));
      const d = openBrep(req.data);
      return { origin: req.origin ?? [0, 0, 0], positions: Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0),
        indices: Uint32Array.of(0, 1, 2), faces: [{ entityId: d.face.id.length ? d.face.id[0]! : null, start: 0,
          count: 3 }], splitOfBy: 'position', diagnostics: [],
        ...edges ? { edgePositions: Float32Array.of(0, 0, 0, 1, 0, 0),
          edges: [{ entityId: null, start: 0, count: 2, kind: 'free' as const }] } : {} };
    },
  };
  return { disposed, jobs, workerCounts, tessellation: { get: async (_s: TessellationSettings, w: number) => {
    workerCounts.push(w);
    return { tess, workers: 2, pool };
  },
    describe: () => ({ backend: 'fake 1', pools: 1 }), dispose: () => { disposed.count++; } } };
}

/** A BlobStore in memory, by SHA-256. */
export function memoryBlobs() {
  const kept = new Map<string, { bytes: Uint8Array; kind: string }>();
  return { kept, put: async (bytes: Uint8Array, kind: string) => {
    const hash = Buffer.from(await sha256(new Uint8Array(bytes))).toString('hex');
    if (!kept.has(hash)) kept.set(hash, { bytes: bytes.slice(), kind });
    return hash;
  } };
}

/**
 * A session and its pipeline, as a server joins them: each command's events kept, its work run to its end; `sources`,
 * the bytes its host's `source` finds by SHA-256 (each ask kept in `asked`), where given; its pool's jobs in `jobs`;
 * `version`, the stand-in tessellator's; `more`, further pipeline options (the detail matchers, the evidence, the
 * host's settings); the workers each meshing asked of the tessellation in `workerCounts`.
 */
export function server(settings: TessellationSettings, files: Record<string, Uint8Array>, delay = 0,
  oracle?: Promise<string | undefined>, edges = false, sources?: Map<string, Uint8Array>, version = '1',
  more: Pick<PipelineOptions, 'matchDetails' | 'hostSettings' | 'detailEvidence' | 'matchAnchored'> = {}) {
  const asked: Parameters<NonNullable<WorkHost['source']>>[0][] = [];
  const json = settings as unknown as Record<string, Json>;
  const session = new Session({ settings: json, digestEvery: 1 });
  session.join({ client: 'c', user: 'u' });
  const blobs = memoryBlobs();
  const { tessellation, disposed, jobs, workerCounts } = fake(delay, edges, version);
  const pipeline = createPipeline({ tessellation, workers: 2, defaults: settings, ...(oracle ? { oracle } : {}),
    ...more });
  const events: SessionEvent[] = [];
  const said = new Map<number, WorkEvent[]>();
  const host = (work: number): WorkHost => ({
    say: (ev) => {
      said.get(work)!.push(ev);
      for (const e of session.report(work, ev)) events.push(e);
    },
    blobs,
    read: async (f) => {
      const name = (f as { name: string }).name;
      if (!(name in files)) throw new Error(`no file ${name}`);
      return { name, bytes: files[name]! };
    },
    shared: session.shared,
    ...(sources ? { source: async (named: Parameters<NonNullable<WorkHost['source']>>[0]) => {
      asked.push(named);
      return sources.get(named.sha256);
    } } : {}),
  });
  /** A command sent; its work's ends, in order: [work, outcome, detail]. */
  const send = async (cmd: Command) => {
    const r = session.command('c', cmd);
    assert.ok(!isRefused(r), `${cmd.type} refused: ${JSON.stringify(r)}`);
    const ends: { work: number; outcome: string; detail?: Json }[] = [];
    for (const e of r.events) events.push(e);
    for (const fx of r.effects) {
      if (!('start' in fx)) {
        pipeline.stop(fx.stop);
        continue;
      }
      said.set(fx.start, []);
      const end = await pipeline.start(fx, host(fx.start));
      for (const e of session.end(fx.start, end.outcome, end.detail)) events.push(e);
      ends.push({ work: fx.start, ...end });
    }
    return ends;
  };
  return { session, blobs, pipeline, events, said, send, host, disposed, asked, jobs, workerCounts };
}
