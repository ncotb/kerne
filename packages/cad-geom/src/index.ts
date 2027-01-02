// cad-geom's TypeScript layer: the module loaded by `init` (in Node its native binding where it's built,
// dist/cad_geom-<platform>-<arch>.node, build.sh's `native`; else the WebAssembly module, dist/cad_geom.wasm,
// build.sh's `module`: core.ts), and a Geometry per B-rep model buffer (cad-brep's format) answering curve and
// surface queries in batches, results in typed arrays. The module's C API is native/src/cad_geom_api.cpp; the
// queries' meanings are the contracts' (native/include/cad_geom/curve.h, surface.h). A row whose curve or surface
// can't be made isn't an error: every result says so in `status` (makeCurve's), with nothing else in it. Per-item
// statuses and certainties are codes, the indices of STATUS and CERTAINTY.

import { BrepFormatError } from '@ncotb/cad-brep';
import { type CoreArg, type GeomCore, type GeomExports, loadNative, nativeCore, nativeFile, type NativeUnavailable,
  wasmCore } from './core.ts';

export type { NativeUnavailable } from './core.ts';

/** result.h's Status, by code. */
export const STATUS = ['ok', 'unsupported', 'outOfDomain', 'singular', 'noConvergence', 'invalidModel'] as const;
/** A result's status: 'ok', or why there's no answer (result.h's Status). */
export type Status = (typeof STATUS)[number];
/** result.h's Certainty, by code. */
export const CERTAINTY = ['unique', 'ambiguous', 'none'] as const;
/** Whether an answer is the only one within tolerance ('unique'), one of several ('ambiguous'), or unknown ('none'). */
export type Certainty = (typeof CERTAINTY)[number];
/** surface.h's Singularity kinds, by code. */
export const SINGULARITY = ['pole', 'apex', 'normalVanishes'] as const;
/** project.h's PcurveMethod, by code. */
export const PCURVE_METHOD = ['none', 'planeAffine', 'isoLine', 'affineFeet', 'traced'] as const;
/** Why a trace stopped short (project.h's StopWhy). */
export const STOP_WHY = ['none', 'noConvergence', 'jump', 'poleLine', 'degenerate', 'fold'] as const;
/** Why a trace stopped short of its curve's end, by name (STOP_WHY). */
export type StopWhy = (typeof STOP_WHY)[number];
/** project.h's EndCheck: a traced result's end against the end search's feet there. */
export const END_CHECK = ['unchecked', 'same', 'periods', 'seamOther', 'different', 'vertexOff'] as const;
/** A traced projection's end against its vertex's feet, by name (END_CHECK). */
export type EndCheck = (typeof END_CHECK)[number];
/** How a p-curve was made, by name (PCURVE_METHOD): none, a plane's map, an iso-line, fitted to feet, or traced. */
export type PcurveMethod = (typeof PCURVE_METHOD)[number];

/** What a Geometry refuses, a caller's bug, by GeometryError's code: its data. */
export interface GeometryErrorData {
  /** Used after dispose(). */
  disposed: Record<string, never>;
  /** setDeflection's deflection, not a number at least 0. */
  deflection: {
    /** The value refused. */
    deflection: number;
  };
  /** paramAtLength's lengths, not one per parameter. */
  lengths: {
    /** How many parameters were given. */
    params: number;
    /** How many lengths were given. */
    lengths: number;
  };
  /**
   * The module isn't the one this layer speaks to (stale, or its glue from another build): a function it lacks
   * (cg_api_version where it has none), or its API version and this layer's.
   */
  module: {
    /** The function the module lacks. */
    missing?: string;
    /** The module's API version (`have`) and this layer's (`want`). */
    version?: {
      /** The module's. */
      have: number;
      /** This layer's. */
      want: number;
    };
  };
  /** geomModule() called before a host loaded the module (init). */
  notReady: Record<string, never>;
}
/** A GeometryError's kind: a key of GeometryErrorData. */
export type GeometryErrorCode = keyof GeometryErrorData;

const GEOMETRY_ERROR_MESSAGES: { readonly [C in GeometryErrorCode]: (d: GeometryErrorData[C]) => string } = {
  disposed: () => 'cad-geom: Geometry used after dispose()',
  deflection: (d) => `cad-geom: deflection ${d.deflection} refused`,
  lengths: (d) => `cad-geom: paramAtLength has ${d.lengths} lengths for ${d.params} parameters`,
  module: (d) => `cad-geom: the module ${d.missing !== undefined ? `lacks ${d.missing}`
    : `speaks API version ${d.version?.have}, not ${d.version?.want}`}: rebuild it (packages/cad-geom/build.sh `
    + 'module), with its glue from the same build',
  notReady: () => 'cad-geom: the module is not loaded: await init() at startup, before geomModule()',
};

/**
 * A Geometry's refusal, a caller's bug (problems in a model are statuses, never throws): `code` its kind, `data` its
 * facts (GeometryErrorData: 'disposed' a call after dispose(), 'deflection' setDeflection's below 0, 'lengths'
 * paramAtLength's lengths not one per parameter, 'module' a module this layer doesn't speak to, stale or its glue from
 * another build, 'notReady' geomModule() before init()), the message made from them.
 */
export class GeometryError<C extends GeometryErrorCode = GeometryErrorCode> extends Error {
  /** The kind of refusal. */
  readonly code: C;
  /** Its facts, by kind (GeometryErrorData). */
  readonly data: GeometryErrorData[C];

  constructor(code: C, data: GeometryErrorData[C]) {
    super((GEOMETRY_ERROR_MESSAGES[code] as (x: GeometryErrorData[C]) => string)(data));
    this.name = 'GeometryError';
    this.code = code;
    this.data = data;
  }
}

/** The module's C API version this layer speaks (cg_api_version). */
const API_VERSION = 8;


/** Emscripten's module factory: the default export of the JavaScript glue built with the module. */
export type GeomFactory = (moduleArg: {
  instantiateWasm: (imports: WebAssembly.Imports, done: (i: WebAssembly.Instance) => void) => object;
  print: (text: string) => void;
  printErr: (text: string) => void;
}) => Promise<unknown>;

/** Where `init` gets its module; the glue and the module must come from the same build. */
export interface GeomInitOptions {
  /** The Emscripten glue: its factory (the .mjs's default export), or its URL. Default dist/cad_geom.mjs. */
  glue?: GeomFactory | URL | string;
  /** The module: its bytes, its URL, or compiled. Default dist/cad_geom.wasm. */
  wasm?: BufferSource | URL | string | WebAssembly.Module;
  /**
   * Which build answers: 'wasm', the WebAssembly module; 'native', the Node-API binding for this platform (build.sh
   * native: dist/cad_geom-<platform>-<arch>.node; Node only), and where it can't be loaded the WebAssembly module,
   * the loaded module saying why (`nativeUnavailable`). Unset: the binding where its file exists in Node and no
   * `wasm` or `glue` is given, else the module, saying why only of a binding there (or a `native` file given) that
   * failed to load or is of another API version. A native crash ends the process, where the module's trap throws.
   */
  runAs?: 'native' | 'wasm';
  /** The native binding's file, in place of dist's for this platform (where the binding is tried). */
  native?: string | URL;
}

/** A loaded module: pass it to Geometry (one module serves any number of models). */
export interface GeomModule {
  /** The build's C API, for this layer's use. */
  readonly core: GeomCore;
  /** Which build it is. */
  readonly ranAs: 'native' | 'wasm';
  /** Why the native binding, tried, isn't the one loaded; absent where it is, or it wasn't worth saying. */
  readonly nativeUnavailable?: NativeUnavailable;
}

async function fetchBytes(url: URL): Promise<BufferSource> {
  if (url.protocol === 'file:') return (await import('node:fs/promises')).readFile(url);
  return new Uint8Array(await (await fetch(url)).arrayBuffer());
}

let defaultModule: Promise<GeomModule> | undefined;
/** The thread's first init's load, cleared where it fails: what a plain init() answers once there is one. */
let first: Promise<GeomModule> | undefined;
/** The module geomModule() answers: the first one init loaded. */
let loaded: GeomModule | undefined;

