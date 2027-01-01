// Loading a model as a stream of events, off the thread that shows it: the viewer's model worker (kerne-gui's
// model-worker.ts and docs/dev-notes.md, so the page never waits on parsing), or a server's pipeline (pipeline.ts).
// Every format goes through the library's importers into the scene model: @ncotb/importers. "The page" below is
// whoever holds what's handed over: the viewer's page, or the pipeline's own holder.
// The scene comes first, without its parts' B-rep models, its parts' file meshes with it (their arrays the page's
// from then on: mesh-lending.ts), those without a B-rep drawn at once; then the file meshes judged and chosen (the
// files events: a B-rep part's drawn only once chosen); then, with Heal B-reps, the models of the parts to mesh healed
// (cad-heal) in the tessellation pool's workers, several at once, its progress as the import's healing phase, and
// which parts are still to heal (the healing and healed events: the tree's spinners); then each of those parts' mesh
// as tessellation delivers it, with its B-rep model and analysis handed over to the page (the buffers transferred:
// handOver below), and the other placed B-rep parts' models with their measures (held); then the end, with
// judging's, healing's and the tessellation's diagnostics and what meshed it.

import { openAnalysis, openBrep } from '@ncotb/cad-brep';
import { chooseFileMeshes, floatPositions, judgeFileMeshes, measureScene, partFeed, partInstances, poolJudge,
  poolMeasurer, poolThinner, poolTidier, tessellateScene, workTimes, type Diagnostic, type Measures, type Mesh,
  type Part, type Scene, type SceneBounds, TARGETS, type TargetName, type TessellationParameters,
  tessellationParameters, type TessellationResult, type Tessellator, type TessellatorInfo } from '@ncotb/cad-scene';
import { healScene, type PartHealer, poolHealer } from '@ncotb/cad-heal';
import { type KernePoolBase, poolTriage } from '@ncotb/kerne-workers';
import type { GltfImportOptions } from '@ncotb/gltf-import';
import { type ImportChoices, importModel, type ModelInput, withImportChoices } from '@ncotb/importers';
import type { ImportOptions, ImportProgress, TextEncoding } from '@ncotb/step-import';
import { OpenError } from './open-error.ts';
import { subtreeOf } from './subtree.ts';
import { partModelBuffers, type PartModel } from './part-model.ts';
import { arrayBuffers, isLentMesh, lendMesh, type LentMeshes, MESH_ARRAYS, type MeshArrays, type Slot, SLOTS }
  from './mesh-lending.ts';
import { DEFAULT_DETECTION, findEdges, type EdgeDetection } from './edges.ts';
import type { CacheStats } from '@ncotb/tess-cache';
import { pushAll } from './arrays.ts';
import { deflectionsOf, healingOf, keepsFailing, limitsOf, minAngleOf, SLOT_OF, slotOf, targetOf, thinOf, TIDY_MODULE,
  TRIAGE_MODULE, type TessellationSettings, importChoicesOf } from './settings.ts';
import type { Tessellation } from './tessellation.ts';

/**
 * What meshed a model: the backend's name and version, the workers, the cache's counts (if it was on: since its pool
 * was made), how many pools its tessellation has made (a cancel makes the next load start a new one), whose meshes its
 * parts have, and each backend's cache's counts over this load or Mesh again alone (`cacheRun`, if it was on).
 */
export interface Meshing {
  /** The backend's name and version (the tessellator's). */
  backend: string;
  /** The tessellation's pool's workers. */
  workers: number;
  /** The mesh cache's counts since its pool was made, if it was on. */
  cache?: CacheStats;
  /** How many pools the tessellation has made. */
  pools?: number;
  /** Whose meshes the parts have (meshedByOf). */
  meshedBy?: MeshedBy;
  /** Each backend's cache's counts over this load or Mesh again alone, if it was on (cacheRunOf). */
  cacheRun?: CacheRun[];
  /** The mesh cache's limit in bytes (tess-cache's storageLimit: the browser's quota's share, the device's cap). */
  cacheLimit?: number;
  /** tess-kerne's most triangles a face, as its init resolved it (Settings' Triangle cap), where it meshes. */
  capCeiling?: number;
  /** The faces of the parts meshed (facesOf). */
  faces?: number;
  /** How many of `faces` the fallback meshed. */
  fallbackFaces?: number;
  /**
   * Milliseconds of healing (healIn, none where it healed nothing) and of meshing (tessellateScene): the two overlap,
   * so their wall time together split by their shares of the parts' work (cad-scene's workTimes).
   */
  healMs?: number;
  /** Milliseconds of meshing, split as `healMs` says. */
  meshMs?: number;
}

/**
 * A result's faces (its ranges' source ids, each once: those withheld too, as their ranges stay) and how many the
 * fallback meshed (`meshedBy`'s: cad-scene's FallbackTessellator gives it; none without a fallback).
 */
export function facesOf(r: Pick<TessellationResult, 'faces' | 'meshedBy'>): { faces: number; fallback: number } {
  const ids = new Set(r.faces.flatMap((f) => (f.entityId === null ? [] : [f.entityId])));
  return { faces: ids.size, fallback: r.meshedBy?.faces.length ?? 0 };
}

/** A tessellator whose results are counted as they pass (facesOf, summed in `tally`), the rest of it as it is. */
export function countingFaces(tess: Tessellator): { tess: Tessellator; tally: { faces: number; fallback: number } } {
  const tally = { faces: 0, fallback: 0 };
  const tessellate: Tessellator['tessellate'] = async (req, onProgress) => {
    const r = await tess.tessellate(req, onProgress);
    const n = facesOf(r);
    tally.faces += n.faces;
    tally.fallback += n.fallback;
    return r;
  };
  // (A proxy, not a copy: a class's methods keep their `this`.)
  return { tess: new Proxy(tess, { get: (t, k) => {
    if (k === 'tessellate') return tessellate;
    const v = Reflect.get(t, k) as unknown;
    return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
  } }), tally };
}

/**
 * A backend's mesh cache over one load or Mesh again: its requests (a part's, or the fallback's for a part or some of
 * its faces) answered from the cache (`hits`) and meshed anew (`misses`).
 */
export interface CacheRun {
  /** The backend whose cache it is. */
  backend: string;
  /** Requests answered from the cache. */
  hits: number;
  /** Requests meshed anew. */
  misses: number;
}

/** Each cache's counts between two of `Tessellation.describe`'s readings of the same caches (primary first). */
export function cacheRunOf(before: readonly { backend: string; stats: CacheStats }[],
  after: readonly { backend: string; stats: CacheStats }[]): CacheRun[] {
  return after.map(({ backend, stats }, i) => {
    const b = before[i]?.backend === backend ? before[i]!.stats : { hits: 0, misses: 0, errors: 0 };
    return { backend, hits: stats.hits - b.hits, misses: stats.misses - b.misses };
  });
}

