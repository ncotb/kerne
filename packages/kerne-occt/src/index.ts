// The OCCT tessellation backend: implements cad-scene's Tessellator over the WebAssembly build of native/occt_tess.cpp
// (build with ./build.sh). License: LGPL-2.1 with the Open CASCADE exception, isolated in this package.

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
  _occt_free(): void;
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

/**
 * The OCCT backend: meshes a part's cad-brep buffer (the native route) or STEP text with OCCT built to WebAssembly
 * (this package's build unless `init` is given a host's), reporting each triangle's face, edges, curves and OCCT's
 * printed messages. Call `init` first.
 */
export class OcctTessellator implements Tessellator {
  /**
   * The backend's name, license and formats ('cad-brep' and 'step' on the native route, 'step' alone on the STEP
   * route); `init` sets `version` to name the build, the module's hash (where it had its bytes), the adapter and the
   * native route, so cache keys tell builds apart.
   */
  readonly info: TessellatorInfo = {
    name: 'occt', version: 'OCCT 8.1 (3d097a0328)', license: 'LGPL-2.1-only WITH OCCT-exception-1.0',
    formats: ['step'], supportsFaceIds: true, supportsEdges: true, supportsCurves: true,
  };
  /** How parts reach OCCT (the option, else 'native'). */
  readonly route: OcctRoute;

  constructor(opts: OcctOptions = {}) {
    this.route = opts.route ?? 'native';
    // (Models straight to this backend: StepTessellator then passes them through.)
    if (this.route === 'native') this.info.formats = ['cad-brep', 'step'];
  }
  private m?: OcctModule;
  /** A new instance of the module init loaded, for one a call left dead (an abort inside OCCT). */
  private instantiate?: () => Promise<OcctModule>;
  /** Where OCCT's messages go during a tessellate call; outside one (init) they're dropped. */
  private messages?: Messages;