/**
 * Loads the module: a host's glue and wasm (a bundler's URLs, bytes, a compiled module), or the package's dist/ by
 * default, that one loaded once and shared. A plain init() (no options) answers the thread's first module, whatever
 * options loaded it, so code that loads its module plainly (cad-heal's healPart, kerne-workers' workers) follows the
 * build its host chose by loading first; only where nothing was loaded yet is it the default. A plain init() while the
 * first load is still pending waits for it, and fails where it fails. The first module loaded is also the one
 * geomModule() answers from then on: a host awaits init once at startup, and code that can't wait (synchronous
 * callers) takes it from there.
 */
export function init(opts?: GeomInitOptions): Promise<GeomModule> {
  const plain = opts === undefined || (opts.glue === undefined && opts.wasm === undefined
    && opts.runAs === undefined && opts.native === undefined);
  if (plain && first) return first;
  const p = (plain ? defaultModule ??= load({}).catch((e) => {
    defaultModule = undefined;
    throw e;
  }) : load(opts)).then((m) => (loaded ??= m, m));
  if (first) return p;
  const f: Promise<GeomModule> = p.catch((e) => {
    if (first === f) first = undefined;
    throw e;
  });
  return first = f;
}

/**
 * The module the host loaded (init's first), for synchronous callers; GeometryError 'notReady' before it's loaded:
 * a host that didn't await init at startup, a bug to fix there, never answered by sampling instead.
 */
export function geomModule(): GeomModule {
  if (loaded === undefined) throw new GeometryError('notReady', {});
  return loaded;
}

/**
 * Whether `init(options)` tries the native binding: runAs 'native', or runAs unset with no module or glue given
 * (a caller passing either means the WebAssembly module).
 */
const triesNative = (o: GeomInitOptions) => o.runAs === 'native'
  || o.runAs === undefined && o.wasm === undefined && o.glue === undefined;

async function load(opts: GeomInitOptions): Promise<GeomModule> {
  const { glue, wasm } = opts;
  let nativeUnavailable: NativeUnavailable | undefined;
  if (triesNative(opts)) {
    const file = opts.native === undefined ? nativeFile() : opts.native instanceof URL
      ? decodeURIComponent(opts.native.pathname) : String(opts.native);
    const b = loadNative(file, API_VERSION);
    if ('binding' in b) return { core: nativeCore(b.binding), ranAs: 'native' };
    // (Unasked, no binding or not Node is the module by design; a binding there that fails is worth saying.)
    const asked = opts.runAs === 'native' || opts.native !== undefined, why = b.unavailable;
    if (asked || why.kind === 'loadFailed' || why.kind === 'apiVersion') nativeUnavailable = why;
  }
  const glueUrl = glue === undefined ? new URL('../dist/cad_geom.mjs', import.meta.url).href : String(glue);
  const factory = typeof glue === 'function' ? glue : (await import(glueUrl)).default as GeomFactory;
  const module = wasm instanceof WebAssembly.Module ? wasm : await WebAssembly.compile(
    wasm !== undefined && typeof wasm !== 'string' && !(wasm instanceof URL) ? wasm
      : await fetchBytes(wasm === undefined ? new URL('../dist/cad_geom.wasm', import.meta.url) : new URL(wasm)));
  let fail!: (e: unknown) => void;
  const failed = new Promise<never>((_, reject) => (fail = reject));
  const exports = (await Promise.race([factory({
    instantiateWasm: (imports, done) => {
      WebAssembly.instantiate(module, imports).then(done, fail);
      return {};
    },
    print: () => {},
    printErr: () => {},
  }), failed])) as GeomExports;
  const version = exports._cg_api_version;
  if (typeof version !== 'function') throw new GeometryError('module', { missing: 'cg_api_version' });
  const have = version();
  if (have !== API_VERSION) throw new GeometryError('module', { version: { have, want: API_VERSION } });
  return { core: wasmCore(exports), ranAs: 'wasm', ...(nativeUnavailable ? { nativeUnavailable } : {}) };
}

/** Item counts and per-item statuses common to every batch result. */
export interface Batch {
  /** 'ok', or why the row's curve or surface couldn't be made (then the arrays are empty). */
  status: Status;
  /** Per item: a STATUS code. */
  statuses: Uint8Array;
}

/** A curve row's domain (curveInfo). */
export interface CurveInfo {
  /** 'ok', or why the row's curve couldn't be made (then the rest is meaningless). */
  status: Status;
  /** 3 for a 3D curve, 2 for a p-curve. */
  dim: number;
  /** The natural range; infinite ends as infinities. */
  lo: number;
  /** The range's end; see `lo`. */
  hi: number;
  /** 0 where not periodic. */
  period: number;
}

export interface CurveEvals extends Batch {
  /** Per parameter, (order + 1) vectors of 3: the point, then derivatives (2D curves with z = 0). */
  values: Float64Array;
}

export interface Boxes extends Batch {
  /** Per range: x lo, x hi, y lo, y hi, z lo, z hi. */
  boxes: Float64Array;
}

export interface Bounds extends Batch {
  /** Per range: the bound (curves), or order + 1 of 3 (surfaces: |S_u|, |S_v| or |S_uu|, |S_uv|, |S_vv|). */
  bounds: Float64Array;
}

export interface Inversions extends Batch {
  /** Per point: the parameter (curves: 1 each; surfaces: u, v). */
  params: Float64Array;
  /** Per point: its distance from its foot (mm). */
  distance: Float64Array;
  /** Per point, 3: the foot. */
  foot: Float64Array;
  /** Per point: a CERTAINTY code. */
  certainty: Uint8Array;
  /** Per point: how many alternatives; they are in `alternatives`, point by point (surfaces' as u, v pairs). */
  alternativeCount: Int32Array;
  /**
   * The parameters of other feet (more than tol from the best) whose distance is within tol of the best's; the same
   * foot at another parameter (a seam, a pole) is a flag, not an alternative.
   */
  alternatives: Float64Array;
  /** Curves: 1 where on the seam. Surfaces: 1 onSeamU, 2 onSeamV, 4 atSingularity. */
  flags: Uint8Array;
}

/** Results computed to a relative tolerance (arcLength, paramAtLength), with each one's error estimate. */
export interface Estimates extends Batch {
  /** Per item: the value (a length, or a parameter). */
  value: Float64Array;
  /** Per item: its error's estimate, in the value's units. */
  error: Float64Array;
}

/** A surface row's domain (surfaceInfo). */
export interface SurfaceInfo {
  /** 'ok', or why the row's surface couldn't be made (then the rest is meaningless). */
  status: Status;
  /** The u range; infinite ends as infinities. */
  u: [number, number];
  /** The v range; infinite ends as infinities. */
  v: [number, number];
  /** 0 where not periodic in u. */
  uPeriod: number;
  /** 0 where not periodic in v. */
  vPeriod: number;
}

/** The kinds a rational B-spline can be proven exactly (Geometry.elementary). */
export const ELEMENTARY_KIND = ['cylinder', 'cone', 'sphere', 'torus'] as const;

/** A rational B-spline surface proven exactly elementary (Geometry.elementary). */
export interface ElementarySurface {
  /** Which shape the surface is. */
  kind: (typeof ELEMENTARY_KIND)[number];
  /** A point on the axis: the sphere's and torus's centre, the cone's at `radius` from its axis. */
  centre: [number, number, number];
  /** The axis's unit direction (a cone's radius grows along it); for a sphere (0, 0, 1), meaning nothing. */
  axis: [number, number, number];
  /** The cylinder's or sphere's radius, the cone's at `centre`, the torus's major radius (mm). */
  radius: number;
  /** The cone's semi-angle (radians), the torus's minor radius (mm); 0 otherwise. */
  second: number;
  /** An upper bound on how far any point of the B-spline lies from the elementary surface (mm). */
  residual: number;
}

export interface SurfaceEvals extends Batch {
  /** Per (u, v): the point, then (order >= 1) S_u, S_v, then (order 2) S_uu, S_uv, S_vv, 3 each. */
  values: Float64Array;
}

