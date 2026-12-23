// The OCCT tessellation backend: implements cad-scene's Tessellator over a build of native/occt_tess.cpp, the
// WebAssembly module (./build-occt.sh, then ./build.sh) or in Node the native binding (T=native ./build-occt.sh, then
// ./build.sh native). License: LGPL-2.1 with the Open CASCADE exception, isolated in this package.

import type { Diagnostic, EdgeKind, TessellationRequest, TessellationResult, Tessellator,
  TessellatorInfo } from '@ncotb/cad-scene';
import { BackendError, coded, openEdgesDiagnostic, oracleMeasures, sha256,
  splitByPosition } from '@ncotb/cad-scene';
import { builderWarnings, partAborted, partFailed } from './builder.ts';

export { builderWarnings, FAILURE_KINDS, partAborted, partFailed } from './builder.ts';

interface OcctModule {
  HEAPU8: Uint8Array;
  HEAPF32: Float32Array;
  HEAPU32: Uint32Array;
  HEAPF64: Float64Array;
  UTF8ToString(p: number): string;
  _malloc(n: number): number;
  _free(p: number): void;
  _occt_tessellate(data: number, len: number, rootId: number, lin: number, ang: number, productMode: number, ox: number,
    oy: number, oz: number): number;
  _occt_positions(): number;
  _occt_normals(): number;
  _occt_num_vertices(): number;
  _occt_indices(): number;
  _occt_num_indices(): number;
  _occt_faces(): number;
  _occt_num_faces(): number;
  _occt_edge_positions(): number;
  _occt_num_edge_points(): number;
  _occt_edges(): number;
  _occt_edge_angles(): number;
  _occt_num_edges(): number;
  _occt_curve_positions(): number;
  _occt_num_curve_points(): number;
  _occt_curves(): number;
  _occt_num_curves(): number;
  _occt_points(): number;
  _occt_point_ids(): number;
  _occt_num_points(): number;
  /** Present where the id arrays are uint32 with 0 for none (a module built before had int32 with -1). */
  _occt_ids_u32(): number;
  _occt_diag(): number;
  /** Failed faces' outlines (builds before 2026-10-28 lack them). */
  _occt_outline_positions?(): number;
  _occt_num_outline_points?(): number;
  _occt_outlines?(): number;
  _occt_num_outlines?(): number;
  /** Faces' measures, when switched on (builds before 2026-10-30 lack them): quads of id, area, perimeter, valid. */
  _occt_set_measures?(on: number): void;
  _occt_measures?(): number;
  _occt_num_measures?(): number;
  /** Our OCCT patches the build has, comma-separated (builds before 2026-10-25 lack it). */
  _occt_patches?(): number;
  /** The native route: a part's cad-brep buffer built by the builder (builds before phase 7 lack it). */
  _occt_tessellate_model?(data: number, len: number, lin: number, ang: number, ox: number, oy: number,
    oz: number): number;
  /** Per vertex, its class's smallest vertex, by the model's edges (builds before classes by topology lack it). */
  _occt_split_of?(): number;
  /** The build's id (build.sh's build_id), the native binding's for the same sources; absent in older modules. */
  _occt_build_id?(): number;
  _occt_free(): void;
}

/** The arrays of a result, by name, and their types. */
const ARRAY_TYPES = {
  positions: Float32Array, normals: Float32Array, splitOf: Uint32Array, indices: Uint32Array, faces: Uint32Array,
  edges: Uint32Array, edgeAngles: Float32Array, edgePositions: Float32Array, measures: Float64Array,
  curves: Uint32Array, curvePositions: Float32Array, points: Float32Array, pointIds: Uint32Array,
  outlines: Uint32Array, outlinePositions: Float32Array,
} as const;
/** A result's array's name. */
export type ArrayName = keyof typeof ARRAY_TYPES;
/** The typed array a name gives. */
export type ArrayOf<N extends ArrayName> = InstanceType<(typeof ARRAY_TYPES)[N]>;

