// A session's pipeline (kerne-session's Pipeline): its work (open, mesh, detect, export) done as the viewer's model
// worker does it (kerne-gui's model-worker.ts, over model-load.ts and export-model.ts), for a host that runs it on its
// own thread (a server). It is the worker and the page at once: what model-load hands over to the page (B-rep models
// and their analyses, meshes' arrays) it keeps in a holder of its own, a copy of the scene as the page would hold it,
// and lends them back for Mesh again and export as the page does, so model-load's own checks (LentError,
// LentMeshError) hold here too.
//
// What the work says goes to the host as WorkEvents (`say`), in order: model-load's ModelEvents with whatever grows
// with a part (meshes, the scene's parts, per-face records and measures, found edges, diagnostics) put in the host's
// BlobStore (blobs.ts' format; a B-rep model's blob its buffer as it is) and named by its hash, each event listing
// them in `blobs`. A B-rep model's analysis is kept, never sent (the shell volumes go with its measures). The fields
// checked for size, by event: `importing` (a phase and two counts), `healing` (its parts: one number each, as the
// session keeps them), `healed`, `slots` (a few slot names per placed part), `scene` (the scene as a blob; its
// overrides, one per hidden placement, which the session applies), `mesh` and `held` (the mesh, measures and model as
// blobs), `files` (its meshes' facts as a blob; `drawn` an index), `edges` (a blob), `done` (diagnostics a blob;
// `meshing` counts; `bounds` a sphere), `export-progress` (two counts); an export's end, its files and diagnostics as
// blobs.
//
// One work at a time: each start waits for the last to end (a stopped one ends soon: its tessellation's workers are
// stopped), and nothing is said for a work after its stop. Heavy work here (importing, finding edges) runs on the
// host's thread, as it runs on the model worker's in the viewer: a server keeps its connections on another.

import { type AppearanceEntry, applyFailing, coded, type Diagnostic, type Mesh, type Scene } from '@ncotb/cad-scene';
import type { Effect, Json, Outcome, Override, Pipeline, WorkEvent, WorkHost } from '@ncotb/kerne-session';
import { formatOf, type ModelInput } from '@ncotb/importers';
import type { GltfImportOptions } from '@ncotb/gltf-import';
import type { TextEncoding } from '@ncotb/step-import';
import { encodeBlob, encodeMesh } from './blobs.ts';
import { DEFAULT_DETECTION, type DetectOn, detectionProblem, type EdgeDetection } from './edges.ts';
import { DEFAULT_EXPORT, EXPORT_FORMATS, exportMeshingOf, type ExportRequest, stepMeshesOf, writesMeshes }
  from './export-formats.ts';
import { exportModel, type Exported, withExportMeshes } from './export-model.ts';
import { hiddenPlacements } from './hidden.ts';
import { isLentMesh, lendMesh, type MeshArrays, MESH_ARRAYS, meshByKey, meshKeys, restoreMesh, SLOTS }
  from './mesh-lending.ts';
import { chooseExportMeshes, edgesOf, handOver, isLent, loadModelIn, meshable, type ModelEvent, needModels,
  needsEdges, remeshModelIn, takeBack } from './model-load.ts';
import { OpenError } from './open-error.ts';
import type { PartModel } from './part-model.ts';
import { slotOf, type TessellationSettings } from './settings.ts';
import { shownEditsOf } from './shown.ts';
import type { Tessellation } from './tessellation.ts';

/** What an open's source says (kerne-session's `open` command's `source`, as the pipeline reads it). */
export interface OpenSource {
  /** The files, each the host's to read (WorkHost.read): the model the first whose name has a format, the rest its. */
  files: Json[];
  /** A node of the file's tree to open alone (a tree path), in its own frame. */
  subtree?: string;
  /** A STEP file's text encoding; auto where not given. */
  encoding?: TextEncoding | 'auto';
}

/** What a detection run's request says: the parts to find edges on (indices), else those `on` names (default bare). */
export interface DetectRequest {
  /** Which parts, where `parts` isn't given (edges.ts' DetectOn). */
  on?: DetectOn;
  /** The parts, by index. */
  parts?: number[];
}

