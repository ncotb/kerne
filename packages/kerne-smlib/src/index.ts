// The SMLib tessellation backend: implements cad-scene's Tessellator over a build of native/smlib_tess.cpp, the
// WebAssembly module (./build-smlib.sh, then ./build.sh) or in Node the native binding (T=native ./build-smlib.sh,
// then ./build.sh native). SMLib (NVIDIA's usd-brep, Apache-2.0) builds each part's B-rep model, heals it and meshes
// it; our wrapper is AGPL-3.0-only, as each build is as a whole.

import { openBrep } from '@ncotb/cad-brep';
import type { EdgeKind, TessellationRequest, TessellationResult, Tessellator, TessellatorInfo } from '@ncotb/cad-scene';
import { BackendError, coded, type Diagnostic, edgeAngle, oracleMeasures, sha256, workerProcessRss }
  from '@ncotb/cad-scene';
import { builderWarnings, meshDiagnostics, partFailed } from './builder.ts';
import { type BudgetPlan, DEFAULT_MEMORY_BUDGET, planBudget, surfaceKinds } from './budget.ts';

export { builderWarnings, FAILURE_KINDS, meshDiagnostics, partFailed } from './builder.ts';
export {
  type BudgetPlan, BYTES_PER_TRIANGLE, COARSEST, DEFAULT_MEMORY_BUDGET, KIND_RATIO, planBudget, surfaceKinds,
  UNMEASURED_RATIO,
} from './budget.ts';

interface SmlibModule {
  HEAPU8: Uint8Array;
  HEAPF32: Float32Array;
  HEAPU32: Uint32Array;
  HEAPF64: Float64Array;
  UTF8ToString(p: number): string;
  _malloc(n: number): number;
  _free(p: number): void;
  _smlib_tessellate_model(data: number, len: number, lin: number, ang: number, ox: number, oy: number,
    oz: number): number;
  _smlib_set_measures(on: number): void;
  _smlib_set_heal(on: number): void;
  _smlib_set_scale(scale: number): void;
  _smlib_set_edges(on: number): void;
  _smlib_positions(): number;
  _smlib_normals(): number;
  _smlib_num_vertices(): number;
  _smlib_indices(): number;
  _smlib_num_indices(): number;
  _smlib_faces(): number;
  _smlib_num_faces(): number;
  _smlib_edge_positions(): number;
  _smlib_num_edge_points(): number;
  _smlib_edges(): number;
  _smlib_edge_angles(): number;
  _smlib_num_edges(): number;
  _smlib_measures(): number;
  _smlib_num_measures(): number;
  _smlib_curve_positions(): number;
  _smlib_num_curve_points(): number;
  _smlib_curves(): number;
  _smlib_num_curves(): number;
  _smlib_points(): number;
  _smlib_point_ids(): number;
  _smlib_num_points(): number;
  _smlib_diag(): number;
  /** Per vertex, its class's smallest vertex: the vertices that are one point, by the model's edges. */
  _smlib_split_of(): number;
  _smlib_free(): void;
  /** Present where the id arrays are uint32 with 0 for none (a module built before had int32 with -1). */
  _smlib_ids_u32(): number;
  /** The build's id (build.sh's build_id), the native binding's for the same sources; absent in older modules. */
  _smlib_build_id?(): number;
}

/** The arrays of a result, by name, and their types. */
const ARRAY_TYPES = {
  positions: Float32Array, normals: Float32Array, splitOf: Uint32Array, indices: Uint32Array, faces: Uint32Array,
  edges: Uint32Array, edgeAngles: Float32Array, edgePositions: Float32Array, measures: Float64Array,
  curves: Uint32Array, curvePositions: Float32Array, points: Float32Array, pointIds: Uint32Array,
} as const;
/** A result's array's name. */
export type ArrayName = keyof typeof ARRAY_TYPES;
/** The typed array a name gives. */
export type ArrayOf<N extends ArrayName> = InstanceType<(typeof ARRAY_TYPES)[N]>;

/**
 * What this layer calls of a build of the wrapper, the WebAssembly module (wasmCore) or the native binding
 * (native/node/kerne_smlib_node.cpp): the setters, the call that meshes a part, the last result's arrays (copies)
 * and diagnostics.
 */
