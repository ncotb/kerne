// tess-kerne's tessellator: our own (native/include/tess_kerne/part.h) behind cad-scene's Tessellator interface,
// the WebAssembly module (dist/tess_kerne.wasm, build.sh's `module`) loaded by `init`. It takes B-rep models
// (`cad-brep`) only, meshes every face whose surface cad-geom supports (all but the curve-swept and fixed-reference
// swept surfaces) and reports the rest as faces that failed to mesh; a geometric set's surface items are faces over
// their natural extent. Faces sharing an edge share its points exactly, so the result is closed wherever the model
// is. The module's C API is native/src/tess_kerne_api.cpp.

import type { Diagnostic, EdgeKind, KerneCauseFigures, KerneStats, TessellationProgress, TessellationRequest,
  TessellationResult, Tessellator, TessellatorInfo, TessellatorLimits } from '@ncotb/cad-scene';
import { BrepFormatError } from '@ncotb/cad-brep';
import { BackendError, CHECK, coded, edgeAngle, openEdgesDiagnostic, oracleMeasures, sha256, workerProcessRss }
  from '@ncotb/cad-scene';

/** The module's C API version this layer speaks (tc_api_version). */
const API_VERSION = 41;

/** Numbers per face in the module's `reported` (tess_kerne_api.cpp's kReportedWidth). */
const REPORTED = 7;
/**
 * How tess-kerne knows a face's worst distance or angle (tess_kerne_api.cpp's codes, part.h's Measure): exact, an
 * upper bound within the limit the face was meshed to, the worst at samples (a lower bound), or not measurable (no
 * triangle with a facet and normals, a surface not evaluated).
 */
const MEASURE = { exact: 1, bounded: 2, sampled: 3, unmeasured: 4 } as const;
/** A MEASURE code as records.ts's CHECK: tess-kerne tried each face it meshed, so its unmeasured is unmeasurable. */
const check = (code: number): number => code === MEASURE.exact ? CHECK.measured : code === MEASURE.bounded
  ? CHECK.bounded : code === MEASURE.sampled ? CHECK.sampled : CHECK.unmeasurable;

/**
 * With countInsertions, the result's `kerne.inserted`: the meshed faces' Steiner points by what queued the triangle
 * each broke (part.h's FaceMesh::inserted), by these kinds.
 */
export const INSERTED_KINDS = ['size', 'thinness', 'refused (no kind)', 'deviation in closed form', 'deviation sampled',
  'deviation bounded', 'deviation near a pole', 'a normal against the facet', 'normals apart', 'refused (other kind)',
  'kept from the last mesh'];
/**
 * With countStages, the stages of the result's `kerne.stages`, in their order (part.h's Stage: each inclusive, holding
 * the stages inside it).
 */
export const STAGES = ['surfaces', 'firstEdges', 'criteria', 'respace', 'poles', 'creases', 'firstMeshing', 'retries',
  'rounds', 'split', 'remesh', 'after', 'checks', 'meshOnce', 'boundary', 'mesh2'] as const;
/** The workspace's version (package.json's; a test checks they agree). */
export const VERSION = '0.6.0';
/** PartOptions::elementaryStretchBudget's and freeFormStretchBudget's default, expected triangles. */
export const STRETCH_BUDGET = 200_000;

/** criteria.h's Refusal by name, from deviationClosedForm (its 1; none, 0, left out). */
const REFUSALS = ['deviationClosedForm', 'deviationSampled', 'deviationBounded', 'deviationNearPole', 'normalFacet',
  'normalSpread'];
/** result.h's Status, by code. */
const STATUS = ['ok', 'unsupported', 'outOfDomain', 'singular', 'noConvergence', 'invalidModel'];
/** tess_kerne_api.cpp's edge kinds, by code. */
const KINDS: EdgeKind[] = ['shared', 'seam', 'free'];

type Fn = (...args: number[]) => number;
/**
 * The backend's progress (part.h's PartProgress: its phase, and each face as its meshing starts and as a long one
 * goes) to `onProgress`, at most one report every `everyMs` (a part of 60,000 faces would otherwise post as many
 * messages): a face's own repeats as it goes report it once it has run that long, so a timeout names the face it
 * stopped in.
 */
export function progressReporter(onProgress: (p: TessellationProgress) => void, everyMs = 100,
  now: () => number = () => performance.now()): ProgressHook {
  let last = -Infinity;
  return (phase, id, row, round, done, total) => {
    const t = now();
    if (t - last < everyMs) return;
    last = t;
    const faceId = id === 0 ? null : id;
    const face = `${faceId === null ? 'a face with no id' : `face #${faceId}`} (row ${row})`;
    const pass = round ? `split round ${round}` : 'first pass';
    const faces = { faceId, row, round, facesDone: done, facesTotal: total };
    const named = PHASES[phase] ?? 'meshing';
    switch (named) {
      case 'surfaces': return onProgress({ message: `making surfaces: ${face}, ${done} of ${total} done`,
        phase: named, ...faces });
      case 'edges': {
        const on = row >= 0 ? `a use on ${face}` : 'an edge';
        return onProgress({ message: `sampling edges: ${on}, ${done} of ${total} edges and uses done`, phase: named,
          ...(row >= 0 ? { faceId, row } : {}), round, edgesDone: done, edgesTotal: total });
      }
      case 'criteria': return onProgress({ message: `criteria: ${face}, ${done} of ${total} done`, phase: named,
        ...faces });
      case 'splitting': return onProgress({ message: `${pass}: splitting ${total} edge spans`, phase: named, round,
        spans: total });
      case 'deviation': return onProgress({ message: `checking meshes' deviation: ${face}, ${done} of ${total} faces `
        + 'done', phase: named, ...faces });
      default: return onProgress({ message: `${face}, ${pass}, ${done} of ${total} faces done`, phase: named,
        ...faces });
    }
  };
}

/** tess_kerne_api.cpp's js_progress: PartProgress's phase (PHASES), the face's id and row, round, done, total. */
type ProgressHook = (phase: number, id: number, row: number, round: number, done: number, total: number) => void;
/** part.h's PartProgress::Phase, in order. */
const PHASES = ['surfaces', 'edges', 'criteria', 'meshing', 'splitting', 'deviation'] as const;

/** The module's exports (tess_kerne_api.cpp's functions, each with a leading underscore). */
interface KerneExports {
  HEAPU8: Uint8Array;
  HEAPU32: Uint32Array;
  HEAPF32: Float32Array;
  HEAPF64: Float64Array;
  UTF8ToString(p: number): string;
  _malloc(n: number): number;
  _free(p: number): void;
  _tc_api_version: Fn;
  /** The build's id (build.sh's build_id), a C string; absent in a module built before it. */
  _tc_build_id?: Fn;
  _tc_tessellate: Fn;
  _tc_set_project: Fn;
  _tc_set_check_deviation: Fn;
  _tc_set_count_insertions: Fn;
  _tc_set_count_angles: Fn;
  _tc_set_list_poles: Fn;
  _tc_set_give_projections: Fn;
  _tc_set_count_expected: Fn;
  _tc_set_count_stages: Fn;
  _tc_set_fail_capped: Fn;
  _tc_set_develop: Fn;
  _tc_set_area_balance: Fn;
  _tc_set_thin_tilt: Fn;
  _tc_set_thin_tilt_budget: Fn;
  _tc_set_thin_tilt_budget_floor: Fn;
  _tc_set_thin_tilt_restore: Fn;
  _tc_set_collapse_needles: Fn;
  _tc_set_step_over_tangles: Fn;
  _tc_set_fan_under_tolerance: Fn;
  _tc_set_mesh_curls: Fn;
  _tc_set_freeze_rings: Fn;
  _tc_set_fail_turned_over: Fn;
  _tc_set_keep_defects: Fn;
  _tc_set_fail_folded_fans: Fn;
  _tc_set_fan_rules: Fn;
  _tc_set_analysis: Fn;
  _tc_set_max_points: Fn;
  _tc_set_cap: Fn;
  _tc_set_min_angle: Fn;
  _tc_set_max_edge: Fn;
  _tc_set_elementary_stretch_cap: Fn;
  _tc_set_elementary_width_size: Fn;
  _tc_set_free_form_stretch_cap: Fn;
  _tc_set_stretch_budgets: Fn;
  _tc_set_memory_budget: Fn;
  _tc_set_flip_shape: Fn;
  _tc_set_by_inversion: Fn;
  _tc_set_edge_angle: Fn;
  _tc_part_size: Fn;
  _tc_expected_counts: Fn;
  _tc_expected_out: Fn;
  _tc_num_reported: Fn;
  _tc_num_projections: Fn;
  _tc_projections: Fn;
  _tc_reported: Fn;
  /** Set for a call: tess_kerne_api.cpp's progress (js_progress, progressReporter's). */
  tcProgress?: ProgressHook;
  _tc_num_vertices: Fn;
  _tc_positions: Fn;
  _tc_split_of: Fn;
  _tc_normals: Fn;
  _tc_num_indices: Fn;
  _tc_indices: Fn;
  _tc_num_faces: Fn;
  _tc_faces: Fn;
  _tc_num_edges: Fn;
  _tc_edges: Fn;
  _tc_edge_angles: Fn;
  _tc_edge_bounds: Fn;
  _tc_num_edge_points: Fn;
  _tc_edge_positions: Fn;
  _tc_num_curves: Fn;
  _tc_curves: Fn;
  _tc_num_curve_points: Fn;
  _tc_curve_positions: Fn;
  _tc_num_points: Fn;
  _tc_points: Fn;
  _tc_point_ids: Fn;
  _tc_diag: Fn;
  _tc_free: Fn;
}