/**
 * How many parts' meshes each backend made (meshedByOf): the primary's whole, the fallback's whole, and the primary's
 * with some faces the fallback's; `fallback` none where there was none.
 */
export interface MeshedBy {
  /** The primary backend's name. */
  primary: string;
  /** The fallback's name; absent where there was none. */
  fallback?: string;
  /** Parts meshed by the primary alone, by the fallback alone, and by the primary with some faces the fallback's. */
  parts: { primary: number; fallback: number; mixed: number };
}

/**
 * Whose meshes parts have: the backends by the tessellator's info (FallbackTessellator's `backends`, else its name),
 * each mesh by its `facesFromFallback` (the fallback's whole, some of its faces, or none of them: the primary's).
 */
export function meshedByOf(info: Pick<TessellatorInfo, 'name' | 'backends'>,
  meshes: readonly Mesh['facesFromFallback'][]): MeshedBy {
  const primary = info.backends?.primary ?? info.name, fallback = info.backends?.fallback;
  const parts = { primary: 0, fallback: 0, mixed: 0 };
  for (const m of meshes) {
    if (m === 'all') parts.fallback++;
    else if (m?.length) parts.mixed++;
    else parts.primary++;
  }
  return { primary, ...(fallback ? { fallback } : {}), parts };
}

/** A model's file (@ncotb/importers' ModelInput): its format, its bytes, the files it names, its name. */
export type { ModelInput };

/** What a load reads (its input, taken), and how edges are found for meshes without their own (else the defaults). */
export interface ModelSource {
  /** The file, taken out (cleared) as the import begins: only the import needs it. */
  input?: ModelInput;
  /**
   * The node of the file's tree to load alone, with what's beneath it (a tree path: cad-scene's tree-paths.ts), in its
   * own frame (cad-scene's subScene); absent: the whole file.
   */
  subtree?: string;
  /** How edges are found for meshes without their own; absent: the defaults. */
  edges?: EdgeDetection;
  /** A STEP file's text encoding (step-import's `encoding`): auto where not given. */
  encoding?: TextEncoding | 'auto';
}

/**
 * importModel on a source's input, taken out of the source. In a function of its own, which returns at once: a
 * suspended async frame (loadModelIn's, the worker's handler's) keeps its locals, even dead ones, so one that had seen
 * the bytes would keep them through the meshing that follows.
 */
function importTaken(source: ModelSource, gltf: GltfImportOptions,
  step: Pick<ImportOptions, 'onProgress' | 'heal' | 'encoding'>, choices: ImportChoices): Promise<Scene> {
  if (source.encoding) step = { ...step, encoding: source.encoding };
  const input = source.input;
  if (!input) throw new Error('loadModelIn: the source has no input (already taken)');
  source.input = undefined;
  const subtree = source.subtree;
  // (Every format by @ncotb/importers: the STEP importer's progress and healing, glTF's Draco; the rest their own.)
  return importModel(input, withImportChoices(choices, { gltf, step })).then((scene) => {
    if (subtree === undefined) return scene;
    const sub = subtreeOf(scene, subtree);
    if (!sub) throw new OpenError('noSubtree', `no node ${subtree} in the file's tree`);
    return sub;
  });
}

/** What a load or Mesh again tells its page, in order: the worker's messages (pipeline.ts says them as WorkEvents). */
export type ModelEvent =
  /** What the import is doing, before the scene (STEP's phases, step-import's ImportProgress). */
  | { type: 'importing'; progress: ImportProgress }
  /**
   * Healing's parts (by index) still to heal: every one it heals as it begins (healed events follow, one each), none
   * once it has ended.
   */
  | { type: 'healing'; parts: number[] }
  /** A part healed (or its healing failed: its model as it was). */
  | { type: 'healed'; part: number }
  /** The scene, and how many of its parts' edges are to be found (edges events follow, one each). */
  | { type: 'scene'; scene: Scene; edgeParts: number }
  /**
   * A part meshed, with its measures (Part.measures) where the backend gave them: the page's scene lacks them; edges
   * found from its triangles where the backend gave none (edges.ts); and its B-rep model's buffer and its analysis's
   * where it has one, handed over to the page (handOver), meshed or failed.
   */
  | ({ type: 'mesh'; part: number; mesh: Mesh | undefined; measures?: Measures; foundEdges?: Float32Array }
    & PartModel)
  /**
   * A part's file meshes judged (what judging gave each, in Part.meshesFromFile's order) or chosen again: `drawn` the
   * one its target's slot now holds (an index into them), none where none; `foundEdges` where it has no edges of its
   * own.
   */
  | { type: 'files'; part: number; meshes: FileMeshFacts[]; drawn?: number; foundEdges?: Float32Array;
    /** The part's file meshes' arrays borrowed from the page for Mesh again (to judge again), given back. */
    back?: LentMeshes }
  /**
   * A placed B-rep part not meshed this time (drawn from its file's mesh): its measures, where it has some, and its
   * B-rep model and analysis handed over to the page.
   */
  | ({ type: 'held'; part: number; measures?: Measures } & PartModel)
  /**
   * Mesh again begins: the slots each placed part keeps (Part.meshForRendering, ...), the others dropped on both sides
   * (the page's drawing stays till each part's new mesh comes).
   */
  | { type: 'slots'; slots: [number, Slot[]][] }
  /** Edges found from a part's mesh from the file, which has none of its own (edges.ts): segments. */
  | { type: 'edges'; part: number; positions: Float32Array }
  /** The end; `bounds` the model's sphere made again from the meshes (tessellateScene), where it changed. */
  | { type: 'done'; diagnostics: Diagnostic[]; meshing?: Meshing; bounds?: SceneBounds };

/** What judging gave a file mesh (cad-scene's judgeFileMeshes), as the page gets it: its metadata, no arrays. */
export type FileMeshFacts = Pick<Mesh, 'faceTriageRecords' | 'defectFaces' | 'sourceBrepHash'>;

/** How often the import's progress is told, in milliseconds, within a phase. */
export const PROGRESS_MS = 200;

/**
 * The scene without its parts' B-rep models (the model worker meshes; the page needs none): what can be posted to
 * another thread. Its parts' `brep` is there (a part has a B-rep) but its `model` isn't, which Brep's type doesn't
 * allow, knowingly: library code given these parts must not read the model. Meshes `lent` (lendMesh's, here with
 * stand-ins) go with the arrays they lent, each once (a slot and the file mesh it is, one mesh).
 */