/**
 * What this layer calls of a build of the wrapper, the WebAssembly module (wasmCore) or the native binding
 * (native/node/kerne_occt_node.cpp): the setter, the calls that mesh a part, the last result's arrays (copies),
 * diagnostics and printed messages.
 */
export interface OcctCore {
  /** Whether each later part gets its faces' measures (1) or not (0). */
  setMeasures(on: number): void;
  /**
   * Meshes the part's model in `data` (the native route, occt_tessellate_model), positions minus (ox, oy, oz): 0, the
   * result in `array` and `diag`; else the part failed, `diag` saying why.
   */
  tessellateModel(data: Uint8Array, linear: number, angular: number, ox: number, oy: number, oz: number): number;
  /** Meshes the STEP text in `data` (the STEP route, occt_tessellate), as tessellateModel. */
  tessellateStep(data: Uint8Array, rootId: number, linear: number, angular: number, productMode: number, ox: number,
    oy: number, oz: number): number;
  /** A copy of one of the last result's arrays, by name; undefined where the build lacks it (an older module). */
  array<N extends ArrayName>(name: N): ArrayOf<N> | undefined;
  /** The last result's diagnostics, as JSON (occt_diag). */
  diag(): string;
  /** Frees the last result. */
  free(): void;
  /** The memory the build holds, in bytes: the module's linear memory; 0 for the native binding, which holds none. */
  memoryBytes(): number;
}

/** Each array's pointer and its length in elements, from the module; undefined where it lacks the array. */
function wasmArray(m: OcctModule, name: ArrayName): [number, number] | undefined {
  const nv = m._occt_num_vertices();
  switch (name) {
    case 'positions': return [m._occt_positions(), nv * 3];
    case 'normals': return [m._occt_normals(), nv * 3];
    case 'splitOf': return m._occt_split_of ? [m._occt_split_of(), nv] : undefined;
    case 'indices': return [m._occt_indices(), m._occt_num_indices()];
    case 'faces': return [m._occt_faces(), m._occt_num_faces() * 3];
    case 'edges': return [m._occt_edges(), m._occt_num_edges() * 4];
    case 'edgeAngles': return [m._occt_edge_angles(), m._occt_num_edges()];
    case 'edgePositions': return [m._occt_edge_positions(), m._occt_num_edge_points() * 3];
    case 'measures': return m._occt_measures ? [m._occt_measures(), m._occt_num_measures!() * 4] : undefined;
    case 'curves': return [m._occt_curves(), m._occt_num_curves() * 3];
    case 'curvePositions': return [m._occt_curve_positions(), m._occt_num_curve_points() * 3];
    case 'points': return [m._occt_points(), m._occt_num_points() * 3];
    case 'pointIds': return [m._occt_point_ids(), m._occt_num_points()];
    case 'outlines': return m._occt_outlines ? [m._occt_outlines(), m._occt_num_outlines!() * 3] : undefined;
    case 'outlinePositions': return m._occt_outline_positions
      ? [m._occt_outline_positions(), m._occt_num_outline_points!() * 3] : undefined;
  }
}

/**
 * The core over the WebAssembly module: the part copied into its heap for the call, arrays copied out. A call that
 * traps (an abort inside OCCT) throws the RuntimeError, the part's copy left in the dead instance.
 */
function wasmCore(m: OcctModule): OcctCore {
  const call = (data: Uint8Array, f: (ptr: number) => number) => {
    const ptr = m._malloc(data.length);
    m.HEAPU8.set(data, ptr);
    const rc = f(ptr);
    m._free(ptr);
    return rc;
  };
  return {
    setMeasures: (on) => m._occt_set_measures?.(on),
    tessellateModel: (data, linear, angular, ox, oy, oz) => call(data,
      (ptr) => m._occt_tessellate_model!(ptr, data.length, linear, angular, ox, oy, oz)),
    tessellateStep: (data, rootId, linear, angular, productMode, ox, oy, oz) => call(data,
      (ptr) => m._occt_tessellate(ptr, data.length, rootId, linear, angular, productMode, ox, oy, oz)),
    array<N extends ArrayName>(name: N): ArrayOf<N> | undefined {
      const at = wasmArray(m, name);
      if (!at) return undefined;
      const [p, n] = at;
      const T = ARRAY_TYPES[name];
      const heap = T === Float64Array ? m.HEAPF64 : T === Float32Array ? m.HEAPF32 : m.HEAPU32;
      const i = (p >>> 0) / T.BYTES_PER_ELEMENT;
      return heap.slice(i, i + n) as ArrayOf<N>;
    },
    diag: () => m.UTF8ToString(m._occt_diag()),
    free: () => m._occt_free(),
    memoryBytes: () => m.HEAPU8.buffer.byteLength,
  };
}