/**
 * The result's arrays: each one's type, the module's function giving it, the count it's sized by and how many numbers
 * per count. The native binding (native/node/tess_kerne_node.cpp) gives the same arrays by the same names.
 */
const ARRAYS = {
  positions: ['f32', '_tc_positions', '_tc_num_vertices', 3],
  normals: ['f32', '_tc_normals', '_tc_num_vertices', 3],
  indices: ['u32', '_tc_indices', '_tc_num_indices', 1],
  splitOf: ['u32', '_tc_split_of', '_tc_num_vertices', 1],
  faces: ['u32', '_tc_faces', '_tc_num_faces', 3],
  edges: ['u32', '_tc_edges', '_tc_num_edges', 4],
  edgeAngles: ['f32', '_tc_edge_angles', '_tc_num_edges', 1],
  edgeBounds: ['f64', '_tc_edge_bounds', '_tc_num_edges', 1],
  edgePositions: ['f32', '_tc_edge_positions', '_tc_num_edge_points', 3],
  curves: ['u32', '_tc_curves', '_tc_num_curves', 3],
  curvePositions: ['f32', '_tc_curve_positions', '_tc_num_curve_points', 3],
  points: ['f32', '_tc_points', '_tc_num_points', 3],
  pointIds: ['u32', '_tc_point_ids', '_tc_num_points', 1],
  reported: ['f64', '_tc_reported', '_tc_num_reported', REPORTED],
  projections: ['f64', '_tc_projections', '_tc_num_projections', 1],
} as const;
type ArrayName = keyof typeof ARRAYS;
type ArrayOf<N extends ArrayName> = { f32: Float32Array; u32: Uint32Array; f64: Float64Array }[typeof ARRAYS[N][0]];
type Setters = { [K in keyof KerneExports as K extends `_tc_set_${string}` ? K extends '_tc_set_analysis' ? never
  : K : never]: Fn };

/**
 * What this layer calls of a build of tess-kerne, the WebAssembly module (wasmCore) or the native binding: the
 * module's setters as they are; the calls that take a part's bytes, its analysis set for the call; the last
 * result's arrays (copies) and diagnostics; its progress hook, set for a call.
 */
export interface KerneCore extends Setters {
  /** The build's C API version (tc_api_version), which init checks against this layer's. */
  apiVersion(): number;
  /**
   * Meshes the part in `data` at the deflections, positions minus (ox, oy, oz), its edges' polylines too where
   * `edges` is 1 (tc_tessellate): 0, the result in `array` and `diag`; -1 where the part failed whole, `diag` saying
   * why.
   */
  tessellate(data: Uint8Array, analysis: Uint8Array | undefined, linear: number, angular: number, ox: number,
    oy: number, oz: number, edges: number): number;
  /** Each face's id and expected count, 2 numbers a face; null where the model is refused. */
  expectedCounts(data: Uint8Array, analysis: Uint8Array | undefined, linear: number, angular: number):
    Float64Array | null;
  /** The part's size, the length maxEdge is a fraction of (tc_part_size); -1 where the bytes aren't a model. */
  partSize(data: Uint8Array): number;
  /** A copy of one of the last result's arrays, by name. */
  array<N extends ArrayName>(name: N): ArrayOf<N>;
  /** The last result's diagnostics, as JSON (tc_diag). */
  diag(): string;
  /** Frees the last result. */
  free(): void;
  /**
   * The memory the build holds, in bytes: the module's linear memory; for the native binding the process's resident
   * memory in a kerne-workers worker process (cad-scene's workerProcessRss: its allocator keeps a large part's memory),
   * else 0.
   */
  memoryBytes(): number;
  /** Called with the meshing's progress during a call, where set. */
  progress: ProgressHook | undefined;
}

/** The native binding's exports (native/node/tess_kerne_node.cpp): KerneCore's calls, progress by setProgress. */
type NativeExports = Setters & Omit<KerneCore, keyof Setters | 'progress' | 'memoryBytes'> & {
  setProgress(hook: ProgressHook | undefined): void;
  /** The build's id, the module's for the same sources (build.sh's build_id). */
  buildId: string;
};

/**
 * The core over the native binding: its memory the worker process's (workerProcessRss), which the allocator doesn't
 * give back after a large part.
 */
function nativeCore(b: NativeExports): KerneCore {
  let hook: ProgressHook | undefined;
  return {
    ...b,
    memoryBytes: workerProcessRss,
    get progress() { return hook; },
    set progress(h) { hook = h; b.setProgress(h); },
  };
}

/** The native binding's file for this platform and architecture, in dist (build.sh native). */
function nativeFile(): string {
  const p = (globalThis as { process?: { platform: string; arch: string } }).process;
  return decodeURIComponent(new URL(`../dist/tess_kerne-${p?.platform}-${p?.arch}.node`, import.meta.url).pathname);
}

/**
 * Whether `init(options)` tries the native binding: runAs 'native', or runAs unset with no module or glue given
 * (a caller passing either means the WebAssembly module).
 */
function triesNative(options: Record<string, unknown>): boolean {
  return options.runAs === 'native'
    || options.runAs === undefined && options.wasm === undefined && options.glue === undefined;
}

/**
 * For kerne-workers' Node pool (its `isolation` 'auto'): 'process' where KerneTessellator's `init(options)` will
 * mesh natively (by default, or with runAs 'native', and the binding's file there; a crash then ends the whole
 * process, so the pool runs its workers as child processes), else 'thread'. Only the file's presence is checked, so
 * as not to load native code into the caller: a binding there that fails to load falls back to WebAssembly in the
 * child.
 */
export function workerIsolation(options: Record<string, unknown> = {}): 'process' | 'thread' {
  if (!triesNative(options)) return 'thread';
  const node = (globalThis as { process?: { getBuiltinModule?: (id: string) => unknown } }).process;
  const fs = node?.getBuiltinModule?.('node:fs') as { existsSync(p: string): boolean } | undefined;
  const file = typeof options.native === 'string' ? options.native : nativeFile();
  return fs?.existsSync(file) ? 'process' : 'thread';
}

/** The native binding at `file` loaded, or why it couldn't be. */
function loadNative(file: string): NativeExports | { kind: 'missing' | 'loadFailed' | 'notNode'; reason: string } {
  const node = (globalThis as { process?: { getBuiltinModule?: (id: string) => unknown;
    dlopen?: (m: { exports: unknown }, file: string) => void } }).process;
  const fs = node?.getBuiltinModule?.('node:fs') as { existsSync(p: string): boolean } | undefined;
  if (!fs || !node?.dlopen) return { kind: 'notNode', reason: '' };
  if (!fs.existsSync(file)) return { kind: 'missing', reason: '' };
  // (dlopen, not require: whatever the file's name, only a native addon, never JSON or JavaScript.)
  const m: { exports: unknown } = { exports: {} };
  try {
    node.dlopen(m, file);
  } catch (e) {
    return { kind: 'loadFailed', reason: e instanceof Error ? e.message : String(e) };
  }
  return bindingOf(m.exports);
}

/** A loaded addon's exports as tess-kerne's binding, or loadFailed where they aren't (another addon). */
export function bindingOf(exports: unknown): NativeExports | { kind: 'loadFailed'; reason: string } {
  const b = exports as Partial<Record<keyof NativeExports, unknown>>;
  return typeof b.apiVersion === 'function' && typeof b.tessellate === 'function' ? b as NativeExports
    : { kind: 'loadFailed', reason: 'not tess-kerne\'s binding' };
}

/** The core over the WebAssembly module: bytes copied into its memory for a call, arrays sliced out of it. */
function wasmCore(m: KerneExports): KerneCore {
  // (Pointers come back as signed 32-bit numbers: unsigned, as the module's memory may pass 2 GB. malloc's blocks
  // are 8-byte aligned, as the analysis's columns need.)
  const put = (b: Uint8Array | undefined): number => {
    if (!b?.length) return 0;
    const p = m._malloc(b.length) >>> 0;
    m.HEAPU8.set(b, p);
    return p;
  };
  const withBytes = <T>(data: Uint8Array, analysis: Uint8Array | undefined, f: (p: number) => T): T => {
    const p = put(data), an = put(analysis);
    m._tc_set_analysis(an, an ? analysis!.length : 0);
    try {
      return f(p);
    } finally {
      m._free(p);
      if (an) m._free(an);
      m._tc_set_analysis(0, 0);
    }
  };
  const setters = Object.fromEntries(Object.entries(m).filter(([k]) => k.startsWith('_tc_set_')
    && k !== '_tc_set_analysis')) as unknown as Setters;
  return {
    ...setters,
    apiVersion: () => m._tc_api_version(),
    tessellate: (data, analysis, linear, angular, ox, oy, oz, edges) => withBytes(data, analysis, (p) =>
      m._tc_tessellate(p, data.length, linear, angular, ox, oy, oz, edges)),
    expectedCounts: (data, analysis, linear, angular) => withBytes(data, analysis, (p) => {
      const n = m._tc_expected_counts(p, data.length, linear, angular);
      if (n < 0) return null;
      const at = (m._tc_expected_out() >>> 0) >>> 3;
      return m.HEAPF64.slice(at, at + 2 * n);
    }),
    partSize: (data) => withBytes(data, undefined, (p) => m._tc_part_size(p, data.length)),
    array: <N extends ArrayName>(name: N): ArrayOf<N> => {
      const [type, fn, count, per] = ARRAYS[name];
      const at = m[fn]() >>> 0, n = m[count]() * per;
      const heap = type === 'f32' ? m.HEAPF32 : type === 'u32' ? m.HEAPU32 : m.HEAPF64;
      const i = at / heap.BYTES_PER_ELEMENT;
      return heap.slice(i, i + n) as ArrayOf<N>;
    },
    diag: () => m.UTF8ToString(m._tc_diag() >>> 0),
    free: () => m._tc_free(),
    memoryBytes: () => m.HEAPU8.buffer.byteLength,
    get progress() { return m.tcProgress; },
    set progress(h) { m.tcProgress = h; },
  };
}