/**
 * A place where a surface's parameterization degenerates (surface.h's Singularity): along an iso-line every point is
 * one 3D point (a sphere's pole, a cone's apex, collapsed rows of B-spline poles), or the normal vanishes without a
 * collapse.
 */
export interface Singularity {
  /** pole or apex: an iso-line collapsed to `point`; normalVanishes: S_u x S_v = 0 with no collapse. */
  kind: (typeof SINGULARITY)[number];
  /** The iso-line is u = at (v free); else v = at (u free). */
  isoU: boolean;
  /** The fixed parameter's value. */
  at: number;
  /** The 3D point the iso-line collapses to (unused for normalVanishes). */
  point: [number, number, number];
}

/** geom2d.h's Side, by code. */
export const SIDE = ['in', 'out', 'on'] as const;
/**
 * A face's status: a STATUS, or the face's own (cad_geom_api.cpp): a coedge without a p-curve and none projected (no
 * 3D curve, or projection off), one whose range is neither given nor derivable, one whose derived range's ends are
 * off its vertices, one whose projection's status isn't ok.
 */
export type FaceStatus = Status | 'noPcurve' | 'noPcurveRange' | 'pcurveRangeOff' | 'pcurveProjectionFailed';
const FACE_STATUS = ['noPcurve', 'noPcurveRange', 'pcurveRangeOff', 'pcurveProjectionFailed'] as const;
function faceStatus(code: number): FaceStatus {
  return code >= 100 ? FACE_STATUS[code - 100]! : STATUS[code]!;
}

/** Whether a point's x, y and (where given) z are finite. */
const finitePoint = (p: ArrayLike<number>) =>
  Number.isFinite(p[0]) && Number.isFinite(p[1]) && (p.length < 3 || Number.isFinite(p[2]));

/** A face's loops as the face API reads them (faceInfo). */
export interface FaceInfo {
  /** 'ok', or why the face can't be read (then the rest is zero or NaN). */
  status: FaceStatus;
  /** The 3D tolerance its (u, v) ones come from. */
  tolerance: number;
  /** Its surface's u period as it closes in fact (0 where it doesn't). */
  uPeriod: number;
  /** Its surface's v period as it closes in fact (0 where it doesn't). */
  vPeriod: number;
  /** Its edge loops (vertex loops aside). */
  loops: number;
  /** Its pole lines: u = at (isoU) or v = at. */
  poles: {
    /** The line is u = at; else v = at. */
    isoU: boolean;
    /** The fixed parameter's value. */
    at: number;
  }[];
  /** Its coedges whose p-curve range is the p-curve's own, its curve's parameters missing its vertices. */
  ownRanges: number;
  /** Its coedges without a p-curve, or with one wholly off the surface's domain, their edges' curves projected. */
  projected: number;
  /** Of those, the ones with a p-curve wholly off the surface's domain (by more than rounding, its unperiodic way). */
  offDomain: number;
  /**
   * Of those, the ones placed on their feet though not within the edge's tolerance (project.h's offSurfaceLimit, the
   * mesher's rule): the curve off the surface, or no fit within it; and the worst such p-curve's deviation.
   */
  placedOffSurface: number;
  /** Of those placed, the ones whose fit wasn't within the edge's tolerance. */
  placedUnfitted: number;
  /** The worst placed p-curve's deviation (mm). */
  placedError: number;
}

/** One piece of a p-curve (project.h's PcurvePiece): a 2D curve over t, or a jump along a pole line. */
export interface PcurvePiece {
  /** The 3D curve's parameters the piece covers. */
  t: [number, number];
  /**
   * The curve in the model's form (cad-brep's CURVE_LAYOUTS, dim 2): its kind, reals and ints; kind 0 where it has
   * none, the 3D curve's image by a plane's map `affine` (u = affine[0..2] . (P - o), v = affine[3..5] . (P - o),
   * o = affine[6..8]).
   */
  kind: number;
  /** The curve's reals, as a model's pool holds them. */
  reals: Float64Array;
  /** The curve's integers, as a model's pool holds them. */
  ints: Int32Array;
  /** Where kind is 0: the plane's map, 9 numbers (above). */
  affine: Float64Array;
  /** A jump along a pole line at t[0] == t[1], from `from` to `to`, with no curve. */
  poleLine: boolean;
  /** A pole line's (u, v) at its start. */
  from: [number, number];
  /** A pole line's (u, v) at its end. */
  to: [number, number];
  /** unique where the piece's feet are one branch throughout. */
  certainty: Certainty;
  /** The largest 3D distance from the surface at the piece to the curve (mm, measured between samples too). */
  error: number;
}

/** localFoot's results, per point (Geometry.localFoot). */
export interface LocalFeet {
  /** 'ok', or why the row's surface couldn't be made (then the arrays are empty). */
  status: Status;
  /** Per point, 2: the foot's (u, v), continued from its start (periodic parameters not reduced). */
  uv: Float64Array;
  /** Per point, 3: the surface's point at `uv`. */
  point: Float64Array;
  /** Per point: its distance from that point (mm). */
  distance: Float64Array;
  /** A STATUS code each. */
  statuses: Uint8Array;
  /** Per point, where ok against a side of a direction that isn't periodic: 0 u lo, 1 u hi, 2 v lo, 3 v hi; else -1. */
  side: Int32Array;
}

/** project.h's EndFoot kinds, by code. */
export const END_FOOT_KIND = ['point', 'seamPair', 'pole'] as const;

/** A foot of a vertex on a face (project.h's EndFoot). */
export interface EndFoot {
  /** point: one (u, v); seamPair: on a seam, `twin` the other side's copy; pole: its free coordinate any in `free`. */
  kind: (typeof END_FOOT_KIND)[number];
  /** The foot's (u, v). */
  uv: [number, number];
  /** A seamPair's other copy, a period over. */
  twin: [number, number];
  /** A pole's free coordinate is u (else v), over `free`. */
  poleU: boolean;
  /** A pole's free coordinate's range. */
  free: [number, number];
  /** The vertex's distance from the foot (mm). */
  distance: number;
  /** unique: the only foot within tol of the nearest. */
  certainty: Certainty;
}

/** A projection (project.h's Pcurve): its status ok promises error <= tol. */
export interface Pcurve {
  /**
   * ok: every piece made, error <= tol. invalidModel: the curve is off the surface by more than tol (`offSurface`), the
   * feet's p-curve given still. noConvergence: one was made but its error stays above tol. singular: the whole range is
   * at one singular point. unsupported: none made.
   */
  status: Status;
  /** How it was made. */
  method: PcurveMethod;
  /** unique where the feet are one branch throughout; ambiguous where another foot is within tol (`tAmbiguous`). */
  certainty: Certainty;
  /** On a seam: `seamTwin` is the other side's copy, a period up. */
  seamU: boolean;
  /** As seamU, on a v seam. */
  seamV: boolean;
  /**
   * The largest distance from the curve to the surface (mm, measured; where a span's control hull leaves the surface's
   * box, at least the farthest point's distance from that box).
   */
  offSurface: number;
  /** Where offSurface came from the hulls: the curve's span (between two breaks) holding it; else NaN, NaN. */
  offSpan: [number, number];
  /**
   * The trace stopped short: at stopAt, its last foot stopDistance from the curve, for stopWhy (project.h's StopWhy).
   * No pieces then; offSurface covers the feet it had (a lower bound).
   */
  stopped: boolean;
  /** Where the trace stopped (the curve's parameter). */
  stopAt: number;
  /** Its last foot's distance from the curve (mm). */
  stopDistance: number;
  /** Why it stopped. */
  stopWhy: StopWhy;
  /**
   * projectCoedge, traced (and affineFeet) results: the start's and end's check against their vertices' feet (the
   * end search's, endFeet): the same foot, whole periods over, a seam pair's other copy, different (a fold or another
   * sheet: then ambiguous), or vertexOff (the vertex farther than tol from the curve's end: a gap in the model, not
   * ambiguous); `endAlternatives` the feet's (u, v) for the last two, (u, v) pairs.
   */
  endCheck: [EndCheck, EndCheck];
  /** At the start and the end: the feet's (u, v) pairs where the check is different or vertexOff, else empty. */
  endAlternatives: [Float64Array, Float64Array];
  /** The largest distance in 3D between the p-curve's points on the surface and the curve, measured between samples
   * (status ok promises error <= tol). */
  error: number;
  /** The curve's parameters where another foot is within tol of the traced one (a fold, another sheet). */
  tAmbiguous: Float64Array;
  /** The p-curve: one piece, or several where it's cut at poles. */
  pieces: PcurvePiece[];
  /** Where the curve lies on a seam (seamU, seamV): the other side's copy, a period up; else none. */
  seamTwin: PcurvePiece[];
  /** projectCoedge: the coedge's use takes `seamTwin`. */
  takesTwin: boolean;
  /** The curve's parameters at the start and end (projectCoedge: its edge's start and end). */
  range: [number, number];
  /** Per sample parameter asked: (u, v) of `pieces` (NaN where none covers it), and of `seamTwin` where on a seam. */
  uv: Float64Array;
  /** As `uv`, of `seamTwin`; empty where there's no twin. */
  twinUv: Float64Array;
}