export function postable(scene: Scene, lent: ReadonlyMap<Mesh, MeshArrays> = new Map()): Scene {
  const copies = new Map<Mesh, Mesh>();
  const post = (m: Mesh | undefined) => {
    if (!m || !lent.has(m)) return m;
    if (!copies.has(m)) copies.set(m, { ...m, ...lent.get(m) });
    return copies.get(m)!;
  };
  return { ...scene, parts: scene.parts.map((p) => {
    const q: Part = { ...p, ...(p.brep ? { brep: { model: undefined as never } } : {}) };
    if (p.meshesFromFile) q.meshesFromFile = p.meshesFromFile.map((m) => post(m)!);
    for (const k of SLOTS) if (p[k]) q[k] = post(p[k]);
    return q;
  }) };
}

// Who holds each part's B-rep model and its analysis (healing's: cad-heal heals again from the source's values it
// keeps), which move together. The page owns them at rest: each goes to it with its part's mesh event (handOver),
// meshed or failed, once meshing is done with it; the worker borrows them back (takeBack) for what needs them, Mesh
// again (healing first) and export. One copy, moved, never copied: while the page holds a model, the worker's part has
// stand-ins for it and its analysis that throw on any use (lentModel), so nothing here reads what it doesn't hold.
// Models of parts never meshed (not placed) stay here.

/**
 * A part's model or analysis used where it isn't: `lent` a stand-in read (`key`), `alreadyLent` handed over twice,
 * `notLent` a model taken back that wasn't lent, `analysisNotLent` or `analysisMissing` an analysis back without its
 * model's or a model back without its analysis, `modelsLent` models needed that are with the page (`parts`).
 */
export class LentError extends Error {
  /** Which misuse (above). */
  readonly code: 'lent' | 'alreadyLent' | 'notLent' | 'analysisNotLent' | 'analysisMissing' | 'modelsLent';
  /** The parts whose models were needed (`modelsLent`); empty for the others. */
  readonly parts: readonly number[];
  /** The property read, where a stand-in was read. */
  readonly key: string | undefined;
  constructor(code: LentError['code'], message: string, parts: readonly number[], key?: string) {
    super(message);
    this.name = 'LentError';
    this.code = code;
    this.parts = parts;
    this.key = key;
  }
}

/** The stand-ins of models and analyses with the page. */
const lentModels = new WeakSet<object>();

/** A stand-in for a part's model (or its analysis) while the page holds it: any use throws. */
function lentModel<T>(part: number, what = 'B-rep model'): T {
  const m = new Proxy({}, { get(_t, key) {
    throw new LentError('lent',
      `part ${part}'s ${what} is with the page (reading ${String(key)}): borrow it back first`, [part], String(key));
  } });
  lentModels.add(m);
  return m as T;
}

/** Whether a part's model is with the page. */
export const isLent = (scene: Scene, part: number) => {
  const m = scene.parts[part]?.brep?.model;
  return !!m && lentModels.has(m);
};

/**
 * A part's model and analysis handed to the page: their buffers, to transfer; the part left with stand-ins
 * (lentModel).
 */
export function handOver(scene: Scene, part: number): PartModel {
  const brep = scene.parts[part]!.brep!;
  if (lentModels.has(brep.model)) {
    throw new LentError('alreadyLent', `part ${part}'s B-rep model is with the page already`, [part]);
  }
  const out: PartModel = { model: brep.model.buffer };
  brep.model = lentModel(part);
  if (brep.analysis) {
    out.analysis = brep.analysis.buffer;
    brep.analysis = lentModel(part, 'B-rep analysis');
  }
  return out;
}

/**
 * Models and analyses back from the page, by part (their buffers, transferred): opened again. Each must come back as
 * it went: an analysis with the model it went with, none without.
 */
export function takeBack(scene: Scene, models: readonly (readonly [number, PartModel])[]): void {
  for (const [part, m] of models) {
    const p = scene.parts[part];
    if (!p?.brep || !lentModels.has(p.brep.model)) {
      throw new LentError('notLent', `part ${part}'s B-rep model wasn't lent`, [part]);
    }
    const lentAnalysis = !!p.brep.analysis && lentModels.has(p.brep.analysis);
    if (lentAnalysis !== !!m.analysis) {
      throw new LentError(m.analysis ? 'analysisNotLent' : 'analysisMissing',
        `part ${part}'s B-rep analysis ${m.analysis ? 'wasn\'t lent' : 'didn\'t come back'}`, [part]);
    }
  }
  for (const [part, m] of models) {
    const p = scene.parts[part]!, brep = p.brep!;
    brep.model = openBrep(m.model);
    if (m.analysis) brep.analysis = openAnalysis(m.analysis);
  }
}

/** Throws unless the worker holds the models of these parts (a caller that didn't take them back first). */
export function needModels(scene: Scene, parts: readonly number[]): void {
  const lent = parts.filter((i) => isLent(scene, i));
  if (lent.length) {
    throw new LentError('modelsLent', `${lent.length} parts' B-rep models are with the page (part ${lent[0]}...)`,
      lent);
  }
}

/**
 * Each part's model its own buffer (copied where parts share one), as each is transferred alone (a transfer detaches
 * the buffer for every view of it).
 */
export function ownBuffers(scene: Scene): void {
  const seen = new Set<ArrayBuffer>();
  for (const p of scene.parts) {
    if (!p.brep) continue;
    if (seen.has(p.brep.model.buffer)) {
      p.brep.model = openBrep(p.brep.model.buffer.slice(0));
    }
    seen.add(p.brep.model.buffer);
  }
}

/** A mesh with triangles and no edges of its own (as the scene graph draws them): its edges are to be found. */
export const needsEdges = (mesh: Mesh) => mesh.indices.length > 0 && !mesh.edges?.length;

/** A mesh's edges found as `d` says (meshes and placements are millimetres, placements rigid: its grid in mm). */
export const edgesOf = (mesh: Mesh, d: EdgeDetection = DEFAULT_DETECTION) => findEdges(floatPositions(mesh),
  mesh.indices, d.angle, 1 / d.grid);

/** The parts placed somewhere in the tree. */
function placedParts(scene: Scene): Set<number> {
  const placed = new Set<number>();
  for (const pi of partInstances(scene)) placed.add(pi.part);
  return placed;
}

/**
 * The file meshes to find edges on: each placed part's drawn mesh (its `slot`) where it's one of the file's, without
 * edges of its own; `parts` only those, where given.
 */
export function edgeJobs(scene: Scene, slot: Slot, parts?: readonly number[]): { part: number; mesh: Mesh }[] {
  const placed = placedParts(scene);
  return (parts ?? scene.parts.map((_, i) => i)).flatMap((part) => {
    const p = scene.parts[part]!, mesh = p[slot];
    return mesh && p.meshesFromFile?.includes(mesh) && needsEdges(mesh) && placed.has(part) ? [{ part, mesh }] : [];
  });
}

/** The brep parts to mesh: those placed somewhere in the tree (others would never be drawn). */
export function meshable(scene: Scene): number[] {
  const placed = placedParts(scene);
  return scene.parts.flatMap((p, i) => (p.brep && placed.has(i) ? [i] : []));
}