/** Emscripten's module factory: the default export of the JavaScript glue built with the module. */
export type KerneFactory = (moduleArg: {
  instantiateWasm: (imports: WebAssembly.Imports, done: (i: WebAssembly.Instance) => void) => object;
  print: (text: string) => void;
  printErr: (text: string) => void;
}) => Promise<unknown>;

/**
 * Init options that aren't in TessellatorInfo.meshOptions: those that leave meshes as they are (the module's source,
 * build and name, the counts said in info diagnostics), and the limits in TessellatorInfo.limits instead (the cap
 * ceiling and the memory budget, which a cache clears on rather than keys: tess-cache's README says why). Every other
 * option given is in meshOptions, a new one too: one wrongly there costs a cache only entries, one missing wrong
 * meshes.
 */
const NOT_MESH_OPTIONS = new Set(['glue', 'wasm', 'version', 'runAs', 'native', 'countInsertions', 'countAngles',
  'countRounds', 'listPoles', 'countExpected', 'countStages', 'memoryBudget', 'capCeiling']);

/** The point cap's ceiling where none is given (part.h's PartOptions::capCeiling), triangles. */
const CAP_CEILING = 10_000_000;
/** The WebAssembly module's memory budget where none is given (tess_kerne_api.cpp's kDefaultMemoryBudget), bytes. */
const WASM_MEMORY_BUDGET = 3.5 * 2 ** 30;

/** The init options given that change meshes, by name in order (TessellatorInfo.meshOptions). */
function meshOptionsOf(opts: KerneInitOptions): Record<string, boolean | number | string> {
  const out: Record<string, boolean | number | string> = {};
  for (const k of Object.keys(opts).sort()) {
    const v = (opts as Record<string, unknown>)[k];
    if (NOT_MESH_OPTIONS.has(k) || v === undefined) continue;
    if (typeof v !== 'boolean' && typeof v !== 'number' && typeof v !== 'string') {
      throw new BackendError(`tess-kerne: init option ${k} isn't a boolean, number or string`, 'badOption',
        { option: k });
    }
    out[k] = v;
  }
  return out;
}