/** The scratch's projection (cad_geom_api.cpp) with n samples. */
function readPcurve(v: Float64Array, n: number): Pcurve {
  let at = 23;
  const tAmbiguous = v.slice(at, at + v[7]!);
  at += v[7]!;
  const endAlternatives: [Float64Array, Float64Array] = [v.slice(at, at + 2 * v[21]!),
    v.slice(at + 2 * v[21]!, at + 2 * (v[21]! + v[22]!))];
  at += 2 * (v[21]! + v[22]!);
  const read = (count: number) => {
    const out: PcurvePiece[] = [];
    for (let i = 0; i < count; i++) {
      const o = v.subarray(at, at + 21), nr = o[10]!, ni = o[11]!;
      at += 21;
      const reals = v.slice(at, at + nr);
      at += nr;
      const ints = Int32Array.from(v.subarray(at, at + ni));
      at += ni;
      out.push({ t: [o[0]!, o[1]!], kind: o[2]!, reals, ints, affine: o.slice(12, 21), poleLine: o[3] === 1,
        from: [o[4]!, o[5]!], to: [o[6]!, o[7]!], certainty: CERTAINTY[o[8]!]!, error: o[9]! });
    }
    return out;
  };
  const pieces = read(v[8]!), seamTwin = read(v[9]!);
  const uv = v.slice(at, at + 2 * n);
  at += 2 * n;
  return { status: STATUS[v[0]!]!, method: PCURVE_METHOD[v[1]!]!, certainty: CERTAINTY[v[2]!]!, seamU: v[3] === 1,
    seamV: v[4] === 1, offSurface: v[5]!, error: v[6]!, tAmbiguous, pieces, seamTwin, takesTwin: v[10] === 1,
    range: [v[11]!, v[12]!], offSpan: [v[13]!, v[14]!], stopped: v[15] === 1, stopAt: v[16]!, stopDistance: v[17]!,
    stopWhy: STOP_WHY[v[18]!]!, endCheck: [END_CHECK[v[19]!]!, END_CHECK[v[20]!]!], endAlternatives, uv,
    twinUv: seamTwin.length ? v.slice(at, at + 2 * n) : new Float64Array() };
}

/** What project's p-curve must meet: its ends' (u, v), and the parameters to sample it at. */
export interface ProjectOptions {
  /** (u, v) the p-curve must start at (a period's difference is unwrapped; a pole's free parameter). */
  start?: [number, number];
  /** (u, v) the p-curve must end at, as `start`. */
  end?: [number, number];
  /** Parameters to give the p-curve's (u, v) at (`uv`, `twinUv`). */
  samples?: ArrayLike<number>;
}

/** Points classified against a face's loops (classifyOnFace). */
export interface FaceSides {
  /** 'ok', or why the face can't be read (then the arrays are empty). */
  status: FaceStatus;
  /** Per point: a SIDE code. */
  sides: Uint8Array;
  /** Per point: a STATUS code. */
  statuses: Uint8Array;
  /** Per point: the (u, v) tolerance it was classified at. */
  tolerance: Float64Array;
}

/** One of a face's loops against itself (selfIntersectFace). */
export interface FaceSelf {
  /** 'ok', or why the face can't be read (then the counts are 0). */
  status: FaceStatus;
  /** selfIntersect2's status. */
  self: Status;
  /** Where the loop crosses itself. */
  crossings: number;
  /** Where it touches itself without crossing. */
  touches: number;
  /** Stretches where it runs over itself. */
  overlaps: number;
  /** The crossings and touches. */
  points: {
    /** The loop's parameter at the first passage. */
    ta: number;
    /** The loop's parameter at the second passage. */
    tb: number;
    /** The point's u. */
    u: number;
    /** The point's v. */
    v: number;
    /** The passages meet tangentially. */
    tangent: boolean;
  }[];
}

/** An argument of a call: input numbers copied in, or an output of a type and size allocated for it. */
/** An array the call reads (undefined: a null pointer). */
type In = { f64: ArrayLike<number> | undefined };
type Out = { out: 'f64' | 'u8' | 'i32'; n: number };
type Arg = number | In | Out;

/**
 * The queries on one model's buffer, copied into the module once: each for a curve or surface row over a batch of
 * parameters or points, results in typed arrays, statuses and certainties per item as codes (STATUS, CERTAINTY); a row
 * that can't be made says why in `status` rather than throwing. `dispose` (or `using`) frees it (the module's memory
 * isn't collected with the object).
 */
export class Geometry {
  /** The model's curve rows. */
  readonly curves: number;
  /** The model's surface rows. */
  readonly surfaces: number;
  private readonly core: GeomCore;
  private handle: number;

  constructor(module: GeomModule, buffer: ArrayBuffer | ArrayBufferView) {
    this.core = module.core;
    const bytes = buffer instanceof ArrayBuffer ? new Uint8Array(buffer)
      : new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    // The model owns a copy from here, freeing it if it isn't a model.
    this.handle = this.fn('model_new')({ owned: bytes }, bytes.length);
    if (this.handle < 0) throw new BrepFormatError('refused', { reader: 'cad-geom' });
    this.curves = this.fn('model_curves')(this.handle);
    this.surfaces = this.fn('model_surfaces')(this.handle);
  }

  /** A Geometry on the default module (init()). */
  static async open(buffer: ArrayBuffer | ArrayBufferView): Promise<Geometry> {
    return new Geometry(await init(), buffer);
  }

  /** Frees the model's copy in the module; any call after throws GeometryError 'disposed'. Calling it again is safe. */
  dispose(): void {
    if (this.handle >= 0) this.fn('model_free')(this.handle);
    this.handle = -1;
  }
  /** dispose(), for `using`. */
  [Symbol.dispose](): void {
    this.dispose();
  }
  // WebKit (Safari, every iOS browser) has no Symbol.dispose: bundlers lower `using` to a helper that falls back to
  // Symbol.for('Symbol.dispose') there, where the method above is keyed "undefined" and every `using` would throw
  // "Object is not disposable". So the fallback key gets the method too.
  static {
    if (Symbol.dispose === undefined) {
      Object.defineProperty(this.prototype, Symbol.for('Symbol.dispose'), { configurable: true, writable: true,
        value(this: Geometry) { this.dispose(); } });
    }
  }

  /**
   * The part's size, about its box's diagonal (part_size.h's partSize: vertices, edges' curves and faces' surfaces
   * sampled, surface items over their domains): the length tess-kerne's maxEdge is a fraction of, the one definition
   * judging any backend's mesh by that limit takes. 0 for a part with no geometry it samples.
   */
  partSize(): number {
    return this.fn('model_part_size')(this.live());
  }

  // -- Curves.

  /** Curve `row`'s dimension, natural range and period. */
  curveInfo(row: number): CurveInfo {
    const [s, out] = this.call('curve_info', row, { out: 'f64', n: 4 });
    const o = out as Float64Array;
    return { status: STATUS[s]!, dim: o[0]!, lo: o[1]!, hi: o[2]!, period: o[3]! };
  }

