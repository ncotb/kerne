// The model worker: models imported, healed, meshed and exported off the page's thread (docs/dev-notes.md), by
// loadModelIn (model-load.ts), its tessellation pool's workers nested in this one. Draco's decoder (for glTF) is given
// its WebAssembly by URL, as Vite bundles it. One load at a time; a newer one (or a cancel) stops the last's meshing
// (and the next load starts a new pool, as after clearing the cache from the page). Messages in: load, remesh (the
// last load's scene meshed again with other settings, from its B-rep models: Mesh again), cancel, export (the last
// load's scene, as it was meshed: export-model.ts); out: the load's (or remesh's) events and errors, each with its
// number, and each export's files or error by its number. The page holds the B-rep models and their analyses between
// operations (model-load.ts's handOver): a remesh and an export bring them back, and they go back to the page, each
// with its part's mesh, or with the export's answer. It records the results that come without records itself
// (cad-scene's tessellateScene), so cad-oracle is its mesh judge too (kerne-workers' oracleHere), loaded at its start
// with cad-geom, which meshing (outlines, chord bulges) and STEP export (edges' parameters) need on this thread: each
// load, remesh and export waits for them. Where that fails, its faces are unchecked and each load and remesh says so
// (pool.oracleFailed).

import './dispose-symbols.ts';
import dracoWasm from 'draco3dgltf/draco_decoder_gltf.wasm?url';
import dracoEncoderWasm from 'draco3dgltf/draco_encoder.wasm?url';
import { applyFailing, coded, type Mesh, type Scene } from '@ncotb/cad-scene';
import { oracleHere } from '@ncotb/kerne-workers';
import { OpenError, type OpenErrorCode } from './outcomes.ts';
import type { TextEncoding } from '@ncotb/step-import';
import type { EdgeDetection } from './edges.ts';
import type { ExportRequest } from './export-formats.ts';
import { exportModel, type Exported, withExportMeshes } from './export-model.ts';
import { chooseExportMeshes, handOver, isLent, loadModelIn, meshable, needModels, remeshModelIn, takeBack,
  type ModelEvent,
  type ModelInput } from './model-load.ts';
import { arrayBuffers, isLentMesh, lendMesh, type LentMeshes, meshByKey, meshKeys, restoreMesh }
  from './mesh-lending.ts';
import { partModelBuffers, type PartModel } from './part-model.ts';
import { Tessellation, type TessellationSettings } from './tessellation.ts';

export type ToModelWorker =
  | { type: 'load'; load: number; input?: ModelInput; settings: TessellationSettings; workers: number;
    edges?: EdgeDetection; encoding?: TextEncoding | 'auto'; subtree?: string }
  /**
   * The last load's scene meshed again (its mesh events and end under `load`); an error if there's none. `models`: the
   * B-rep models (and analyses) the page holds, by part, lent back (each returned with its part's mesh).
   */
  | { type: 'remesh'; load: number; settings: TessellationSettings; workers: number;
    models: [number, PartModel][]; edges?: EdgeDetection;
    /** The B-rep parts' file meshes' arrays, lent to judge them again: each part's given back with its files event. */
    meshes: LentMeshes }
  /** Answered with `cancelled` (its id): after it, no model of the cancelled run comes (handOver asks first). */
  | { type: 'cancel'; id: number }
  /**
   * The page's meshes' arrays lent, by part and key (Viewer.exportModel; mesh-lending.ts): the worker holds only their
   * metadata; and the B-rep models (and analyses) the page holds.
   */
  | { type: 'export'; id: number; request: ExportRequest; meshes: LentMeshes; models: [number, PartModel][];
    /** The pool's workers, where parts are meshed for the export (its meshing: chooseExportMeshes). */
    workers: number };