  /**
   * Load and instantiate the WebAssembly module: by default dist/kerne_occt.mjs and dist/kerne_occt.wasm beside this
   * package. A host with its own OCCT build, one that links native/occt_tess.cpp as third_party/README.md describes,
   * passes it instead (`OcctInitOptions`). The module is compiled here rather than by Emscripten's loader, to hash it:
   * `info.version` then names the hash too, so caches tell builds apart.
   */
  async init(opts: OcctInitOptions = {}): Promise<void> {
    if (this.m) return;
    const { glue, wasm, version } = opts;
    if (wasm instanceof WebAssembly.Module && version === undefined) throw new BackendError(
      'kerne-occt: init({wasm}) with a compiled WebAssembly.Module needs a version, since it has no bytes to hash',
      'needsVersion');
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
    const id = bytes && await wasmId(bytes);
    // Emscripten waits on `done` without a way to fail, so a failed instantiation rejects alongside it.
    const instantiate = async () => {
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
    this.m = await instantiate();
    // Emscripten's glue names every export it expects, undefined where the module lacks it: so the value, not the
    // key (another build's minified exports can still fill the names, so this doesn't catch every wrong module).
    const missing = REQUIRED_EXPORTS.filter((k) => (this.m as unknown as Record<string, unknown>)[k] === undefined);
    if (missing.length) {
      this.m = undefined;
      throw new BackendError(`kerne-occt: the module lacks ${missing.join(', ')}: is native/occt_tess.cpp linked in, `
        + 'with the exports packages/kerne-occt/build.sh lists?', 'moduleLacks', { missing });
    }
    // Our OCCT patches the module was built with, named unless the host names its build itself.
    const patches = this.m._occt_patches ? this.m.UTF8ToString(this.m._occt_patches()) : '';
    const ours = glue === undefined && wasm === undefined ? 'OCCT 8.1 (3d097a0328)' : 'OCCT, a host build';
    const name = version ?? ours + (patches ? ` + patches ${patches}` : '');
    if (this.route === 'native' && !this.m._occt_tessellate_model) {
      this.m = undefined;
      throw new BackendError('kerne-occt: the native route needs a module with _occt_tessellate_model '
        + "(a build since phase 7); route: 'step' reads STEP with an older one", 'moduleLacks',
        { missing: ['_occt_tessellate_model'] });
    }
    this.instantiate = instantiate;
    this.info.version = `${name}${id ? `, wasm ${id}` : ''}, adapter ${ADAPTER}`
      + (this.route === 'native' ? ', native builder' : '');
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
    const ptr = m._malloc(req.data.length);
    m.HEAPU8.set(req.data, ptr);
    let rc: number;
    const messages = this.messages = new Messages();
    m._occt_set_measures?.(req.measures ? 1 : 0);
    let aborted = false;
    try {
      // (OCCT's one angle is the faces' angle, angularDeflection: it turns half of it per chord along edges, as the
      // profiles' edge angle asks: cad-scene's docs/dev-notes.md.)
      rc = native ? m._occt_tessellate_model!(ptr, req.data.length, req.linearDeflection, req.angularDeflection,
        origin[0], origin[1], origin[2])
        : m._occt_tessellate(ptr, req.data.length, req.rootId ?? 0, req.linearDeflection, req.angularDeflection, 0,
          origin[0], origin[1], origin[2]);
    } catch (e) {
      // An abort inside OCCT (a trap: nothing in our wrapper aborts) leaves the instance dead: the part fails, and
      // the next call gets a new instance. Anything else is ours to throw.
      if (!(e instanceof WebAssembly.RuntimeError)) throw e;
      aborted = true;
      this.m = undefined;
      rc = 0;
    } finally {
      if (!aborted) m._free(ptr);
      this.messages = undefined;
    }
    if (aborted) {
      const diagnostics = messages.diagnostics();
      diagnostics.push(partAborted());
      return { origin, positions: new Float32Array(), indices: new Uint32Array(), faces: [],
        splitOfBy: 'position', diagnostics };
    }
    const diagText = m.UTF8ToString(m._occt_diag());
    const diag = JSON.parse(diagText) as Record<string, unknown>;
    const diagnostics = messages.diagnostics();
    // The builder's: faces it left out.
    for (const d of builderWarnings(diag.builder)) diagnostics.push(d);
    if (rc !== 0) {
      m._occt_free();
      diagnostics.push(partFailed(rc, diag));
      return { origin, positions: new Float32Array(), indices: new Uint32Array(), faces: [],
        splitOfBy: 'position', diagnostics };
    }
    // Copy out of the heap: it can move on the next allocation.
    const f32 = (p: number, n: number) => m.HEAPF32.slice(p >> 2, (p >> 2) + n);
    const u32 = (p: number, n: number) => m.HEAPU32.slice(p >> 2, (p >> 2) + n);
    /** A source id, 0 for none. */
    const id = (x: number) => (x === 0 ? null : x);
    const nv = m._occt_num_vertices();
    const positions = f32(m._occt_positions(), nv * 3);
    const normals = f32(m._occt_normals(), nv * 3);
    const indices = u32(m._occt_indices(), m._occt_num_indices());
    const faceData = u32(m._occt_faces(), m._occt_num_faces() * 3);
    const faces: TessellationResult['faces'] = [];
    for (let i = 0; i < faceData.length; i += 3) {
      faces.push({ entityId: id(faceData[i]!), start: faceData[i + 1]!,
        count: faceData[i + 2]! });
    }
    // (Classes by topology: the wrapper's, from the model's edges, native/occt_tess.cpp; the array only where some
    // vertex is a split of another. A module built before has none: by position then, each fan of a point its own.)
    const splitOf = m._occt_split_of ? u32(m._occt_split_of(), nv) : undefined;
    const classes: Pick<TessellationResult, 'splitOf' | 'splitOfBy'> = splitOf
      ? { ...(splitOf.some((x, v) => x !== v) ? { splitOf } : {}), splitOfBy: 'topology' }
      : { ...splitByPosition(positions, indices), splitOfBy: 'position' };
    const result: TessellationResult = { origin, positions, normals, indices, faces, diagnostics, ...classes };
    const nm = req.measures ? m._occt_num_measures?.() ?? 0 : 0;
    if (nm) {
      const at = m._occt_measures!() >> 3;
      const q = m.HEAPF64.slice(at, at + 4 * nm);
      result.measures = [];
      for (let i = 0; i < q.length; i += 4) {
        result.measures.push({ entityId: q[i]!, area: q[i + 1]!, perimeter: q[i + 2]!, valid: q[i + 3] === 1 });
      }
    }
    // (The edges are read whether asked for or not: the native route judges the mesh by them.)
    const ne = m._occt_num_edges();
    const edgeData = u32(m._occt_edges(), ne * 4);
    const angles = f32(m._occt_edge_angles(), ne);
    const edgePositions = f32(m._occt_edge_positions(), m._occt_num_edge_points() * 3);
    const edges: NonNullable<TessellationResult['edges']> = [];
    for (let i = 0; i < ne; i++) {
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
    const nc = m._occt_num_curves();
    if (nc) {
      const curveData = u32(m._occt_curves(), nc * 3);
      result.curvePositions = f32(m._occt_curve_positions(), m._occt_num_curve_points() * 3);
      result.curves = [];
      for (let i = 0; i < curveData.length; i += 3) {
        result.curves.push({ entityId: id(curveData[i]!), start: curveData[i + 1]!,
          count: curveData[i + 2]! });
      }
    }
    const no = m._occt_num_outlines?.() ?? 0;
    if (no) {
      const outlineData = u32(m._occt_outlines!(), no * 3);
      result.outlinePositions = f32(m._occt_outline_positions!(), m._occt_num_outline_points!() * 3);
      result.outlines = [];
      for (let i = 0; i < outlineData.length; i += 3) {
        result.outlines.push({ entityId: id(outlineData[i]!), start: outlineData[i + 1]!,
          count: outlineData[i + 2]! });
      }
    }
    const np = m._occt_num_points();
    if (np) {
      result.points = f32(m._occt_points(), np * 3);
      result.pointIds = Array.from(u32(m._occt_point_ids(), np), id);
    }
    m._occt_free();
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
    return this.m?.HEAPU8.buffer.byteLength ?? 0;
  }

  /** Drops the module; `init` loads it again. */
  dispose(): void {
    this.m = undefined;
    this.instantiate = undefined;
  }
}