export interface SmlibCore {
  /** Whether each later part gets its faces' measures (1) or not (0). */
  setMeasures(on: number): void;
  /** Whether SMLib's healer runs on each later part (1) or not (0). */
  setHeal(on: number): void;
  /** The power of two each later part's lengths are multiplied by for SMLib. */
  setScale(scale: number): void;
  /** Whether each later part gets its edges' polylines (1) or not (0). */
  setEdges(on: number): void;
  /**
   * Meshes the part in `data` at the deflections, positions minus (ox, oy, oz) (smlib_tessellate_model): 0, the
   * result in `array` and `diag`; else the part failed, `diag` saying why.
   */
  tessellate(data: Uint8Array, linear: number, angular: number, ox: number, oy: number, oz: number): number;
  /** A copy of one of the last result's arrays, by name. */
  array<N extends ArrayName>(name: N): ArrayOf<N>;
  /** The last result's diagnostics, as JSON (smlib_diag). */
  diag(): string;
  /** Frees the last result. */
  free(): void;
  /**
   * The memory the build holds, in bytes: the module's linear memory; for the native binding the process's resident
   * memory in a kerne-workers worker process (cad-scene's workerProcessRss: its allocator keeps a large part's memory),
   * else 0.
   */
  memoryBytes(): number;
}

/** Each array's pointer and its length in elements, from the module. */
function wasmArray(m: SmlibModule, name: ArrayName): [number, number] {
  const nv = m._smlib_num_vertices();
  switch (name) {
    case 'positions': return [m._smlib_positions(), nv * 3];
    case 'normals': return [m._smlib_normals(), nv * 3];
    case 'splitOf': return [m._smlib_split_of(), nv];
    case 'indices': return [m._smlib_indices(), m._smlib_num_indices()];
    case 'faces': return [m._smlib_faces(), m._smlib_num_faces() * 3];
    case 'edges': return [m._smlib_edges(), m._smlib_num_edges() * 4];
    case 'edgeAngles': return [m._smlib_edge_angles(), m._smlib_num_edges()];
    case 'edgePositions': return [m._smlib_edge_positions(), m._smlib_num_edge_points() * 3];
    case 'measures': return [m._smlib_measures(), m._smlib_num_measures() * 4];
    case 'curves': return [m._smlib_curves(), m._smlib_num_curves() * 3];
    case 'curvePositions': return [m._smlib_curve_positions(), m._smlib_num_curve_points() * 3];
    case 'points': return [m._smlib_points(), m._smlib_num_points() * 3];
    case 'pointIds': return [m._smlib_point_ids(), m._smlib_num_points()];
  }
}

/** The core over the WebAssembly module: the part copied into its heap for the call, arrays copied out. */
function wasmCore(m: SmlibModule): SmlibCore {
  return {
    setMeasures: (on) => m._smlib_set_measures(on),
    setHeal: (on) => m._smlib_set_heal(on),
    setScale: (x) => m._smlib_set_scale(x),
    setEdges: (on) => m._smlib_set_edges(on),
    tessellate(data, linear, angular, ox, oy, oz) {
      // (Pointers come back as signed 32-bit numbers: unsigned, as the module's memory may pass 2 GB.)
      const ptr = m._malloc(data.length) >>> 0;
      m.HEAPU8.set(data, ptr);
      try {
        return m._smlib_tessellate_model(ptr, data.length, linear, angular, ox, oy, oz);
      } finally {
        m._free(ptr);
      }
    },
    array<N extends ArrayName>(name: N): ArrayOf<N> {
      const [p, n] = wasmArray(m, name);
      const T = ARRAY_TYPES[name];
      const heap = T === Float64Array ? m.HEAPF64 : T === Float32Array ? m.HEAPF32 : m.HEAPU32;
      const at = (p >>> 0) / T.BYTES_PER_ELEMENT;
      return heap.slice(at, at + n) as ArrayOf<N>;
    },
    diag: () => m.UTF8ToString(m._smlib_diag() >>> 0),
    free: () => m._smlib_free(),
    memoryBytes: () => m.HEAPU8.buffer.byteLength,
  };
}

/** The native binding's API version (native/node/kerne_smlib_node.cpp's API_VERSION), which init checks. */
const API_VERSION = 1;

/** The native binding's exports: SmlibCore's calls, its API version and build id. */
type NativeExports = Omit<SmlibCore, 'memoryBytes'> & { apiVersion(): number; buildId: string };