  /** C(t) and its derivatives to `order` at each parameter. */
  evalCurve(row: number, t: ArrayLike<number>, order: 0 | 1 | 2 = 1): CurveEvals {
    const n = t.length;
    const [s, values, statuses] = this.call('curve_eval', row, { f64: t }, n, order,
      { out: 'f64', n: n * 3 * (order + 1) }, { out: 'u8', n });
    return { status: STATUS[s]!, values: values as Float64Array, statuses: statuses as Uint8Array };
  }

  /** The breaks in [lo, hi] (r's ends included), or empty with the status where there's no curve. */
  curveBreaks(row: number, lo: number, hi: number): {
    /** 'ok', or why the row's curve couldn't be made. */
    status: Status;
    /** In increasing order. */
    breaks: Float64Array;
  } {
    return this.list('curve_breaks', row, lo, hi);
  }

  /** The speed's zeros in [lo, hi]. */
  curveSingular(row: number, lo: number, hi: number): {
    /** 'ok', or why the row's curve couldn't be made. */
    status: Status;
    /** The parameters where the speed is zero. */
    params: Float64Array;
  } {
    const r = this.list('curve_singular', row, lo, hi);
    return { status: r.status, params: r.breaks };
  }

  /** bound() over each range, `ranges` as lo, hi pairs. */
  curveBound(row: number, ranges: ArrayLike<number>): Boxes {
    const n = ranges.length / 2;
    const [s, boxes, statuses] = this.call('curve_bound', row, { f64: ranges }, n, { out: 'f64', n: 6 * n },
      { out: 'u8', n });
    return { status: STATUS[s]!, boxes: boxes as Float64Array, statuses: statuses as Uint8Array };
  }

  /** derivBound(order) over each range. */
  curveDerivBound(row: number, ranges: ArrayLike<number>, order: 1 | 2): Bounds {
    const n = ranges.length / 2;
    const [s, bounds, statuses] = this.call('curve_deriv_bound', row, { f64: ranges }, n, order, { out: 'f64', n },
      { out: 'u8', n });
    return { status: STATUS[s]!, bounds: bounds as Float64Array, statuses: statuses as Uint8Array };
  }

  /** invertCurve for each point (x, y, z triples; 2D curves' points with z = 0) over [lo, hi] within tol. */
  invertCurve(row: number, points: ArrayLike<number>, lo: number, hi: number, tol: number): Inversions {
    const n = points.length / 3;
    const [s, params, distance, foot, statuses, certainty, alternativeCount, flags] = this.call('curve_invert', row,
      { f64: points }, n, lo, hi, tol, { out: 'f64', n }, { out: 'f64', n }, { out: 'f64', n: 3 * n },
      { out: 'u8', n }, { out: 'u8', n }, { out: 'i32', n }, { out: 'u8', n });
    return { status: STATUS[s]!, params: params as Float64Array, distance: distance as Float64Array,
      foot: foot as Float64Array, statuses: statuses as Uint8Array, certainty: certainty as Uint8Array,
      alternativeCount: alternativeCount as Int32Array, alternatives: s === 0 ? this.scratch() : new Float64Array(),
      flags: flags as Uint8Array };
  }

  /**
   * The parameter of curve `row`'s point nearest `p` (x, y, z) over `range` (default the curve's domain), within tol
   * (mm): invertCurve's global search for one point. Undefined where the range is unbounded, the point isn't finite
   * (invertCurve answers a NaN point with the range's start, status ok) or the search finds no foot (a status other
   * than ok); where several are as near (certainty ambiguous), the one invertCurve gives.
   */
  nearestParam(row: number, p: ArrayLike<number>, tol: number, range?: readonly [number, number]): number | undefined {
    let lo = range?.[0], hi = range?.[1];
    if (lo === undefined || hi === undefined) {
      const info = this.curveInfo(row);
      if (info.status !== 'ok') return undefined;
      lo = info.lo, hi = info.hi;
    }
    if (!Number.isFinite(lo) || !Number.isFinite(hi) || !finitePoint(p)) return undefined;
    const inv = this.invertCurve(row, [p[0]!, p[1]!, p[2] ?? 0], lo, hi, tol);
    return inv.status === 'ok' && inv.statuses[0] === 0 ? inv.params[0]! : undefined;
  }

  /**
   * localFoot (surface.h) for each point (x, y, z triples) from its start ((u, v) pairs) on surface `row`: Gauss-Newton
   * continued from the start, no global search. Per point: uv, the surface's point there, its distance, a status
   * (ok, noConvergence, singular) and the domain's side it's held on where ok there (0 u lo, 1 u hi, 2 v lo, 3 v hi;
   * else -1).
   */
  localFoot(row: number, points: ArrayLike<number>, starts: ArrayLike<number>): LocalFeet {
    return this.localFeet('surface_local_foot', row, points, starts);
  }

  /**
   * evalSurface on face `face`'s surface as it closes in fact (its periods the face's: (u, v) a period past its domain
   * reduced, as a projection's p-curve unwrapped past it needs). Status invalidModel for no such face.
   */
  faceEval(face: number, uv: ArrayLike<number>, order: 0 | 1 | 2 = 1): SurfaceEvals {
    const n = uv.length / 2, w = order === 0 ? 1 : order === 1 ? 3 : 6;
    const [s, values, statuses] = this.call('face_eval', face, { f64: uv }, n, order, { out: 'f64', n: 3 * w * n },
      { out: 'u8', n });
    return { status: STATUS[s]!, values: values as Float64Array, statuses: statuses as Uint8Array };
  }

  /**
   * The face's C0 creases (creases.h): iso-lines where its surface is only C0 by its form and its normals jump by more
   * than minAngle (radians), clipped to the face: u = at for v in [lo, hi] (isoU), else v = at for u in [lo, hi]; jump
   * the largest (radians); an end on the boundary lies past the face's loop by one to two of its (u, v) tolerances,
   * any other inside the face, where the jump falls to minAngle.
   */
  faceCreases(face: number, minAngle: number, tol3d = NaN):
    {
      /** 'ok', or why the face can't be read. */
      status: FaceStatus;
      /** Its creases. */
      creases: {
        /** The crease is u = at for v in [lo, hi]; else v = at for u in [lo, hi]. */
        isoU: boolean;
        /** The fixed parameter's value. */
        at: number;
        /** Where the crease starts along its line, within the face. */
        lo: number;
        /** Where it ends. */
        hi: number;
        /** The largest jump of the normals across it (radians). */
        jump: number;
        /** The start lies on the face's boundary; else the jump falls to minAngle there. */
        loOnBoundary: boolean;
        /** The end lies on the face's boundary; else the jump falls to minAngle there. */
        hiOnBoundary: boolean;
      }[];
    } {
    const [n] = this.call('face_creases', face, minAngle, tol3d);
    if (n! < 0) return { status: faceStatus(-n!), creases: [] };
    const v = this.scratch(), creases = [];
    for (let i = 0; i < n!; i++)
      creases.push({ isoU: v[7 * i] === 1, at: v[7 * i + 1]!, lo: v[7 * i + 2]!, hi: v[7 * i + 3]!,
        jump: v[7 * i + 4]!, loOnBoundary: v[7 * i + 5] === 1, hiOnBoundary: v[7 * i + 6] === 1 });
    return { status: 'ok', creases };
  }

  /** As localFoot on face `face`'s surface as it closes in fact (its periods the face's). */
  faceLocalFoot(face: number, points: ArrayLike<number>, starts: ArrayLike<number>): LocalFeet {
    return this.localFeet('face_local_foot', face, points, starts);
  }

  private localFeet(name: string, row: number, points: ArrayLike<number>, starts: ArrayLike<number>): LocalFeet {
    const n = points.length / 3;
    const [s, uv, point, distance, statuses, side] = this.call(name, row, { f64: points }, { f64: starts }, n,
      { out: 'f64', n: 2 * n }, { out: 'f64', n: 3 * n }, { out: 'f64', n }, { out: 'u8', n }, { out: 'i32', n });
    return { status: STATUS[s]!, uv: uv as Float64Array, point: point as Float64Array,
      distance: distance as Float64Array, statuses: statuses as Uint8Array, side: side as Int32Array };
  }