/** The placed brep parts without a mesh in `slot`: what meshing an optree's scene has to do (the rest kept as is). */
export function partsLackingMesh(scene: Scene, slot: Slot): number[] {
  return meshable(scene).filter((i) => !scene.parts[i]![slot]);
}

/** The buffers of the scene's file meshes (Part.meshesFromFile), once each, to transfer. */
export function fileBuffers(scene: Scene): ArrayBuffer[] {
  return [...new Set(scene.parts.flatMap((p) => (p.meshesFromFile ?? []).flatMap((m) => meshBuffers(m))))];
}

/** The buffers of a mesh's arrays, once each, to transfer rather than copy. */
export function meshBuffers(mesh: Mesh | undefined): ArrayBuffer[] {
  if (!mesh) return [];
  const out = new Set<ArrayBuffer>();
  for (const k of MESH_ARRAYS) {
    const a = mesh[k];
    if (a && a.buffer instanceof ArrayBuffer) out.add(a.buffer);
  }
  return [...out];
}

/**
 * A part's mesh as the page gets it under a target: its defects (Mesh.defectFaces, defectEdgePositions) dropped where
 * the target only warns of them (its `crit-manifold` has no error level: rendering's), so that only errors are marked
 * red and drawn as alerts.
 */
export function defectsInError(mesh: Mesh, target: TargetName): Mesh {
  if (TARGETS[target].levels['crit-manifold'].error !== undefined) return mesh;
  if (!mesh.defectFaces && !mesh.defectEdgePositions) return mesh;
  const { defectFaces: _f, defectEdgePositions: _e, ...rest } = mesh;
  return rest;
}

/**
 * Imports a model (taking `source`'s input) and meshes its placed brep parts, telling `emit` as it goes; stops early,
 * quietly, once `cancelled` says so (the caller stops the tessellation too). `keep` is given the scene as soon as it's
 * imported. Each part draws its target's slot (slotOf): parts without a B-rep at once, the best of the file's meshes
 * as the file gives them, then judged in the pool's workers and chosen again (chooseFiles); the B-rep parts healed,
 * each one's file meshes judged against its healed model and chosen once it's healed, the rest meshed (meshModelIn).
 */
export async function loadModelIn(source: ModelSource, settings: TessellationSettings, workers: number,
  tessellation: Pick<Tessellation, 'get' | 'describe'>, emit: (e: ModelEvent, transfer?: ArrayBuffer[]) => void,
  cancelled: () => boolean, gltf: GltfImportOptions = {}, keep?: (scene: Scene) => void): Promise<void> {
  // The import's phases as they begin, and its progress through them at most every PROGRESS_MS.
  let told = -Infinity, phase = '';
  const onProgress = (progress: ImportProgress) => {
    const now = performance.now();
    if (cancelled() || progress.phase === phase && now - told < PROGRESS_MS) return;
    [told, phase] = [now, progress.phase];
    emit({ type: 'importing', progress });
  };
  const scene = await importTaken(source, gltf, { onProgress, heal: { heal: false } }, importChoicesOf(settings));
  if (cancelled()) return;
  ownBuffers(scene);
  // (Kept by the caller, to export and mesh again later.)
  keep?.(scene);
  const slot = slotOf(settings), limits = limitsOf(settings);
  // Parts without a B-rep drawn at once: the best of their file meshes by the records the file gave, else the
  // coarsest (chosen again once judged).
  const quick = await chooseFileMeshes(plainParts(scene), limits);
  for (const [i, m] of quick.chosen) scene.parts[i]![slot] = m;
  // The file meshes still needed here: those to judge (without records), every B-rep part's (judged and chosen once
  // its part is healed) and those drawn without edges of their own, which get edges found from their triangles part
  // by part after the scene goes (edges.ts: off the page's thread, and not holding up meshing). Their buffers are
  // copied to the page rather than transferred, and the meshes lent (lendMesh) once done here; the others'
  // transferred, and lent at once.
  const jobs = edgeJobs(scene, slot);
  const needed = new Set<Mesh>(jobs.map((j) => j.mesh));
  for (const p of scene.parts) {
    for (const m of p.meshesFromFile ?? []) if (p.brep || !m.faceTriageRecords) needed.add(m);
  }
  const kept = new Set([...needed].flatMap((m) => meshBuffers(m)));
  // (A mesh sharing a buffer with one needed here is copied too, and kept till then.)
  const files = scene.parts.flatMap((p) => p.meshesFromFile ?? []);
  for (const m of files) if (meshBuffers(m).some((b) => kept.has(b))) needed.add(m);
  const lent = new Map(files.filter((m) => !needed.has(m)).map((m) => [m, lendMesh(m)] as const));
  emit({ type: 'scene', scene: postable(scene, lent), edgeParts: jobs.length }, arrayBuffers([...lent.values()]));
  const edges = (async () => {
    for (const { part, mesh } of jobs) {
      await new Promise((r) => setTimeout(r, 0));
      if (cancelled()) return;
      const positions = edgesOf(mesh, source.edges);
      emit({ type: 'edges', part, positions }, [positions.buffer as ArrayBuffer]);
    }
  })();
  try {
    const said = scene.parts.some((p) => !p.brep && p.meshesFromFile?.length)
      ? await chooseFiles(scene, settings, workers, tessellation, emit, cancelled, source.edges) : [];
    if (cancelled()) return;
    await meshModelIn(scene, settings, workers, tessellation, emit, cancelled, edges, source.edges, said);
  } finally {
    // The meshes needed here lent once done with (or the load cancelled): the page has its copies, and nothing here
    // reads their arrays again until Mesh again borrows a B-rep part's back. After the edges' last job, which reads
    // them too.
    await edges;
    for (const m of needed) if (!isLentMesh(m)) lendMesh(m);
  }
}

/** The scene as chooseFileMeshes and judgeFileMeshes see it for the parts without a B-rep: B-rep parts' file meshes
 * left out (theirs are judged and chosen once each is healed: meshModelIn), the other parts themselves; `only`, of
 * those only the parts it holds. */
const plainParts = (scene: Scene, only?: ReadonlySet<number>): Scene => ({ ...scene, parts: scene.parts.map((p, i) =>
  (p.brep || (only && !only.has(i)) ? { ...p, meshesFromFile: [] } : p)) });

/**
 * The file meshes of the parts without a B-rep, those without records judged in the pool's workers (cad-scene's
 * judgeFileMeshes; none with `judge` false), and each such part's mesh chosen again from them under the settings
 * (chooseFileMeshes), each part whose meshes' records or drawn mesh changed told (`files`, with edges found where the
 * mesh drawn has none). `parts`, only these of them (the others left exactly as they are). Returns the judging's and
 * the choice's diagnostics.
 */