/** Each export's answer, with the lent meshes and models handed back. */
export type FromModelWorker = ((ModelEvent | { type: 'error'; message: string; code?: OpenErrorCode })
  & { load: number })
  | { type: 'exported'; id: number; result: Exported; meshes: LentMeshes; models: [number, PartModel][] }
  /** The export still going (Viewer.exportModel's watchdog: none for a while, the worker's lost). */
  | { type: 'beat'; id: number }
  /** Parts meshed for an export (those none of whose meshes meet its meshing), of how many. */
  | { type: 'export-progress'; id: number; done: number; total: number }
  /** A cancel taken: every model the cancelled run handed over was sent before this. */
  | { type: 'cancelled'; id: number }
  /**
   * The file meshes' arrays a Mesh again borrowed and didn't give back with a files event (cancelled, or failed),
   * given back as it ends, whatever load is current.
   */
  | { type: 'meshes-back'; load: number; meshes: LentMeshes }
  | { type: 'export-error'; id: number; message: string; meshes: LentMeshes; models: [number, PartModel][] };

const scope = globalThis as unknown as {
  postMessage(msg: FromModelWorker, transfer?: Transferable[]): void;
  onmessage: ((e: MessageEvent<ToModelWorker>) => void) | null;
};

/** How often an export says it's still going (ms). */
export const BEAT_MS = 1000;

const tessellation = new Tessellation();
/** cad-oracle as this thread's mesh judge and area oracle, and cad-geom's module: undefined, or why either failed. */
const oracle = oracleHere();
/** A load's or remesh's events as they go to the page: the end's diagnostics with the judge's failure, if it failed. */
const withOracle = (ev: ModelEvent, failed: string | undefined): ModelEvent => failed === undefined
  || ev.type !== 'done' ? ev : { ...ev, diagnostics: [...ev.diagnostics, coded('warning', 'pool.oracleFailed',
    { error: failed })] };
let current = 0;
/** The last load's scene, its slots filled as it's meshed, and the settings it's meshed with. */
let last: { scene: Scene; settings: TessellationSettings } | undefined;