/** The native binding's API version (native/node/kerne_occt_node.cpp's API_VERSION), which init checks. */
const API_VERSION = 1;

/**
 * The native binding's exports: OcctCore's calls (its arrays all there), what the last call printed (`messages`: the
 * module's print instead), its API version, build id and patches, and the tests' failure diag.
 */
type NativeExports = Omit<OcctCore, 'memoryBytes'> & { messages(): string; setCapture(on: number): void;
  apiVersion(): number; buildId: string; patches: string; testFailureDiag(what: string): void };

/**
 * Whether one call at a time owns this process's standard output and error, so the native binding may capture what
 * OCCT prints there (a process-wide redirect): the main thread of a kerne-workers child process, which marks itself
 * (worker.process.ts; its only other thread writes to its own descriptor). Elsewhere (the caller's process, a worker
 * thread) another thread could print during the call, so nothing is captured and OCCT prints as it would.
 */
function ownsOutput(): boolean {
  const node = (globalThis as { process?: { getBuiltinModule?: (id: string) => unknown } }).process;
  const threads = node?.getBuiltinModule?.('node:worker_threads') as { isMainThread: boolean } | undefined;
  return threads?.isMainThread === true
    && (globalThis as Record<symbol, unknown>)[Symbol.for('@ncotb/kerne-workers process')] === true;
}