export async function chooseFiles(scene: Scene, settings: TessellationSettings, workers: number,
  tessellation: Pick<Tessellation, 'get'>, emit: (e: ModelEvent, transfer?: ArrayBuffer[]) => void,
  cancelled: () => boolean, edges?: EdgeDetection, judge = true, parts?: readonly number[]): Promise<Diagnostic[]> {
  const only = parts && new Set(parts);
  const slot = slotOf(settings), limits = limitsOf(settings), plain = plainParts(scene, only);
  const { workers: n, pool } = await tessellation.get(settings, workers);
  if (cancelled()) return [];
  const unjudged = new Set(plain.parts.flatMap((p) => (p.meshesFromFile ?? []).filter((m) => !m.faceTriageRecords)));
  const was = scene.parts.map((p) => p[slot]);
  const judged = judge ? await judgeFileMeshes(plain, { judge: poolJudge(pool, TIDY_MODULE), target: limits.target,
    linearDeflection: limits.linearDeflection, concurrency: n }) : [];
  if (cancelled()) return [];
  const choice = await chooseFileMeshes(plain, { ...limits, triage: poolTriage(pool, TRIAGE_MODULE) });
  if (cancelled()) return [];
  const placed = placedParts(scene);
  for (const [part, p] of scene.parts.entries()) {
    const own = p.meshesFromFile ?? [], drawn = p[slot];
    // (A part `only` leaves out is neither judged nor chosen (plainParts): its mesh drawn stays, nothing unjudged.)
    if (p.brep || !placed.has(part) || (drawn === was[part] && !own.some((m) => unjudged.has(m)))) continue;
    const found = drawn && drawn !== was[part] && needsEdges(drawn) ? edgesOf(drawn, edges) : undefined;
    emit({ type: 'files', part, meshes: own.map(factsOf), ...(drawn ? { drawn: own.indexOf(drawn) } : {}),
      ...(found ? { foundEdges: found } : {}) }, found ? [found.buffer as ArrayBuffer] : []);
  }
  return [...judged, ...choice.diagnostics];
}

/**
 * What thin meshes record of what was done (cad-scene's thinMesh): not asked of the backend, and the grid's step a
 * part's own, so the keep rule asks the settings' thin meshes of madeThin instead.
 */
const THIN_RECORDS: readonly string[] = ['octNormals', 'positionStep'];

/**
 * Whether two meshes' parameters are the same, every field but THIN_RECORDS (the keep rule's test:
 * TessellationParameters).
 */
export function sameParameters(a: TessellationParameters | undefined, b: TessellationParameters): boolean {
  if (!a) return false;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]) as Set<keyof TessellationParameters>;
  for (const k of keys) if (!THIN_RECORDS.includes(k) && a[k] !== b[k]) return false;
  return true;
}

/** A settings' thin meshes as a key (thinOf), for the keep rule. */
const thinKey = (t: ReturnType<typeof thinOf>) => `${t.octNormals}|${t.quantizePositions}`;

/** The thin meshes asked when each tessellated mesh was made (thinKey of the settings' thinOf). */
const madeThin = new WeakMap<Mesh, string>();

/**
 * The healing each tessellated mesh's model had when the mesh was made (healingOfPart): Mesh again's keep rule keeps
 * a mesh only while its part's model is that one (its sourceBrepHash then still names the part's model, which isn't
 * hashed again here).
 */
const madeFromHealing = new WeakMap<Mesh, string>();

/**
 * Mesh again's keep rule for a part's drawn mesh: a tessellated one, made with exactly `params` (the settings' as
 * tessellateScene would record them: tessellationParameters), from the model the part has and will have (the healing
 * it was made from its part's now, and the settings' healing that one, or none), its model named (sourceBrepHash).
 */
export function keepsDrawn(scene: Scene, part: number, mesh: Mesh | undefined, params: TessellationParameters,
  healing: string, thin: ReturnType<typeof thinOf>): boolean {
  if (!mesh || mesh.provenance !== 'tessellated' || mesh.sourceBrepHash === undefined) return false;
  const now = healingOfPart(scene, part);
  return sameParameters(mesh.tessParams, params) && madeThin.get(mesh) === thinKey(thin)
    && madeFromHealing.get(mesh) === now && (!healing || healing === now);
}

/**
 * The last load's scene meshed again (Mesh again), its models taken back: each placed B-rep part's slots dropped but
 * a drawn mesh the keep rule keeps (keepsDrawn; a slot not drawn always: the page keeps only what it draws), the page
 * told which each part keeps (`slots`); the parts without a B-rep's file meshes chosen again under the settings; then
 * meshModelIn, which judges again the B-rep parts' file meshes `borrowed` from the page where their healing or the
 * judge's deflection changed, and gives each part's back with its files event.
 */
export async function remeshModelIn(scene: Scene, settings: TessellationSettings, workers: number,
  tessellation: Pick<Tessellation, 'get' | 'describe'>, emit: (e: ModelEvent, transfer?: ArrayBuffer[]) => void,
  cancelled: () => boolean, edges?: EdgeDetection, borrowed: Set<Mesh> = new Set()): Promise<void> {
  if (cancelled()) return;
  needModels(scene, meshable(scene));
  const { tess } = await tessellation.get(settings, workers);
  if (cancelled()) return;
  const slot = slotOf(settings), min = minAngleOf(settings);
  const params = tessellationParameters(tess.info, { ...deflectionsOf(settings), target: targetOf(settings),
    ...(min !== undefined ? { minAngle: min } : {}), keepFailingFaces: keepsFailing(settings) });
  const healing = healingOf(settings), placed = placedParts(scene);
  const slots: [number, Slot[]][] = [];
  for (const [part, p] of scene.parts.entries()) {
    if (!placed.has(part)) continue;
    if (p.brep) {
      const keepIt = keepsDrawn(scene, part, p[slot], params, healing, thinOf(settings));
      for (const k of SLOTS) if (!(keepIt && k === slot)) delete p[k];
    }
    slots.push([part, SLOTS.filter((k) => !!p[k])]);
  }
  emit({ type: 'slots', slots });
  const said = scene.parts.some((p) => !p.brep && p.meshesFromFile?.length)
    ? await chooseFiles(scene, settings, workers, tessellation, emit, cancelled, edges, false) : [];
  if (cancelled()) return;
  await meshModelIn(scene, settings, workers, tessellation, emit, cancelled, Promise.resolve(), edges, said,
    borrowed);
}

/** What judging gave a file mesh, as the page gets it. */
const factsOf = (m: Mesh): FileMeshFacts => ({ ...(m.faceTriageRecords ? { faceTriageRecords: m.faceTriageRecords }
  : {}), ...(m.defectFaces ? { defectFaces: m.defectFaces } : {}),
  ...(m.sourceBrepHash !== undefined ? { sourceBrepHash: m.sourceBrepHash } : {}) });

/**
 * What each file mesh we judged was judged under: its part's healing and, where it doesn't say its own deflection
 * (tessParams), the target and deflection in effect (judgeFileMeshes judges at it, crit-area's verdict included). One
 * judged under another is judged again (Mesh again, its arrays borrowed from the page).
 */