/**
 * What an export's request says: the viewer's ExportRequest without `shown`; `applyShown`, the session's overrides
 * applied (shownEditsOf), with `overrides` (a client's own layer: tree paths and their overrides) laid over them for
 * this export alone, a node's slot the client sets its over the session's. Fields absent are DEFAULT_EXPORT's; no
 * meshing, the session's settings' for the format where it writes meshes (exportMeshingOf). Without `applyShown`,
 * `overrides` is ignored.
 */
export type ExportCommand = Partial<Omit<ExportRequest, 'shown'>> & { applyShown?: boolean;
  overrides?: [path: string, override: Override][] };

/** A request refused for what it holds: `overrides`, an export's that aren't tree paths with their overrides. */
export class RequestError extends Error {
  /** What was wrong. */
  readonly code: 'overrides';
  constructor(code: 'overrides', message: string) {
    super(message);
    this.name = 'RequestError';
    this.code = code;
  }
}

/** An export's own overrides, checked: pairs of a path and an override object. */
function ownOverrides(v: unknown): [string, Override][] {
  if (v === undefined) return [];
  const pair = (x: unknown) => Array.isArray(x) && x.length === 2 && typeof x[0] === 'string'
    && x[1] !== null && typeof x[1] === 'object' && !Array.isArray(x[1]);
  if (!Array.isArray(v) || !v.every(pair)) {
    throw new RequestError('overrides', 'an export\'s overrides are pairs of a tree path and an override');
  }
  return v as [string, Override][];
}

/** What the host gives createPipeline. */
export interface PipelineOptions {
  /** The pools and cache (tessellation.ts' Tessellation, with the host's pool and store). */
  tessellation: Pick<Tessellation, 'get' | 'describe' | 'dispose'>;
  /** The pool's workers. */
  workers: number;
  /**
   * The settings a session's lay over: the same the host starts its session with (SessionOptions.settings), so a
   * setting nobody set is the same here and on every client.
   */
  defaults: TessellationSettings;
  /** cad-oracle and cad-geom on this thread (kerne-workers' oracleHere): awaited before work; why it failed, if. */
  oracle?: Promise<string | undefined>;
  /** gltf-import's options (Draco's decoder, where it isn't found by default). */
  gltf?: GltfImportOptions;
  /** The Draco encoder's module settings for glTF exports. */
  draco?: Record<string, unknown>;
  /** The opacity of a revealed node's ghosts in exports (shownEditsOf). */
  revealAlpha?: number;
}

/** What the pipeline holds as the page would: a copy of the scene, its parts' models, the parts with found edges. */
interface Holder {
  scene: Scene;
  models: Map<number, PartModel>;
  found: Set<number>;
}

/** A blob to put, and where its hash goes once put. */
interface Put { bytes: Uint8Array; kind: string }

/** A work under way. */
interface Run { work: number; stopped: boolean; started?: boolean; done?: Promise<unknown> }

/** A mesh's arrays (the holder's, lent to the worker side). */
function arraysOf(m: Mesh): MeshArrays {
  const out: MeshArrays = {};
  for (const k of MESH_ARRAYS) if (m[k] !== undefined) (out as Record<string, unknown>)[k] = m[k];
  return out;
}

/** The files a source names, read, as one model's input. */
async function inputOf(source: OpenSource, host: WorkHost): Promise<ModelInput> {
  if (!Array.isArray(source.files) || !source.files.length) throw new OpenError('noModel', 'no files to open');
  const files = [];
  for (const f of source.files) files.push(await host.read(f));
  const model = files.find((f) => formatOf(f.name) !== undefined);
  if (!model) {
    throw files.length === 1 ? new OpenError('unknownFormat', `${files[0]!.name} is of no format kerne opens`)
      : new OpenError('noModel', 'none of the files is a model');
  }
  const resources: Record<string, Uint8Array> = {};
  for (const f of files) if (f !== model) resources[f.name] = f.bytes;
  return { format: formatOf(model.name)!, bytes: model.bytes, name: model.name,
    ...(files.length > 1 ? { resources } : {}) };
}