/** The native binding's file for this platform and architecture, in dist (build.sh native). */
function nativeFile(): string {
  const p = (globalThis as { process?: { platform: string; arch: string } }).process;
  return decodeURIComponent(new URL(`../dist/kerne_occt-${p?.platform}-${p?.arch}.node`, import.meta.url).pathname);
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
 * For kerne-workers' Node pool (its `isolation` 'auto'): 'process' where OcctTessellator's `init(options)` will mesh
 * natively (by default, or with runAs 'native', and the binding's file there; a crash then ends the whole process,
 * so the pool runs its workers as child processes), else 'thread'. Only the file's presence is checked, so as not to
 * load native code into the caller: a binding there that fails to load falls back to WebAssembly in the child.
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

/** A loaded addon's exports as kerne-occt's binding, or loadFailed where they aren't (another addon). */
export function bindingOf(exports: unknown): NativeExports | { kind: 'loadFailed'; reason: string } {
  const b = exports as Partial<Record<keyof NativeExports, unknown>>;
  return typeof b.apiVersion === 'function' && typeof b.tessellateModel === 'function'
    && typeof b.tessellateStep === 'function' && typeof b.array === 'function' && typeof b.messages === 'function'
    && typeof b.setCapture === 'function'
    ? b as NativeExports : { kind: 'loadFailed', reason: 'not kerne-occt\'s binding' };
}

const KINDS: EdgeKind[] = ['shared', 'seam', 'free', 'degenerate'];

/**
 * OCCT's printed messages are kept per part as warnings, at most this many and this many characters in all; the rest
 * are counted. In the corpus a part prints at most 2 (`*** ERR StepReaderData : Unresolved Reference : Fails Count :
 * 13 ***`, `**** ERR StepFile : Incorrect Syntax : ...`); see the package's docs/dev-notes.md.
 */
export const MAX_MESSAGES = 10;
/** The most characters of OCCT's messages kept per part, all messages together (MAX_MESSAGES). */
export const MAX_MESSAGE_CHARS = 1000;

/** Changes when this adapter's results change for the same module, so that cached results from before aren't read. */
const ADAPTER = 9;

/** Collects one tessellate call's messages, within the limits. Exported for the tests. */
export class Messages {
  /** The messages kept, each with the characters cut from its end to stay within MAX_MESSAGE_CHARS. */
  readonly kept: { text: string; charsLeftOut: number }[] = [];
  /** The characters kept so far, over all of `kept`. */
  chars = 0;
  /** The messages left out whole, past MAX_MESSAGES or once MAX_MESSAGE_CHARS is reached. */
  dropped = 0;
  /** Takes one printed message, less the asterisks around it; one empty without them is ignored. */
  add(text: string): void {
    const t = text.replace(/^\*+\s*|\s*\*+$/g, '');
    if (!t) return;
    if (this.kept.length === MAX_MESSAGES || this.chars === MAX_MESSAGE_CHARS) { this.dropped++; return; }
    const kept = t.slice(0, MAX_MESSAGE_CHARS - this.chars);
    this.kept.push({ text: kept, charsLeftOut: t.length - kept.length });
    this.chars += kept.length;
  }
  /** An 'occt.printed' warning per message kept, and one 'occt.printedLeftOut' counting those dropped, if any. */
  diagnostics(): Diagnostic[] {
    const d: Diagnostic[] = this.kept.map((k) => coded('warning', 'occt.printed', k));
    if (this.dropped) d.push(coded('warning', 'occt.printedLeftOut', { count: this.dropped }));
    return d;
  }
}

/** What this adapter uses of the module: the wrapper's C functions, the allocator, and the runtime's heap views. */
export const REQUIRED_EXPORTS: readonly (keyof OcctModule)[] = [
  'HEAPU8', 'HEAPF32', 'HEAPU32', 'UTF8ToString', '_malloc', '_free', '_occt_tessellate', '_occt_positions',
  '_occt_normals', '_occt_num_vertices', '_occt_indices', '_occt_num_indices', '_occt_faces', '_occt_num_faces',
  '_occt_edge_positions', '_occt_num_edge_points', '_occt_edges', '_occt_edge_angles', '_occt_num_edges',
  '_occt_curve_positions', '_occt_num_curve_points', '_occt_curves', '_occt_num_curves', '_occt_points',
  '_occt_point_ids', '_occt_num_points', '_occt_ids_u32', '_occt_diag', '_occt_free',
];

/** Emscripten's module factory: the default export of the JavaScript glue built with the module. */
export type OcctFactory = (moduleArg: {
  instantiateWasm: (imports: WebAssembly.Imports, done: (i: WebAssembly.Instance) => void) => object;
  print: (text: string) => void;
  printErr: (text: string) => void;
}) => Promise<unknown>;

/**
 * Where `OcctTessellator.init` gets its module, for hosts with their own OCCT build that links native/occt_tess.cpp
 * (third_party/README.md). The glue and the module must come from the same build.
 * In a worker pool (kerne-workers), the options are posted to each worker: give URLs or a compiled module, not bytes
 * of a large module or a function, which can't be posted.
 */
export interface OcctInitOptions {
  /** The Emscripten glue: its factory (the .mjs's default export), or the .mjs's URL. Default dist/kerne_occt.mjs. */
  glue?: OcctFactory | URL | string;
  /** The module: its bytes, its URL, or compiled (then `version` is required). Default dist/kerne_occt.wasm. */
  wasm?: BufferSource | URL | string | WebAssembly.Module;
  /**
   * Names the build in `info.version`, which cache keys include, in place of "OCCT 8.1 (<commit>)"; required with a
   * compiled module, whose bytes can't be hashed, and then it must change whenever the module does.
   */
  version?: string;
  /**
   * Which build meshes: 'wasm', the WebAssembly module; 'native', the Node-API binding for this platform (build.sh
   * native: dist/kerne_occt-<platform>-<arch>.node; Node only), and where it can't be loaded the WebAssembly module,
   * each result saying so (occt.nativeUnavailable). Unset: the binding where its file exists in Node and no `wasm`
   * or `glue` is given, else the module, warned only of a binding there (or a `native` file given) that failed to
   * load or is of another API version. Each result says which ran (`ranAs`).
   */
  runAs?: 'native' | 'wasm';
  /** The native binding's file, in place of dist's for this platform (where the binding is tried). */
  native?: string | URL;
}

async function fetchBytes(url: URL): Promise<BufferSource> {
  if (url.protocol === 'file:') return (await import('node:fs/promises')).readFile(url);
  return new Uint8Array(await (await fetch(url)).arrayBuffer());
}

/** The first 12 hex digits of the module's SHA-256, so that `info.version` changes with every build. */
async function wasmId(bytes: BufferSource): Promise<string> {
  const hash = await sha256(bytes);
  return Array.from(hash.subarray(0, 6), (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * How OCCT gets a part (docs/dev-notes.md): 'native', the model's buffer built into OCCT's shapes by our
 * builder (native/occt_build.cpp), healed as the STEP reader heals; 'step', the model written as STEP (by step-export's
 * StepTessellator, before this) and read by OCCT's STEP reader, kept as the native route's oracle. A part using a kind
 * the builder doesn't build fails with an error naming it.
 */
export type OcctRoute = 'step' | 'native';

/** An OcctTessellator's options, fixed at construction. */
export interface OcctOptions {
  /** Default 'native'. */
  route?: OcctRoute;
}

/** The upstream source the builds are made from (third_party/pull.sh), naming ours in `info.version`. */
const SOURCE = 'OCCT 8.1 (3d097a0328)';

/**
 * The OCCT backend: meshes a part's cad-brep buffer (the native route) or STEP text with OCCT built to WebAssembly
 * (this package's build unless `init` is given a host's) or in Node natively (`runAs`), reporting each triangle's
 * face, edges, curves and OCCT's printed messages. Call `init` first.
 */
export class OcctTessellator implements Tessellator {
  /**
   * The backend's name, license and formats ('cad-brep' and 'step' on the native route, 'step' alone on the STEP
   * route); `init` sets `version` to name the build, the module's hash (where it had its bytes), the adapter and the
   * native route, so cache keys tell builds apart.
   */
  readonly info: TessellatorInfo = {
    name: 'occt', version: SOURCE, license: 'LGPL-2.1-only WITH OCCT-exception-1.0',
    formats: ['step'], supportsFaceIds: true, supportsEdges: true, supportsCurves: true,
  };
  /** How parts reach OCCT (the option, else 'native'). */
  readonly route: OcctRoute;

  constructor(opts: OcctOptions = {}) {
    this.route = opts.route ?? 'native';
    // (Models straight to this backend: StepTessellator then passes them through.)
    if (this.route === 'native') this.info.formats = ['cad-brep', 'step'];
  }
  private m?: OcctCore;
  /** A new instance of the module init loaded, for one a call left dead (an abort inside OCCT); none natively. */
  private instantiate?: () => Promise<OcctCore>;
  /** Natively, what the last call printed; the module's print goes to `messages` instead. */
  private printed?: () => string;
  /** Where OCCT's messages go during a tessellate call; outside one (init) they're dropped. */
  private messages?: Messages;
  private ranAs: 'native' | 'wasm' = 'wasm';
  private nativeUnavailable: Diagnostic | undefined;

  /**
   * Load the build: natively, the binding for this platform where `runAs` asks for it or by default finds it there;
   * else instantiate the WebAssembly module, by default dist/kerne_occt.mjs and dist/kerne_occt.wasm beside this
   * package. A host with its own OCCT build, one that links native/occt_tess.cpp as third_party/README.md describes,
   * passes it instead (`OcctInitOptions`). The module is compiled here rather than by Emscripten's loader, to hash it:
   * `info.version` then names the hash too (where the module has no build id), so caches tell builds apart.
   */
  async init(opts: OcctInitOptions = {}): Promise<void> {
    if (this.m) return;
    const { glue, wasm, version } = opts;
    this.nativeUnavailable = undefined;
    if (wasm instanceof WebAssembly.Module && version === undefined) throw new BackendError(
      'kerne-occt: init({wasm}) with a compiled WebAssembly.Module needs a version, since it has no bytes to hash',
      'needsVersion');
    const named = (name: string, id: string | undefined) => `${name}${id ? `, ${id}` : ''}, adapter ${ADAPTER}`
      + (this.route === 'native' ? ', native builder' : '');
    if (triesNative(opts as Record<string, unknown>)) {
      const file = opts.native === undefined ? nativeFile() : opts.native instanceof URL
        ? decodeURIComponent(opts.native.pathname) : String(opts.native);
      const b = loadNative(file);
      const name = file.slice(file.lastIndexOf('/') + 1);
      if ('kind' in b) {
        // (Unasked, no binding or not Node is the module by design; a binding there that fails is worth saying.)
        const asked = opts.runAs === 'native' || opts.native !== undefined;
        if (asked || b.kind === 'loadFailed') {
          this.nativeUnavailable = coded('warning', 'occt.nativeUnavailable', { ...b, file: name });
        }
      } else if (b.apiVersion() !== API_VERSION || typeof b.buildId !== 'string') {
        this.nativeUnavailable = coded('warning', 'occt.nativeUnavailable', { kind: 'apiVersion', file: name,
          reason: '' });
      } else {
        this.m = { ...b, memoryBytes: () => 0 };
        // (What a call printed only where captured: elsewhere natively OCCT's messages go to the process's output,
        // not on the part.)
        const capture = ownsOutput();
        b.setCapture(capture ? 1 : 0);
        this.printed = capture ? () => b.messages() : undefined;
        this.instantiate = undefined;
        this.ranAs = 'native';
        this.info.builds = { [this.info.name]: 'native' };
        this.info.version = named((version ?? SOURCE) + (b.patches ? ` + patches ${b.patches}` : ''), b.buildId);
        return;
      }
    }
    const glueUrl = glue === undefined ? new URL('../dist/kerne_occt.mjs', import.meta.url).href : String(glue);
    const factory = typeof glue === 'function' ? glue : (await import(glueUrl)).default as OcctFactory;
    let bytes: BufferSource | undefined;
    let module: WebAssembly.Module;
    if (wasm instanceof WebAssembly.Module) module = wasm;
    else {
      const b = wasm !== undefined && typeof wasm !== 'string' && !(wasm instanceof URL) ? wasm : await fetchBytes(
        wasm === undefined ? new URL('../dist/kerne_occt.wasm', import.meta.url) : new URL(wasm));
      module = await WebAssembly.compile(b);
      bytes = b;
    }
    // Emscripten waits on `done` without a way to fail, so a failed instantiation rejects alongside it.
    const load = async () => {
      let fail!: (e: unknown) => void;
      const failed = new Promise<never>((_, reject) => (fail = reject));
      return (await Promise.race([factory({
        instantiateWasm: (imports, done) => {
          WebAssembly.instantiate(module, imports).then(done, fail);
          return {};
        },
        // OCCT prints to standard output (and maybe error): kept as diagnostics instead of written anywhere.
        print: (text) => this.messages?.add(text),
        printErr: (text) => this.messages?.add(text),
      }), failed])) as OcctModule;
    };
    const m = await load();
    // Emscripten's glue names every export it expects, undefined where the module lacks it: so the value, not the
    // key (another build's minified exports can still fill the names, so this doesn't catch every wrong module).
    const missing = REQUIRED_EXPORTS.filter((k) => (m as unknown as Record<string, unknown>)[k] === undefined);
    if (missing.length) {
      throw new BackendError(`kerne-occt: the module lacks ${missing.join(', ')}: is native/occt_tess.cpp linked in, `
        + 'with the exports packages/kerne-occt/build.sh lists?', 'moduleLacks', { missing });
    }
    // Our OCCT patches the module was built with, named unless the host names its build itself.
    const patches = m._occt_patches ? m.UTF8ToString(m._occt_patches()) : '';
    const ours = glue === undefined && wasm === undefined ? SOURCE : 'OCCT, a host build';
    const name = version ?? ours + (patches ? ` + patches ${patches}` : '');
    if (this.route === 'native' && !m._occt_tessellate_model) {
      throw new BackendError('kerne-occt: the native route needs a module with _occt_tessellate_model '
        + "(a build since phase 7); route: 'step' reads STEP with an older one", 'moduleLacks',
        { missing: ['_occt_tessellate_model'] });
    }
    // (The build's id, which the native build of the same sources shares, so a cache serves either's meshes to
    // both; a module without one named by its bytes' hash.)
    const id = m._occt_build_id ? m.UTF8ToString(m._occt_build_id()) : bytes && `wasm ${await wasmId(bytes)}`;
    this.m = wasmCore(m);
    this.instantiate = async () => wasmCore(await load());
    this.printed = undefined;
    this.ranAs = 'wasm';
    this.info.builds = { [this.info.name]: 'wasm' };
    this.info.version = named(name, id);
  }

  async tessellate(req: TessellationRequest): Promise<TessellationResult> {
    if (!this.m && this.instantiate) this.m = await this.instantiate();
    const m = this.m;
    if (!m) throw new BackendError('OcctTessellator: call init() first', 'notInitialized');
    const native = req.format === 'cad-brep';
    if (native ? this.route !== 'native' : req.format !== 'step') throw new BackendError(
      `OcctTessellator: format '${req.format}' isn't taken by the ${this.route} route`, 'formatRefused',
      { format: req.format });
    const origin = req.origin ?? [0, 0, 0];
    const ranAs = this.ranAs;
    let rc: number;
    const messages = this.messages = new Messages();
    m.setMeasures(req.measures ? 1 : 0);
    let aborted = false;
    try {
      // (OCCT's one angle is the faces' angle, angularDeflection: it turns half of it per chord along edges, as the
      // profiles' edge angle asks: cad-scene's docs/dev-notes.md.)
      rc = native ? m.tessellateModel(req.data, req.linearDeflection, req.angularDeflection, origin[0], origin[1],
        origin[2])
        : m.tessellateStep(req.data, req.rootId ?? 0, req.linearDeflection, req.angularDeflection, 0, origin[0],
          origin[1], origin[2]);
    } catch (e) {
      // An abort inside OCCT in the module (a trap: nothing in our wrapper aborts) leaves the instance dead: the part
      // fails, and the next call gets a new instance. Anything else is ours to throw. (Natively an abort ends the
      // process.)
      if (!(e instanceof WebAssembly.RuntimeError)) throw e;
      aborted = true;
      this.m = undefined;
      rc = 0;
    } finally {
      this.messages = undefined;
    }
    // (Natively, what the call printed, line by line as the module's print gives it, less the terminal colours
    // OCCT's native printer wraps its messages in, which the module's doesn't.)
    if (this.printed) {
      for (const line of this.printed().replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').split('\n')) messages.add(line);
    }
    const diagnostics = messages.diagnostics();
    if (this.nativeUnavailable) diagnostics.unshift(this.nativeUnavailable);
    if (aborted) {
      diagnostics.push(partAborted());
      return { origin, positions: new Float32Array(), indices: new Uint32Array(), faces: [],
        splitOfBy: 'position', diagnostics, ranAs };
    }
    const diag = JSON.parse(m.diag()) as Record<string, unknown>;
    // The builder's: faces it left out.
    for (const d of builderWarnings(diag.builder)) diagnostics.push(d);
    if (rc !== 0) {
      m.free();
      diagnostics.push(partFailed(rc, diag));
      return { origin, positions: new Float32Array(), indices: new Uint32Array(), faces: [],
        splitOfBy: 'position', diagnostics, ranAs };
    }
    /** A source id, 0 for none. */
    const id = (x: number) => (x === 0 ? null : x);
    const positions = m.array('positions')!;
    const normals = m.array('normals')!;
    const indices = m.array('indices')!;
    const faceData = m.array('faces')!;
    const faces: TessellationResult['faces'] = [];
    for (let i = 0; i < faceData.length; i += 3) {
      faces.push({ entityId: id(faceData[i]!), start: faceData[i + 1]!,
        count: faceData[i + 2]! });
    }
    // (Classes by topology: the wrapper's, from the model's edges, native/occt_tess.cpp; the array only where some
    // vertex is a split of another. A module built before has none: by position then, each fan of a point its own.)
    const splitOf = m.array('splitOf');
    const classes: Pick<TessellationResult, 'splitOf' | 'splitOfBy'> = splitOf
      ? { ...(splitOf.some((x, v) => x !== v) ? { splitOf } : {}), splitOfBy: 'topology' }
      : { ...splitByPosition(positions, indices), splitOfBy: 'position' };
    const result: TessellationResult = { origin, positions, normals, indices, faces, diagnostics, ...classes, ranAs };
    const q = req.measures ? m.array('measures') : undefined;
    if (q?.length) {
      result.measures = [];
      for (let i = 0; i < q.length; i += 4) {
        result.measures.push({ entityId: q[i]!, area: q[i + 1]!, perimeter: q[i + 2]!, valid: q[i + 3] === 1 });
      }
    }
    // (The edges are read whether asked for or not: the native route judges the mesh by them.)
    const edgeData = m.array('edges')!;
    const angles = m.array('edgeAngles')!;
    const edgePositions = m.array('edgePositions')!;
    const edges: NonNullable<TessellationResult['edges']> = [];
    for (let i = 0; i < angles.length; i++) {
      const e: NonNullable<TessellationResult['edges']>[number] = {
        entityId: id(edgeData[i * 4]!), start: edgeData[i * 4 + 1]!,
        count: edgeData[i * 4 + 2]!, kind: KINDS[edgeData[i * 4 + 3]!]!,
      };
      if (angles[i]! >= 0) e.dihedral = angles[i]!;
      edges.push(e);
    }
    if (req.edges) {
      result.edgePositions = edgePositions;
      result.edges = edges;
    }
    // OCCT meshes each face along its edges' shared polygons, yet its faces' meshes can miss each other (it doesn't
    // say): an error where they do. (The STEP route's ids are the file's, not the model's.)
    const open = native ? openEdgesDiagnostic(req.data, { positions, indices, faces, edges, edgePositions })
      : undefined;
    if (open) diagnostics.push(open);
    // (With the measures, the area oracle's: computed here, in parallel with other parts' meshing, and cached.)
    if (native && req.measures) result.oracle = oracleMeasures(req.data, req.analysis);
    const curveData = m.array('curves')!;
    if (curveData.length) {
      result.curvePositions = m.array('curvePositions')!;
      result.curves = [];
      for (let i = 0; i < curveData.length; i += 3) {
        result.curves.push({ entityId: id(curveData[i]!), start: curveData[i + 1]!,
          count: curveData[i + 2]! });
      }
    }
    const outlineData = m.array('outlines');
    if (outlineData?.length) {
      result.outlinePositions = m.array('outlinePositions')!;
      result.outlines = [];
      for (let i = 0; i < outlineData.length; i += 3) {
        result.outlines.push({ entityId: id(outlineData[i]!), start: outlineData[i + 1]!,
          count: outlineData[i + 2]! });
      }
    }
    const pointIds = m.array('pointIds')!;
    if (pointIds.length) {
      result.points = m.array('points')!;
      result.pointIds = Array.from(pointIds, id);
    }
    m.free();
    if (diag.unmapped) diagnostics.push(coded('info', 'occt.facesUnmapped', { count: Number(diag.unmapped) }));
    if (diag.noTriangulation) diagnostics.push(
      coded('error', 'mesh.facesFailed', { count: Number(diag.noTriangulation), faces: [] }));
    if (diag.curvesUnmapped) diagnostics.push(
      coded('info', 'occt.curvesUnmapped', { count: Number(diag.curvesUnmapped) }));
    if (diag.curvesNoPolygon) diagnostics.push(
      coded('warning', 'occt.curvesNoPolygon', { count: Number(diag.curvesNoPolygon) }));
    return result;
  }

  memoryBytes(): number {
    return this.m?.memoryBytes() ?? 0;
  }

  /** Drops the build; `init` loads it again. */
  dispose(): void {
    this.m = undefined;
    this.instantiate = undefined;
    this.printed = undefined;
    this.ranAs = 'wasm';
  }
}