const judgedUnder = new WeakMap<Mesh, string>();

/**
 * Meshes a scene's placed brep parts (a load's, or the last load's again: Mesh again), telling `emit` each part's mesh
 * as it comes, then the end; stops early, quietly, once `cancelled` says so. Every B-rep part is healed (placed or
 * not); a part with file meshes then has them judged against its healed model where they've no records (or, with
 * their arrays here, were judged under another healing or deflection: judgedUnder) and its mesh chosen from them
 * (`files`, giving back the meshes `borrowed` from the page), measured where it has no measures or was healed now, and
 * its model handed back (`held`); the parts with none, or none chosen, meshed. A part drawing a mesh already (Mesh
 * again's keep rule) is held as it is. `before` is waited for before the end; `edges`, how edges are found for meshes
 * without their own; `said`, diagnostics to end with (before healing's and meshing's); `parts`, only these of the
 * placed brep parts (partsLackingMesh's, say), the others left exactly as they are (default all of them).
 */
export async function meshModelIn(scene: Scene, settings: TessellationSettings, workers: number,
  tessellation: Pick<Tessellation, 'get' | 'describe'>, emit: (e: ModelEvent, transfer?: ArrayBuffer[]) => void,
  cancelled: () => boolean, before: Promise<unknown> = Promise.resolve(), edges?: EdgeDetection,
  said: readonly Diagnostic[] = [], borrowed: Set<Mesh> = new Set(), parts?: readonly number[]): Promise<void> {
  const only = parts && new Set(parts), brep = meshable(scene).filter((i) => !only || only.has(i));
  needModels(scene, brep);
  if (!brep.length) {
    await before;
    if (!cancelled()) emit({ type: 'done', diagnostics: [...said] });
    return;
  }
  const slot = slotOf(settings), limits = limitsOf(settings), target = limits.target;
  const kept = brep.filter((i) => !!scene.parts[i]![slot]);
  const withFiles = new Set(brep.filter((i) => !kept.includes(i) && scene.parts[i]!.meshesFromFile?.length));
  const plain = brep.filter((i) => !kept.includes(i) && !withFiles.has(i));
  const { tess, workers: n, pool } = await tessellation.get(settings, workers);
  if (cancelled()) return;
  // (The caches' counts as this run starts: its own are the change.)
  const cachesBefore = tessellation.describe()?.caches;
  const t0 = performance.now();
  const triage = poolTriage(pool, TRIAGE_MODULE), judge = poolJudge(pool, TIDY_MODULE);
  // A part's file meshes judged against its healed model where needed, and its mesh chosen from them.
  const healedNow = new Set<number>(), started = new Set<number>(), chosen: number[] = [], refused: number[] = [];
  const choosing: Diagnostic[][] = [];
  const decide = async (i: number) => {
    started.add(i);
    const p = scene.parts[i]!, own = p.meshesFromFile!, healingNow = healingOfPart(scene, i);
    const under = (m: Mesh) => (m.tessParams ? healingNow : `${healingNow}|${target}|${limits.linearDeflection}`);
    const stale = own.filter((m) => !isLentMesh(m) && (!m.faceTriageRecords
      || (judgedUnder.has(m) && judgedUnder.get(m) !== under(m))));
    for (const m of stale) {
      delete m.faceTriageRecords;
      delete m.defectFaces;
    }
    // (This part alone: the others' file meshes left out.)
    const one = { ...scene, parts: scene.parts.map((q, j) => (j === i ? q : { ...q, meshesFromFile: [] })) };
    const said: Diagnostic[] = [];
    if (stale.length) {
      pushAll(said, await judgeFileMeshes(one, { judge, target, linearDeflection: limits.linearDeflection }));
      for (const m of stale) if (m.faceTriageRecords) judgedUnder.set(m, under(m));
    }
    pushAll(said, (await chooseFileMeshes(one, { ...limits, triage })).diagnostics);
    choosing.push(said);
    const drawn = p[slot];
    (drawn ? chosen : refused).push(i);
    if (cancelled()) return;
    const found = drawn && !isLentMesh(drawn) && needsEdges(drawn) ? edgesOf(drawn, edges) : undefined;
    // (The meshes borrowed from the page go back with it.)
    const back: LentMeshes = own.flatMap((m, k) => {
      if (!borrowed.has(m)) return [];
      borrowed.delete(m);
      return [[i, `f${k}`, lendMesh(m)]];
    });
    emit({ type: 'files', part: i, meshes: own.map(factsOf), ...(drawn ? { drawn: own.indexOf(drawn) } : {}),
      ...(found ? { foundEdges: found } : {}), ...(back.length ? { back } : {}) },
    [...(found ? [found.buffer as ArrayBuffer] : []), ...arrayBuffers(back.map(([, , a]) => a))]);
  };
  // Healing and meshing together: each part meshed once it's healed (or at once, where it isn't healed), in the same
  // pool, through a feed of the parts ready (cad-scene's partFeed); the parts it never gave go out as it ends. A part
  // with file meshes goes to `decide` instead, and those none of whose meshes it chose are meshed once all are
  // decided. A cancel stops the dispatch (`signal`), seen as healing ends or a part is meshed. Every B-rep part is
  // healed, placed or not.
  const feed = partFeed(), stop = new AbortController();
  const halt = () => { if (cancelled() && !stop.signal.aborted) stop.abort(new Error('cancelled')); };
  const decisions: Promise<void>[] = [];
  const ready = (i: number) => (withFiles.has(i) ? void decisions.push(decide(i)) : feed.push(i));
  const healing = healIn(scene, settings, pool, n, (e) => {
    if (e.type === 'healed') healedNow.add(e.part);
    emit(e);
  }, cancelled, ready, only ? brep : undefined);
  const decided = healing.then(async () => {
    for (const i of withFiles) if (!started.has(i)) decisions.push(decide(i));
    halt();
    feed.end();
    await Promise.all(decisions);
  }, (e: unknown) => {
    feed.fail(e as Error);
    throw e;
  });
  const counted = countingFaces(tess);
  // Faces that fail to mesh, and parts that do (errors, timeouts), outlined from the file (cad-scene's `outlines`).
  const min = minAngleOf(settings), thin = thinOf(settings);
  // Each part's mesh, to find whose it is after.
  const made = new Map<number, Mesh>();
  const mesh = (parts: number[], fed?: typeof feed) => tessellateScene(scene, counted.tess, {
    ...deflectionsOf(settings), ...(min !== undefined ? { minAngle: min } : {}), target,
    keepFailingFaces: keepsFailing(settings), ...thin, edges: true, outlines: true,
    // (The parts the cache holds first, so they show at once, then the largest first, so a large part doesn't start
    // last and keep the run going alone.)
    concurrency: n, parts, order: 'cached', ...(fed ? { ready: fed } : {}), signal: stop.signal,
    // (Each part's join, fill and orientation in the pool, not here, where they'd hold every worker idle; one that
    // fails there fails the part.)
    tidier: poolTidier(pool, TIDY_MODULE),
    // (Each mesh made thin in the pool too, its work growing with the part.)
    thinner: poolThinner(pool, TIDY_MODULE),
    // (Each part triaged in the pool too, where crit-triangles' expected counts can be made: tess-kerne is there.)
    triage,
    onPart: (part, kept) => {
      if (kept) {
        made.set(part, kept);
        madeFromHealing.set(kept, healingOfPart(scene, part));
        madeThin.set(kept, thinKey(thin));
      }
      if (cancelled()) return halt();
      const measures = scene.parts[part]!.measures;
      // (A backend that gives no edges: found here, with the mesh.)
      const found = kept && needsEdges(kept) ? edgesOf(kept, edges) : undefined;
      // (Meshing's last use of the part's model and analysis is over: they go to the page with the mesh, whose
      // arrays are lent: the page holds them. Its facts are set by now: tessellateScene's onPart.)
      const held = handOver(scene, part);
      const shown = kept && defectsInError({ ...kept }, target);
      if (kept) lendMesh(kept);
      emit({ type: 'mesh', part, mesh: shown, ...(measures ? { measures } : {}),
        ...(found ? { foundEdges: found } : {}), ...held },
      [...meshBuffers(shown), ...(found ? [found.buffer as ArrayBuffer] : []), ...partModelBuffers(held)]);
    } });
  let diagnostics: Diagnostic[];
  try {
    const first = mesh(plain, feed);
    // (The parts with file meshes none of which was chosen, once all are decided.)
    const second = decided.then(() => (refused.length && !cancelled() ? mesh(refused) : undefined));
    const [a, b] = await Promise.all([first, second]);
    diagnostics = [...a.diagnostics, ...b?.diagnostics ?? []];
  } catch (e) {
    // (Cancelled: ended once its healing and choosing have, which the pool's workers stopping cuts short.)
    if (stop.signal.aborted || cancelled()) return void await decided.catch(() => {});
    throw e;
  }
  const healed = await healing;
  const t2 = performance.now();
  if (cancelled()) return;
  // The parts drawing a file's mesh measured on their models (where they've no measures yet, or were healed now), and
  // handed back, with those kept.
  const measure = chosen.filter((i) => !scene.parts[i]!.measures || healedNow.has(i));
  const before0 = scene.diagnostics.length;
  if (measure.length) {
    await measureScene(scene, { parts: measure, measurer: poolMeasurer(pool, TIDY_MODULE), concurrency: n,
      again: true });
  }
  const measuring = scene.diagnostics.splice(before0);
  if (cancelled()) return;
  for (const part of [...kept, ...chosen]) {
    const measures = scene.parts[part]!.measures, model = handOver(scene, part);
    emit({ type: 'held', part, ...(measures ? { measures } : {}), ...model }, partModelBuffers(model));
  }
  await before;
  if (cancelled()) return;
  const described = tessellation.describe();
  const meshedBy = meshedByOf(tess.info, [...made.values()].map((m) => m.facesFromFallback));
  let meshing: Meshing | undefined;
  if (described) {
    const { caches, ...d } = described;
    const cacheRun = caches?.length && cachesBefore ? cacheRunOf(cachesBefore, caches) : undefined;
    // (The two overlap: their wall time split by their shares of the parts' work, this run's healing's only.)
    const share = healed.healed ? workTimes(scene, t0, [...plain, ...refused]).healShare : 0;
    meshing = { ...d, workers: n, meshedBy, ...(cacheRun ? { cacheRun } : {}), faces: counted.tally.faces,
      fallbackFaces: counted.tally.fallback, healMs: (t2 - t0) * share, meshMs: (t2 - t0) * (1 - share) };
  }
  emit({ type: 'done', diagnostics: [...said, ...healed.diagnostics, ...choosing.flat(), ...measuring,
    ...diagnostics], ...(meshing ? { meshing } : {}), ...(scene.bounds ? { bounds: scene.bounds } : {}) });
}