scope.onmessage = async (e) => {
  const msg = e.data;
  if (msg.type === 'cancel') {
    current++;
    tessellation.dispose();
    scope.postMessage({ type: 'cancelled', id: msg.id });
    return;
  }
  if (msg.type === 'export') {
    // The lent arrays into the worker's meshes (by their keys), to hand back whatever happens: each lent again, those
    // whose mesh isn't here (none should be) as they came.
    const borrowed = new Map<string, Mesh>();
    const giveMeshes = (): LentMeshes => msg.meshes.map(([part, key, arrays]) => {
      const m = borrowed.get(`${part}:${key}`);
      return [part, key, m ? lendMesh(m) : arrays];
    });
    // (The models it holds: all, unless taking them back failed.)
    const giveBack = (): [number, PartModel][] => (last ? msg.models.flatMap(([part]) => isLent(last!.scene, part)
      ? [] : [[part, handOver(last!.scene, part)] as [number, PartModel]]) : []);
    const modelBuffers = (models: [number, PartModel][]) => models.flatMap(([, m]) => partModelBuffers(m));
    // A beat each second while it goes (between the exporters' steps: their encoders' work doesn't pause).
    scope.postMessage({ type: 'beat', id: msg.id });
    const beat = setInterval(() => scope.postMessage({ type: 'beat', id: msg.id }), BEAT_MS);
    const parts = last?.scene.parts ?? [];
    try {
      // (cad-geom's module, for STEP's edges: a load has waited for it already, unless the export came first.)
      await oracle;
      if (!last) throw new Error('no model to export');
      for (const [part, key, arrays] of msg.meshes) {
        const m = parts[part] && meshByKey(parts[part], key);
        if (!m || !isLentMesh(m)) continue;
        restoreMesh(m, arrays);
        borrowed.set(`${part}:${key}`, m);
      }
      takeBack(last.scene, msg.models);
      needModels(last.scene, meshable(last.scene));
      // Each part's export mesh: one it has that meets the export's meshing, else one made so (none written without
      // a meshing: STEP without meshes); cleared once written. (A pause lets the beat's timer run between the
      // exporters' steps.)
      const scene = last.scene, meshing = msg.request.meshing;
      const chosen = meshing ? await chooseExportMeshes(scene, { ...last.settings, ...meshing }, msg.workers,
        tessellation, (done, total) => scope.postMessage({ type: 'export-progress', id: msg.id, done, total }))
        : { meshes: new Map<number, Mesh>(), diagnostics: [] };
      const made = await withExportMeshes(scene, chosen.meshes, async (): Promise<Exported> => {
        // (The parts failing the target: their meshes left out, the export refused, or written as they are.)
        const applied = meshing ? applyFailing(scene, meshing.target, msg.request.failing) : undefined;
        if (applied?.refused) return { chunks: [], diagnostics: [applied.diagnostic!], refused: true };
        const x = await exportModel(scene, msg.request, { locateFile: () => dracoEncoderWasm },
          () => new Promise((r) => setTimeout(r, 0)));
        return applied?.diagnostic ? { ...x, diagnostics: [applied.diagnostic, ...x.diagnostics] } : x;
      });
      const result = { ...made, diagnostics: [...chosen.diagnostics, ...made.diagnostics] };
      const buffers = [...result.chunks, ...(result.bin ? [result.bin] : [])].flatMap((c) =>
        typeof c === 'string' ? [] : [c.buffer as ArrayBuffer]);
      const models = giveBack(), meshes = giveMeshes();
      scope.postMessage({ type: 'exported', id: msg.id, result, meshes, models },
        [...new Set([...buffers, ...arrayBuffers(meshes.map(([, , a]) => a)), ...modelBuffers(models)])]);
    } catch (err) {
      const models = giveBack(), meshes = giveMeshes();
      scope.postMessage({ type: 'export-error', id: msg.id, message: (err as Error).message ?? String(err),
        meshes, models }, [...new Set([...arrayBuffers(meshes.map(([, , a]) => a)), ...modelBuffers(models)])]);
    } finally {
      clearInterval(beat);
    }
    return;
  }
  const load = msg.load;
  current = load;
  const failed = await oracle;
  if (msg.type === 'remesh') {
    const borrowed = new Set<Mesh>();
    try {
      if (!last) throw new Error('no model to mesh again');
      // (Whatever follows: a later cancel leaves them here, and the next remesh finds them.)
      takeBack(last.scene, msg.models);
      // (The settings it's now meshed with, for exports.)
      last.settings = msg.settings;
      // The file meshes' arrays lent, into the worker's meshes (by their keys).
      const parts = last.scene.parts;
      for (const [part, key, arrays] of msg.meshes) {
        const m = parts[part] && meshByKey(parts[part], key);
        if (!m || !isLentMesh(m)) continue;
        restoreMesh(m, arrays);
        borrowed.add(m);
      }
      await remeshModelIn(last.scene, msg.settings, msg.workers, tessellation, (ev, transfer) => {
        if (load === current) scope.postMessage({ ...withOracle(ev, failed), load }, transfer ?? []);
      }, () => load !== current, msg.edges, borrowed);
    } catch (err) {
      if (load === current) scope.postMessage({ type: 'error', message: (err as Error).message ?? String(err), load });
    } finally {
      // (Those not given back with their part's files event: whatever happened, and whatever load is current.)
      const back: LentMeshes = (last?.scene.parts ?? []).flatMap((p, part) => meshKeys(p).flatMap(([key, m]) =>
        (borrowed.has(m) ? [[part, key, lendMesh(m)] as LentMeshes[number]] : [])));
      if (back.length) scope.postMessage({ type: 'meshes-back', load, meshes: back },
        arrayBuffers(back.map(([, , a]) => a)));
    }
    return;
  }
  last = undefined;
  try {
    // (The message as the source: its input taken by the import, so the file goes once imported.)
    await loadModelIn(msg, msg.settings, msg.workers, tessellation, (ev, transfer) => {
      if (load === current) scope.postMessage({ ...withOracle(ev, failed), load }, transfer ?? []);
    }, () => load !== current, { draco: { locateFile: () => dracoWasm } }, (scene) => {
      if (load === current) last = { scene, settings: msg.settings };
    });
  } catch (err) {
    // (An open's failure of a known kind keeps its code: the page tells it apart by that.)
    if (load === current) scope.postMessage({ type: 'error', message: (err as Error).message ?? String(err), load,
      ...(err instanceof OpenError ? { code: err.code } : {}) });
  }
};
