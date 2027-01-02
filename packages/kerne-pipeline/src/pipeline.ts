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
// An optree's work (run, load, save) keeps what it made between works: each import's fragment and the store of their
// parts (fragment.ts, part-store.ts), until a load; what meshing gave each part, by its geometry key, under one set of
// meshing parameters (mesh-keep.ts), so a run meshes only the parts it lacks. A run says `ran` (its outcomes, names
// table and what opening sources noted, as blobs; `rewrites` inline, the details an import made again from other bytes
// moved, those an override or the selection holds) before its scene, whose blob gives each part the keep had for `held`
// (its model, measures, file meshes' facts and found edges as blobs, `drawn` an index), no mesh, held or files event
// said for it; a load says `tree` (the file's text) first; a save says `saved` once its bytes are put. Mesh again after
// a run runs the tree again. A stretch that can't keep a part's B-rep (a shear) is meshed from the part's mesh: the run
// is made again once, the imports concerned given their fragment's copy with those parts' meshes (optree-run.ts); a
// fragment's own parts are never changed.
//
// One work at a time: each start waits for the last to end (a stopped one ends soon: its tessellation's workers are
// stopped), and nothing is said for a work after its stop. Heavy work here (importing, finding edges) runs on the
// host's thread, as it runs on the model worker's in the viewer: a server keeps its connections on another.

import { type AppearanceEntry, applyFailing, boundScene, coded, copyStructure, type DetailEvidence, type Diagnostic,
  type Mesh, type Part, partInstances, RECORDS_VERSION, type Scene, sha256, type TessellatorInfo }
  from '@ncotb/cad-scene';
import { BINARY_EXTENSION, type Blob as FileBlob, isFileProblem, PACKED_EXTENSION, TEXT_EXTENSION,
  writeContainer } from '@ncotb/kerne-file';
import { type Anchor, anchorMaker, anchorsOf, Executor, isProblem, leaves, type Names, type Operation, type Optree,
  type Ref, refsIn, type Runner, withAnchors }
  from '@ncotb/kerne-optree';
import { type Effect, type Json, type Outcome, type Override, type Pipeline, recordsOf, type WorkEvent,
  type WorkHost } from '@ncotb/kerne-session';
import { formatOf, type ModelInput } from '@ncotb/importers';
import { DEFAULT_TIMEOUT_MS, type KernePoolBase } from '@ncotb/kerne-workers';
import type { GltfImportOptions } from '@ncotb/gltf-import';
import type { TextEncoding } from '@ncotb/step-import';
import { BlobError, decodeBlob, encodeBlob, encodeMesh } from './blobs.ts';
import { DEFAULT_DETECTION, type DetectOn, detectionProblem, type EdgeDetection } from './edges.ts';
import { DEFAULT_EXPORT, EXPORT_FORMATS, exportMeshingOf, type ExportRequest, stepMeshesOf, writesMeshes }
  from './export-formats.ts';
import { exportModel, type Exported, withExportMeshes } from './export-model.ts';
import { FILE_KINDS, type FileBytes, importSources, type Loaded, loadFile, saveFile } from './file.ts';
import { type FileNote, fileNote } from './file-codes.ts';
import { FragmentError, type Fragment, Fragments, healRest, importKeys, importRunner, prepareImports }
  from './fragment.ts';
import { decodeImport, type ImportParams } from './import-op.ts';
import { anchoredDetails, type FragmentDetails, fragmentDetails, fragmentEvidence, type HeldDetail,
  type PartEvidence } from './details.ts';
import { anchorPart, detailEvidenceOf, evidenceAnchor } from './detail-anchors.ts';
import { anchorsToSave, splitKey } from './ledger.ts';
import { type KeptPart, keepParams, MeshKeep } from './mesh-keep.ts';
import { firstPaths, type PartOrigin, partOrigins, stretchNeeds, withSlots } from './optree-run.ts';
import { PartStore } from './part-store.ts';
import { hiddenPlacements } from './hidden.ts';
import { isLentMesh, lendMesh, type MeshArrays, MESH_ARRAYS, meshByKey, meshKeys, restoreMesh, type Slot, SLOTS }
  from './mesh-lending.ts';
import { chooseExportMeshes, chooseFiles, edgesOf, handOver, isLent, loadModelIn, meshable, meshModelIn,
  type ModelEvent, needModels, needsEdges, partsLackingMesh, PROGRESS_MS, remeshModelIn, takeBack }
  from './model-load.ts';
import { OpenError } from './open-error.ts';
import type { PartModel } from './part-model.ts';
import { slotOf, type TessellationSettings, TIDY_MODULE, workersOf } from './settings.ts';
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

/**
 * A request refused for what it holds: `overrides`, an export's that aren't tree paths with their overrides; `save`,
 * a save's that isn't a SaveRequest.
 */