/** What KerneTessellator's init takes: the build to load, and the options every later request is meshed with. */
export interface KerneInitOptions {
  /** The Emscripten glue: its factory (the .mjs's default export), or its URL. Default dist/tess_kerne.mjs. */
  glue?: KerneFactory | URL | string;
  /** The module: its bytes, its URL, or compiled (then `version` is required). Default dist/tess_kerne.wasm. */
  wasm?: BufferSource | URL | string | WebAssembly.Module;
  /** Names the build in `info.version` in place of its build id; required with a compiled module. */
  version?: string;
  /**
   * Which build meshes: 'wasm', the WebAssembly module; 'native', the Node-API binding for this platform (build.sh
   * native: dist/tess_kerne-<platform>-<arch>.node; Node only), and where it can't be loaded the WebAssembly module,
   * each result saying so (kerne.nativeUnavailable). Unset: the binding where its file exists in Node and no `wasm`
   * or `glue` is given, else the module, warned only of a binding there (or a `native` file given) that failed to
   * load or is of another API version. Each result says which ran (`ranAs`).
   */
  runAs?: 'native' | 'wasm';
  /** The native binding's file, in place of dist's for this platform (where the binding is tried). */
  native?: string | URL;
  /**
   * Uses without p-curves given one projected from their edge's 3D curve (part.h's PartOptions::projectMissingPcurves;
   * default true), else placed by inversion: for comparing the two, and tests.
   */
  projectMissingPcurves?: boolean;
  /**
   * Check each face's deviation after the rounds: a face whose mesh is farther from its surface than the larger of the
   * linear deflection and the face's tolerance fails (part.h's PartOptions::checkDeviation: its refused triangles'
   * points inverted onto its surface), going the failed faces' way (a fallback, where configured), or is kept with
   * its defect (keepDefects); default true, false never checked.
   */
  checkDeviation?: boolean;
  /**
   * Count the mesher's insertions by what queued them, in the result's `kerne.inserted` (INSERTED_KINDS; part.h's
   * PartOptions::countInsertions): the same mesh, up to 2 x the time; default false.
   */
  countInsertions?: boolean;
  /**
   * Count each face's triangles whose smallest angle in the metric is under minAngle (part.h's
   * PartOptions::countAngles): an info diagnostic of their totals, the per-face rows in the module's diagnostics
   * (tc_diag's "thin"); the same mesh; default false.
   */
  countAngles?: boolean;
  /**
   * Give the part's rounds of splitting edges and meshing their faces again (part.h's PartMesher::rounds;
   * PartOptions::maxSplitRounds the most) in the result's `kerne.rounds`; the same mesh; default false.
   */
  countRounds?: boolean;
  /**
   * List every face's poles and apexes as tess-kerne's closed surface has them (the ones its turned-over check exempts
   * corners at) in the result's `kerne.poles`, 5 numbers each: face id, cad-geom's Singularity kind, x, y, z (the
   * part's coordinates, not minus the origin); the same mesh; default false.
   */
  listPoles?: boolean;
  /**
   * Give each face's triangles as its own size metric expects them (part.h's FaceMesh::expectedTriangles: the integral
   * of sqrt(det M) of the criteria's graded grid over its mesh in (u, v), over sqrt(3) / 4) beside its mesh's in the
   * result's `kerne.expected`, 3 numbers each: face id, expected, meshed (its mesher's and its pole fans' triangles; 0
   * for a face failed after meshing, at its point cap or turned). Every face its mesher meshed is there, failed after
   * or not; the same mesh; default false.
   */
  countExpected?: boolean;
  /**
   * Time and count the part's meshing by stage (part.h's PartOptions::countStages) in the result's `kerne.stages`, one
   * entry per STAGES name, in its order: its calls, milliseconds of wall time and triangles (meshOnce's and mesh2's:
   * every mesh they made, summed). The counts are the same every run, the times the host's; the same mesh; default
   * false.
   */
  countStages?: boolean;
  /**
   * Fail a face whose refinement reached its point cap (part.h's PartOptions::failCapped), and one with a triangle
   * turned against its surface (failTurnedOver); default true each. False keeps them as meshed, for measuring.
   */
  failCapped?: boolean;
  /** Fail a face with a triangle turned against its surface (failTurnedOver); default true. */
  failTurnedOver?: boolean;
  /**
   * Accept a triangle the deviation's sample or bound refuses where its distance from the surface by inversion, at
   * seven points, is within the deflection (criteria.h's Deflections::byInversion: a sample, not a bound; such faces
   * are said sampled, and counted in `kerne.byInversion`); default true.
   */
  byInversion?: boolean;
  /**
   * Mesh each face's first triangulation in the plane its domain develops to (part.h's PartOptions::develop: a
   * cone's exact development, another face's mean first fundamental form); default true. False meshes in (u, v), for
   * comparing the two, and tests.
   */
  develop?: boolean;
  /**
   * The most a face's mesh area may gain or lose from its boundary's chords, a fraction of its area (part.h's
   * PartOptions::areaBalance: a face narrower than its chords' sag, past it, has the spans whose slivers point its
   * way split, matched on its other side); default 0.02, 0 for no limit.
   */
  areaBalance?: number;
  /**
   * How far a triangle thinner than the refinement floor may tilt against its corners' normals, as a multiple of the
   * angle, before it's refused as any facet past the angle (criteria.h's Deflections::thinTilt: a tilted facet adds
   * area); default 2, 0 for no bound. A request's thinTilt takes its place for that request.
   */
  thinTilt?: number;
  /**
   * The thin tilt bound per face at most this times its triangles without it (part.h's PartOptions::thinTiltBudget:
   * a face past it is meshed without the bound, said in an info, `kerne.thinTiltDropped`); default 2, 0 for no limit.
   */
  thinTiltBudget?: number;
  /** The triangles past which a face's thin tilt budget applies (PartOptions::thinTiltBudgetFloor); default 0. */
  thinTiltBudgetFloor?: number;
  /**
   * After the rounds, a face the budget left without the bound that is still past 1 + this over its patch gets the
   * bound back (PartOptions::thinTiltRestore: said in kerne.thinTiltDropped's `restored`); default 0.05, 0 never.
   */
  thinTiltRestore?: number;
  /**
   * Collapse each face's needles once meshed (part.h's PartOptions::collapseNeedles: thinner than the refinement
   * floor, the corners' normals agreeing, the facet against all three); default true.
   */
  collapseNeedles?: boolean;
  /**
   * Step over each edge whose curve crosses itself beyond its tolerance (part.h's PartOptions::stepOverTangles: its
   * samples between the crossing's two parameters dropped, every face using it the same, said in a warning naming
   * the edge, its faces, the parameters and how far the mesh strays from the curve there); default true.
   */
  stepOverTangles?: boolean;
  /**
   * Fan a face smaller than the part's tolerance (one loop, its samples within it of each other) from its boundary's
   * own samples rather than mesh it, so the part stays watertight (part.h's PartOptions::fanUnderTolerance), and zip a
   * face narrower than it (every point within it of both of two sides of its loop) that still fails after the rounds
   * between those sides, each said in a warning (a strip's naming its width); default true. False meshes them as any
   * face.
   */
  fanUnderTolerance?: boolean;
  /**
   * Mesh a face whose loop crosses itself in 3D, two of its edges' curves meeting within the part's tolerance and the
   * loop curling round inside itself, as its two loops, the curl covered twice as the model gives it, watertight
   * (part.h's PartOptions::meshCurls), said in a warning; default true. False leaves such a face failed.
   */
  meshCurls?: boolean;
  /**
   * Freeze pole rings' segments in the mesher (part.h's PartOptions::freezeRings), so refinement inserts beside them;
   * default true. False lets refinement ask them split, which no one does: triangles beside a ring refused, said as
   * `kerne.ringBlocked`. For measuring.
   */
  freezeRings?: boolean;
  /**
   * Keep a face whose defect is small rather than fail it (part.h's PartOptions::keepDefects: a few triangles turned,
   * a little past its deflection, at its point cap), the defect said in a warning (KEPT_HEAD); default true.
   */
  keepDefects?: boolean;
  /**
   * Fail a face whose pole's fan folds over itself, its output welded at shipped positions not manifold there
   * (part.h's PartOptions::failFoldedFans); default true. False keeps them as meshed, for measuring.
   */
  failFoldedFans?: boolean;
  /**
   * The rules against such folds (part.h's PartOptions::consistentFans, apexCorners); default true each. False, for
   * tests and measuring, leaves a pole's fans as their normals choose them, or an apex's needle corners in.
   */
  consistentFans?: boolean;
  /** Keep an apex's needle corners out of its faces' meshes (apexCorners); default true. */
  apexCorners?: boolean;
  /**
   * Steiner points per face at most (part.h's PartOptions::maxPointsPerFace), in place of each face's cap below: a
   * refinement that reaches it stops there, the face failed (failCapped). For tests and tuning; default none.
   */
  maxPointsPerFace?: number;
  /**
   * Each face's point cap (part.h's PartOptions::capFloor, capMultiple, capCeiling): max(capFloor, capMultiple x the
   * triangles its size metric expects over its domain) triangles, at most capCeiling. Defaults 200,000, 64 and 10M;
   * a phone's or tablet's host passes a ceiling of 2M.
   */
  capFloor?: number;
  /** The point cap's multiple of the face's expected triangles (capMultiple); default 64. */
  capMultiple?: number;
  /** The point cap's most triangles a face (capCeiling); default 10M. */
  capCeiling?: number;
  /**
   * The smallest angle refinement aims for in each face's triangles, in radians (part.h's PartOptions::minAngle;
   * default 10 degrees, pi / 18; at most 30 degrees, more clamped; 0 none): the triangles' shape, which neither
   * deflection asks for. A request's minAngle (TessellationRequest) takes its place for that request.
   */
  minAngle?: number;
  /**
   * The longest a triangle's edge may be, as a fraction of each part's size (criteria.h's Deflections::maxEdge,
   * cad-geom's partSize: its box's diagonal, faces' surfaces included); 0 or absent: no limit. A request's maxEdge
   * takes its place for that request.
   */
  maxEdge?: number;
  /**
   * Elementary faces' size metric's stretch capped at this from their first meshing (part.h's PartOptions::
   * elementaryStretchCap); 0 or absent: none. A request's elementaryStretchCap takes its place for that request.
   */
  elementaryStretchCap?: number;
  /**
   * Elementary faces' size held to this times their width (part.h's PartOptions::elementaryWidthSize); 0 or absent:
   * none. A request's elementaryWidthSize takes its place for that request.
   */
  elementaryWidthSize?: number;
  /**
   * Free-form faces' size metric's stretch capped at this from their first meshing, their point cap then 8 x their
   * expected triangles (part.h's PartOptions::freeFormStretchCap); 0 or absent: none. A request's freeFormStretchCap
   * takes its place for that request.
   */
  freeFormStretchCap?: number;
  /**
   * Expected triangles past which an elementary face's stretch cap is raised (to at most 1.5) and a free-form face
   * keeps its own stretch, with a warning naming it (part.h's PartOptions::elementaryStretchBudget,
   * freeFormStretchBudget); absent: 200,000 each; 0: none. A request's take their place for that request.
   */
  elementaryStretchBudget?: number;
  /**
   * Expected triangles past which a free-form face keeps its own stretch, with a warning (freeFormStretchBudget);
   * absent: 200,000; 0: none.
   */
  freeFormStretchBudget?: number;
  /**
   * Each face's interior sides flipped where that lowers its facets' tilt off the surface, then raises their least
   * angle (part.h's PartOptions::flipShape); default false. A request's flipShape takes its place for that request.
   */
  flipShape?: boolean;
  /**
   * The part's memory budget in bytes, against which each face's point cap is lowered to fit what the part holds
   * and its meshing takes, with a warning naming the faces (part.h's PartOptions::memoryBudget); 0: none; absent: the
   * WebAssembly module's, its 4 GB less half a GB, and the native build's, half the machine's memory per part, in
   * each native worker (a pool doesn't divide it among its workers). Lower on phones. A request's memoryBudget takes
   * its place for that request.
   */
  memoryBudget?: number;
}

async function fetchBytes(url: URL): Promise<Uint8Array> {
  if (url.protocol === 'file:') return new Uint8Array(await (await import('node:fs/promises')).readFile(url));
  return new Uint8Array(await (await fetch(url)).arrayBuffer());
}

const toBytes = (b: BufferSource): Uint8Array => b instanceof Uint8Array ? b
  : ArrayBuffer.isView(b) ? new Uint8Array(b.buffer, b.byteOffset, b.byteLength) : new Uint8Array(b);

/**
 * tess-kerne as a cad-scene Tessellator: init loads a build (the native binding in Node where it's built, else the
 * WebAssembly module) with options every later request is meshed with; tessellate meshes one part's B-rep model.
 */
export class KerneTessellator implements Tessellator {
  private project = true;
  private checkDeviation = true;
  private countInsertions = false;
  private countAngles = false;
  private countRounds = false;
  private listPoles = false;
  private reportExpected = false;
  private countStages = false;
  private failCapped = true;
  private byInversion = true;
  private develop = true;
  private areaBalance = -1;
  private thinTilt = -1;
  private thinTiltBudget = -1;
  private thinTiltBudgetFloor = -1;
  private thinTiltRestore = -1;
  private collapseNeedles = true;
  private stepOverTangles = true;
  private fanUnderTolerance = true;
  private meshCurls = true;
  private freezeRings = true;
  private failTurnedOver = true;
  private keepDefects = true;
  private failFoldedFans = true;
  private fanRules: [number, number] = [1, 1];
  private maxPoints = 0;
  private cap: [number, number, number] = [0, 0, 0];
  private minAngle = -1;
  private maxEdge = 0;
  private elementaryStretchCap = 0;
  private elementaryWidthSize = 0;
  private freeFormStretchCap = 0;
  private elementaryStretchBudget = STRETCH_BUDGET;
  private freeFormStretchBudget = STRETCH_BUDGET;
  /** The last configure's free-form budget, for its warnings. */
  private lastFreeFormBudget = STRETCH_BUDGET;
  private flipShape = false;
  private memoryBudget: number | undefined;
  /** The backend's name, version, license and what it can do; init adds the options it was given that change meshes. */
  readonly info: TessellatorInfo = {
    name: 'tess-kerne', version: VERSION, license: 'AGPL-3.0-only', formats: ['cad-brep'], supportsFaceIds: true,
    supportsEdges: true, supportsCurves: true, readsAnalysis: true,
  };
  private m: KerneCore | undefined;
  private ranAs: 'native' | 'wasm' = 'wasm';
  /** The native build's default memory budget, half the machine's memory (the module's is its own). */
  private nativeBudget: number | undefined;
  /** Why the native build asked for isn't the one meshing, said on each result. */
  private nativeUnavailable: Diagnostic | undefined;