/** A pipeline for a session (the file's comment). */
export function createPipeline(opts: PipelineOptions): Pipeline {
  const { tessellation, workers } = opts;
  const oracle = opts.oracle ?? Promise.resolve(undefined);
  /** The scene as the worker side holds it, and the settings it was last meshed with. */
  let last: { scene: Scene; settings: TessellationSettings } | undefined;
  let holder: Holder | undefined;
  /** The last work started (the next waits for it), and every work not yet ended, by number (a stop finds it). */
  let running: Run | undefined;
  const runs = new Map<number, Run>();

  const settingsOf = (host: WorkHost): TessellationSettings => ({ ...opts.defaults,
    ...Object.fromEntries(host.shared.settings) } as TessellationSettings);
  const detectionOf = (host: WorkHost): EdgeDetection => {
    const d = host.shared.detection as unknown as EdgeDetection | null;
    return d && typeof d === 'object' && !detectionProblem(d) ? { angle: d.angle, grid: d.grid } : DEFAULT_DETECTION;
  };

  /**
   * A run's sayer: each event the holder takes as the page would (at once, so what's handed over is kept whatever
   * follows), and its blobs encoded at once (what the worker side lends later can't change them), then put and said
   * in order. `flush` waits for every event to be said.
   */
  function sayer(run: Run, host: WorkHost, settings: TessellationSettings, failed: string | undefined) {
    let queue: Promise<void> = Promise.resolve();
    const slot = slotOf(settings);
    const say = (ev: WorkEvent, puts: Put[], fill: (hashes: string[]) => void) => {
      queue = queue.then(async () => {
        const hashes = await Promise.all(puts.map((p) => host.blobs.put(p.bytes, p.kind)));
        if (run.stopped) return;
        fill(hashes);
        host.say({ ...ev, ...(hashes.length ? { blobs: [...new Set(hashes)] } : {}) });
      });
    };
    const measuresPut = (m: unknown): Put[] => (m ? [{ bytes: encodeBlob(m), kind: 'measures' }] : []);
    const emit = (ev: ModelEvent) => {
      const h = holder;
      switch (ev.type) {
        case 'importing':
          return say({ type: 'importing', progress: ev.progress as unknown as Json }, [], () => {});
        case 'healing':
          return say({ type: 'healing', parts: ev.parts }, [], () => {});
        case 'healed':
          return say({ type: 'healed', part: ev.part }, [], () => {});
        case 'slots': {
          if (h) {
            for (const [part, kept] of ev.slots) {
              const p = h.scene.parts[part];
              if (p) for (const k of SLOTS) if (!kept.includes(k)) delete p[k];
            }
          }
          return say({ type: 'slots', slots: ev.slots as unknown as Json }, [], () => {});
        }
        case 'scene': {
          // The holder's copy: the scene's parts and their meshes each a copy (the worker side lends its own later).
          const copies = new Map<Mesh, Mesh>();
          const copy = (m: Mesh) => {
            if (!copies.has(m)) copies.set(m, { ...m });
            return copies.get(m)!;
          };
          const scene: Scene = { ...ev.scene, parts: ev.scene.parts.map((p) => {
            const q = { ...p };
            if (p.meshesFromFile) q.meshesFromFile = p.meshesFromFile.map(copy);
            for (const k of SLOTS) if (p[k]) q[k] = copy(p[k]);
            return q;
          }) };
          holder = { scene, models: new Map(), found: new Set() };
          const meshes = [...copies.values()];
          const puts = meshes.map((m) => ({ bytes: encodeMesh(m), kind: 'mesh' }));
          const overrides = hiddenPlacements(scene);
          // (The scene's blob names its meshes' blobs, so it's made once they're put.)
          queue = queue.then(async () => {
            const hashes = await Promise.all(puts.map((p) => host.blobs.put(p.bytes, p.kind)));
            const named = new Map(meshes.map((m, i) => [m, hashes[i]!]));
            const ref = (m: Mesh | undefined) => (m ? { blob: named.get(m)! } : undefined);
            const value = { ...scene, parts: scene.parts.map((p) => {
              const q: Record<string, unknown> = { ...p };
              if (p.brep) q.brep = {};
              if (p.meshesFromFile) q.meshesFromFile = p.meshesFromFile.map(ref);
              for (const k of SLOTS) if (p[k]) q[k] = ref(p[k]);
              return q;
            }) };
            const sceneHash = await host.blobs.put(encodeBlob(value), 'scene');
            if (run.stopped) return;
            host.say({ type: 'scene', scene: sceneHash, edgeParts: ev.edgeParts, overrides: overrides as Json,
              blobs: [...new Set([sceneHash, ...hashes])] });
          });
          return;
        }
        case 'mesh': {
          const p = h?.scene.parts[ev.part];
          if (p) {
            if (ev.mesh) p[slot] = ev.mesh;
            else delete p[slot];
          }
          h?.models.set(ev.part, { model: ev.model, ...(ev.analysis ? { analysis: ev.analysis } : {}) });
          if (ev.foundEdges) h?.found.add(ev.part);
          const puts: Put[] = [...ev.mesh ? [{ bytes: encodeMesh(ev.mesh), kind: 'mesh' }] : [],
            { bytes: new Uint8Array(ev.model), kind: 'model' }, ...measuresPut(ev.measures),
            ...ev.foundEdges ? [{ bytes: encodeBlob(ev.foundEdges), kind: 'edges' }] : []];
          const out: WorkEvent = { type: 'mesh', part: ev.part };
          return say(out, puts, (hs) => {
            let i = 0;
            out.mesh = ev.mesh ? hs[i++]! : null;
            out.model = hs[i++]!;
            if (ev.measures) out.measures = hs[i++]!;
            if (ev.foundEdges) out.foundEdges = hs[i++]!;
          });
        }
        case 'held': {
          h?.models.set(ev.part, { model: ev.model, ...(ev.analysis ? { analysis: ev.analysis } : {}) });
          const out: WorkEvent = { type: 'held', part: ev.part };
          const puts = [{ bytes: new Uint8Array(ev.model), kind: 'model' }, ...measuresPut(ev.measures)];
          return say(out, puts, (hs) => {
            out.model = hs[0]!;
            if (ev.measures) out.measures = hs[1]!;
          });
        }
        case 'files': {
          const p = h?.scene.parts[ev.part];
          if (p) {
            const drawn = ev.drawn === undefined ? undefined : p.meshesFromFile?.[ev.drawn];
            if (drawn) p[slot] = drawn;
            else delete p[slot];
          }
          if (ev.foundEdges) h?.found.add(ev.part);
          const puts: Put[] = [{ bytes: encodeBlob(ev.meshes), kind: 'facts' },
            ...ev.foundEdges ? [{ bytes: encodeBlob(ev.foundEdges), kind: 'edges' }] : []];
          const out: WorkEvent = { type: 'files', part: ev.part,
            ...(ev.drawn !== undefined ? { drawn: ev.drawn } : {}) };
          return say(out, puts, (hs) => {
            out.meshes = hs[0]!;
            if (ev.foundEdges) out.foundEdges = hs[1]!;
          });
        }
        case 'edges': {
          h?.found.add(ev.part);
          const out: WorkEvent = { type: 'edges', part: ev.part };
          return say(out, [{ bytes: encodeBlob(ev.positions), kind: 'edges' }], (hs) => { out.positions = hs[0]!; });
        }
        case 'done': {
          const diagnostics = failed === undefined ? ev.diagnostics : [...ev.diagnostics,
            coded('warning', 'pool.oracleFailed', { error: failed })];
          const out: WorkEvent = { type: 'done', ...(ev.meshing ? { meshing: ev.meshing as unknown as Json } : {}),
            ...(ev.bounds ? { bounds: ev.bounds as unknown as Json } : {}) };
          return say(out, [{ bytes: encodeBlob(diagnostics), kind: 'diagnostics' }], (hs) => {
            out.diagnostics = hs[0]!;
          });
        }
      }
    };
    return { emit, sayRaw: say, flush: () => queue };
  }

  /**
   * The holder's meshes lent to the worker side's (by their keys): those of `parts`, else every part's; `files`, only
   * the file's meshes (what Mesh again judges again).
   */
  function lendBack(parts?: (part: number) => boolean, files = false): Set<Mesh> {
    const borrowed = new Set<Mesh>();
    if (!holder || !last) return borrowed;
    holder.scene.parts.forEach((hp, part) => {
      const wp = last!.scene.parts[part];
      if (!wp || (parts && !parts(part))) return;
      for (const [key, hm] of meshKeys(hp)) {
        if (files && !key.startsWith('f')) continue;
        const m = meshByKey(wp, key);
        if (!m || !isLentMesh(m)) continue;
        restoreMesh(m, arraysOf(hm));
        borrowed.add(m);
      }
    });
    return borrowed;
  }

  /** The holder's models lent to the worker side (takeBack). */
  function modelsBack(): void {
    if (!holder || !last) return;
    // (Cleared once taken: a refusal leaves them with the holder.)
    takeBack(last.scene, [...holder.models]);
    holder.models.clear();
  }

  /** The worker side's models it holds handed back to the holder (those taken back, and any not lent yet). */
  function modelsToHolder(parts: readonly number[]): void {
    if (!holder || !last) return;
    for (const part of parts) if (!isLent(last.scene, part)) holder.models.set(part, handOver(last.scene, part));
  }

  async function open(run: Run, host: WorkHost, source: OpenSource, cancelled: () => boolean): Promise<Outcome> {
    last = undefined;
    holder = undefined;
    const settings = settingsOf(host), failed = await oracle;
    const s = sayer(run, host, settings, failed);
    const input = await inputOf(source, host);
    const src = { input, edges: detectionOf(host), ...(source.subtree ? { subtree: source.subtree } : {}),
      ...(source.encoding ? { encoding: source.encoding } : {}) };
    try {
      await loadModelIn(src, settings, workers, tessellation, (ev) => s.emit(ev), cancelled, opts.gltf ?? {},
        (scene) => { if (!cancelled()) last = { scene, settings }; });
    } finally {
      await s.flush();
    }
    return cancelled() ? 'cancelled' : 'done';
  }

  async function mesh(run: Run, host: WorkHost, cancelled: () => boolean): Promise<Outcome> {
    if (!last || !holder) throw new Error('no model to mesh again');
    const settings = settingsOf(host), failed = await oracle;
    const s = sayer(run, host, settings, failed);
    modelsBack();
    last.settings = settings;
    // (The B-rep parts' file meshes, to judge again: each given back with its part's files event, or at the end.)
    const borrowed = lendBack((part) => !!last!.scene.parts[part]!.brep, true);
    try {
      await remeshModelIn(last.scene, settings, workers, tessellation, (ev) => s.emit(ev), cancelled,
        detectionOf(host), borrowed);
    } finally {
      for (const m of borrowed) if (!isLentMesh(m)) lendMesh(m);
      await s.flush();
    }
    return cancelled() ? 'cancelled' : 'done';
  }

  async function detect(run: Run, host: WorkHost, request: DetectRequest, cancelled: () => boolean):
    Promise<Outcome> {
    if (!holder) throw new Error('no model to find edges on');
    const h = holder, settings = settingsOf(host), slot = slotOf(settings), d = detectionOf(host);
    const s = sayer(run, host, settings, undefined);
    const on = request.on ?? 'bare';
    const parts = Array.isArray(request.parts) ? request.parts : h.scene.parts.map((_, i) => i);
    for (const part of parts) {
      const m = h.scene.parts[part]?.[slot];
      if (!m || !m.indices.length) continue;
      if (on === 'bare' && !needsEdges(m) && !h.found.has(part)) continue;
      if (on === 'detected' && !h.found.has(part)) continue;
      // (A pause between parts, as a load's finding has: a stop is seen.)
      await new Promise((r) => setTimeout(r, 0));
      if (cancelled()) break;
      s.emit({ type: 'edges', part, positions: edgesOf(m, d) });
    }
    await s.flush();
    return cancelled() ? 'cancelled' : 'done';
  }

  async function exportIt(run: Run, host: WorkHost, command: ExportCommand, by: string, cancelled: () => boolean):
    Promise<{ outcome: Outcome; detail?: Json }> {
    await oracle;
    if (!last || !holder) throw new Error('no model to export');
    const settings = settingsOf(host);
    const { applyShown, overrides: own, ...given } = command;
    const mine = applyShown ? ownOverrides(own) : [];
    let r: ExportRequest = { name: 'model', ...DEFAULT_EXPORT, ...given };
    r = stepMeshesOf(r, last.scene.parts.some((p) => !!p.brep));
    if (!r.meshing && writesMeshes(r)) r = { ...r, meshing: exportMeshingOf(settings, r.format) };
    const scene = last.scene, h = holder, slot = slotOf(settings);
    const said: Diagnostic[] = [];
    if (applyShown) {
      // (The client's after the session's: appearanceEdits takes a later entry's slots over an earlier one's.)
      const entries = [...host.shared.overrides, ...mine].map(([node, o]) => ({ node, ...o }));
      const e = shownEditsOf(scene, entries as unknown as AppearanceEntry[], (p) => h.scene.parts[p]?.[slot],
        opts.revealAlpha);
      r = { ...r, shown: { materials: e.materials, overrides: e.overrides } };
      for (const w of e.warnings) said.push(w);
    }
    const s = sayer(run, host, settings, undefined);
    const taken = [...h.models.keys()];
    const borrowed = lendBack();
    try {
      modelsBack();
      needModels(scene, meshable(scene));
      const meshing = r.meshing;
      const chosen = meshing ? await chooseExportMeshes(scene, { ...settings, ...meshing }, workers, tessellation,
        (done, total) => s.sayRaw({ type: 'export-progress', done, total }, [], () => {}))
        : { meshes: new Map<number, Mesh>(), diagnostics: [] };
      const made = await withExportMeshes(scene, chosen.meshes, async (): Promise<Exported> => {
        const applied = meshing ? applyFailing(scene, meshing.target, r.failing) : undefined;
        if (applied?.refused) return { chunks: [], diagnostics: [applied.diagnostic!], refused: true };
        const x = await exportModel(scene, r, opts.draco ?? {}, () => new Promise((res) => setTimeout(res, 0)));
        return applied?.diagnostic ? { ...x, diagnostics: [applied.diagnostic, ...x.diagnostics] } : x;
      });
      const diagnostics = [...said, ...chosen.diagnostics, ...made.diagnostics];
      const f = EXPORT_FORMATS[r.format];
      const put = (b: Uint8Array) => host.blobs.put(b, 'export');
      const file = made.refused ? undefined : await put(joined(made.chunks));
      const second = made.bin && f.second ? { blob: await put(made.bin),
        name: r.bin ?? `${r.name}${f.second.ext}` } : undefined;
      const diagnosed = await host.blobs.put(encodeBlob(diagnostics), 'diagnostics');
      await s.flush();
      if (cancelled()) return { outcome: 'cancelled' };
      return { outcome: made.refused ? 'failed' : 'done', detail: { ...(file ? { blob: file,
        name: `${r.name}${f.ext}` } : {}), ...(second ? { second } : {}), diagnostics: diagnosed,
      ...(made.refused ? { refused: true } : {}), by } };
    } finally {
      modelsToHolder(taken);
      for (const m of borrowed) if (!isLentMesh(m)) lendMesh(m);
    }
  }

  return {
    start(effect: Extract<Effect, { start: number }>, host: WorkHost) {
      const prev = running;
      const run: Run = { work: effect.start, stopped: false };
      running = run;
      runs.set(run.work, run);
      const done = (async (): Promise<{ outcome: Outcome; detail?: Json }> => {
        await prev?.done?.catch(() => {});
        if (run.stopped) return { outcome: 'cancelled' };
        run.started = true;
        const stop = () => run.stopped;
        try {
          switch (effect.kind) {
            case 'open': return { outcome: await open(run, host, effect.source as unknown as OpenSource, stop) };
            case 'mesh': return { outcome: await mesh(run, host, stop) };
            case 'detect':
              return { outcome: await detect(run, host, (effect.request ?? {}) as unknown as DetectRequest, stop) };
            case 'export':
              return await exportIt(run, host, (effect.request ?? {}) as unknown as ExportCommand, effect.by.client,
                stop);
            default:
              return { outcome: 'failed', detail: { error: `this pipeline does no ${effect.kind}`,
                code: 'unsupported' } };
          }
        } catch (e) {
          if (run.stopped) return { outcome: 'cancelled' };
          return { outcome: 'failed', detail: { error: (e as Error).message ?? String(e),
            ...(e instanceof OpenError || e instanceof RequestError ? { code: e.code } : {}) } };
        }
      })();
      run.done = done.finally(() => runs.delete(run.work));
      return done;
    },
    stop(work: number) {
      const run = runs.get(work);
      if (!run || run.stopped) return;
      run.stopped = true;
      // (One still waiting for the last to end never starts. One under way, as the model worker's cancel: its workers
      // stopped, so its pending requests fail and it ends soon; the next work starts a new pool.)
      if (run.started) tessellation.dispose();
    },
  };
}

/** An export's pieces as one file's bytes. */
function joined(chunks: readonly (string | Uint8Array)[]): Uint8Array {
  const enc = new TextEncoder();
  const parts = chunks.map((c) => (typeof c === 'string' ? enc.encode(c) : c));
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