/**
 * Each placed part's export mesh under `settings` (an export's meshing over the viewer's: export-formats.ts's
 * ExportMeshing): the coarsest of the meshes in its slots that meets them (by triage, as a file's meshes are chosen:
 * chooseFileMeshes) and is no thinner than they ask (thinOf), else of its file's meshes not in its slots, else one
 * tessellated so, in `tessellation`'s pool
 * (its target's slot and measures and the scene's bounds put back as they were: only the export holds
 * that mesh); none where that fails. `progress` told as each part is tessellated. The meshes' arrays must be here
 * (borrowed: mesh-lending.ts), and the models. Returns the meshes by part, and the choice's and meshing's diagnostics.
 */
export async function chooseExportMeshes(scene: Scene, settings: TessellationSettings, workers: number,
  tessellation: Pick<Tessellation, 'get'>, progress?: (done: number, total: number) => void):
  Promise<{ meshes: Map<number, Mesh>; diagnostics: Diagnostic[] }> {
  const placed = placedParts(scene), limits = limitsOf(settings);
  const { tess, workers: n, pool } = await tessellation.get(settings, workers);
  const triage = poolTriage(pool, TRIAGE_MODULE);
  const meshes = new Map<number, Mesh>(), said: Diagnostic[] = [];
  // (Through a copy of the scene whose parts' file meshes are the candidates: chooseFileMeshes writes the copies.)
  const pick = async (candidates: (p: Part) => Mesh[]) => {
    const shadow = { ...scene, parts: scene.parts.map((p, i) => ({ ...p,
      meshesFromFile: placed.has(i) && !meshes.has(i) ? candidates(p) : [] })) };
    const c = await chooseFileMeshes(shadow, { ...limits, triage });
    for (const [i, m] of c.chosen) meshes.set(i, m);
    pushAll(said, c.diagnostics);
  };
  // (No mesh thinner than the export asks: a rendering mesh's grid never serves another target.)
  const asked = thinOf({ ...settings, target: limits.target });
  // (A part without a B-rep has only its file's meshes, thin as they were read: none other can be made.)
  const fits = (p: Part, m: Mesh) => !p.brep
    || (asked.octNormals || !m.octNormals) && (asked.quantizePositions || !m.quantizedPositions);
  const slotted = (p: Part) => [...new Set([p.meshForRendering, p.meshForManufacturing, p.meshForAnalysis]
    .filter((m): m is Mesh => !!m && fits(p, m)))];
  await pick(slotted);
  await pick((p) => (p.meshesFromFile ?? []).filter((m) => fits(p, m) && !slotted(p).includes(m)));
  const rest = meshable(scene).filter((i) => !meshes.has(i));
  if (!rest.length) return { meshes, diagnostics: said };
  const slot = SLOT_OF[limits.target], bounds = scene.bounds;
  const was = rest.map((i) => {
    const p = scene.parts[i]!;
    return { mesh: p[slot], measures: p.measures };
  });
  const min = minAngleOf(settings);
  let done = 0;
  try {
    const r = await tessellateScene(scene, tess, { ...deflectionsOf(settings), ...(min !== undefined
      ? { minAngle: min } : {}), target: limits.target, keepFailingFaces: keepsFailing(settings),
    ...thinOf({ ...settings, target: limits.target }), edges: true,
    concurrency: n, parts: rest, order: 'cached', forExport: true, tidier: poolTidier(pool, TIDY_MODULE),
    thinner: poolThinner(pool, TIDY_MODULE), triage,
    onPart: () => progress?.(++done, rest.length) });
    pushAll(said, r.diagnostics);
    for (const i of rest) {
      const m = scene.parts[i]!.meshForExport;
      if (m) meshes.set(i, m);
    }
  } finally {
    rest.forEach((i, k) => {
      const p = scene.parts[i]!, w = was[k]!;
      delete p.meshForExport;
      if (w.mesh) p[slot] = w.mesh;
      else delete p[slot];
      if (w.measures) p.measures = w.measures;
      else delete p.measures;
    });
    scene.bounds = bounds;
  }
  return { meshes, diagnostics: said };
}