  async init(opts: KerneInitOptions = {}): Promise<void> {
    const { glue, wasm, version } = opts;
    this.nativeUnavailable = undefined;
    this.project = opts.projectMissingPcurves ?? true;
    this.checkDeviation = opts.checkDeviation ?? true;
    this.countInsertions = opts.countInsertions ?? false;
    this.countAngles = opts.countAngles ?? false;
    this.countRounds = opts.countRounds ?? false;
    this.listPoles = opts.listPoles ?? false;
    this.reportExpected = opts.countExpected ?? false;
    this.countStages = opts.countStages ?? false;
    this.failCapped = opts.failCapped ?? true;
    this.byInversion = opts.byInversion ?? true;
    this.develop = opts.develop ?? true;
    this.areaBalance = opts.areaBalance ?? -1;
    this.thinTilt = opts.thinTilt ?? -1;
    this.thinTiltBudget = opts.thinTiltBudget ?? -1;
    this.thinTiltBudgetFloor = opts.thinTiltBudgetFloor ?? -1;
    this.thinTiltRestore = opts.thinTiltRestore ?? -1;
    this.collapseNeedles = opts.collapseNeedles ?? true;
    this.stepOverTangles = opts.stepOverTangles ?? true;
    this.fanUnderTolerance = opts.fanUnderTolerance ?? true;
    this.meshCurls = opts.meshCurls ?? true;
    this.freezeRings = opts.freezeRings ?? true;
    this.failTurnedOver = opts.failTurnedOver ?? true;
    this.keepDefects = opts.keepDefects ?? true;
    this.failFoldedFans = opts.failFoldedFans ?? true;
    this.fanRules = [opts.consistentFans ?? true ? 1 : 0, opts.apexCorners ?? true ? 1 : 0];
    this.maxPoints = opts.maxPointsPerFace ?? 0;
    this.cap = [opts.capFloor ?? 0, opts.capMultiple ?? 0, opts.capCeiling ?? 0];
    this.minAngle = opts.minAngle ?? -1;
    this.maxEdge = opts.maxEdge ?? 0;
    this.elementaryStretchCap = opts.elementaryStretchCap ?? 0;
    this.elementaryWidthSize = opts.elementaryWidthSize ?? 0;
    this.freeFormStretchCap = opts.freeFormStretchCap ?? 0;
    this.elementaryStretchBudget = opts.elementaryStretchBudget ?? STRETCH_BUDGET;
    this.freeFormStretchBudget = opts.freeFormStretchBudget ?? STRETCH_BUDGET;
    this.flipShape = opts.flipShape ?? false;
    this.memoryBudget = opts.memoryBudget;
    this.nativeBudget = undefined;
    // (In its info, for a cache's key: a mesh made under other options isn't another's.)
    const meshOptions = meshOptionsOf(opts);
    if (Object.keys(meshOptions).length) this.info.meshOptions = meshOptions;
    else delete this.info.meshOptions;
    if (wasm instanceof WebAssembly.Module && version === undefined) throw new BackendError(
      'tess-kerne: init({wasm}) with a compiled WebAssembly.Module needs a version, since it has no bytes to hash',
      'needsVersion');
    if (triesNative(opts as Record<string, unknown>)) {
      const file = opts.native === undefined ? nativeFile() : opts.native instanceof URL
        ? decodeURIComponent(opts.native.pathname) : String(opts.native);
      const b = loadNative(file);
      const name = file.slice(file.lastIndexOf('/') + 1);
      if ('kind' in b) {
        // (Unasked, no binding or not Node is the module by design; a binding there that fails is worth saying.)
        const asked = opts.runAs === 'native' || opts.native !== undefined;
        if (asked || b.kind === 'loadFailed') {
          this.nativeUnavailable = coded('warning', 'kerne.nativeUnavailable', { ...b, file: name });
        }
      } else if (b.apiVersion() !== API_VERSION || typeof b.buildId !== 'string') {
        this.nativeUnavailable = coded('warning', 'kerne.nativeUnavailable', { kind: 'apiVersion', file: name,
          reason: '' });
      } else {
        this.m = nativeCore(b);
        this.ranAs = 'native';
        this.info.builds = { [this.info.name]: 'native' };
        const os = (globalThis as { process?: { getBuiltinModule?: (id: string) => unknown } }).process
          ?.getBuiltinModule?.('node:os') as { totalmem(): number } | undefined;
        if (os) this.nativeBudget = os.totalmem() / 2;
        this.info.version = `${VERSION}, ${version ?? b.buildId}`;
        this.info.limits = this.limitsOf(opts);
        return;
      }
    }
    const glueUrl = glue === undefined ? new URL('../dist/tess_kerne.mjs', import.meta.url).href : String(glue);
    const factory = typeof glue === 'function' ? glue : (await import(glueUrl)).default as KerneFactory;
    let bytes: Uint8Array | undefined, module: WebAssembly.Module;
    if (wasm instanceof WebAssembly.Module) {
      module = wasm;
    } else {
      bytes = wasm !== undefined && typeof wasm !== 'string' && !(wasm instanceof URL) ? toBytes(wasm)
        : await fetchBytes(wasm === undefined ? new URL('../dist/tess_kerne.wasm', import.meta.url) : new URL(wasm));
      module = await WebAssembly.compile(bytes as BufferSource);
    }
    let fail!: (e: unknown) => void;
    const failed = new Promise<never>((_, reject) => (fail = reject));
    const m = (await Promise.race([factory({
      instantiateWasm: (imports, done) => {
        WebAssembly.instantiate(module, imports).then(done, fail);
        return {};
      },
      print: () => {},
      printErr: () => {},
    }), failed])) as KerneExports;
    if (typeof m._tc_api_version !== 'function' || m._tc_api_version() !== API_VERSION) {
      throw new Error(`tess-kerne: the module's API isn't version ${API_VERSION}: rebuild it (packages/tess-kerne/`
        + 'build.sh module), with its glue from the same build');
    }
    // (The build's id, which the native build of the same sources shares, so a cache serves either's meshes to
    // both; a module without one named by its first 6 bytes of SHA-256 as hex, as kerne-smlib names its builds.)
    const id = version ?? (m._tc_build_id ? m.UTF8ToString(m._tc_build_id() >>> 0) : bytes
      ? `wasm ${Array.from((await sha256(bytes as BufferSource)).subarray(0, 6),
        (b) => b.toString(16).padStart(2, '0')).join('')}` : undefined);
    this.info.version = `${VERSION}${id ? `, ${id}` : ''}`;
    this.m = wasmCore(m);
    this.ranAs = 'wasm';
    this.info.builds = { [this.info.name]: 'wasm' };
    this.info.limits = this.limitsOf(opts);
  }

  /**
   * The cap ceiling and memory budget meshes are made under, as the core resolves them (tess_kerne_api.cpp): a ceiling
   * not above 0 the default, a budget negative or not finite the build's (the native build's half the machine's
   * memory, else the module's).
   */
  private limitsOf(opts: KerneInitOptions): TessellatorLimits {
    const c = opts.capCeiling, b = this.memoryBudget;
    return { capCeiling: c !== undefined && c > 0 ? c : CAP_CEILING,
      memoryBudget: b !== undefined && Number.isFinite(b) && b >= 0 ? b : this.nativeBudget ?? WASM_MEMORY_BUDGET };
  }