  /** arcLength over each range (t0, t1 pairs) at relTol. */
  arcLength(row: number, ranges: ArrayLike<number>, relTol: number): Estimates {
    const n = ranges.length / 2;
    const [s, value, error, statuses] = this.call('curve_length', row, { f64: ranges }, n, relTol, { out: 'f64', n },
      { out: 'f64', n }, { out: 'u8', n });
    return { status: STATUS[s]!, value: value as Float64Array, error: error as Float64Array,
      statuses: statuses as Uint8Array };
  }

  /** paramAtLength from t0[i] forward by length[i] at relTol. */
  paramAtLength(row: number, t0: ArrayLike<number>, length: ArrayLike<number>, relTol: number): Estimates {
    const n = t0.length;
    if (length.length !== n) throw new GeometryError('lengths', { params: n, lengths: length.length });
    const [s, value, error, statuses] = this.call('curve_param_at_length', row, { f64: t0 }, { f64: length }, n,
      relTol, { out: 'f64', n }, { out: 'f64', n }, { out: 'u8', n });
    return { status: STATUS[s]!, value: value as Float64Array, error: error as Float64Array,
      statuses: statuses as Uint8Array };
  }

  // -- Surfaces.

  /** Surface `row`'s ranges and periods. */
  surfaceInfo(row: number): SurfaceInfo {
    const [s, out] = this.call('surface_info', row, { out: 'f64', n: 6 });
    const o = out as Float64Array;
    return { status: STATUS[s]!, u: [o[0]!, o[1]!], v: [o[2]!, o[3]!], uPeriod: o[4]!, vPeriod: o[5]! };
  }

  /**
   * The surface's periods (u, v) as a consumer of a face at `tol` (mm) reads them, the face API's rule (closeInFact):
   * its own, else its range where its two ends are one curve within `tol` and it's wide across that way, else 0.
   * `tol` not positive means the part's.
   */
  surfaceClosed(row: number, tol: number): {
    /** 'ok', or why the row's surface couldn't be made. */
    status: Status;
    /** The u period as read (0 where none). */
    uPeriod: number;
    /** The v period as read (0 where none). */
    vPeriod: number;
  } {
    const [s, out] = this.call('surface_closed', row, tol, { out: 'f64', n: 2 });
    const o = out as Float64Array;
    return { status: STATUS[s]!, uPeriod: o[0]!, vPeriod: o[1]! };
  }

  /**
   * Surface `row` as the cylinder, cone, sphere or torus it is exactly, where it's a rational B-spline proven so (its
   * implicit equation's Bernstein coefficients over the surface's patches, within 1e-9 of the shape's size); undefined
   * otherwise, and for a row out of range.
   */
  elementary(row: number): ElementarySurface | undefined {
    const [s, out] = this.call('surface_elementary', row, { out: 'f64', n: 10 });
    if (s !== 0) return undefined;
    const o = out as Float64Array;
    const kind = ELEMENTARY_KIND[o[0]! - 1];
    if (!kind) return undefined;
    return { kind, centre: [o[1]!, o[2]!, o[3]!], axis: [o[4]!, o[5]!, o[6]!], radius: o[7]!, second: o[8]!,
      residual: o[9]! };
  }

  /** S and its partials to `order` at each (u, v) pair. */
  evalSurface(row: number, uv: ArrayLike<number>, order: 0 | 1 | 2 = 1): SurfaceEvals {
    const n = uv.length / 2, w = order === 0 ? 1 : order === 1 ? 3 : 6;
    const [s, values, statuses] = this.call('surface_eval', row, { f64: uv }, n, order, { out: 'f64', n: 3 * w * n },
      { out: 'u8', n });
    return { status: STATUS[s]!, values: values as Float64Array, statuses: statuses as Uint8Array };
  }

  /** The unit normal at each (u, v): 3 each. */
  surfaceNormal(row: number, uv: ArrayLike<number>): SurfaceEvals {
    const n = uv.length / 2;
    const [s, values, statuses] = this.call('surface_normal', row, { f64: uv }, n, { out: 'f64', n: 3 * n },
      { out: 'u8', n });
    return { status: STATUS[s]!, values: values as Float64Array, statuses: statuses as Uint8Array };
  }

  /** bound() over each box (u lo, u hi, v lo, v hi). */
  surfaceBound(row: number, boxes: ArrayLike<number>): Boxes {
    const n = boxes.length / 4;
    const [s, out, statuses] = this.call('surface_bound', row, { f64: boxes }, n, { out: 'f64', n: 6 * n },
      { out: 'u8', n });
    return { status: STATUS[s]!, boxes: out as Float64Array, statuses: statuses as Uint8Array };
  }

  /** derivBound(order) over each box: 3 each, order + 1 used. */
  surfaceDerivBound(row: number, boxes: ArrayLike<number>, order: 1 | 2): Bounds {
    const n = boxes.length / 4;
    const [s, bounds, statuses] = this.call('surface_deriv_bound', row, { f64: boxes }, n, order,
      { out: 'f64', n: 3 * n }, { out: 'u8', n });
    return { status: STATUS[s]!, bounds: bounds as Float64Array, statuses: statuses as Uint8Array };
  }

  /** Where surface `row`'s parameterization degenerates: its poles, apexes and places where its normal vanishes. */
  surfaceSingularities(row: number): {
    /** 'ok', or why the row's surface couldn't be made. */
    status: Status;
    /** Its singularities. */
    singularities: Singularity[];
  } {
    const n = this.fn('surface_singularities')(this.live(), row);
    if (n < 0) return { status: STATUS[-n]!, singularities: [] };
    const v = this.scratch(), out: Singularity[] = [];
    for (let i = 0; i < n; i++) {
      const o = v.subarray(6 * i, 6 * i + 6);
      out.push({ kind: SINGULARITY[o[0]!]!, isoU: o[1] === 1, at: o[2]!, point: [o[3]!, o[4]!, o[5]!] });
    }
    return { status: 'ok', singularities: out };
  }

  /** invertSurface for each point over the box [u lo, u hi] x [v lo, v hi] within tol. */
  invertSurface(row: number, points: ArrayLike<number>, box: ArrayLike<number>, tol: number): Inversions {
    const n = points.length / 3;
    const [s, params, distance, foot, statuses, certainty, alternativeCount, flags] = this.call('surface_invert', row,
      { f64: points }, n, { f64: box }, tol, { out: 'f64', n: 2 * n }, { out: 'f64', n }, { out: 'f64', n: 3 * n },
      { out: 'u8', n }, { out: 'u8', n }, { out: 'i32', n }, { out: 'u8', n });
    return { status: STATUS[s]!, params: params as Float64Array, distance: distance as Float64Array,
      foot: foot as Float64Array, statuses: statuses as Uint8Array, certainty: certainty as Uint8Array,
      alternativeCount: alternativeCount as Int32Array, alternatives: s === 0 ? this.scratch() : new Float64Array(),
      flags: flags as Uint8Array };
  }

  /**
   * The (u, v) of surface `row`'s point nearest `p` (x, y, z) over its domain, within tol (mm): invertSurface's global
   * search for one point. Undefined where the domain is unbounded (a plane's, a cylinder's along its axis), the point
   * isn't finite or the search finds no foot; where several are as near (certainty ambiguous), the one invertSurface
   * gives.
   */
  nearestParams(row: number, p: ArrayLike<number>, tol: number): [number, number] | undefined {
    const info = this.surfaceInfo(row);
    const box = [...info.u, ...info.v];
    if (info.status !== 'ok' || !box.every(Number.isFinite) || !finitePoint([p[0]!, p[1]!, p[2]!])) return undefined;
    const inv = this.invertSurface(row, [p[0]!, p[1]!, p[2]!], box, tol);
    return inv.status === 'ok' && inv.statuses[0] === 0 ? [inv.params[0]!, inv.params[1]!] : undefined;
  }

  // -- Projection: a 3D curve's p-curve on a surface (project.h).