/** cad-heal's module in the pool's workers: the key the viewer's tess-worker.ts gives it. */
export const HEAL_MODULE = '@ncotb/cad-heal';

/**
 * What healIn did to each part of a scene: the healing its model has (healingOf; PART_HEALED where a healing of it was
 * cancelled partway) and that healing's diagnostics; a part absent, its model as imported. The models as imported
 * aren't kept (they'd cost as much memory as the scene's own): other healing heals the models as they are (cad-heal's
 * healPart), and only loading the file again gives them back. Healing's diagnostics that name no part's source are
 * kept under -1, with the last healing's.
 */
interface Healing { key: string; diagnostics: Diagnostic[] }
const healings = new WeakMap<Scene, Map<number, Healing>>();
/** The healing of a scene still going, which the next waits for (a cancelled one ends as its pool's workers stop). */
const healingNow = new WeakMap<Scene, Promise<unknown>>();
/**
 * A healing key no settings make: a part's model perhaps part healed, by a healing cancelled before it ended (healing
 * it again heals it as asked, as it is).
 */
const PART_HEALED = '\0part healed';

/** The healing a part's model has (healingOf's key), '' as imported; PART_HEALED where a healing was cut short. */
export const healingOfPart = (scene: Scene, part: number): string => healings.get(scene)?.get(part)?.key ?? '';

/** A source's key, to find the part a diagnostic names. */
const sourceKey = (s: { format: string; id: number }) => `${s.format}#${s.id}`;

/**
 * The scene's models healed as the settings ask (`parts` only, where given), in `pool`'s workers, `workers` at once
 * (none asked: as imported), with the diagnostics of those parts' healing (and whether it healed now); its parts'
 * healing told as it goes, and each part ready to mesh to `onReady` (at once where it isn't healed). A part healed
 * already as asked: kept. None asked: kept as it is, healed or not, with the diagnostics of the healing it had
 * (healing off undoes nothing: the file loaded again does). Healed otherwise (or a healing of it cancelled partway):
 * healed again in place as it is.
 */
export async function healIn(scene: Scene, settings: Partial<TessellationSettings>,
  pool: Pick<KernePoolBase, 'run'>, workers: number, emit: (e: ModelEvent) => void, cancelled: () => boolean,
  onReady?: (part: number) => void, parts?: readonly number[]): Promise<{ diagnostics: Diagnostic[];
    healed: boolean }> {
  const prior = healingNow.get(scene);
  const now = (async () => {
    await prior?.catch(() => {});
    const key = healingOf(settings);
    const by = healings.get(scene) ?? new Map<number, Healing>();
    healings.set(scene, by);
    const named = (parts ?? scene.parts.map((_, i) => i)).filter((i) => !!scene.parts[i]?.brep);
    // (The parts' healing's diagnostics in the parts' order, then those naming none.)
    const said = () => [...named, -1].flatMap((i) => by.get(i)?.diagnostics ?? []);
    const todo = key ? named.filter((i) => by.get(i)?.key !== key) : [];
    // (None healed now: none told, the caller's feed giving them all as healing ends, so it can order them all.)
    if (!todo.length) return { diagnostics: said(), healed: false };
    // (Those not healed now ready at once, together: the others' healing doesn't hold them up.)
    if (onReady) for (const i of named) if (!todo.includes(i)) onReady(i);
    const before = scene.diagnostics.length;
    // (Marked before the first part changes: a cancel or a throw leaves them part healed.)
    for (const i of todo) by.set(i, { key: PART_HEALED, diagnostics: [] });
    // The parts healScene heals, each told as it's done.
    const index = new Map<unknown, number>(todo.map((i) => [scene.parts[i]!.brep!.model, i] as const));
    emit({ type: 'healing', parts: todo });
    const healer = poolHealer(pool, HEAL_MODULE);
    // (Each part's healing marked as it ends, before it's ready: what's done with it next reads it.)
    const tellHealed: PartHealer = (req, progress) => healer(req, progress).finally(() => {
      const part = index.get(req.model);
      if (part === undefined || cancelled()) return;
      by.set(part, { key, diagnostics: [] });
      emit({ type: 'healed', part });
    });
    try {
      await healScene(scene, { heal: true, fixes: settings.healFixes, ...(settings.healFit === undefined ? {}
        : { pcurveFitTolerance: settings.healFit }), concurrency: workers, healer: tellHealed, order: 'largest',
        parts: todo, ...(onReady ? { onReady } : {}) });
    } finally {
      if (!cancelled()) emit({ type: 'healing', parts: [] });
    }
    // (Kept apart from the scene's own, as healing's: each part's by its source, healScene's first.)
    const out = scene.diagnostics.splice(before);
    if (cancelled()) return { diagnostics: [], healed: true };
    const partOf = new Map(todo.flatMap((i) => {
      const s = scene.parts[i]!.sources[0];
      return s ? [[sourceKey(s), i] as const] : [];
    }));
    const own = new Map<number, Diagnostic[]>(todo.map((i) => [i, []]));
    const loose: Diagnostic[] = [];
    for (const d of out) {
      const i = d.source ? partOf.get(sourceKey(d.source)) : undefined;
      (i === undefined ? loose : own.get(i)!).push(d);
    }
    for (const i of todo) by.set(i, { key, diagnostics: own.get(i)! });
    by.set(-1, { key, diagnostics: loose });
    return { diagnostics: said(), healed: true };
  })();
  healingNow.set(scene, now);
  return now;
}