  async tessellate(req: TessellationRequest, onProgress?: (p: TessellationProgress) => void):
    Promise<TessellationResult> {
    const m = this.m;
    if (!m) throw new BackendError('KerneTessellator: call init() first', 'notInitialized');
    if (req.format !== 'cad-brep') {
      throw new BackendError(`KerneTessellator: format '${req.format}' isn't taken`, 'formatRefused',
        { format: req.format });
    }
    const origin = req.origin ?? [0, 0, 0];
    this.configure(req);
    let rc: number;
    m.progress = onProgress ? progressReporter(onProgress) : undefined;
    try {
      // (Edges always, to judge the mesh by; left out of the result unless asked for. The part's analysis where
      // healing gave one: its healed p-curves placed as projected, edges and vertices grown past repair judged at
      // their starting tolerances.)
      rc = m.tessellate(req.data, req.analysis, req.linearDeflection, req.angularDeflection, origin[0], origin[1],
        origin[2], 1);
    } finally {
      m.progress = undefined;
    }
    const diag = JSON.parse(m.diag()) as Record<string, unknown>;
    const diagnostics: TessellationResult['diagnostics'] = this.nativeUnavailable ? [this.nativeUnavailable] : [];
    if (diag.analysisRefused === true) {
      diagnostics.push(coded('warning', 'kerne.analysisRefused', { size: req.analysis!.length }));
    }
    if (rc !== 0) {
      m.free();
      const failedPart = { kind: String(diag.errorKind), reason: String(diag.error) };
      diagnostics.push(coded('error', 'mesh.partFailed', { backend: 'tess-kerne', ...failedPart }));
      const kerne: KerneStats = { failedPart, failedFaces: [], unsplit: [], capped: [], unsettled: [], sampled: [],
        splitsDropped: [], refused: { faces: [], triangles: 0, poleSlivers: 0, by: {} },
        projections: { within: 0, past: 0, byInversion: 0 }, loosened: [], fanned: [], stripped: [] };
      return { origin, positions: new Float32Array(), indices: new Uint32Array(), faces: [],
        splitOfBy: 'position', diagnostics, kerne, ranAs: this.ranAs };
    }
    const id = (x: number) => (x === 0 ? null : x);
    const positions = m.array('positions'), normals = m.array('normals'), indices = m.array('indices');
    const fd = m.array('faces');
    const faces: TessellationResult['faces'] = [];
    for (let i = 0; i < fd.length; i += 3) faces.push({ entityId: id(fd[i]!), start: fd[i + 1]!, count: fd[i + 2]! });
    // (The classes by topology, the module's: split.ts's states, the array kept only where some vertex is a split.)
    const splitOf = m.array('splitOf');
    let split = false;
    for (let v = 0; v < splitOf.length && !split; v++) split = splitOf[v] !== v;
    const result: TessellationResult = { origin, positions, normals, indices, faces, diagnostics,
      ...(split ? { splitOf } : {}), splitOfBy: 'topology', ranAs: this.ranAs };
    // What the meshing measured of each meshed face, for its triage record (records.ts): REPORTED numbers each, its
    // checks in tess-kerne's codes (MEASURE), last the triangles its angle leaves out by the crit-angle rule.
    const x = m.array('reported'), w = REPORTED, nr = x.length / w;
    if (nr) {
      result.reported = [];
      for (let i = 0; i < nr; i++) result.reported.push({ entityId: x[w * i]!, deflectionCheck: check(x[w * i + 1]!),
        maxSurfaceDeflectionMillimeters: x[w * i + 2]!, surfaceAngleCheck: check(x[w * i + 3]!),
        maxSurfaceAngleDeviationRadians: x[w * i + 4]!, expected: x[w * i + 5]!, angleExcluded: x[w * i + 6]! });
    }
    // With measures, the area oracle's areas (cad-scene's oracleMeasures; this backend measures none of its own),
    // through the projections this mesh made of the uses without p-curves where it made them (tc_projections),
    // so the oracle needn't make them again; they aren't kept in the result.
    if (req.measures) {
      const pr = m.array('projections');
      result.oracle = oracleMeasures(req.data, req.analysis, pr.length ? pr : undefined);
    }
    const ed = m.array('edges'), angles = m.array('edgeAngles'), ne = angles.length;
    const edgePositions = m.array('edgePositions');
    const edges: NonNullable<TessellationResult['edges']> = [];
    for (let i = 0; i < ne; i++) {
      const e: NonNullable<TessellationResult['edges']>[number] = { entityId: id(ed[4 * i]!), start: ed[4 * i + 1]!,
        count: ed[4 * i + 2]!, kind: KINDS[ed[4 * i + 3]!]! };
      if (angles[i]! >= 0) e.dihedral = angles[i]!;
      edges.push(e);
    }
    if (req.edges) {
      // Each model edge's polyline's distance from its 3D curve, bounded (EdgeMesh::chordBound), for its
      // crit-edge-distance record: the edges with an id, each once; NaN where there's no bound or it's past the edge's
      // limit (records judge those by samples).
      const bounds = m.array('edgeBounds');
      let n = 0;
      for (let i = 0; i < ne; i++) if (ed[4 * i]) n++;
      const reportedEdges = { entityId: new Uint32Array(n), bound: new Float64Array(n) };
      for (let i = 0, k = 0; i < ne; i++) {
        if (!ed[4 * i]) continue;
        reportedEdges.entityId[k] = ed[4 * i]!, reportedEdges.bound[k++] = bounds[i]!;
      }
      Object.assign(result, { edgePositions, edges, reportedEdges });
    }
    // Faces' meshes that miss each other along an edge they share (a face's corner off the edge's end, ...): an error
    // where they do, as OCCT's adapter says it, so the scene's join is tried and the records count them.
    const open = openEdgesDiagnostic(req.data, { positions, indices, faces, edges, edgePositions });
    if (open) diagnostics.push(open);
    // The model's loose items: curve items and wire bodies' edges as polylines, point items as points.
    const cd = m.array('curves');
    if (cd.length) {
      result.curvePositions = m.array('curvePositions');
      result.curves = [];
      for (let i = 0; i < cd.length; i += 3) result.curves.push({ entityId: id(cd[i]!), start: cd[i + 1]!,
        count: cd[i + 2]! });
    }
    const pointIds = m.array('pointIds');
    if (pointIds.length) {
      result.points = m.array('points');
      result.pointIds = Array.from(pointIds, id);
    }
    m.free();
    const list = (k: string) => (Array.isArray(diag[k]) ? diag[k] as number[] : []);
    const strings = (k: string) => (Array.isArray(diag[k]) ? diag[k] as string[] : []);
    // The run as data (result.kerne), what the diagnostics say in words: each failed face's status (result.h's
    // Status), cause and its kind (edges.h's FaceCause by name).
    const failedIds = list('failed'), st = list('failedStatus'), causes = strings('failedCause');
    const kinds = strings('failedCode');
    const figures = Array.isArray(diag.failedFigures) ? diag.failedFigures as KerneCauseFigures[] : [];
    const pc = list('projections'), by = list('refusedBy'), dropped = list('splitsDropped');
    const droppedCount = list('splitsDroppedCount'), inserted = list('inserted');
    const stats: KerneStats = {
      failedFaces: failedIds.map((entityId, i) => ({ entityId, status: STATUS[st[i] ?? -1] ?? 'unknown',
        kind: kinds[i] ?? 'none', cause: causes[i] ?? 'cause not given', ...figures[i] })),
      unsplit: list('unsplit'), capped: list('capped'), unsettled: list('unsettled'), sampled: list('sampled'),
      splitsDropped: dropped.map((entityId, i) => ({ entityId, count: droppedCount[i] ?? 0 })),
      refused: { faces: list('refused'), triangles: Number(diag.refusedTriangles ?? 0),
        poleSlivers: Number(diag.poleSlivers ?? 0),
        by: Object.fromEntries(REFUSALS.map((k, i) => [k, by[i + 1] ?? 0] as const).filter(([, n]) => n)) },
      projections: { within: pc[0] ?? 0, past: pc[1] ?? 0, byInversion: pc[2] ?? 0 },
      loosened: list('loosened'), fanned: list('fanned'),
      stripped: list('stripped').map((entityId, k) => ({ entityId, width: list('strippedWidth')[k] ?? 0 })),
    };
    if (this.countInsertions && inserted.length === INSERTED_KINDS.length)
      stats.inserted = Object.fromEntries(INSERTED_KINDS.map((k, i) => [k, inserted[i]!]));
    if (this.countRounds && typeof diag.rounds === 'number') stats.rounds = diag.rounds;
    if (this.listPoles && Array.isArray(diag.poles)) stats.poles = diag.poles as number[];
    if (this.reportExpected && Array.isArray(diag.expected)) stats.expected = diag.expected as number[];
    const stages = this.countStages && Array.isArray(diag.stages) ? diag.stages as number[] : [];
    if (stages.length === 3 * STAGES.length) {
      stats.stages = STAGES.map((stage, k) => ({ stage, calls: stages[3 * k]!, ms: stages[3 * k + 1]!,
        triangles: stages[3 * k + 2]! }));
    }
    result.kerne = stats;
    if (failedIds.length) {
      // (Faces without an id, 0, counted but not named.)
      diagnostics.push(coded('error', 'mesh.facesFailed', { count: failedIds.length,
        faces: failedIds.filter((i) => i !== 0) }));
      diagnostics.push(coded('info', 'mesh.causes', { causes: stats.failedFaces.map((x, i) => ({ face: x.entityId,
        status: x.status, ...(causes[i] != null ? { cause: causes[i] } : {}), kind: x.kind })) }));
    }
    const note = (k: 'unsplit' | 'unsettled' | 'capped') => {
      const faces = list(k);
      if (faces.length) diagnostics.push(coded('warning', `kerne.${k}`, { faces }));
    };
    if (stats.refused.faces.length) {
      diagnostics.push(coded('warning', 'kerne.refused', { ...stats.refused, by: { ...stats.refused.by } }));
    }
    // (Per face, 13 numbers: id, count, 6 bins by angle, boundary, frozen, floor, beside, exempt.)
    const thin = list('thin'), thinArea = list('thinArea');
    if (this.countAngles) {
      stats.angles = Array.from({ length: thin.length / 13 }, (_, i) => {
        const row = thin.slice(13 * i, 13 * i + 13);
        return { entityId: row[0]!, triangles: row[1]!, byDegrees: row.slice(2, 8), boundary: row[8]!, frozen: row[9]!,
          floor: row[10]!, beside: row[11]!, exempt: row[12]!, area: thinArea[i] ?? 0 };
      });
    }
    if (this.countAngles && thin.length) {
      const sum = (k: number) => thin.filter((_, i) => i % 13 === k).reduce((a, x) => a + x, 0);
      diagnostics.push(coded('info', 'kerne.thinTriangles', { faces: thin.filter((_, i) => i % 13 === 0),
        triangles: sum(1), byDegrees: [2, 3, 4, 5, 6, 7].map(sum), area: thinArea.reduce((a, x) => a + x, 0),
        boundary: sum(8), frozen: sum(9), floor: sum(10), beside: sum(11), exempt: sum(12) }));
    }
    const leftOut = list('curvesLeftOut'), unconverged = list('curvesUnconverged');
    stats.curvesLeftOut = leftOut, stats.curvesUnconverged = unconverged;
    if (leftOut.length) diagnostics.push(coded('warning', 'kerne.curvesLeftOut', { curves: leftOut }));
    if (unconverged.length) diagnostics.push(coded('warning', 'kerne.curvesUnconverged', { curves: unconverged }));
    note('unsplit');
    // (Faces whose refinement asked for a pole ring's segment to be split, which a ring's never is: their triangles
    // there refused for good. With the rounds it asked in.)
    const blocked = list('ringBlocked'), blockedRounds = list('ringBlockedRounds');
    stats.ringBlocked = blocked.map((entityId, i) => ({ entityId, rounds: blockedRounds[i] ?? 0 }));
    if (blocked.length) {
      diagnostics.push(coded('warning', 'kerne.ringBlocked', { faces: blocked.map((face, i) => ({ face,
        rounds: blockedRounds[i] ?? 0 })) }));
    }
    // (Faces whose refinement asked for a split no edge, crease or ring segment takes: a bug, said.)
    // (PartOptions::freeFormStretchBudget: each face its own warning, for the user, who must choose.)
    const overBudget = list('overBudget'), overBudgetExpected = list('overBudgetExpected');
    stats.overBudget = overBudget.map((entityId, i) => ({ entityId, expected: overBudgetExpected[i]!,
      budget: this.lastFreeFormBudget }));
    overBudget.forEach((face, i) => diagnostics.push(coded('warning', 'kerne.overBudget', { face,
      expected: overBudgetExpected[i]!, budget: this.lastFreeFormBudget })));
    // (PartOptions::memoryBudget: one warning naming every face it held back.)
    const memoryCapped = list('memoryCapped');
    const cappedFrom = list('memoryCappedFrom'), cappedTo = list('memoryCappedTo');
    stats.memoryCapped = memoryCapped.map((entityId, i) => ({ entityId, from: cappedFrom[i]!, to: cappedTo[i]! }));
    if (memoryCapped.length) stats.memoryBudget = Number(diag['memoryBudget']);
    if (memoryCapped.length) {
      diagnostics.push(coded('warning', 'kerne.memoryCapped', { faces: memoryCapped.map((face, i) => ({ face,
        from: cappedFrom[i]!, to: cappedTo[i]! })), budget: Number(diag['memoryBudget']) }));
    }
    const over = list('overPatch');
    if (over.length) {
      stats.overPatch = [];
      for (let i = 0; i + 2 < over.length; i += 3) stats.overPatch.push({ entityId: over[i]!, ratio: over[i + 1]!,
        triangles: over[i + 2]! });
    }
    const thinDropped = list('thinTiltDropped'), thinCounts = list('thinTiltDroppedCounts');
    if (thinDropped.length) {
      // (Three numbers a face: its count under the bound, without it, and 1 where the bound was given back.)
      const faces = thinDropped.map((face, i) => ({ face, bounded: thinCounts[3 * i]!,
        unbounded: thinCounts[3 * i + 1]!, restored: thinCounts[3 * i + 2] === 1 }));
      stats.thinTiltDropped = faces.map((f) => ({ entityId: f.face, bounded: f.bounded, unbounded: f.unbounded,
        restored: f.restored }));
      diagnostics.push(coded('info', 'kerne.thinTiltDropped', { faces }));
    }
    const graded = list('graded'), gradedStretch = list('gradedStretch');
    stats.graded = graded.map((entityId, i) => ({ entityId, stretch: gradedStretch[i]! }));
    if (graded.length) {
      diagnostics.push(coded('info', 'kerne.graded', { faces: graded.map((face, i) => ({ face,
        stretch: gradedStretch[i]! })) }));
    }
    if (dropped.length) {
      diagnostics.push(coded('warning', 'kerne.splitsDropped', { faces: dropped.map((face, i) => ({ face,
        count: droppedCount[i] ?? 0 })) }));
    }
    // (Faces kept with a defect rather than failed: [id, turned, deviation over max(d, tol), capped, past the
    // limits, its edges off its surface (1 an edge, 2 a vertex, 0 none), that one's id, its distance in mm] each; in
    // the result's `defects` too.)
    type Kept = [number, number, number, number, number, number, number, number];
    const kept = Array.isArray(diag['kept']) ? diag['kept'] as Kept[] : [];
    if (kept.length) {
      const what = ([, turned, dev, capped, past, offKind, offId, off]: Kept) => [
        turned ? `${turned} triangles turned` : '', dev ? `${past && !offKind ? 'at least ' : ''}${dev} x the larger `
          + 'of d and tol' : '', offKind ? `${offKind === 1 ? 'edge' : 'vertex'} #${offId} ${off} mm off its surface`
          : '', capped ? 'at its point cap' : '', past ? 'past the limits' : '',
      ].filter(Boolean).join(', ');
      result.defects = kept.map((k) => ({ entityId: k[0], pastLimits: k[4] === 1, what: what(k), turned: k[1],
        deviation: k[2], capped: k[3] === 1,
        ...(k[5] ? { offSurface: { kind: k[5] === 1 ? 'edge' as const : 'vertex' as const, id: k[6], distance: k[7] } }
          : {}) }));
      diagnostics.push(coded('warning', 'mesh.keptDefects', { defects: result.defects }));
    }
    const sampled = list('sampled');
    if (sampled.length) diagnostics.push(coded('info', 'kerne.sampled', { faces: sampled }));
    // (Faces with triangles accepted only by inversion, Deflections::byInversion, with how many; the runs split as
    // chains, PartOptions::chainSplits, a count only.)
    const inverted = list('byInversion'), invertedCount = list('byInversionCount');
    stats.byInversion = inverted.map((entityId, i) => ({ entityId, triangles: invertedCount[i] ?? 0 }));
    stats.chainsSplit = Number(diag.chainsSplit ?? 0);
    if (inverted.length) {
      diagnostics.push(coded('info', 'kerne.byInversion', { faces: inverted.map((face, i) => ({ face,
        triangles: invertedCount[i] ?? 0 })) }));
    }
    note('unsettled');
    const fanned = list('fanned');
    if (fanned.length) diagnostics.push(coded('warning', 'kerne.fanned', { faces: fanned }));
    const stripped = list('stripped'), strippedWidth = list('strippedWidth');
    if (stripped.length) {
      diagnostics.push(coded('warning', 'kerne.stripped', { faces: stripped.map((face, k) => ({ face,
        width: Number(strippedWidth[k]) })) }));
    }
    const curled = list('curled');
    stats.curled = curled;
    if (curled.length) diagnostics.push(coded('warning', 'kerne.curled', { faces: curled }));
    note('capped');
    // The uses without p-curves, by how they were sampled: [within 0.05 x the deflection, within more than that,
    // by inversion]; said where any isn't the first.
    if (pc.length === 3 && pc[1]! + pc[2]! > 0) {
      diagnostics.push(coded('info', 'kerne.projections', { within: pc[0]!, past: pc[1]!, byInversion: pc[2]! }));
    }
    const loosened = list('loosened');
    if (loosened.length) diagnostics.push(coded('info', 'kerne.loosened', { faces: loosened }));
    // The local steps of uses traced sample by sample that fell back on the global search (edges.h's TraceFallback):
    // said with the first few, [edge id, t, distance, why].
    const fallbacks = Array.isArray(diag['traceFallbacks']) ? diag['traceFallbacks'] as [number, number, number,
      string, string][] : [];
    stats.traceFallbacks = fallbacks.map(([edge, t, distance, why, kind]) => ({ edge, t, distance, kind, why }));
    stats.traced = { local: list('traces')[0] ?? 0, global: list('traces')[1] ?? 0 };
    if (fallbacks.length) {
      diagnostics.push(coded('info', 'kerne.traceFallbacks', { samples: stats.traceFallbacks.map((x) => ({ ...x })),
        local: stats.traced.local }));
    }
    // The tangles stepped over (edges.h's Tangle): [edge id, lo, hi, reach, face ids...], each said.
    const tangles = Array.isArray(diag['tangles']) ? diag['tangles'] as number[][] : [];
    stats.tangles = tangles.map(([edge, lo, hi, reach, ...faces]) => ({ edge: edge!, lo: lo!, hi: hi!, reach: reach!,
      faces }));
    if (tangles.length) {
      diagnostics.push(coded('warning', 'kerne.tangles', { tangles: stats.tangles.map((x) => ({ ...x,
        faces: [...x.faces] })) }));
    }
    const folded = list('folded');
    stats.folded = folded, stats.folds = typeof diag['folds'] === 'number' ? diag['folds'] : 0;
    if (folded.length) diagnostics.push(coded('info', 'kerne.folded', { folds: stats.folds, faces: folded }));
    const holes = list('holesOnly');
    stats.holesOnly = holes;
    if (holes.length) diagnostics.push(coded('info', 'kerne.holesOnly', { faces: holes }));
    const segment = list('segmentCut'), disagreements = list('cutDisagreements');
    stats.segmentCut = segment, stats.cutDisagreements = disagreements;
    if (segment.length) diagnostics.push(coded('info', 'kerne.segmentCut', { faces: segment, disagreements }));
    const against = list('againstSense');
    stats.againstSense = against;
    if (against.length) diagnostics.push(coded('warning', 'kerne.againstSense', { faces: against }));
    return result;
  }