  /**
   * projectCurve of curve row `row` over [lo, hi] onto surface row `surface` (as it closes in fact at tol), within
   * tol (mm): the curve's p-curve, parameterized by the curve's own parameter; in closed form where a table allows
   * (curves on planes, elementary surfaces' iso-lines), else traced and fitted with a 2D B-spline, its `error`
   * measured in 3D between samples (status ok promises error <= tol), cut at poles, with the other copy where it lies
   * on a seam (`seamTwin`). Only a status where the curve or surface can't be made.
   */
  project(row: number, surface: number, lo: number, hi: number, tol: number, opts: ProjectOptions = {}):
    Pcurve | {
      /** Why the curve or surface couldn't be made. */
      status: Status;
    } {
    const t = opts.samples ?? [], { start, end } = opts;
    const ends = { f64: start || end ? [start ? 1 : 0, start?.[0] ?? 0, start?.[1] ?? 0, end ? 1 : 0, end?.[0] ?? 0,
      end?.[1] ?? 0] : undefined };
    const [s] = this.call('project', row, surface, lo, hi, tol, ends, { f64: t }, t.length);
    return s !== 0 ? { status: STATUS[s]! } : readPcurve(this.scratch(), t.length);
  }

  /**
   * The coedge's edge curve projected onto its face's surface as the face API does (over its edge's parameters, the
   * seam side its use takes), whether or not the model gives it a p-curve: at `tol` where given (> 0), else the
   * edge's tolerance; at the edge's tolerance the face API's own, made once and kept. `within` (> tol): ok while
   * within it (project.h's projectCurve), so a curve off its surface by more than `tol` gets a p-curve fitted as
   * tightly as `tol`'s, not none (as tess-kerne projects).
   */
  projectCoedge(coedge: number, tol = NaN, samples: ArrayLike<number> = [], within = NaN):
    Pcurve | {
      /** Why there's no projection. */
      status: FaceStatus;
    } {
    const [s] = this.call('coedge_project_within', coedge, tol, within, { f64: samples }, samples.length);
    return s !== 0 ? { status: faceStatus(s) } : readPcurve(this.scratch(), samples.length);
  }

  /**
   * The face API's own projection of the coedge (projectCoedge's at the edge's tolerance) as a record another copy of
   * the model takes in place of its own (cad_geom_api.cpp's cg_model_give_projections, cad-oracle's
   * OracleOptions.projections): its row, the count that follows, the p-curve's numbers (project.h's writePcurve);
   * records concatenated are several. Only a status where there's none.
   */
  projectionRecord(coedge: number): Float64Array | {
    /** Why there's none. */
    status: FaceStatus;
  } {
    const [n] = this.call('coedge_projection_record', coedge);
    return n! < 0 ? { status: faceStatus(-n!) } : this.scratch().slice(0, n);
  }

  /**
   * The feet of a vertex's point on a face's surface (as it closes in fact) within tol of the nearest, from the end
   * search (project.h's EndSearchCache, per model, by vertex and face: the search runs once per pair, at the largest
   * tol asked).
   */
  endFeet(face: number, vertex: number, tol: number): {
    /** 'ok', or why there are none. */
    status: Status;
    /** Those within tol of the nearest. */
    feet: EndFoot[];
  } {
    const [n] = this.call('face_end_feet', face, vertex, tol);
    if (n! < 0) return { status: STATUS[-n!]!, feet: [] };
    const v = this.scratch(), feet: EndFoot[] = [];
    for (let i = 0; i < n!; i++) {
      const o = v.subarray(10 * i, 10 * i + 10);
      feet.push({ kind: END_FOOT_KIND[o[0]!]!, uv: [o[1]!, o[2]!], twin: [o[3]!, o[4]!], poleU: o[5] === 1,
        free: [o[6]!, o[7]!], distance: o[8]!, certainty: CERTAINTY[o[9]!]! });
    }
    return { status: 'ok', feet };
  }

  /**
   * The coedge's p-curve as the face API takes it (the model's, else its projection) at each parameter, to `order`:
   * as evalCurve's.
   */
  evalCoedge(coedge: number, t: ArrayLike<number>, order: 0 | 1 | 2 = 1):
    {
      /** 'ok', or why the coedge has no p-curve. */
      status: FaceStatus;
      /** Per parameter, (order + 1) vectors of 3: the (u, v, 0) point, then its derivatives. */
      values: Float64Array;
      /** Per parameter: a STATUS code. */
      statuses: Uint8Array;
    } {
    const n = t.length;
    const [s, values, statuses] = this.call('coedge_eval', coedge, { f64: t }, n, order,
      { out: 'f64', n: n * 3 * (order + 1) }, { out: 'u8', n });
    return { status: faceStatus(s), values: values as Float64Array, statuses: statuses as Uint8Array };
  }

  /**
   * Whether the face API projects the p-curves a model lacks (STEP files without them) and those wholly off the
   * surface's domain (faceInfo's offDomain): each coedge's edge curve over its edge's range, the seam copy its use
   * takes. On by default; off, their faces are 'noPcurve', or 'pcurveRangeOff' where a p-curve is off the domain.
   */
  setProjectMissingPcurves(on: boolean): void {
    this.fn('model_options')(this.live(), on ? 0 : 1);
  }

  /** The coedge projections this model's face API has made: each at its edge's tolerance once, others every call. */
  projectionsMade(): number {
    return this.fn('model_projections')(this.live()) as number;
  }

  /**
   * The faces' loops this model's face API has made: the face API keeps the loops of the faces last asked (by face
   * and tol3d) for the questions that follow, and makes them again after setProjectMissingPcurves or setDeflection.
   */
  faceLoopsMade(): number {
    return this.fn('model_face_loops_made')(this.live()) as number;
  }

  /**
   * The deflection of the mesh the caller makes (0: none, the default): a projected edge's curve off its face's
   * surface is placed on it within project.h's offSurfaceLimit, as the mesher's (100 x the edge's tolerance, or 10 x
   * this where more). Before any face is asked of.
   */
  setDeflection(deflection: number): void {
    if (this.fn('model_deflection')(this.live(), deflection) !== 0) {
      throw new GeometryError('deflection', { deflection });
    }
  }

  // -- Faces: 2D geometry on a face's loops (geom2d.h; cad_geom_api.cpp says how the loops, periods, pole lines and
  // tolerances are made). tol3d, where given (> 0), is the 3D tolerance; else the model's (tolerance.h: the largest of
  // the part's uncertainty (else 1e-5 mm), the face's or edges' own and 1e-9 x the part's size).

  /**
   * The edge's curve parameters at its start and end as the face API takes them: its range where the model gives
   * one, else its vertices inverted onto its curve, by its sense (a vertex at a closed non-periodic curve's junction
   * taking the end its sense needs), or without a vertex at an end its curve's domain by its sense (noPcurveRange
   * where that's unbounded); NaN both for an edge without a 3D curve.
   */
  edgeParams(edge: number): {
    /** 'ok', or why there's no range. */
    status: FaceStatus;
    /** The curve's parameter at the edge's start. */
    t0: number;
    /** The curve's parameter at the edge's end. */
    t1: number;
  } {
    const [s, out] = this.call('edge_params', edge, { out: 'f64', n: 2 });
    const o = out as Float64Array;
    return s !== 0 ? { status: faceStatus(s), t0: NaN, t1: NaN } : { status: 'ok', t0: o[0]!, t1: o[1]! };
  }

  /** The face's loops as geom2d sees them: the 3D tolerance used, the periods, the edge loops, the pole lines. */
  faceInfo(face: number, tol3d = NaN): FaceInfo {
    const [s, out] = this.call('face_info', face, tol3d, { out: 'f64', n: 11 });
    if (s !== 0) {
      return { status: faceStatus(s), tolerance: NaN, uPeriod: 0, vPeriod: 0, loops: 0, poles: [], ownRanges: 0,
        projected: 0, offDomain: 0, placedOffSurface: 0, placedUnfitted: 0, placedError: 0 };
    }
    const o = out as Float64Array, v = this.scratch(), poles: FaceInfo['poles'] = [];
    for (let i = 0; i < o[4]!; i++) poles.push({ isoU: v[2 * i] === 1, at: v[2 * i + 1]! });
    return { status: 'ok', tolerance: o[0]!, uPeriod: o[1]!, vPeriod: o[2]!, loops: o[3]!, poles, ownRanges: o[5]!,
      projected: o[6]!, offDomain: o[10]!, placedOffSurface: o[7]!, placedUnfitted: o[8]!, placedError: o[9]! };
  }