export class RequestError extends Error {
  /** What was wrong. */
  readonly code: 'overrides' | 'save';
  constructor(code: 'overrides' | 'save', message: string) {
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
  /** The pool's workers, where a work's settings ask no other (TessellationSettings.workers). */
  workers: number;
  /**
   * The settings the host owns: each taken from `defaults` (or left unset where they have none) whatever a session's
   * settings say, so a client's never reaches the work (serve's `workers`).
   */
  hostSettings?: readonly (keyof TessellationSettings)[];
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
  /**
   * What became of the details below an import's parts (faces, edges: `faces/face#12`) that keys hold, when it was
   * made again from other source bytes: triples of a part's stable name and a detail before and after for those found
   * at another id, and per part the lost with their candidates. The part is the last name of the path a key names it
   * by (splitKey's last name: `a1.9` of `a1.6/a1.9/faces/face#12`), so a triple rewrites every key that ends at that
   * part whatever the placements above it; the detail the rest of the key. By default fragmentDetails, each part's
   * job in the pool's workers (details.ts).
   */
  matchDetails?: (operation: string, earlier: Fragment, now: Fragment, held: readonly HeldDetail[]) =>
    Promise<FragmentDetails>;
  /**
   * The evidence a save's detail anchors keep of an import's held details, by part (its stable name; undefined for a
   * part the fragment hasn't). By default fragmentEvidence, each part's job in the pool's workers (details.ts).
   */
  detailEvidence?: (operation: string, fragment: Fragment, held: readonly HeldDetail[]) =>
    Promise<Map<string, PartEvidence | undefined>>;
  /**
   * What became of an import's held details when it was made from a loaded text's anchors (no binary) from other
   * source bytes than the text's line named: from the evidence its detail anchors keep, by part. By default
   * anchoredDetails, each part's job in the pool's workers (details.ts).
   */
  matchAnchored?: (operation: string, now: Fragment, held: readonly HeldDetail[],
    evidence: ReadonlyMap<string, readonly DetailEvidence[]>) => Promise<FragmentDetails>;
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

/** A save's request (kerne-session's `save` command's `request`, as the pipeline reads it). */
export interface SaveRequest {
  /** One packed file (kerne-file's PACKED_EXTENSION), the default, or a pair (a text and its binary). */
  form?: 'packed' | 'pair';
  /** The file's name without its extension; each file's gets its own. */
  name: string;
  /** What the session records as the file saved to (Shared.file), where the client says. */
  file?: Json;
  /**
   * Whether the file carries what the last run's meshing gave each part (the keep's, under that run's parameters):
   * a `mesh` blob per part, keyed `<part key>.<slot>.<parameters' tag>`, so a load under the same settings meshes
   * none of them. A part with nothing kept is noted (`save.noMesh`).
   */
  meshes?: boolean;
}

/** A save's request read, or a RequestError (`save`). */
function saveRequestOf(v: unknown): SaveRequest {
  const r = v as Partial<SaveRequest> | null;
  const ok = r !== null && typeof r === 'object' && typeof r.name === 'string' && r.name.length > 0
    && (r.form === undefined || r.form === 'packed' || r.form === 'pair')
    && (r.meshes === undefined || typeof r.meshes === 'boolean');
  if (!ok) throw new RequestError('save', 'a save names its file, and its form and meshes if any, as SaveRequest says');
  return r as SaveRequest;
}

/** The blob kinds this build writes in kerne's own file: the others a load carries to the next save. */
const KNOWN_KINDS: readonly string[] = [...FILE_KINDS, 'scene', 'mesh'];
/** The kind of a part's kept meshing in a file. */
const MESH_KIND = 'mesh';

/**
 * What of the build a part's meshing depends on beyond its settings, as tess-cache's cacheKey takes it: the
 * tessellator's name, version (the fallback's with it) and the options its init was given that change meshes, and the
 * records' version. A part's key holds the rest (healing's version, where healing changed the model).
 */
export function buildOf(info: TessellatorInfo): string {
  const options = info.meshOptions ? Object.keys(info.meshOptions).sort().map((k) => [k, info.meshOptions![k]]) : [];
  return JSON.stringify([info.name, info.version, options, RECORDS_VERSION]);
}

/**
 * A keep parameter set's tag in a `mesh` blob's key, with the build that meshed (buildOf): the first 16 hex digits of
 * their SHA-256, so a file saved by one build serves its meshes to no build that would mesh otherwise.
 */
async function paramsTag(params: string, build: string): Promise<string> {
  let s = '';
  const bytes = new TextEncoder().encode(`${params}\u0000${build}`);
  for (const b of (await sha256(bytes)).subarray(0, 8)) s += b.toString(16).padStart(2, '0');
  return s;
}

/** The parts of a scene meshing gives something: placed B-rep parts, and placed parts with file meshes. */
function partsToMesh(scene: Scene): number[] {
  const placed = new Set<number>();
  for (const pi of partInstances(scene)) placed.add(pi.part);
  return scene.parts.flatMap((p, i) => (placed.has(i) && (p.brep || p.meshesFromFile?.length) ? [i] : []));
}

/** What the keep held for a part when its run's scene went: said with the scene, not meshed again. */
type Held = KeptPart & { model?: PartModel };

/**
 * A run's scene copied for meshing: its structure (copyStructure), each part's B-rep record (meshing hands its model
 * over in place) and file meshes (judging sets their records, lending their arrays) its own, the slots that held a
 * file mesh holding its copy. The B-rep buffers and the arrays are shared, never changed.
 */
function meshableCopy(scene: Scene): Scene {
  const out = copyStructure(scene);
  out.parts = out.parts.map((p): Part => {
    const q: Part = { ...p, ...(p.brep ? { brep: { ...p.brep } } : {}) };
    if (p.meshesFromFile) {
      const copies = p.meshesFromFile.map((m) => ({ ...m }));
      q.meshesFromFile = copies;
      for (const k of SLOTS) {
        const at = p[k] ? p.meshesFromFile.indexOf(p[k]) : -1;
        if (at >= 0) q[k] = copies[at];
      }
    }
    return q;
  });
  return out;
}

/**
 * What the keep holds for a part put on it: its slot's mesh (a copy, whose arrays lending can't take from the keep)
 * or the file mesh drawn, its measures, its file meshes' facts. Whether the part's slot has a mesh so.
 */
function applyKept(p: Part, kept: KeptPart, slot: Slot): boolean {
  if (kept.facts && p.meshesFromFile?.length === kept.facts.length) {
    p.meshesFromFile.forEach((m, i) => Object.assign(m, kept.facts![i]));
  }
  const mesh = kept.mesh ? { ...kept.mesh } : kept.drawn !== undefined ? p.meshesFromFile?.[kept.drawn] : undefined;
  if (kept.measures) p.measures = kept.measures;
  if (!mesh) return false;
  p[slot] = mesh;
  return true;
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

  const settingsOf = (host: WorkHost): TessellationSettings => {
    const s = { ...opts.defaults, ...Object.fromEntries(host.shared.settings) } as Record<string, unknown>;
    for (const k of opts.hostSettings ?? []) {
      if (k in opts.defaults) s[k] = opts.defaults[k];
      else delete s[k];
    }
    return s as unknown as TessellationSettings;
  };
  /** The workers a work with these settings asks of the pool. */
  const workersFor = (s: TessellationSettings) => workersOf(s, workers);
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
    // (`held`, with a scene: what its parts have already, said with it (the keep's); `bytes`, told the scene blob's.)
    const emit = (ev: ModelEvent, held?: ReadonlyMap<number, Held>, bytes?: (scene: Uint8Array) => void) => {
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
          // What held parts have, each a blob (in the part's order: model, measures, facts, found edges).
          const heldPuts: Put[] = [], heldAt: [number, Held, number][] = [];
          for (const [part, x] of held ?? []) {
            heldAt.push([part, x, heldPuts.length]);
            if (x.model) {
              holder.models.set(part, x.model);
              heldPuts.push({ bytes: new Uint8Array(x.model.model), kind: 'model' });
            }
            if (x.measures) heldPuts.push({ bytes: encodeBlob(x.measures), kind: 'measures' });
            if (x.facts) heldPuts.push({ bytes: encodeBlob(x.facts), kind: 'facts' });
            if (x.foundEdges) {
              holder.found.add(part);
              heldPuts.push({ bytes: encodeBlob(x.foundEdges), kind: 'edges' });
            }
          }
          // (The scene's blob names its meshes' blobs, so it's made once they're put.)
          queue = queue.then(async () => {
            const hashes = await Promise.all(puts.map((p) => host.blobs.put(p.bytes, p.kind)));
            const heldHashes = await Promise.all(heldPuts.map((p) => host.blobs.put(p.bytes, p.kind)));
            const named = new Map(meshes.map((m, i) => [m, hashes[i]!]));
            const ref = (m: Mesh | undefined) => (m ? { blob: named.get(m)! } : undefined);
            const heldOf = new Map(heldAt.map(([part, x, at]) => {
              let i = at;
              const out: Record<string, Json> = {};
              if (x.model) out.model = heldHashes[i++]!;
              if (x.measures) out.measures = heldHashes[i++]!;
              if (x.facts) out.facts = heldHashes[i++]!;
              if (x.drawn !== undefined) out.drawn = x.drawn;
              if (x.foundEdges) out.foundEdges = heldHashes[i++]!;
              return [part, out];
            }));
            const value = { ...scene, parts: scene.parts.map((p, i) => {
              const q: Record<string, unknown> = { ...p };
              if (p.brep) q.brep = {};
              if (p.meshesFromFile) q.meshesFromFile = p.meshesFromFile.map(ref);
              for (const k of SLOTS) if (p[k]) q[k] = ref(p[k]);
              if (heldOf.has(i)) q.held = heldOf.get(i);
              return q;
            }) };
            // (A copy for `bytes`: a put may take the bytes it's given (a worker's transfers them).)
            const sceneBytes = encodeBlob(value), mine = bytes ? sceneBytes.slice() : undefined;
            const sceneHash = await host.blobs.put(sceneBytes, 'scene');
            if (run.stopped) return;
            if (mine) bytes!(mine);
            host.say({ type: 'scene', scene: sceneHash, edgeParts: ev.edgeParts, overrides: overrides as Json,
              blobs: [...new Set([sceneHash, ...hashes, ...heldHashes])] });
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

  /**
   * An optree's state between works: the fragments its imports made and the store their parts are in (held until a
   * load), the meshes kept, the file loaded (its kept sources), the sources imports keep opened this session, the
   * imports given a fragment's copy last run (a checkpoint holds its parts), and the last run's names, geometry keys
   * and scene blob; each import's fragment and source as the last `ran` said them (what keys' details are of, a
   * loaded file's own fragments until then); the anchors last read (a load's text) or written (a save's): the
   * session's tree keeps no records; for an import a loaded text named with no fragment, the source its line named
   * (`anchorBasis`: its keys' details are that source's, to be found from the anchors where it is made from other
   * bytes); the details the runs since found lost (`lostDetails`, a part's name and the detail), whose anchors a save
   * keeps as they were.
   * `tree` whether the scene held is a run's (Mesh again runs the tree again) or an open's.
   */
  const st = { fragments: new Fragments(), store: new PartStore(), keep: new MeshKeep(),
    loaded: undefined as Loaded | undefined, sources: new Map<string, Uint8Array>(), slotted: new Set<string>(),
    names: undefined as Names | undefined, keys: [] as (string | undefined)[],
    sceneBytes: undefined as Uint8Array | undefined, tree: false, params: undefined as string | undefined,
    build: undefined as string | undefined, carried: [] as FileBlob[], anchors: [] as Anchor[],
    saidRan: new Map<string, { fragment: Fragment; source: string | undefined }>(),
    anchorBasis: new Map<string, string>(), lostDetails: new Set<string>() };
  let runner: Runner = () => undefined;
  const newExecutor = () => new Executor({ runners: { import: (op, c) => runner(op, c) } });
  let executor = newExecutor();

  /**
   * Everything an optree's work holds dropped (a load, a new tree: the session's undo stacks are emptied, so no
   * tree before needs them): the fragments, the store, the keep, the sources, the checkpoints; `loaded`, a loaded
   * file's fragments and store in their stead.
   */
  function forget(loaded?: Loaded): void {
    st.fragments = loaded?.fragments ?? new Fragments();
    st.store = loaded?.store ?? new PartStore();
    st.loaded = loaded;
    st.keep.clear();
    st.sources.clear();
    st.slotted.clear();
    st.names = undefined;
    st.keys = [];
    st.sceneBytes = undefined;
    st.params = undefined;
    st.build = undefined;
    st.carried = [];
    st.anchors = loaded ? anchorsOf(loaded.tree) : [];
    st.saidRan.clear();
    st.anchorBasis.clear();
    st.lostDetails.clear();
    for (const { operation: op } of loaded ? leaves(loaded.tree.nodes) : []) {
      if (op.type !== 'import') continue;
      const f = st.fragments.latest(op.id);
      if (f) { st.saidRan.set(op.id, { fragment: f, source: st.fragments.latestSource(op.id) }); continue; }
      const p = decodeImport(op, loaded!.tree.version);
      if (!isProblem(p) && st.anchors.some((a) => a.at !== undefined && anchorMaker(a) === op.id)) {
        st.anchorBasis.set(op.id, p.source.sha256);
      }
    }
    executor = newExecutor();
  }

  /**
   * The details to rewrite after a run (matchDetails'), for the running imports whose latest fragment is of other
   * bytes than the one the last `ran` said for them (the keys are that one's: a run stopped before its `ran` moved
   * nothing): only each (part, detail) an override's or the selection's key holds, ordered by part then detail, each
   * once; a detail lost (no `after`) or unmoved none. Said whatever started the run: the session keeps them only for
   * an edit's. Beside them, each such import's reports of the details lost (its outcome's `details`). Asked before
   * the run's meshing, so only the earlier parts have meshes (the keep's, under `params`): their arrays borrowed from
   * the holder for the jobs where they're lent, and lent again after.
   */
  async function detailRewrites(host: WorkHost, tree: Optree, pool: Pick<KernePoolBase, 'run'>, params: string):
    Promise<{ rewrites: [string, string, string][]; reports: Map<string, FragmentDetails['report']>;
      said: Map<string, Diagnostic[]> }> {
    const reports = new Map<string, FragmentDetails['report']>(), said = new Map<string, Diagnostic[]>();
    const heldBy = new Map<string, HeldDetail[]>(), seen = new Set<string>();
    for (const key of [...host.shared.overrides.keys(), ...host.shared.selection]) {
      const { names, detail } = splitKey(key), last = names[names.length - 1];
      if (!last || !detail) continue;
      const part = `${last.operation}.${last.number}`;
      if (seen.has(`${part}\u0000${detail}`)) continue;
      seen.add(`${part}\u0000${detail}`);
      const list = heldBy.get(last.operation);
      if (list) list.push({ part, number: last.number, detail });
      else heldBy.set(last.operation, [{ part, number: last.number, detail }]);
    }
    if (!heldBy.size) return { rewrites: [], reports, said };
    const borrowed = new Set<Mesh>();
    const meshOf = (key: string) => {
      const m = st.keep.get(key, params)?.mesh;
      if (m && isLentMesh(m)) for (const b of lendBack((part) => st.keys[part] === key)) borrowed.add(b);
      return m && !isLentMesh(m) ? m : undefined;
    };
    const limits = { timeoutMs: DEFAULT_TIMEOUT_MS, cpuTimeoutMs: DEFAULT_TIMEOUT_MS };
    const out: [string, string, string][] = [];
    try {
      for (const { operation: { id: op, type }, runs } of leaves(tree.nodes)) {
        const was = type === 'import' && runs ? st.saidRan.get(op) : undefined, held = heldBy.get(op);
        const basis = type === 'import' && runs && !was ? st.anchorBasis.get(op) : undefined;
        if ((!was && basis === undefined) || !held) continue;
        const now = st.fragments.latest(op);
        if (!now || now === was?.fragment || st.fragments.latestSource(op) === (was ? was.source : basis)) continue;
        let r: FragmentDetails;
        if (was) {
          r = opts.matchDetails ? await opts.matchDetails(op, was.fragment, now, held)
            : await fragmentDetails(was.fragment, now, held, { store: st.store, meshOf, pool, limits,
              module: TIDY_MODULE });
        } else {
          // (Made from a loaded text's anchors: its details found from the evidence they keep; a bad one said.)
          const { evidence, bad } = detailEvidenceOf(op, st.anchors);
          if (bad.length) said.set(op, bad.map((x) => coded('warning', 'import.badAnchor', { operation: op, ...x })));
          r = opts.matchAnchored ? await opts.matchAnchored(op, now, held, evidence)
            : await anchoredDetails(now, held, evidence, { store: st.store, pool, limits, module: TIDY_MODULE });
        }
        if (r.report.length) reports.set(op, r.report);
        for (const t of r.moved) if (t[2] !== '' && t[2] !== t[1] && seen.has(`${t[0]}\u0000${t[1]}`)) out.push(t);
      }
    } finally {
      for (const m of borrowed) if (!isLentMesh(m)) lendMesh(m);
    }
    out.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
    return { rewrites: out.filter((t, i) => i === 0 || t[0] !== out[i - 1]![0] || t[1] !== out[i - 1]![1]),
      reports, said };
  }

  /** What an import whose fragment couldn't be made says (import.failed), its error's code where it has one. */
  const failedImport = (operation: string, e: unknown): Diagnostic[] => [coded('error', 'import.failed', {
    operation, error: (e as Error)?.message ?? String(e),
    ...(e instanceof FragmentError || e instanceof OpenError ? { code: e.code } : {}) })];

  /** What a ModelEvent about a part gives the keep, under the part's geometry key. */
  function keepFrom(key: string, params: string, ev: ModelEvent): void {
    const was = st.keep.get(key, params) ?? {};
    if (ev.type === 'mesh') {
      const { mesh: _, ...rest } = was;
      st.keep.set(key, params, { ...rest, ...(ev.mesh ? { mesh: ev.mesh } : {}),
        ...(ev.measures ? { measures: ev.measures } : {}), ...(ev.foundEdges ? { foundEdges: ev.foundEdges } : {}) });
    } else if (ev.type === 'files') {
      const { drawn: _, ...rest } = was;
      st.keep.set(key, params, { ...rest, facts: ev.meshes, ...(ev.drawn !== undefined ? { drawn: ev.drawn } : {}),
        ...(ev.foundEdges ? { foundEdges: ev.foundEdges } : {}) });
    } else if (ev.type === 'edges') st.keep.set(key, params, { ...was, foundEdges: ev.positions });
  }

  /**
   * The parts of fragments a stretch needs meshed, each meshed alone (its fragment's scene copied for meshing, healing
   * off: the fragment's parts are healed as its import asks), into the keep; nothing said.
   */
  async function meshAlone(needs: readonly PartOrigin[], settings: TessellationSettings, params: string,
    cancelled: () => boolean): Promise<void> {
    for (const n of needs) {
      if (cancelled()) return;
      const scene = meshableCopy(n.fragment.scene);
      await meshModelIn(scene, { ...settings, heal: false }, workersFor(settings), tessellation, (ev) => {
        if ('part' in ev && ev.part === n.index) keepFrom(n.key, params, ev);
      }, cancelled, Promise.resolve(), undefined, [], new Set(), [n.index]);
    }
  }

  /**
   * A run of an optree (the session's, or a file's just loaded), its imports prepared first (their sources opened:
   * kept, else the host's), then the tree run (again, once, with the copies a stretch needs meshed given their
   * meshes). Says `ran` (the outcomes, the names table, what opening sources noted), then the scene (each part given
   * what the keep holds for it, said as held), then what meshing the parts lacking a mesh gives, then the end.
   */
  async function runTree(run: Run, host: WorkHost, tree: Optree, cancelled: () => boolean, notes: FileNote[] = []):
    Promise<Outcome> {
    const settings = settingsOf(host), failed = await oracle, slot = slotOf(settings), params = keepParams(settings);
    const s = sayer(run, host, settings, failed);
    try {
      const { pool, workers: n, tess } = await tessellation.get(settings, workersFor(settings));
      if (cancelled()) return 'cancelled';
      const build = buildOf(tess.info);
      const keys = await importKeys(tree);
      const source = host.source?.bind(host);
      // (The host asked for the source, then for each file beside it, by its name and SHA-256 and the source it's
      // beside; importSources checks every hash.)
      const beside = (p: ImportParams) => ({ name: p.source.name, sha256: p.source.sha256,
        ...(p.source.url !== undefined ? { url: p.source.url } : {}) });
      const open = importSources((h) => st.loaded?.source(h) ?? st.sources.get(h), source ? async (p) => {
        const { resources: _, ...named } = p.source;
        const bytes = await source(named);
        return bytes && { bytes, name: p.source.name };
      } : undefined, notes, source ? (r, p) => source({ name: r.name, sha256: r.sha256, beside: beside(p) })
        : undefined);
      // (What an import keeps, kept for a save, the files beside it too.)
      const opened = async (p: ImportParams) => {
        const input = await open(p);
        if (input && p.keep) {
          st.sources.set(p.source.sha256, input.bytes);
          for (const r of p.source.resources ?? []) {
            const b = input.resources?.[r.name];
            if (b) st.sources.set(r.sha256, b);
          }
        }
        return input;
      };
      let told = -Infinity;
      // An import's healing, said as its progress (the scene comes once every import is healed: nothing to mark in
      // a tree yet): its parts' count as it begins and as it ends, and between them no more often than the rest.
      const healing = { done: 0, total: 0 };
      const healed = (ev: ModelEvent) => {
        if (ev.type === 'healing') {
          if (!ev.parts.length) return;
          healing.done = 0, healing.total = ev.parts.length;
        } else if (ev.type === 'healed') healing.done++;
        else return;
        const now = performance.now(), ends = healing.done === 0 || healing.done >= healing.total;
        if (!ends && now - told < PROGRESS_MS) return;
        told = now;
        s.emit({ type: 'importing', progress: { phase: 'healing', done: healing.done, total: healing.total } });
      };
      const prepared = await prepareImports(tree, st.fragments, keys, opened, { pool, workers: n, store: st.store,
        cancelled, emit: healed, ...(opts.gltf ? { gltf: opts.gltf } : {}), onProgress: (progress) => {
          const now = performance.now();
          if (now - told < PROGRESS_MS) return;
          told = now;
          s.emit({ type: 'importing', progress });
        } }, failedImport, st.anchors);
      if (cancelled()) return 'cancelled';
      // The run: each import given its fragment, or for this run the copy a stretch needs (optree-run.ts).
      const over = new Map<string, Fragment>();
      const fragmentOf = (op: string) => {
        const k = keys.get(op);
        return k && !isProblem(k) ? over.get(k.key) ?? st.fragments.get(k.key) : undefined;
      };
      runner = importRunner({ get: (k) => over.get(k) ?? st.fragments.get(k) }, keys, prepared);
      for (const op of st.slotted) executor.drop(op);
      st.slotted.clear();
      let result = executor.run(tree), origins = partOrigins(result.scene, result.names, fragmentOf);
      const needs = stretchNeeds(result.scene, origins, slot);
      if (needs.length) {
        await meshAlone(needs.filter((x) => !st.keep.get(x.key, params)), settings, params, cancelled);
        if (cancelled()) return 'cancelled';
        const slotted = withSlots(needs, (k) => st.keep.get(k, params), slot);
        for (const [op, f] of slotted) {
          const k = keys.get(op);
          if (!k || isProblem(k)) continue;
          over.set(k.key, f);
          executor.drop(op);
          st.slotted.add(op);
        }
        if (slotted.size) {
          result = executor.run(tree);
          origins = partOrigins(result.scene, result.names, fragmentOf);
        }
      }
      st.names = result.names;
      const ran: WorkEvent = { type: 'ran' };
      const { rewrites, reports, said } = await detailRewrites(host, tree, pool, params);
      if (cancelled()) return 'cancelled';
      if (rewrites.length) ran.rewrites = rewrites;
      for (const o of result.outcomes) {
        const r = reports.get(o.operation);
        if (r) o.details = r;
        for (const d of said.get(o.operation) ?? []) o.diagnostics.push(d);
        for (const rep of r ?? []) for (const l of rep.lost) st.lostDetails.add(`${rep.part}\u0000${l}`);
      }
      for (const { operation: op, runs } of leaves(tree.nodes)) {
        const f = op.type === 'import' && runs ? st.fragments.latest(op.id) : undefined;
        if (!f) continue;
        st.saidRan.set(op.id, { fragment: f, source: st.fragments.latestSource(op.id) });
        st.anchorBasis.delete(op.id);
      }
      s.sayRaw(ran, [{ bytes: encodeBlob(result.outcomes), kind: 'outcomes' },
        { bytes: encodeBlob([...result.names.entries()].map(([op, m]) => [op, m.offset, m.limit])), kind: 'names' },
        { bytes: encodeBlob(notes), kind: 'notes' }], (hs) => {
        ran.outcomes = hs[0]!;
        ran.names = hs[1]!;
        ran.notes = hs[2]!;
      });
      // The scene to mesh, each part's geometry its own (meshing hands models over and lends meshes: the store's
      // and the fragments' stay as they are), given what the keep holds for it.
      const scene = meshableCopy(result.scene);
      const partKeys: (string | undefined)[] = [], held = new Map<number, Held>();
      for (let i = 0; i < scene.parts.length; i++) {
        const p = scene.parts[i]!, o = origins[i];
        // (A part whose geometry isn't a fragment part's (a stretch's copy, or a part stretched in place) is keyed by
        // its content, so the same copy is meshed once.)
        const key = o?.same ? o.key : p.brep ? (await st.store.put(p)).key : undefined;
        partKeys.push(key);
        const kept = key === undefined ? undefined : st.keep.get(key, params);
        if (kept && applyKept(p, kept, slot)) held.set(i, { ...kept });
      }
      st.keys = partKeys;
      st.params = params;
      st.build = build;
      st.keep.retain(keepKeys(partKeys));
      if (cancelled()) return 'cancelled';
      last = { scene, settings };
      st.tree = true;
      // (Its sphere before it's meshed, as an importer gives a file's scene: what a viewer fits first.)
      boundScene(scene);
      for (const [i, h] of held) if (scene.parts[i]!.brep) h.model = handOver(scene, i);
      s.emit({ type: 'scene', scene, edgeParts: 0 }, held, (bytes) => { st.sceneBytes = bytes; });
      const emit = (ev: ModelEvent) => {
        const key = 'part' in ev ? partKeys[ev.part] : undefined;
        if (key !== undefined) keepFrom(key, params, ev);
        s.emit(ev);
      };
      const plain = scene.parts.flatMap((p, i) => (!p.brep && !held.has(i) && p.meshesFromFile?.length ? [i] : []));
      const chosen = plain.length ? await chooseFiles(scene, settings, workersFor(settings), tessellation, emit,
        cancelled, detectionOf(host), true, plain) : [];
      if (cancelled()) return 'cancelled';
      await meshModelIn(scene, { ...settings, heal: false }, workersFor(settings), tessellation, emit,
        cancelled, Promise.resolve(), detectionOf(host), chosen, new Set(), partsLackingMesh(scene, slot));
    } finally {
      await s.flush();
    }
    return cancelled() ? 'cancelled' : 'done';
  }

  /** The keys the keep holds on to: every part of every fragment held, and the last run's copies. */
  function keepKeys(runKeys: readonly (string | undefined)[]): Set<string> {
    const out = new Set<string>();
    for (const k of st.fragments.keys()) for (const pk of st.fragments.get(k)!.partKeys) out.add(pk);
    for (const k of runKeys) if (k !== undefined) out.add(k);
    return out;
  }

  /**
   * The parts each running import's fragment lists unhealed healed again, once (healRest); a fragment so changed put
   * in the old one's stead and its imports dropped from the checkpoints.
   */
  async function healAgain(host: WorkHost, tree: Optree, cancelled: () => boolean): Promise<void> {
    const todo = new Map<string, { fragment: Fragment; ops: string[]; params: ImportParams }>();
    for (const [op, k] of await importKeys(tree)) {
      if (isProblem(k)) continue;
      const f = st.fragments.get(k.key);
      if (!f?.unhealed.length) continue;
      const at = todo.get(k.key);
      if (at) at.ops.push(op);
      else todo.set(k.key, { fragment: f, ops: [op], params: k.params });
    }
    if (!todo.size) return;
    const now = settingsOf(host), { pool, workers: n } = await tessellation.get(now, workersFor(now));
    for (const [key, t] of todo) {
      if (cancelled()) return;
      const healed = await healRest(t.fragment, t.params, { pool, workers: n, store: st.store, cancelled });
      if (!healed || healed === t.fragment) continue;
      st.fragments.replace(key, healed);
      for (const op of t.ops) executor.drop(op);
    }
  }

  /**
   * A file of kerne's own loaded in place of what is held (one file, packed or a text alone, or `{ text, binary? }`,
   * each read by the host): its text said (`tree`), its fragments' parts left unhealed healed again, its tree run.
   */
  async function load(run: Run, host: WorkHost, file: Json, cancelled: () => boolean):
    Promise<{ outcome: Outcome; detail?: Json }> {
    const pair = file !== null && typeof file === 'object' && !Array.isArray(file) && 'text' in file;
    let bytes: FileBytes;
    if (pair) {
      const f = file as { text: Json; binary?: Json };
      const text = (await host.read(f.text)).bytes;
      bytes = f.binary === undefined ? { text } : { text, binary: (await host.read(f.binary)).bytes };
    } else {
      const f = await host.read(file);
      bytes = f.name.endsWith(PACKED_EXTENSION) ? { packed: f.bytes } : { text: f.bytes };
    }
    if (cancelled()) return { outcome: 'cancelled' };
    const loaded = await loadFile(bytes, { verify: true });
    if (isFileProblem(loaded)) {
      return { outcome: 'failed', detail: { code: loaded.code, data: loaded.data as unknown as Json,
        error: loaded.message } };
    }
    const text = 'packed' in bytes ? loaded.container!.text! : bytes.text;
    forget(loaded);
    // (The tessellator the run after meshes with: its pool made here, the run's the same.)
    const now = settingsOf(host), { tess } = await tessellation.get(now, workersFor(now));
    await fromContainer(loaded, now, buildOf(tess.info));
    host.say({ type: 'tree', text: new TextDecoder().decode(text) });
    if (loaded.problems.length) {
      return { outcome: 'failed', detail: { code: 'parse', problems: loaded.problems as unknown as Json } };
    }
    await healAgain(host, loaded.tree, cancelled);
    if (cancelled()) return { outcome: 'cancelled' };
    return { outcome: await runTree(run, host, loaded.tree, cancelled, [...loaded.notes]) };
  }

  /**
   * What a loaded file's container holds beside what loadFile reads: the blobs of kinds this build doesn't know,
   * carried to the next save as they are; each part's kept meshing (`mesh` blobs) whose slot and parameters are the
   * settings', put in the keep whole (one that doesn't read is left out, and its part meshed).
   */
  async function fromContainer(loaded: Loaded, settings: TessellationSettings, build: string): Promise<void> {
    const c = loaded.container;
    if (!c) return;
    const params = keepParams(settings), tail = `.${slotOf(settings)}.${await paramsTag(params, build)}`;
    for (const { kind, key } of c.blobs) {
      if (KNOWN_KINDS.includes(kind) && kind !== MESH_KIND) continue;
      const bytes = c.blob(kind, key);
      if (!(bytes instanceof Uint8Array)) continue;
      if (kind !== MESH_KIND) {
        st.carried.push({ kind, key, bytes: bytes.slice() });
        continue;
      }
      if (!key.endsWith(tail)) continue;
      let kept: KeptPart;
      try {
        kept = decodeBlob(bytes) as KeptPart;
      } catch (e) {
        if (e instanceof BlobError) continue;
        throw e;
      }
      if (kept && typeof kept === 'object') st.keep.set(key.slice(0, -tail.length), params, kept);
    }
  }

  /**
   * The session's optree saved as the request asks (SaveRequest): its bytes put in the host's blobs, named in the
   * detail with what the file lacks (`notes`, a blob), then `saved` said.
   */
  async function save(host: WorkHost, request: SaveRequest, cancelled: () => boolean):
    Promise<{ outcome: Outcome; detail?: Json }> {
    const tree = host.shared.optree, comment = commentOf(tree);
    // (The anchors of what the tree, the overrides and the selection name, so the text alone gives the names back.)
    const withRecords = { ...tree, records: recordsOf(host.shared.overrides) };
    const keys = [...host.shared.overrides.keys(), ...host.shared.selection];
    const anchors = [...anchorsToSave(withRecords, keys, st.fragments, st.anchors),
      ...await detailAnchorsToSave(host, tree, keys)];
    if (cancelled()) return { outcome: 'cancelled' };
    const toSave = withAnchors(withRecords, anchors);
    const saved = await saveFile(toSave, st.fragments, st.store,
      { source: (h) => st.loaded?.source(h) ?? st.sources.get(h), ...(comment ? { comment } : {}) });
    const blobs: FileBlob[] = [...saved.blobs], notes: FileNote[] = [...saved.notes];
    if (st.tree && st.sceneBytes) blobs.push({ kind: 'scene', key: 'bar', bytes: st.sceneBytes });
    if (request.meshes && st.tree && last && st.params !== undefined && st.build !== undefined) {
      const slot = slotOf(last.settings), p = await paramsTag(st.params, st.build), seen = new Set<string>();
      for (const i of partsToMesh(last.scene)) {
        const key = st.keys[i];
        if (key === undefined || seen.has(key)) continue;
        seen.add(key);
        const kept = st.keep.get(key, st.params);
        if (kept && (kept.mesh || kept.drawn !== undefined)) {
          blobs.push({ kind: MESH_KIND, key: `${key}.${slot}.${p}`, bytes: encodeBlob(kept) });
        } else notes.push(fileNote('save.noMesh', { key }));
      }
    }
    // (What this build doesn't know, as the file loaded held it.)
    for (const b of st.carried) blobs.push(b);
    if (cancelled()) return { outcome: 'cancelled' };
    const packed = request.form !== 'pair';
    const written = writeContainer(packed ? saved.text : undefined, blobs);
    if (isFileProblem(written)) {
      return { outcome: 'failed', detail: { code: written.code, data: written.data as unknown as Json,
        error: written.message } };
    }
    const put = (b: Uint8Array) => host.blobs.put(b, 'file');
    const container = joined([...written]);
    const detail: Record<string, Json> = packed ? { blob: await put(container), name: request.name + PACKED_EXTENSION }
      : { blob: await put(saved.text), name: request.name + TEXT_EXTENSION,
        second: { blob: await put(container), name: request.name + BINARY_EXTENSION } };
    detail.notes = await host.blobs.put(encodeBlob(notes), 'notes');
    if (cancelled()) return { outcome: 'cancelled' };
    st.anchors = anchors;
    host.say({ type: 'saved', ...(request.file !== undefined ? { file: request.file } : {}) });
    return { outcome: 'done', detail };
  }

  /**
   * The detail anchors a save writes (detail-anchors.ts), for each import whose latest fragment is at hand: for each
   * (part, detail) `keys` hold below it, the evidence of its detail in that fragment (a held edge's faces with it),
   * each part's written in a pool job; where there is none to write (the part or the row isn't there, its job failed,
   * or the detail was found lost since: its id no longer says what the key meant), its anchors as they were. Keys in
   * their sorted order; a part's anchors under the names of its first key. Imports with no fragment at hand keep
   * theirs through anchorsToSave.
   */
  async function detailAnchorsToSave(host: WorkHost, tree: Optree, keys: Iterable<string>): Promise<Anchor[]> {
    const byOp = new Map<string, { names: Ref[]; held: HeldDetail }[]>(), seen = new Set<string>();
    for (const key of [...new Set(keys)].sort()) {
      const { names, detail } = splitKey(key), last = names[names.length - 1];
      if (!last || !detail) continue;
      const part = `${last.operation}.${last.number}`;
      if (seen.has(`${part}\u0000${detail}`)) continue;
      seen.add(`${part}\u0000${detail}`);
      const l = byOp.get(last.operation), x = { names, held: { part, number: last.number, detail } };
      if (l) l.push(x);
      else byOp.set(last.operation, [x]);
    }
    for (const k of [...st.lostDetails]) if (!seen.has(k)) st.lostDetails.delete(k);
    if (!byOp.size) return [];
    let pool: Pick<KernePoolBase, 'run'> | undefined;
    const limits = { timeoutMs: DEFAULT_TIMEOUT_MS, cpuTimeoutMs: DEFAULT_TIMEOUT_MS };
    const out: Anchor[] = [], written = new Set<string>();
    const push = (a: Anchor) => {
      const k = `${anchorPart(a)}\u0000${a.at}`;
      if (!written.has(k)) written.add(k), out.push(a);
    };
    for (const { operation: op } of leaves(tree.nodes)) {
      const f = op.type === 'import' ? st.fragments.latest(op.id) : undefined, held = f && byOp.get(op.id);
      if (!f || !held) continue;
      const earlier = new Map<string, Anchor>();
      for (const a of st.anchors) if (a.at !== undefined && anchorMaker(a) === op.id) {
        earlier.set(`${anchorPart(a)}\u0000${a.at}`, a);
      }
      const fresh = held.filter((x) => !st.lostDetails.has(`${x.held.part}\u0000${x.held.detail}`));
      let evidence = new Map<string, PartEvidence | undefined>();
      if (fresh.length) {
        if (opts.detailEvidence) evidence = await opts.detailEvidence(op.id, f, fresh.map((x) => x.held));
        else {
          if (!pool) {
            const now = settingsOf(host);
            pool = (await tessellation.get(now, workersFor(now))).pool;
          }
          evidence = await fragmentEvidence(f, fresh.map((x) => x.held), { store: st.store, pool, limits,
            module: TIDY_MODULE });
        }
      }
      const namesOf = new Map<string, Ref[]>();
      for (const x of held) if (!namesOf.has(x.held.part)) namesOf.set(x.held.part, x.names);
      const got = new Set<string>();
      for (const [part, r] of evidence) {
        if (!r || 'failed' in r) continue;
        for (const e of r.evidence) push(evidenceAnchor(namesOf.get(part)!, e)), got.add(`${part}\u0000${e.detail}`);
      }
      // (Those with nothing fresh keep theirs as they were, and an edge's its faces' too.)
      for (const x of held) {
        const k = `${x.held.part}\u0000${x.held.detail}`, a = got.has(k) ? undefined : earlier.get(k);
        if (!a) continue;
        push(a);
        const fs = a.values.find((v) => v[0] === 'fs')?.[1];
        for (const s of fs?.kind === 'list' ? fs.items : []) {
          const support = s.kind === 'list' ? undefined : earlier.get(`${x.held.part}\u0000${s.text}`);
          if (support) push(support);
        }
      }
    }
    return out;
  }

  /** A saved line's comment: the first tree path of each node it names, by the last run's names and scene. */
  function commentOf(tree: Optree): ((op: Operation) => string | undefined) | undefined {
    const names = st.names, scene = st.tree ? last?.scene : undefined;
    if (!names || !scene) return undefined;
    const ids = new Map<string, number[]>(), all = new Set<number>();
    for (const { operation: op } of leaves(tree.nodes)) {
      const xs = refsIn(op).flatMap((r) => {
        const id = names.sceneId(r);
        return id === undefined ? [] : [id];
      });
      if (!xs.length) continue;
      ids.set(op.id, xs);
      for (const x of xs) all.add(x);
    }
    if (!all.size) return undefined;
    const paths = firstPaths(scene, all);
    return (op) => {
      const ps = (ids.get(op.id) ?? []).flatMap((id) => (paths.has(id) ? [paths.get(id)!] : []));
      return ps.length ? ps.join(' ') : undefined;
    };
  }

  async function open(run: Run, host: WorkHost, source: OpenSource, cancelled: () => boolean): Promise<Outcome> {
    last = undefined;
    holder = undefined;
    st.tree = false;
    const settings = settingsOf(host), failed = await oracle;
    const s = sayer(run, host, settings, failed);
    const input = await inputOf(source, host);
    const src = { input, edges: detectionOf(host), ...(source.subtree ? { subtree: source.subtree } : {}),
      ...(source.encoding ? { encoding: source.encoding } : {}) };
    try {
      await loadModelIn(src, settings, workersFor(settings), tessellation, (ev) => s.emit(ev), cancelled,
        opts.gltf ?? {}, (scene) => { if (!cancelled()) last = { scene, settings }; });
    } finally {
      await s.flush();
    }
    return cancelled() ? 'cancelled' : 'done';
  }

  /**
   * Mesh again: a run's scene by running its tree again (the parts left unhealed healed again first; what the keep
   * holds under the settings reused, the rest meshed), an open's as model-load meshes it again.
   */
  async function mesh(run: Run, host: WorkHost, cancelled: () => boolean): Promise<Outcome> {
    if (st.tree) {
      await healAgain(host, host.shared.optree, cancelled);
      return cancelled() ? 'cancelled' : runTree(run, host, host.shared.optree, cancelled);
    }
    if (!last || !holder) throw new Error('no model to mesh again');
    const settings = settingsOf(host), failed = await oracle;
    const s = sayer(run, host, settings, failed);
    modelsBack();
    last.settings = settings;
    // (The B-rep parts' file meshes, to judge again: each given back with its part's files event, or at the end.)
    const borrowed = lendBack((part) => !!last!.scene.parts[part]!.brep, true);
    try {
      await remeshModelIn(last.scene, settings, workersFor(settings), tessellation, (ev) => s.emit(ev),
        cancelled, detectionOf(host), borrowed);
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
      const chosen = meshing ? await chooseExportMeshes(scene, { ...settings, ...meshing }, workersFor(settings),
        tessellation, (done, total) => s.sayRaw({ type: 'export-progress', done, total }, [], () => {}))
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
            case 'run':
              // (A new tree's run: nothing held before is needed again.)
              if (effect.fresh) forget();
              return { outcome: await runTree(run, host, host.shared.optree, stop) };
            case 'load': return await load(run, host, effect.file ?? null, stop);
            case 'save': return await save(host, saveRequestOf(effect.request), stop);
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
            ...(e instanceof OpenError || e instanceof RequestError || e instanceof FragmentError
              ? { code: e.code } : {}) } };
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