  /**
   * The module set to mesh as `req` asks (this tessellator's options, the request's minAngle, maxEdge,
   * elementaryStretchCap, elementaryWidthSize, freeFormStretchCap, the budgets, flipShape, thinTilt and analysis), for
   * tc_tessellate and tc_expected_counts alike (the analysis is set by the call that takes it).
   */
  private configure(req: Pick<TessellationRequest, 'angularDeflection' | 'edgeAngularDeflection' | 'minAngle'
    | 'maxEdge' | 'elementaryStretchCap' | 'elementaryWidthSize' | 'freeFormStretchCap' | 'elementaryStretchBudget'
    | 'freeFormStretchBudget' | 'flipShape' | 'thinTilt' | 'memoryBudget' | 'measures'>): void {
    const m = this.m!;
    m._tc_set_project(this.project ? 1 : 0);
    m._tc_set_check_deviation(this.checkDeviation ? 1 : 0);
    m._tc_set_count_insertions(this.countInsertions ? 1 : 0);
    m._tc_set_count_angles(this.countAngles ? 1 : 0);
    m._tc_set_list_poles(this.listPoles ? 1 : 0);
    m._tc_set_give_projections(req.measures ? 1 : 0);
    m._tc_set_count_expected(this.reportExpected ? 1 : 0);
    m._tc_set_count_stages(this.countStages ? 1 : 0);
    m._tc_set_fail_capped(this.failCapped ? 1 : 0);
    m._tc_set_by_inversion(this.byInversion ? 1 : 0);
    m._tc_set_develop(this.develop ? 1 : 0);
    m._tc_set_area_balance(this.areaBalance);
    m._tc_set_thin_tilt(req.thinTilt ?? this.thinTilt);
    m._tc_set_thin_tilt_budget(this.thinTiltBudget);
    m._tc_set_thin_tilt_budget_floor(this.thinTiltBudgetFloor);
    m._tc_set_thin_tilt_restore(this.thinTiltRestore);
    m._tc_set_collapse_needles(this.collapseNeedles ? 1 : 0);
    m._tc_set_step_over_tangles(this.stepOverTangles ? 1 : 0);
    m._tc_set_fan_under_tolerance(this.fanUnderTolerance ? 1 : 0);
    m._tc_set_mesh_curls(this.meshCurls ? 1 : 0);
    m._tc_set_freeze_rings(this.freezeRings ? 1 : 0);
    m._tc_set_fail_turned_over(this.failTurnedOver ? 1 : 0);
    m._tc_set_keep_defects(this.keepDefects ? 1 : 0);
    m._tc_set_fail_folded_fans(this.failFoldedFans ? 1 : 0);
    m._tc_set_fan_rules(...this.fanRules);
    m._tc_set_max_points(this.maxPoints);
    m._tc_set_cap(...this.cap);
    // (A request's own minAngle first: cad-scene's TessellationRequest; else init's.)
    m._tc_set_min_angle(req.minAngle ?? this.minAngle);
    m._tc_set_max_edge(req.maxEdge ?? this.maxEdge);
    m._tc_set_elementary_stretch_cap(req.elementaryStretchCap ?? this.elementaryStretchCap);
    m._tc_set_elementary_width_size(req.elementaryWidthSize ?? this.elementaryWidthSize);
    m._tc_set_free_form_stretch_cap(req.freeFormStretchCap ?? this.freeFormStretchCap);
    this.lastFreeFormBudget = req.freeFormStretchBudget ?? this.freeFormStretchBudget;
    m._tc_set_stretch_budgets(req.elementaryStretchBudget ?? this.elementaryStretchBudget, this.lastFreeFormBudget);
    m._tc_set_flip_shape((req.flipShape ?? this.flipShape) ? 1 : 0);
    m._tc_set_memory_budget(req.memoryBudget ?? this.memoryBudget ?? this.nativeBudget ?? -1);
    m._tc_set_edge_angle(edgeAngle(req));
  }