/** The native binding's file for this platform and architecture, in dist (build.sh native). */
function nativeFile(): string {
  const p = (globalThis as { process?: { platform: string; arch: string } }).process;
  return decodeURIComponent(new URL(`../dist/kerne_smlib-${p?.platform}-${p?.arch}.node`, import.meta.url).pathname);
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
 * For kerne-workers' Node pool (its `isolation` 'auto'): 'process' where SmlibTessellator's `init(options)` will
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

/** A loaded addon's exports as kerne-smlib's binding, or loadFailed where they aren't (another addon). */
export function bindingOf(exports: unknown): NativeExports | { kind: 'loadFailed'; reason: string } {
  const b = exports as Partial<Record<keyof NativeExports, unknown>>;
  return typeof b.apiVersion === 'function' && typeof b.tessellate === 'function' && typeof b.array === 'function'
    ? b as NativeExports : { kind: 'loadFailed', reason: 'not kerne-smlib\'s binding' };
}

const KINDS: EdgeKind[] = ['shared', 'seam', 'free', 'degenerate'];

/** Changes when this adapter's results change for the same module, so that cached results from before aren't read. */
const ADAPTER = 15;


/** The upstream source the module is built from (third_party/pull.sh). */
const SOURCE = 'SMLib (usd-brep 1.0.1, 3fd5b95)';

/** What this adapter uses of the module: the wrapper's C functions, the allocator, and the runtime's heap views. */
export const REQUIRED_EXPORTS: readonly (keyof SmlibModule)[] = [
  'HEAPU8', 'HEAPF32', 'HEAPU32', 'HEAPF64', 'UTF8ToString', '_malloc', '_free', '_smlib_tessellate_model',
  '_smlib_set_measures', '_smlib_set_heal', '_smlib_set_scale', '_smlib_set_edges', '_smlib_positions',
  '_smlib_normals', '_smlib_num_vertices',
  '_smlib_indices', '_smlib_num_indices', '_smlib_faces', '_smlib_num_faces', '_smlib_edge_positions',
  '_smlib_num_edge_points', '_smlib_edges', '_smlib_edge_angles', '_smlib_num_edges', '_smlib_measures',
  '_smlib_num_measures', '_smlib_curve_positions', '_smlib_num_curve_points', '_smlib_curves', '_smlib_num_curves',
  '_smlib_points', '_smlib_point_ids', '_smlib_num_points', '_smlib_ids_u32', '_smlib_diag', '_smlib_split_of',
  '_smlib_free',
];

/** Emscripten's module factory: the default export of the JavaScript glue built with the module. */
export type SmlibFactory = (moduleArg: {
  instantiateWasm: (imports: WebAssembly.Imports, done: (i: WebAssembly.Instance) => void) => object;
  print: (text: string) => void;
  printErr: (text: string) => void;
}) => Promise<unknown>;

/**
 * Where `SmlibTessellator.init` gets its module. The glue and the module must come from the same build. In a worker
 * pool (kerne-workers), the options are posted to each worker: give URLs or a compiled module, not a function.
 */
export interface SmlibInitOptions {
  /** The Emscripten glue: its factory (the .mjs's default export), or the .mjs's URL. Default dist/kerne_smlib.mjs. */
  glue?: SmlibFactory | URL | string;
  /** The module: its bytes, its URL, or compiled (then `version` is required). Default dist/kerne_smlib.wasm. */
  wasm?: BufferSource | URL | string | WebAssembly.Module;
  /** Names the build in `info.version` in place of SMLib's source; required with a compiled module. */
  version?: string;
  /**
   * Which build meshes: 'wasm', the WebAssembly module; 'native', the Node-API binding for this platform (build.sh
   * native: dist/kerne_smlib-<platform>-<arch>.node; Node only), and where it can't be loaded the WebAssembly module,
   * each result saying so (smlib.nativeUnavailable). Unset: the binding where its file exists in Node and no `wasm`
   * or `glue` is given, else the module, warned only of a binding there (or a `native` file given) that failed to
   * load or is of another API version. Each result says which ran (`ranAs`).
   */
  runAs?: 'native' | 'wasm';
  /** The native binding's file, in place of dist's for this platform (where the binding is tried). */
  native?: string | URL;
  /** Give each result SMLib's own times (`result.smlib.times`); off by default, so results are the same each run. */
  times?: boolean;
  /**
   * The part's memory budget in bytes (budget.ts), for a request with expected counts (its expectedTriangles): a part
   * whose estimate passes it meshed coarser, or refused where even the coarsest deflection wouldn't fit; 0: none;
   * absent: the build's default, WebAssembly's 4 GB less half a GB, natively half the machine's physical memory (so
   * the two builds can differ on large parts). A request's memoryBudget takes its place for that request.
   */
  memoryBudget?: number;
}

/** An SmlibTessellator's options, fixed at construction and named in `info.version`. */
export interface SmlibOptions {
  /** Run SMLib's healer on each B-rep built (default true). */
  heal?: boolean;
  /**
   * Build each part with its lengths times this, a power of two from 1 (the default) up; results are at the part's
   * own size all the same. SMLib has absolute constants, so which faces mesh depends on the numbers' size: small
   * parts can mesh more faces larger. (Not below 1: SMLib traps on parts made small. A power of two, so that points
   * come back as they were.)
   */
  scale?: number;
}

async function fetchBytes(url: URL): Promise<BufferSource> {
  if (url.protocol === 'file:') return (await import('node:fs/promises')).readFile(url);
  return new Uint8Array(await (await fetch(url)).arrayBuffer());
}

async function wasmId(bytes: BufferSource): Promise<string> {
  const hash = await sha256(bytes);
  return Array.from(hash.subarray(0, 6), (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * The SMLib backend: meshes a part's cad-brep buffer with SMLib built to WebAssembly, under the part's memory budget
 * (budget.ts), reporting each triangle's face, edges and curves. Call `init` first.
 */
export class SmlibTessellator implements Tessellator {
  /**
   * The backend's name, license and formats ('cad-brep' only); `init` sets `version` to name the build, the module's
   * hash (where it had its bytes), the adapter, and healing off or a scale where they differ from the defaults.
   */
  readonly info: TessellatorInfo = {
    name: 'smlib', version: SOURCE, license: 'AGPL-3.0-only', formats: ['cad-brep'], supportsFaceIds: true,
    supportsEdges: true, supportsCurves: true,
  };
  /** Whether SMLib's healer runs on each B-rep built (the option, else true). */
  readonly heal: boolean;
  /** The power of two, 1 or more, each part's lengths are multiplied by for SMLib (the option, else 1). */
  readonly scale: number;
  private m?: SmlibCore;
  private ranAs: 'native' | 'wasm' = 'wasm';
  private nativeUnavailable: Diagnostic | undefined;
  private times = false;
  private memoryBudget: number | undefined;
  /** The build's default budget: DEFAULT_MEMORY_BUDGET for the module, half the physical memory natively. */
  private defaultBudget = DEFAULT_MEMORY_BUDGET;
  /** Throws a RangeError where `opts.scale` isn't a power of two, 1 or more. */
  constructor(opts: SmlibOptions = {}) {
    this.heal = opts.heal ?? true;
    this.scale = opts.scale ?? 1;
    if (!(this.scale >= 1 && Number.isFinite(this.scale) && Number.isInteger(Math.log2(this.scale)))) {
      throw new RangeError('SmlibTessellator: scale must be a power of two, 1 or more');
    }
  }

  async init(opts: SmlibInitOptions = {}): Promise<void> {
    if (this.m) return;
    const { glue, wasm, version } = opts;
    this.nativeUnavailable = undefined;
    this.times = opts.times ?? false;
    this.memoryBudget = opts.memoryBudget;
    // (The budget planBudget meshes under where a request gives none.)
    this.defaultBudget = DEFAULT_MEMORY_BUDGET;
    this.info.limits = { memoryBudget: opts.memoryBudget ?? DEFAULT_MEMORY_BUDGET };
    if (wasm instanceof WebAssembly.Module && version === undefined) throw new BackendError(
      'kerne-smlib: init({wasm}) with a compiled WebAssembly.Module needs a version, since it has no bytes to hash',
      'needsVersion');
    const named = (id: string | undefined) => `${version ?? SOURCE}${id ? `, ${id}` : ''}, adapter ${ADAPTER}`
      + (this.heal ? '' : ', unhealed') + (this.scale === 1 ? '' : `, scale ${String(this.scale)}`);
    if (triesNative(opts as Record<string, unknown>)) {
      const file = opts.native === undefined ? nativeFile() : opts.native instanceof URL
        ? decodeURIComponent(opts.native.pathname) : String(opts.native);
      const b = loadNative(file);
      const name = file.slice(file.lastIndexOf('/') + 1);
      if ('kind' in b) {
        // (Unasked, no binding or not Node is the module by design; a binding there that fails is worth saying.)
        const asked = opts.runAs === 'native' || opts.native !== undefined;
        if (asked || b.kind === 'loadFailed') {
          this.nativeUnavailable = coded('warning', 'smlib.nativeUnavailable', { ...b, file: name });
        }
      } else if (b.apiVersion() !== API_VERSION || typeof b.buildId !== 'string') {
        this.nativeUnavailable = coded('warning', 'smlib.nativeUnavailable', { kind: 'apiVersion', file: name,
          reason: '' });
      } else {
        this.m = { ...b, memoryBytes: workerProcessRss };
        this.ranAs = 'native';
        this.info.builds = { [this.info.name]: 'native' };
        const os = (globalThis as { process?: { getBuiltinModule?: (id: string) => unknown } }).process
          ?.getBuiltinModule?.('node:os') as { totalmem(): number } | undefined;
        if (os) this.defaultBudget = os.totalmem() / 2;
        this.info.limits = { memoryBudget: opts.memoryBudget ?? this.defaultBudget };
        this.info.version = named(b.buildId);
        return;
      }
    }
    const glueUrl = glue === undefined ? new URL('../dist/kerne_smlib.mjs', import.meta.url).href : String(glue);
    const factory = typeof glue === 'function' ? glue : (await import(glueUrl)).default as SmlibFactory;
    let bytes: BufferSource | undefined;
    let module: WebAssembly.Module;
    if (wasm instanceof WebAssembly.Module) module = wasm;
    else {
      const b = wasm !== undefined && typeof wasm !== 'string' && !(wasm instanceof URL) ? wasm : await fetchBytes(
        wasm === undefined ? new URL('../dist/kerne_smlib.wasm', import.meta.url) : new URL(wasm));
      module = await WebAssembly.compile(b);
      bytes = b;
    }
    let fail!: (e: unknown) => void;
    const failed = new Promise<never>((_, reject) => (fail = reject));
    const m = (await Promise.race([factory({
      instantiateWasm: (imports, done) => {
        WebAssembly.instantiate(module, imports).then(done, fail);
        return {};
      },
      // SMLib's printed messages: dropped (it prints debugging text only).
      print: () => {},
      printErr: () => {},
    }), failed])) as SmlibModule;
    // Emscripten's glue names every export it expects, undefined where the module lacks it: so the value, not the
    // key (another build's minified exports can still fill the names, so this doesn't catch every wrong module).
    const missing = REQUIRED_EXPORTS.filter((k) => (m as unknown as Record<string, unknown>)[k] === undefined);
    if (missing.length) {
      throw new BackendError(`kerne-smlib: the module lacks ${missing.join(', ')}: is native/smlib_tess.cpp linked in, `
        + 'with the exports packages/kerne-smlib/build.sh lists?', 'moduleLacks', { missing });
    }
    // (The build's id, which the native build of the same sources shares, so a cache serves either's meshes to
    // both; a module without one named by its bytes' hash.)
    const id = m._smlib_build_id ? m.UTF8ToString(m._smlib_build_id() >>> 0) : bytes && `wasm ${await wasmId(bytes)}`;
    this.info.version = named(id);
    this.m = wasmCore(m);
    this.ranAs = 'wasm';
    this.info.builds = { [this.info.name]: 'wasm' };
  }

  async tessellate(req: TessellationRequest): Promise<TessellationResult> {
    const m = this.m;
    if (!m) throw new BackendError('SmlibTessellator: call init() first', 'notInitialized');
    if (req.format !== 'cad-brep') {
      throw new BackendError(`SmlibTessellator: format '${req.format}' isn't taken`, 'formatRefused',
        { format: req.format });
    }
    const origin = req.origin ?? [0, 0, 0];
    // (Only a request with counts has a budget: the model's kinds read only then.)
    const plan: BudgetPlan = req.expectedTriangles ? planBudget(req, req.memoryBudget ?? this.memoryBudget
      ?? this.defaultBudget, surfaceKinds(openBrep(req.data)))
      : { linearDeflection: req.linearDeflection, estimate: 0 };
    if (plan.refused) {
      return { origin, positions: new Float32Array(), indices: new Uint32Array(), faces: [], splitOfBy: 'position',
        diagnostics: this.nativeUnavailable ? [this.nativeUnavailable, plan.diagnostic!] : [plan.diagnostic!],
        ranAs: this.ranAs };
    }
    m.setMeasures(req.measures ? 1 : 0);
    m.setHeal(this.heal ? 1 : 0);
    m.setScale(this.scale);
    m.setEdges(req.edges ? 1 : 0);
    // SMLib's one angle bounds its edges' chords and its faces' normals alike: it's given the edges' angle
    // (edgeAngle, half the faces' in the profiles), the choice that matched OCCT's density along edges at about
    // OCCT's triangle count over the corpus (cad-scene's docs/dev-notes.md).
    const rc = m.tessellate(req.data, plan.linearDeflection, edgeAngle(req), origin[0], origin[1], origin[2]);
    const diag = JSON.parse(m.diag()) as Record<string, unknown>;
    const diagnostics: TessellationResult['diagnostics'] = this.nativeUnavailable ? [this.nativeUnavailable] : [];
    if (plan.diagnostic) diagnostics.push(plan.diagnostic);
    for (const d of builderWarnings(diag.builder)) diagnostics.push(d);
    if (rc !== 0) {
      m.free();
      diagnostics.push(partFailed(rc, diag));
      return { origin, positions: new Float32Array(), indices: new Uint32Array(), faces: [],
        splitOfBy: 'position', diagnostics, ranAs: this.ranAs };
    }
    /** A source id, 0 for none. */
    const id = (x: number) => (x === 0 ? null : x);
    const positions = m.array('positions');
    const normals = m.array('normals');
    const indices = m.array('indices');
    const faceData = m.array('faces');
    const faces: TessellationResult['faces'] = [];
    for (let i = 0; i < faceData.length; i += 3) {
      faces.push({ entityId: id(faceData[i]!), start: faceData[i + 1]!,
        count: faceData[i + 2]! });
    }
    // (Classes by topology: the wrapper's, from the model's edges, native/smlib_tess.cpp. The array only where some
    // vertex is a split of another.)
    const splitOf = m.array('splitOf');
    const result: TessellationResult = { origin, positions, normals, indices, faces, diagnostics,
      ...(splitOf.some((x, v) => x !== v) ? { splitOf } : {}), splitOfBy: 'topology', ranAs: this.ranAs };
    const q = req.measures ? m.array('measures') : undefined;
    if (q?.length) {
      result.measures = [];
      for (let i = 0; i < q.length; i += 4) {
        result.measures.push({ entityId: q[i]!, area: q[i + 1]!, perimeter: q[i + 2]!, valid: q[i + 3] === 1 });
      }
    }
    // (With the measures, the area oracle's, on the model as given, whatever `scale` builds it at.)
    if (req.measures) result.oracle = oracleMeasures(req.data, req.analysis);
    if (req.edges) {
      const edgeData = m.array('edges');
      const angles = m.array('edgeAngles');
      const ne = angles.length;
      result.edgePositions = m.array('edgePositions');
      result.edges = [];
      for (let i = 0; i < ne; i++) {
        const e: NonNullable<TessellationResult['edges']>[number] = {
          entityId: id(edgeData[i * 4]!), start: edgeData[i * 4 + 1]!,
          count: edgeData[i * 4 + 2]!, kind: KINDS[edgeData[i * 4 + 3]!]!,
        };
        if (angles[i]! >= 0) e.dihedral = angles[i]!;
        result.edges.push(e);
      }
    }
    const curveData = m.array('curves');
    if (curveData.length) {
      result.curvePositions = m.array('curvePositions');
      result.curves = [];
      for (let i = 0; i < curveData.length; i += 3) {
        result.curves.push({ entityId: id(curveData[i]!), start: curveData[i + 1]!,
          count: curveData[i + 2]! });
      }
    }
    const pointIds = m.array('pointIds');
    if (pointIds.length) {
      result.points = m.array('points');
      result.pointIds = Array.from(pointIds, id);
    }
    m.free();
    // (The faces the builder left out among the failed: a face without triangles is a failure, whatever the cause,
    // which the builder's warnings say.)
    const { stats, diagnostics: meshed } = meshDiagnostics(diag);
    for (const d of meshed) diagnostics.push(d);
    if (this.times) {
      stats.times = { buildMs: Number(diag.msBuild ?? 0), tessellateMs: Number(diag.msTessellate ?? 0),
        measuresMs: Number(diag.msMeasures ?? 0) };
    }
    result.smlib = stats;
    return result;
  }

  memoryBytes(): number {
    return this.m?.memoryBytes() ?? 0;
  }

  /** Drops the build; `init` loads it again. */
  dispose(): void {
    this.m = undefined;
    this.ranAs = 'wasm';
  }
}