  /**
   * The face's surface as it closes in fact, without its loops: the periods and pole lines faceInfo gives, read from
   * the surface alone, so they're there for a face whose loops can't be made (faceInfo's status not ok, its periods
   * 0), and cheap where faceInfo would make the loops (and their projections) first.
   */
  faceClosure(face: number): {
    /** 'ok', or why the face's surface can't be made. */
    status: Status;
    /** The u period (0 where none). */
    uPeriod: number;
    /** The v period (0 where none). */
    vPeriod: number;
    /** The pole lines and apexes: each along u (isoU) or v, at its parameter. */
    poles: { isoU: boolean; at: number }[];
  } {
    // Not through call(), which keeps outputs only for a return of 0: this one returns the pole count.
    const o = new Float64Array(2), n = this.fn('face_closure')(this.live(), face, { out: o });
    if (n < 0) return { status: STATUS[-n]!, uPeriod: 0, vPeriod: 0, poles: [] };
    const v = this.scratch(), poles: { isoU: boolean; at: number }[] = [];
    for (let i = 0; i < n; i++) poles.push({ isoU: v[2 * i] === 1, at: v[2 * i + 1]! });
    return { status: 'ok', uPeriod: o[0]!, vPeriod: o[1]!, poles };
  }

  /**
   * The face's loops' pieces as classifyOnFace takes them, the face on each one's left: per piece its coedge (a coedge
   * two pieces where its use crosses a closed p-curve's ends), the p-curve's parameters where it starts and ends.
   */
  facePieces(face: number): {
    /** 'ok', or why the face can't be read. */
    status: FaceStatus;
    /** Per piece: its coedge row. */
    coedge: Int32Array;
    /** Per piece, 2: the p-curve's parameters where the piece starts and ends. */
    travel: Float64Array;
  } {
    const n = this.fn('face_pieces')(this.live(), face);
    if (n < 0) return { status: faceStatus(-n), coedge: new Int32Array(), travel: new Float64Array() };
    const v = this.scratch(), coedge = new Int32Array(n), travel = new Float64Array(2 * n);
    for (let i = 0; i < n; i++) coedge[i] = v[3 * i]!, travel[2 * i] = v[3 * i + 1]!, travel[2 * i + 1] = v[3 * i + 2]!;
    return { status: 'ok', coedge, travel };
  }

  /** classify2 of each (u, v) against the face's loops: sides as SIDE codes, each point's (u, v) tolerance. */
  classifyOnFace(face: number, uv: ArrayLike<number>, tol3d = NaN): FaceSides {
    const n = uv.length / 2;
    const [s, sides, statuses, tolerance] = this.call('face_classify', face, { f64: uv }, n, tol3d,
      { out: 'u8', n }, { out: 'u8', n }, { out: 'f64', n });
    return { status: faceStatus(s), sides: sides as Uint8Array, statuses: statuses as Uint8Array,
      tolerance: tolerance as Float64Array };
  }

  /**
   * Whether each of the face's loops runs against its sense, by the rule the mesher's chain() shares (sense.h's
   * loopSense) on the face API's own reading of the loop (cg_face_sense): per loop -1 undecided (the rule's scope: a
   * loop winding a period, a joint near a pole but not on its line, seam uses whose side means nothing, or verdicts
   * that disagree), 0 agrees or nothing to say, else bits: 1 a seam use's side says against, 2 a jump along a pole
   * line between two uses of one edge does. `periodic` false where the surface isn't periodic (every loop 0).
   */
  faceSense(face: number, loops: number): {
    /** 'ok', or why the face can't be read. */
    status: FaceStatus;
    /** The surface is periodic. */
    periodic: boolean;
    /** Per loop: -1 undecided, 0 agrees, else the bits above. */
    against: Int32Array;
  } {
    const [s, out] = this.call('face_sense', face, { out: 'i32', n: loops + 1 });
    const o = out as Int32Array;
    return s !== 0 ? { status: faceStatus(s), periodic: false, against: new Int32Array(loops) }
      : { status: 'ok', periodic: o[0] === 1, against: o.slice(1) };
  }

  /** nest2 on the face's loops: each loop's parent among the face's loops (-1 outermost, and vertex loops). */
  nestFace(face: number, loops: number, tol3d = NaN):
    {
      /** 'ok', or why the face can't be read. */
      status: FaceStatus;
      /** nest2's own status. */
      nest: Status;
      /** Per loop: its parent loop, or -1. */
      parents: Int32Array;
    } {
    const [s, parents, status] = this.call('face_nest', face, tol3d, { out: 'i32', n: loops },
      { out: 'u8', n: 1 });
    return { status: faceStatus(s), nest: STATUS[(status as Uint8Array)[0] ?? 0]!, parents: parents as Int32Array };
  }

  /** selfIntersect2 on one of the face's loops: crossings and touches, with each one's (ta, tb, u, v, tangent). */
  selfIntersectFace(face: number, loop: number, tol3d = NaN): FaceSelf {
    const [s, counts, status] = this.call('face_self', face, loop, tol3d, { out: 'i32', n: 3 },
      { out: 'u8', n: 1 });
    if (s !== 0) return { status: faceStatus(s), self: 'ok', crossings: 0, touches: 0, overlaps: 0, points: [] };
    const c = counts as Int32Array, v = this.scratch(), points: FaceSelf['points'] = [];
    for (let i = 0; i < c[0]! + c[1]!; i++) {
      const o = v.subarray(5 * i, 5 * i + 5);
      points.push({ ta: o[0]!, tb: o[1]!, u: o[2]!, v: o[3]!, tangent: o[4] === 1 });
    }
    return { status: 'ok', self: STATUS[(status as Uint8Array)[0] ?? 0]!, crossings: c[0]!, touches: c[1]!,
      overlaps: c[2]!, points };
  }

  // -- The calls.

  /** The build's cg_<name> (cad_geom_api.cpp; build.sh exports or binds each). */
  private fn(name: string): (...args: CoreArg[]) => number {
    const core = this.core;
    if (!core.has(name)) throw new GeometryError('module', { missing: `cg_${name}` });
    return (...args) => core.call(name, ...args);
  }

  private live(): number {
    if (this.handle < 0) throw new GeometryError('disposed', {});
    return this.handle;
  }

  /** A copy of the module's scratch array (cg_scratch). */
  private scratch(): Float64Array {
    return this.core.scratch();
  }

  private list(name: string, row: number, lo: number, hi: number): { status: Status; breaks: Float64Array } {
    const n = this.fn(name)(this.live(), row, lo, hi);
    return n < 0 ? { status: STATUS[-n]!, breaks: new Float64Array() } : { status: 'ok', breaks: this.scratch() };
  }

  /**
   * cg_<name>(handle, row, args...): inputs as Float64Arrays, outputs made here, the call's status first, then each
   * output, in order (empty where the status isn't ok).
   */
  private call(name: string, row: number, ...args: Arg[]): [number, ...(Float64Array | Uint8Array | Int32Array)[]] {
    const h = this.live();
    const outs: (Float64Array | Uint8Array | Int32Array)[] = [];
    const vals: CoreArg[] = [h, row];
    for (const a of args) {
      if (typeof a === 'number') vals.push(a);
      else if ('f64' in a) {
        vals.push({ in: a.f64 === undefined ? undefined : a.f64 instanceof Float64Array ? a.f64
          : Float64Array.from(a.f64) });
      } else {
        const o = a.out === 'f64' ? new Float64Array(a.n) : a.out === 'i32' ? new Int32Array(a.n)
          : new Uint8Array(a.n);
        outs.push(o);
        vals.push({ out: o });
      }
    }
    const s = this.fn(name)(...vals);
    return [s, ...(s === 0 ? outs : outs.map((o) => o.subarray(0, 0)))];
  }
}