  /**
   * Each face's expected triangles, by id, as tess-kerne would cap its first meshing of the part for `req` with this
   * tessellator's options (expected_counts.h): the count triage judges any backend's mesh of the face by (its h).
   * Faces that fail before the count (their boundary) are left out: no count, not 0.
   */
  expectedCounts(req: Pick<TessellationRequest, 'data' | 'linearDeflection' | 'angularDeflection'
    | 'edgeAngularDeflection' | 'minAngle' | 'maxEdge' | 'elementaryStretchCap' | 'elementaryWidthSize'
    | 'freeFormStretchCap' | 'elementaryStretchBudget' | 'freeFormStretchBudget' | 'analysis'>): Map<number, number> {
    const m = this.m;
    if (!m) throw new BackendError('KerneTessellator: call init() first', 'notInitialized');
    this.configure(req);
    const x = m.expectedCounts(req.data, req.analysis, req.linearDeflection, req.angularDeflection);
    if (!x) throw new BrepFormatError('refused', { reader: 'KerneTessellator.expectedCounts' });
    const out = new Map<number, number>();
    for (let i = 0; i < x.length; i += 2) if (x[i]! && x[i + 1]! > 0) out.set(x[i]!, x[i + 1]!);
    return out;
  }

  /**
   * The part's size as tess-kerne estimates it from the model (cad-geom's partSize, about its box's diagonal): the
   * length init's maxEdge is a fraction of, to judge any backend's mesh of the part by the same limit.
   */
  partSize(data: Uint8Array): number {
    const m = this.m;
    if (!m) throw new BackendError('KerneTessellator: call init() first', 'notInitialized');
    const size = m.partSize(data);
    if (size < 0) throw new BrepFormatError('refused', { reader: 'KerneTessellator.partSize' });
    return size;
  }

  memoryBytes(): number {
    return this.m?.memoryBytes() ?? 0;
  }

  /** Lets the build go: later requests need init again; results already returned stay valid (their arrays copies). */
  dispose(): void {
    this.m = undefined;
  }
}

/** What triage asks expectedCountsJob: a part's model and the meshing parameters its counts depend on. */
export type ExpectedCountsRequest = Pick<TessellationRequest, 'data' | 'linearDeflection' | 'angularDeflection'
  | 'edgeAngularDeflection' | 'minAngle' | 'maxEdge' | 'elementaryStretchCap' | 'elementaryWidthSize'
  | 'freeFormStretchCap' | 'elementaryStretchBudget' | 'freeFormStretchBudget' | 'analysis'>;

/** expectedCountsJob's answer: each counted face's id and expected triangles, in the same order. */
export interface ExpectedCounts {
  /** The counted faces' entity ids (faces that fail before the count left out). */
  entityId: Float64Array;
  /** Each face's expected triangle count, in step with `entityId`. */
  count: Float64Array;
}

/** expectedCountsJob as kerne-workers' pool runs it: `pool.run(EXPECTED_COUNTS_JOB, req)`. */
export const EXPECTED_COUNTS_JOB = { module: '@ncotb/tess-kerne', export: 'expectedCountsJob' } as const;

/** This thread's tess-kerne for expectedCountsJob, with its defaults, made on the first call. */
let counter: Promise<KerneTessellator> | undefined;
/** expectedCountsJob's last answers by its request's key (the model's and analysis's SHA-256 and the parameters). */
const countsKept = new Map<string, ExpectedCounts>();
const COUNTS_KEPT = 16;

/**
 * Each face's expected triangles for `req` (KerneTessellator.expectedCounts, with tess-kerne's defaults), for triage
 * wherever it runs: a pool's worker runs it as EXPECTED_COUNTS_JOB. Answers are kept by the request's key, the last
 * COUNTS_KEPT, so a part judged again under the same parameters isn't counted again. Faces that fail before the count
 * are left out.
 */
export async function expectedCountsJob(req: ExpectedCountsRequest): Promise<ExpectedCounts> {
  const hex = async (u: Uint8Array) => Array.from(await sha256(new Uint8Array(u) as BufferSource),
    (x) => x.toString(16).padStart(2, '0')).join('');
  const key = [req.linearDeflection, req.angularDeflection, edgeAngle(req), req.minAngle, req.maxEdge,
    req.elementaryStretchCap, req.elementaryWidthSize, req.freeFormStretchCap, req.elementaryStretchBudget,
    req.freeFormStretchBudget].map((x) => x ?? '').join(',')
    + `:${await hex(req.data)}:${req.analysis ? await hex(req.analysis) : ''}`;
  const kept = countsKept.get(key);
  if (kept) return { entityId: kept.entityId.slice(), count: kept.count.slice() };
  const t = await (counter ??= (async () => {
    const k = new KerneTessellator();
    await k.init();
    return k;
  })());
  const m = t.expectedCounts(req);
  const out: ExpectedCounts = { entityId: new Float64Array(m.size), count: new Float64Array(m.size) };
  let i = 0;
  for (const [id, n] of m) out.entityId[i] = id, out.count[i++] = n;
  countsKept.set(key, { entityId: out.entityId.slice(), count: out.count.slice() });
  if (countsKept.size > COUNTS_KEPT) countsKept.delete(countsKept.keys().next().value!);
  return out;
}
