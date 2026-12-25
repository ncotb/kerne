// cad-oracle's TypeScript layer: the module loaded by `init` (in Node its native binding where it's built,
// dist/cad_oracle-<platform>-<arch>.node, build.sh's `native`; else the WebAssembly module, dist/cad_oracle.wasm,
// build.sh's `module`: core.ts), and an Oracle per B-rep model buffer (cad-brep's format) giving its edges' lengths,
// its faces' areas and perimeters and their polynomial moments, each with its error estimate, status and flags; and
// points against its closed shells by rays, its faces' sides of their shells (shell-side.ts's ShellSide), its bodies'
// shells nested. What each means and how it's computed: native/include/cad_oracle/oracle.h; the module's C API is
// native/src/cad_oracle_api.cpp.

import { BrepFormatError } from '@ncotb/cad-brep';
import { type CoreArg, loadNative, nativeCore, nativeFile, type NativeUnavailable, type OracleCore,
  type OracleExports, wasmCore } from './core.ts';

export type { NativeUnavailable } from './core.ts';

/** result.h's Status, by code. */
export const STATUS = ['ok', 'unsupported', 'outOfDomain', 'singular', 'noConvergence', 'invalidModel'] as const;
/**
 * Whether a computed value can be used: ok; unsupported (a kind or case not handled, not an error in the model);
 * outOfDomain (a parameter outside its curve's or surface's range); singular (at a pole, an apex, a zero normal or
 * speed, where it's undefined); noConvergence (an iteration short of its tolerance, the best found given);
 * invalidModel (the model's rows don't make the geometry).
 */
export type Status = (typeof STATUS)[number];
/** oracle.h's Method, by code. */
export const METHOD = ['none', 'closedForm', 'extrusion', 'revolution', 'freeForm'] as const;
/**
 * How a face's area was computed: closedForm (elementary faces, from their loops), extrusion and revolution (swept
 * faces, from their profiles), freeForm (a numeric double integral over the face's domain); none where it wasn't.
 */
export type Method = (typeof METHOD)[number];
/** oracle.h's Flag bits. */
export const FLAGS = {
  /** The loops' signed integral came out negative (loops against the face's sense): the absolute value given. */
  orientation: 1,
  /**
   * A sphere's area (or a revolution's closed by two poles) past half the surface's: the loops bound the face and its
   * complement alike, so the area is known modulo the whole surface's.
   */
  sphereSide: 2,
  /**
   * A face in no shell on a surface closed both ways (a sphere, a torus), whose loops bound two regions with nothing
   * to fix which is the face, unless healing's analysis settled it.
   */
  loose: 4,
  /**
   * A loop winds a period (round a torus's minor circle, a tube's profile): where the windings cancel the area takes
   * the seam's term and is known modulo the whole surface's; elsewhere it's unsupported.
   */
  winds: 8,
  /** No edge loops: area 0 given (a face bounded by nothing: a whole sphere, an unbounded plane). */
  noLoops: 16,
  /** A loop's point farther from the surface than 1 % of the loops' size: an edge not on its face. */
  offSurface: 32,
  /** The loops in (u, v) come, at least in part, from the face API's projection, not from given or healed p-curves. */
  projectedBoundary: 64,
  /**
   * A free-form face integrated in bands, the surface not sound across its strips (an offset folding, a
   * singularity).
   */
  cells: 128,
  /** A projected p-curve not within its edge's tolerance, so the edge was placed on its feet, as the mesher does. */
  edgesPlaced: 256,
} as const;
/** A FaceMeasure flag's name: why a computed area may still be wrong (FLAGS has each one's meaning). */
export type OracleFlag = keyof typeof FLAGS;

/**
 * oracle.h's Why in the C API's numbering ('none': no why): why a measure is unsupported or failed, or a point's or a
 * face's side unknown or on. Decisions test these kinds; ORACLE_WHY_WORDS has their words.
 */
export const WHYS = ['none', 'coneZeroAngle', 'degenerateTorus', 'loopKind', 'edgeNo3dCurve', 'edgeCurveKind',
  'edgeParams', 'edgeAgainstSense', 'winds', 'rowUnclassified', 'rowUnpaired', 'surfaceUnsound', 'noSuchFace',
  'boundaryError', 'surfaceKind', 'pcurveNotEvaluated', 'profileKind', 'noPcurve', 'pcurveRange', 'pcurveOffDomain',
  'projectionFailed', 'apiUnsupported', 'invalidModel', 'apiFailed', 'noFiniteBox', 'withinTolerance', 'raysDisagree',
  'noUsableRay', 'noSecondRay', 'noInteriorPoint', 'noClearOffset', 'movedOffUnknown', 'bothSidesSame', 'noSuchShell',
  'noSuchShellOrFace', 'loopsAgainstSense'] as const;
/**
 * A why: the module's (WHYS but none), or this layer's: a measure not in a stored analysis (notMeasured), a shell's
 * side with no point classification given or no face with loops to take it at.
 */
export type OracleWhy = Exclude<(typeof WHYS)[number], 'none'> | 'notMeasured' | 'noClassification'
  | 'noFaceWithLoops';

/** Each why's words, for people: nothing reads them back. */
export const ORACLE_WHY_WORDS: { readonly [W in OracleWhy]: string } = {
  coneZeroAngle: 'a cone with zero semi-angle', degenerateTorus: 'a degenerate torus',
  loopKind: 'a loop kind not supported', edgeNo3dCurve: 'an edge without a 3D curve',
  edgeCurveKind: 'an edge curve not supported', edgeParams: 'an edge\'s parameters not found',
  edgeAgainstSense: 'an edge\'s vertices against its curve\'s sense',
  winds: 'a loop winds a period the method has no term for', rowUnclassified: 'a row not classified',
  rowUnpaired: 'a row\'s crossings not paired', surfaceUnsound: 'the surface not sound near the face',
  noSuchFace: 'no such face', boundaryError: 'the boundary\'s error past the limit',
  surfaceKind: 'a surface kind not supported', pcurveNotEvaluated: 'a p-curve not evaluated',
  profileKind: 'a profile curve not supported', noPcurve: 'a coedge without a p-curve',
  pcurveRange: 'a coedge\'s p-curve range not found', pcurveOffDomain: 'a p-curve\'s range off its domain',
  projectionFailed: 'a projection failed', apiUnsupported: 'a curve or surface kind not supported',
  invalidModel: 'an invalid model', apiFailed: 'the face API failed', noFiniteBox: 'the shell has no finite box',
  withinTolerance: 'within the tolerance of the shell', raysDisagree: 'rays disagree', noUsableRay: 'no usable ray',
  noSecondRay: 'no second usable ray', noInteriorPoint: 'no point well inside the face',
  noClearOffset: 'no offset clear of the shell\'s other faces',
  movedOffUnknown: 'the point moved off the face unknown',
  bothSidesSame: 'the points off both sides of the face on the same side of the shell', noSuchShell: 'no such shell',
  noSuchShellOrFace: 'no such shell or face',
  loopsAgainstSense: 'a face the rays meet has its loops against its sense', notMeasured: 'not measured',
  noClassification: 'no point classification', noFaceWithLoops: 'no face with loops',
};

/** The module's why number as a why, none (undefined) for 0 or a number this layer doesn't know. */
const whyOf = (k: number): OracleWhy | undefined => (k > 0 && k < WHYS.length ? WHYS[k] as OracleWhy : undefined);

/** Numbers per face co_judge_mesh writes (its kJudgeOut). */
const OUT = 18;
/** Numbers per polyline co_judge_edges writes (its kEdgeJudgeOut). */
const EDGE_OUT = 6;

/** The module's C API version this layer speaks (co_api_version). */
const API_VERSION = 16;

/** A computed real with an a posteriori estimate of its error (result.h's Estimate). */
/** What an Oracle refuses, a caller's bug, by OracleError's code: its data. */
export interface OracleErrorData {
  /** Used after dispose(). */
  disposed: Record<string, never>;
  /** faceMoments' degree, not a whole number from 0 to MAX_MOMENT_DEGREE. */
  degree: { degree: number };
  /**
   * The module isn't the one this layer speaks to (stale, or its glue from another build): co_api_version missing,
   * or its API version and this layer's.
   */
  module: { missing?: string; version?: { have: number; want: number } };
  /** judgeMesh's face (by its place in the mesh's faces) whose triangles' range runs past the indices. */
  faceRange: { face: number; start: number; count: number; indices: number };
  /** judgeEdges' polyline (by its place in the mesh's edges) whose range runs past the points. */
  edgeRange: { edge: number; start: number; count: number; points: number };
}
/** An OracleError's kind (OracleErrorData has each one's data). */
export type OracleErrorCode = keyof OracleErrorData;

const ORACLE_ERROR_MESSAGES: { readonly [C in OracleErrorCode]: (d: OracleErrorData[C]) => string } = {
  disposed: () => 'cad-oracle: the Oracle is disposed',
  degree: (d) => `cad-oracle: a moment's degree is a whole number from 0 to ${MAX_MOMENT_DEGREE}, not ${d.degree}`,
  module: (d) => `cad-oracle: the module ${d.missing !== undefined ? `lacks ${d.missing}`
    : `speaks API version ${d.version?.have}, not ${d.version?.want}`}: rebuild it (packages/cad-oracle/build.sh `
    + 'module), with its glue from the same build',
  faceRange: (d) => `cad-oracle: the mesh's face ${d.face} runs past its ${d.indices} indices (from ${d.start}, `
    + `${d.count} of them)`,
  edgeRange: (d) => `cad-oracle: the mesh's edge polyline ${d.edge} runs past its ${d.points} points (from `
    + `${d.start}, ${d.count} of them)`,
};

/** An Oracle's refusal: `code` its kind, `data` its facts, the message made from them. */
export class OracleError<C extends OracleErrorCode = OracleErrorCode> extends Error {
  /** The refusal's kind, which callers test. */
  readonly code: C;
  /** Its facts, by code (OracleErrorData). */
  readonly data: OracleErrorData[C];

  constructor(code: C, data: OracleErrorData[C]) {
    super((ORACLE_ERROR_MESSAGES[code] as (x: OracleErrorData[C]) => string)(data));
    this.name = 'OracleError';
    this.code = code;
    this.data = data;
  }
}

/** A computed real with an a posteriori estimate of its error (result.h's Estimate). */
export interface Estimate {
  /** The value; NaN where it wasn't computed. */
  value: number;
  /** An estimate of the value's absolute error; Infinity where none could be made. */
  error: number;
  /** Whether the value can be used: only ok is a value to rely on. */
  status: Status;
}

/** A face's area and perimeter (Oracle's face), how the area was computed and why it may still be wrong. */
export interface FaceMeasure {
  /** In the model's units squared; its error the quadrature's plus `boundary` where that's known. */
  area: Estimate;
  /** Every edge of every edge loop, a seam twice. */
  perimeter: Estimate;
  /** How the area was computed. */
  method: Method;
  /** Why the area may be wrong although computed (oracle.h's Flag). */
  flags: OracleFlag[];
  /** The largest distance of a loop's point from the surface over the loops' size (closed forms only; else NaN). */
  offSurface: number;
  /**
   * How far the area can be off for its loops' p-curves not being their edges' curves (oracle.h's
   * FaceMeasure::boundary): the sum over the uses of the p-curve's deviation from the curve (given: measured by the
   * p-curve's own parameter; healed: the analysis's; projected: the projection's error) times the edge's length; 0 on
   * closed forms; NaN where it couldn't be had.
   * Included in area.error where it's known (where it's NaN, area.error is the quadrature's alone and trusted()
   * refuses the face).
   */
  boundary: number;
  /** Why the area is unsupported or failed, where it is (ORACLE_WHY_WORDS its words). */
  why?: OracleWhy;
}

/**
 * A measure to rely on: computed, no flags but projectedBoundary, edgesPlaced and winds (computed: its seam's term
 * taken), its boundary's error known, its error (the boundary's included) within `relative` of its value (oracle.h's
 * trusted). What users see is the value and its error, with the flags no estimate covers said beside them.
 */
export function trusted(m: FaceMeasure, relative = 1e-6): boolean {
  return m.area.status === 'ok'
    && m.flags.every((f) => f === 'projectedBoundary' || f === 'edgesPlaced' || f === 'winds')
    && Number.isFinite(m.boundary)
    && m.area.error <= relative * m.area.value;
}

type OracleFactory = (opts: {
  instantiateWasm: (imports: WebAssembly.Imports, done: (i: WebAssembly.Instance) => void) => object;
  print: (text: string) => void;
  printErr: (text: string) => void;
}) => Promise<unknown>;

/** Where `init` gets its module; the glue and the module must come from the same build. */
export interface OracleInitOptions {
  /** The Emscripten glue: its factory (the .mjs's default export), or its URL. Default dist/cad_oracle.mjs. */
  glue?: OracleFactory | URL | string;
  /** The module: its bytes, its URL, or compiled. Default dist/cad_oracle.wasm. */
  wasm?: BufferSource | URL | string | WebAssembly.Module;
  /**
   * Which build answers: 'wasm', the WebAssembly module; 'native', the Node-API binding for this platform (build.sh
   * native: dist/cad_oracle-<platform>-<arch>.node; Node only), and where it can't be loaded the WebAssembly module,
   * the loaded module saying why (`nativeUnavailable`). Unset: the binding where its file exists in Node and no
   * `wasm` or `glue` is given, else the module, saying why only of a binding there (or a `native` file given) that
   * failed to load or is of another API version. A native crash ends the process, where the module's trap throws.
   */
  runAs?: 'native' | 'wasm';
  /** The native binding's file, in place of dist's for this platform (where the binding is tried). */
  native?: string | URL;
}

/** A loaded module: pass it to Oracle (one module serves any number of models). */
export interface OracleModule {
  /** The build's C API, for this layer's use. */
  readonly core: OracleCore;
  /** Which build it is. */
  readonly ranAs: 'native' | 'wasm';
  /** Why the native binding, tried, isn't the one loaded; absent where it is, or it wasn't worth saying. */
  readonly nativeUnavailable?: NativeUnavailable;
}

async function fetchBytes(url: URL): Promise<BufferSource> {
  if (url.protocol === 'file:') return (await import('node:fs/promises')).readFile(url);
  return new Uint8Array(await (await fetch(url)).arrayBuffer());
}

let defaultModule: Promise<OracleModule> | undefined;
/** The thread's first init's load, cleared where it fails: what a plain init() answers once there is one. */
let first: Promise<OracleModule> | undefined;

/**
 * Loads the module: a host's glue and wasm (a bundler's URLs, bytes, a compiled module), or the package's dist/ by
 * default, that one loaded once and shared. A plain init() (no options) answers the thread's first module, whatever
 * options loaded it, so code that loads its module plainly (kerne-workers' workers) follows the build its host chose
 * by loading first; only where nothing was loaded yet is it the default. A plain init() while the first load is still
 * pending waits for it, and fails where it fails.
 */
export function init(opts?: OracleInitOptions): Promise<OracleModule> {
  const plain = opts === undefined || (opts.glue === undefined && opts.wasm === undefined
    && opts.runAs === undefined && opts.native === undefined);
  if (plain && first) return first;
  const p = plain ? defaultModule ??= load({}).catch((e) => {
    defaultModule = undefined;
    throw e;
  }) : load(opts);
  if (first) return p;
  const f: Promise<OracleModule> = p.catch((e) => {
    if (first === f) first = undefined;
    throw e;
  });
  return first = f;
}

/**
 * Whether `init(options)` tries the native binding: runAs 'native', or runAs unset with no module or glue given
 * (a caller passing either means the WebAssembly module).
 */
const triesNative = (o: OracleInitOptions) => o.runAs === 'native'
  || o.runAs === undefined && o.wasm === undefined && o.glue === undefined;

async function load(opts: OracleInitOptions): Promise<OracleModule> {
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
  const glueUrl = glue === undefined ? new URL('../dist/cad_oracle.mjs', import.meta.url).href : String(glue);
  const factory = typeof glue === 'function' ? glue : (await import(glueUrl)).default as OracleFactory;
  const module = wasm instanceof WebAssembly.Module ? wasm : await WebAssembly.compile(
    wasm !== undefined && typeof wasm !== 'string' && !(wasm instanceof URL) ? wasm
      : await fetchBytes(wasm === undefined ? new URL('../dist/cad_oracle.wasm', import.meta.url) : new URL(wasm)));
  let fail!: (e: unknown) => void;
  const failed = new Promise<never>((_, reject) => (fail = reject));
  const exports = (await Promise.race([factory({
    instantiateWasm: (imports, done) => {
      WebAssembly.instantiate(module, imports).then(done, fail);
      return {};
    },
    print: () => {},
    printErr: () => {},
  }), failed])) as OracleExports;
  const version = exports._co_api_version;
  if (typeof version !== 'function') throw new OracleError('module', { missing: 'co_api_version' });
  const have = version();
  if (have !== API_VERSION) throw new OracleError('module', { version: { have, want: API_VERSION } });
  return { core: wasmCore(exports), ranAs: 'wasm', ...(nativeUnavailable ? { nativeUnavailable } : {}) };
}

/** How an Oracle measures and classifies, fixed for its life (oracle.h's Options). */
export interface OracleOptions {
  /** The quadrature's relative tolerance on each edge's and loop's integral (default oracle.h's, 1e-10). */
  relTol?: number;
  /**
   * classify and shellSide: a second usable ray must agree with the first, else the point is unknown (oracle.h's
   * checkSecondRay; for checks: a disagreement is a fault in the line's search or the faces' classification).
   */
  checkSecondRay?: boolean;
  /**
   * The model's analysis (cad-brep's, as healing gives it; its hash the model's: the caller pairs them): the
   * deviations of the p-curves healing made, which FaceMeasure.boundary takes instead of measuring them.
   */
  analysis?: { buffer: ArrayBuffer } | ArrayBuffer | Uint8Array;
  /**
   * Whether the face API projects the loops' coedges without p-curves (default true: oracle.h's
   * Options::projectMissing). False: a face with such a coedge gets no area (status not ok), the projections' cost
   * spared.
   */
  projectMissing?: boolean;
  /**
   * Projections of coedges without p-curves made elsewhere (oracle.h's Options::projections: tess-kerne's, its
   * result's), which the face API takes in place of its own, whatever projectMissing says.
   */
  projections?: Float64Array;
  /**
   * Above 0 (oracle.h's Options::refuseRelative): a free-form face whose boundary's error alone is past this fraction
   * of an upper estimate of its area isn't integrated (area NaN, error Infinity, why "the boundary's error past the
   * limit"): trusted() at that fraction would refuse it anyway.
   */
  refuseRelative?: number;
}

/** co_face's out[0..9] and its why as a FaceMeasure. */
function faceMeasure(o: Float64Array, why: number): FaceMeasure {
  const w = whyOf(why);
  return { area: { value: o[0]!, error: o[1]!, status: STATUS[o[2]!]! },
    perimeter: { value: o[3]!, error: o[4]!, status: STATUS[o[5]!]! }, method: METHOD[o[6]!]!,
    flags: flagsOf(o[7]!), offSurface: o[8]!, boundary: o[9]!, ...(w ? { why: w } : {}) };
}

/** A FaceMeasure's flag bits (the module's) as their names, in FLAGS' order. */
export const flagsOf = (bits: number) => (Object.keys(FLAGS) as OracleFlag[]).filter((k) => bits & FLAGS[k]);

/** One monomial's moments over a face: the integral of (p - c)^exponent n_j for j = x, y, z. */
export interface Moment {
  /** The monomial's exponents of x, y and z. */
  exponent: [number, number, number];
  /** Its integrals against the normal's x, y and z components. */
  n: [Estimate, Estimate, Estimate];
}

/** The largest degree faceMoments takes (co_face_moments). */
export const MAX_MOMENT_DEGREE = 4;

/** A point or vector: x, y, z in the model's units. */
export type Vec3 = [number, number, number];

/** oracle.h's PointClass: a point against a closed shell by parity. */
export interface PointClass {
  /** inside or outside by the deciding ray's crossings; on, within the shell's tolerance; unknown, no ray decided. */
  side: 'inside' | 'outside' | 'on' | 'unknown';
  /** Why on or unknown, where it is. */
  why?: OracleWhy;
  /** The deciding ray (from the point, along direction, for length) and its crossings; absent where none decided. */
  ray?: { direction: Vec3; length: number; crossings: number };
  /** Rays tried, and those set aside, by why. */
  tried: number;
  /**
   * The rays set aside, by why: meeting a face's boundary, touching a surface (tangency) or lying in one (overlap),
   * the line's search out of budget, or a crossing too near the point.
   */
  rejected: { boundary: number; tangency: number; overlap: number; budget: number; near: number };
  /** A second usable ray counted and agreeing (OracleOptions.checkSecondRay). */
  checked: boolean;
}

/** oracle.h's ShellSide for one face: which side of its closed shell a point just outside the face lies on. */
export interface FaceSide {
  /**
   * outside: the face's normal (its sense applied) points out of the shell; inside: into it (rightly so for a void's
   * faces); unknown: it couldn't be told.
   */
  side: 'outside' | 'inside' | 'unknown';
  /** Why unknown, where it is (ORACLE_WHY_WORDS its words). */
  why?: OracleWhy;
  /** The point inside the face (well inside, else in at its tolerance). */
  from: Vec3;
  /** `from` moved `eps` along the face's normal. */
  point: Vec3;
  /** How far `point` is moved off the face. */
  eps: number;
  /** `point` against the shell. */
  classified: PointClass;
}

const SIDE = ['inside', 'outside', 'on', 'unknown'] as const;
const FACE_SIDE = ['outside', 'inside', 'unknown'] as const;
function pointClass(o: Float64Array, why: number): PointClass {
  const tried = o[6]!, crossings = o[5]!;
  const side = SIDE[o[0]!]!, w = whyOf(why);
  return { side, ...(w ? { why: w } : {}),
    ...(side === 'inside' || side === 'outside' ? { ray: { direction: [o[1]!, o[2]!, o[3]!] as Vec3, length: o[4]!,
      crossings } } : {}),
    tried, rejected: { boundary: o[7]!, tangency: o[8]!, overlap: o[9]!, budget: o[10]!, near: o[11]! },
    checked: o[12]! !== 0 };
}

/**
 * A mesh as judgeMesh reads it (cad-scene's TessellationResult has it): positions relative to `origin`, three indices
 * a triangle, each face's triangles a range of the indices (`start`, `count`) with its face's id.
 */
export interface JudgedMesh {
  /** What the positions are relative to (x, y, z). */
  readonly origin: ArrayLike<number>;
  /** Three numbers a vertex. */
  readonly positions: Float32Array;
  /** Three vertex indices a triangle. */
  readonly indices: Uint32Array;
  /** Each face's triangles: its id (null: none, not judged) and its range of the indices. */
  readonly faces: readonly { readonly entityId: number | null; readonly start: number; readonly count: number }[];
}

/**
 * judgeMesh's answer: per face in the mesh's order, its id, crit-distance's value (`deviation`, mm) and crit-angle's
 * (`normalAngle`, radians), NaN where not judged; the samples, the feet tried locally, the global searches in a window
 * round a failed local foot's seed and over the surface's domain, the boundary test's steps, and the rectangles those
 * windows' searches and the domain's examined (their work), over every face; and why the angle went unjudged where it
 * did (`skips`: triangles of no area, triangles with a corner at a pole or apex, samples of thin triangles within
 * 90 deg, samples whose normal the surface refused, samples of thin triangles on an uncertain side of 90 deg), and
 * each face's samples of uncertain side (`uncertain`); the corners taken at their feet for their facets by an edge's
 * or a vertex's tolerance past the part's (`allowed`) and the work of finding them (`allowanceWork`).
 */
export interface MeshJudgement {
  /** Each face's id, in the mesh's order. */
  entityId: Uint32Array;
  /** Each face's worst distance from its surface found (crit-distance, mm); NaN where not judged. */
  deviation: Float64Array;
  /** Each face's worst angle between a facet and the surface's normal (crit-angle, radians); NaN where not judged. */
  normalAngle: Float64Array;
  /** Each face's samples on an uncertain side of 90 degrees. */
  uncertain: Float64Array;
  /**
   * Each face's triangles the crit-angle rule leaves out of its angle (cad-geom's facet_rule.h: below the floor, at a
   * pole or an apex, by a fold, a fold's sliver, unresolved, loose, or thin and of uncertain side), counted apart.
   */
  angleExcluded: Float64Array;
  /** The samples judged, over every face. */
  samples: number;
  /** The feet tried locally, from each sample's seed. */
  local: number;
  /** The searches in a window round a failed local foot's seed. */
  windowed: number;
  /** The searches over the surface's whole domain. */
  global: number;
  /** The boundary test's steps. */
  boundaryWork: number;
  /** The rectangles the windows' searches examined. */
  windowRects: number;
  /** The rectangles the domain's searches examined. */
  globalRects: number;
  /** The corners taken at their feet for their facets by an edge's or a vertex's tolerance past the part's. */
  allowed: number;
  /** The work of finding those corners. */
  allowanceWork: number;
  /** The samples or triangles whose angle went unjudged, by why. */
  skips: { degenerate: number; singular: number; thin: number; noNormal: number; uncertain: number };
}

/** A mesh's edges as judgeEdges reads them (cad-scene's TessellationResult has them, edges asked for). */
export interface JudgedEdges {
  /** The part's origin, which the points are relative to. */
  readonly origin: ArrayLike<number>;
  /** Every polyline's points, concatenated, 3 floats each. */
  readonly edgePositions: Float32Array;
  /** Each polyline: its edge's id (null: none, not judged) and its range of the points (in points). */
  readonly edges: readonly { readonly entityId: number | null; readonly start: number; readonly count: number }[];
}

/**
 * judgeEdges' answer: a row per edge id the polylines have (not null), in the order each first comes, a split edge's
 * polylines as one: crit-edge-distance's value (`deviation`, mm, the worst over its polylines; NaN where not judged:
 * no 3D curve, no parameters, a polyline of fewer than two points, or no edge of that id or several), its chords
 * (`segments`) and its tolerance (the largest of its own, its vertices' and the part's; NaN without an edge); the
 * samples and the work of the distances (edgeDistance's starts and steps that came nearer), over every edge.
 */
export interface EdgeJudgement {
  /** Each edge's id. */
  entityId: Uint32Array;
  /** Each edge's worst distance of its polylines from its 3D curve found (mm); NaN where not judged. */
  deviation: Float64Array;
  /** Each edge's chords judged. */
  segments: Uint32Array;
  /** Each edge's tolerance (mm). */
  tolerance: Float64Array;
  /** The samples judged, over every edge. */
  samples: number;
  /** The distances' work, over every edge. */
  work: number;
}

/** The oracle of one model: its own copy of the buffer in the module, until dispose. */
export class Oracle {
  private readonly c: OracleCore;
  private h: number;

  constructor(module: OracleModule, buffer: ArrayBuffer | ArrayBufferView, opts: OracleOptions = {}) {
    this.c = module.core;
    const bytes = buffer instanceof ArrayBuffer ? new Uint8Array(buffer)
      : new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    const a = opts.analysis === undefined ? undefined : opts.analysis instanceof Uint8Array ? opts.analysis
      : new Uint8Array(opts.analysis instanceof ArrayBuffer ? opts.analysis : opts.analysis.buffer);
    const pr = opts.projections?.length ? Float64Array.from(opts.projections) : undefined;
    // co_model_new owns a copy of the bytes from here on, freed even where it isn't a model; the analysis and the
    // projections are read, then ours.
    this.h = this.call('model_new', { owned: bytes }, bytes.length, opts.relTol ?? 0, { in: a }, a?.length ?? 0,
      (opts.projectMissing === false ? 1 : 0) | (opts.checkSecondRay ? 2 : 0), { in: pr }, pr?.length ?? 0,
      opts.refuseRelative ?? 0);
    if (this.h < 0) throw new BrepFormatError('refused', { reader: 'cad-oracle' });
  }

  /** The build's co_<name> called; OracleError 'module' where it has none. */
  private call(name: string, ...args: CoreArg[]): number {
    if (!this.c.has(name)) throw new OracleError('module', { missing: `co_${name}` });
    return this.c.call(name, ...args);
  }

  /** An Oracle on the default module (init()). */
  static async of(buffer: ArrayBuffer | ArrayBufferView, opts: OracleOptions = {}): Promise<Oracle> {
    return new Oracle(await init(), buffer, opts);
  }

  /**
   * Frees the model's copy in the module; using the Oracle after throws OracleError `disposed`. Calling it twice is
   * fine.
   */
  dispose(): void {
    if (this.h >= 0) this.call('model_free', this.h);
    this.h = -1;
  }
  /** dispose, for `using`. */
  [Symbol.dispose](): void { this.dispose(); }
  // WebKit (Safari, every iOS browser) has no Symbol.dispose: bundlers lower `using` to a helper that falls back to
  // Symbol.for('Symbol.dispose') there, where the method above is keyed "undefined" and every `using` would throw
  // "Object is not disposable". So the fallback key gets the method too.
  static {
    if (Symbol.dispose === undefined) {
      Object.defineProperty(this.prototype, Symbol.for('Symbol.dispose'), { configurable: true, writable: true,
        value(this: Oracle) { this.dispose(); } });
    }
  }

  private live(): number {
    if (this.h < 0) throw new OracleError('disposed', {});
    return this.h;
  }

  /** Edge row `edge`'s length (oracle.h's edgeLength). */
  edgeLength(edge: number): Estimate {
    const o = new Float64Array(3);
    this.call('edge_length', this.live(), edge, { out: o });
    return { value: o[0]!, error: o[1]!, status: STATUS[o[2]!]! };
  }

  /**
   * Face row `face`'s moments about `center` (oracle.h's faceIntegral): for every monomial (p - c)^(a, b, c) of
   * degree at most `degree` (by degree, then a, then b, descending), its integral times each component of the area
   * vector n (the face's sense applied). Over a closed shell's faces: the volume is the sum of (x n_x + y n_y + z n_z)
   * / 3 over the degree-1 monomials, a first moment x^2 n_x / 2, and so on (the divergence theorem). Unsupported
   * where the area is.
   */
  faceMoments(face: number, opts: { center?: [number, number, number]; degree?: number } = {}): Moment[] {
    const [cx, cy, cz] = opts.center ?? [0, 0, 0], degree = opts.degree ?? 1;
    if (!Number.isInteger(degree) || degree < 0 || degree > MAX_MOMENT_DEGREE) {
      throw new OracleError('degree', { degree });
    }
    const exponents: [number, number, number][] = [];
    for (let t = 0; t <= degree; t++)
      for (let a = t; a >= 0; a--)
        for (let b = t - a; b >= 0; b--) exponents.push([a, b, t - a - b]);
    const o = new Float64Array(9 * exponents.length);
    this.call('face_moments', this.live(), face, cx, cy, cz, degree, { out: o });
    const at = (k: number): Estimate => ({ value: o[3 * k]!, error: o[3 * k + 1]!, status: STATUS[o[3 * k + 2]!]! });
    return exponents.map((exponent, m) => ({ exponent, n: [at(3 * m), at(3 * m + 1), at(3 * m + 2)] }));
  }

  /**
   * Face row `face`'s flux of p - c by components: the integrals of (p - c)_j n_j, j = x, y, z (co_face_flux), the
   * three of faceMoments' degree 1 a volume needs (a closed shell's signed volume their sum over its faces / 3),
   * integrated alone, so cheaper.
   */
  faceFlux(face: number, center: [number, number, number] = [0, 0, 0]): [Estimate, Estimate, Estimate] {
    const o = new Float64Array(9);
    this.call('face_flux', this.live(), face, center[0], center[1], center[2], { out: o });
    const at = (k: number): Estimate => ({ value: o[3 * k]!, error: o[3 * k + 1]!, status: STATUS[o[3 * k + 2]!]! });
    return [at(0), at(1), at(2)];
  }

  /** Point `p` against closed shell row `shell` by rays (oracle.h's classify). */
  classify(shell: number, p: Vec3): PointClass {
    const o = new Float64Array(13), why = new Int32Array(1);
    this.call('classify', this.live(), shell, p[0], p[1], p[2], { out: o }, { out: why });
    return pointClass(o, why[0]!);
  }

  /**
   * Which side of closed shell row `shell` a point just outside face row `face` lies on, eps along its normal (its
   * sense applied; negative: against it; at least 10 x the face's tolerance, less taken as that) from a point well
   * inside it (oracle.h's shellSide).
   */
  shellSide(shell: number, face: number, eps: number): FaceSide {
    // (The side's why, then the classified point's.)
    const v = new Float64Array(21), whys = new Int32Array(2);
    this.call('shell_side', this.live(), shell, face, eps, { out: v }, { out: whys });
    const why = whyOf(whys[0]!);
    return { side: FACE_SIDE[v[0]!]!, ...(why ? { why } : {}), from: [v[1]!, v[2]!, v[3]!],
      point: [v[4]!, v[5]!, v[6]!], eps: v[7]!, classified: pointClass(v.subarray(8), whys[1]!) };
  }

  /**
   * Body row `body`'s shells nested (oracle.h's nesting): per shell of the body, the index among them of the smallest
   * holding it, -1 for none, -2 where it can't be told (an open shell, a point unknown against another).
   */
  nesting(body: number): number[] {
    for (let room = 8; ; room *= 4) {
      const o = new Int32Array(room);
      const n = this.call('nesting', this.live(), body, { out: o }, room);
      if (n < 0) return [];
      if (n <= room) return Array.from(o.subarray(0, n));
    }
  }

  /**
   * A mesh judged against the model, face by face (oracle.h's judgeFace and FaceJudgement), `deflection` the linear
   * deflection it was made for and `angle` the angular one (radians; absent, none: no loose corners left out): per face
   * of `mesh.faces`, in order, crit-distance's and crit-angle's values (NaN where not judged: no triangles, no surface,
   * nothing resolved, or no face of that id or several), each the worst at its samples (a lower bound on the mesh's
   * worst), except that a distance within the deflection may overstate where a sample's local foot landed on a
   * farther part of the surface; and the work, summed over the faces. `exact`: every foot by the search over the
   * surface's domain (no local foot or window), so no distance overstates, at a search's work per sample (for
   * re-checking a few faces). Faces with no id aren't judged.
   */
  judgeMesh(mesh: JudgedMesh, deflection: number, angle?: number, opts: { exact?: boolean } = {}): MeshJudgement {
    const n = mesh.faces.length, ix = mesh.indices;
    for (let f = 0; f < n; f++) {
      const { start, count } = mesh.faces[f]!;
      if (start < 0 || count < 0 || start + count > ix.length) {
        throw new OracleError('faceRange', { face: f, start, count, indices: ix.length });
      }
    }
    const nv = Math.floor(mesh.positions.length / 3);
    const positions = mesh.positions.length === 3 * nv ? mesh.positions : mesh.positions.subarray(0, 3 * nv);
    const F = new Uint32Array(3 * n), O = new Float64Array(OUT * n);
    for (let f = 0; f < n; f++) {
      const g = mesh.faces[f]!;
      F[3 * f] = g.entityId ?? 0, F[3 * f + 1] = g.start, F[3 * f + 2] = g.entityId === null ? 0 : g.count;
    }
    const [ox, oy, oz] = [mesh.origin[0]!, mesh.origin[1]!, mesh.origin[2]!];
    this.call('judge_mesh', this.live(), { in: positions }, nv, ox, oy, oz, { in: ix }, ix.length, { in: F }, n,
      deflection, angle ?? NaN, opts.exact ? 1 : 0, { out: O });
    const out: MeshJudgement = { entityId: new Uint32Array(n), deviation: new Float64Array(n),
      normalAngle: new Float64Array(n), uncertain: new Float64Array(n), angleExcluded: new Float64Array(n),
      samples: 0, local: 0, windowed: 0, global: 0,
      boundaryWork: 0, windowRects: 0, globalRects: 0, allowed: 0, allowanceWork: 0,
      skips: { degenerate: 0, singular: 0, thin: 0, noNormal: 0, uncertain: 0 } };
    // (A value not judged comes as NaN; the judged bits say the same.)
    for (let f = 0; f < n; f++) {
      out.entityId[f] = mesh.faces[f]!.entityId ?? 0;
      const at = OUT * f;
      out.deviation[f] = O[at]!, out.normalAngle[f] = O[at + 1]!;
      out.samples += O[at + 3]!, out.local += O[at + 4]!, out.windowed += O[at + 5]!;
      out.global += O[at + 6]!, out.boundaryWork += O[at + 7]!;
      out.windowRects += O[at + 8]!, out.globalRects += O[at + 9]!;
      out.skips.degenerate += O[at + 10]!, out.skips.singular += O[at + 11]!, out.skips.thin += O[at + 12]!;
      out.skips.noNormal += O[at + 13]!, out.skips.uncertain += O[at + 14]!, out.uncertain[f] = O[at + 14]!;
      out.allowed += O[at + 15]!, out.allowanceWork += O[at + 16]!, out.angleExcluded[f] = O[at + 17]!;
    }
    return out;
  }

  /**
   * A mesh's edges' polylines judged against the model, each against its edge's 3D curve (oracle.h's judgeEdge and
   * EdgeJudgement): a row per edge id (EdgeJudgement). Polylines with no id aren't judged.
   */
  judgeEdges(mesh: JudgedEdges): EdgeJudgement {
    const n = mesh.edges.length, ep = mesh.edgePositions, np = Math.floor(ep.length / 3);
    for (let k = 0; k < n; k++) {
      const { start, count } = mesh.edges[k]!;
      if (start < 0 || count < 0 || start + count > np) {
        throw new OracleError('edgeRange', { edge: k, start, count, points: np });
      }
    }
    // Rows: each id's place, in the order it first comes (the polylines sorted by id then place, typed: a part's
    // edges can outgrow a Map).
    let withId = 0;
    for (const e of mesh.edges) if (e.entityId !== null) withId++;
    const order = new Uint32Array(withId);
    for (let k = 0, j = 0; k < n; k++) if (mesh.edges[k]!.entityId !== null) order[j++] = k;
    const idOf = (k: number) => mesh.edges[k]!.entityId!;
    order.sort((a, b) => idOf(a) - idOf(b) || a - b);
    const rowOf = new Uint32Array(n), firsts: number[] = [];
    for (let j = 0; j < withId; j++) if (j === 0 || idOf(order[j]!) !== idOf(order[j - 1]!)) firsts.push(order[j]!);
    const byFirst = Uint32Array.from(firsts).sort();
    const m = byFirst.length, place = new Uint32Array(n);
    for (let i = 0; i < m; i++) place[byFirst[i]!] = i;
    for (let j = 0, first = 0; j < withId; j++) {
      if (j === 0 || idOf(order[j]!) !== idOf(order[j - 1]!)) first = order[j]!;
      rowOf[order[j]!] = place[first]!;
    }
    const out: EdgeJudgement = { entityId: Uint32Array.from(byFirst, idOf), deviation: new Float64Array(m).fill(NaN),
      segments: new Uint32Array(m), tolerance: new Float64Array(m).fill(NaN), samples: 0, work: 0 };
    const F = new Uint32Array(3 * n), O = new Float64Array(EDGE_OUT * n);
    for (let k = 0; k < n; k++) {
      const e = mesh.edges[k]!;
      F[3 * k] = e.entityId ?? 0, F[3 * k + 1] = e.start, F[3 * k + 2] = e.entityId === null ? 0 : e.count;
    }
    this.call('judge_edges', this.live(), { in: ep.length === 3 * np ? ep : ep.subarray(0, 3 * np) }, np,
      mesh.origin[0]!, mesh.origin[1]!, mesh.origin[2]!, { in: F }, n, { out: O });
    // (An id on no edge row or several: every polyline of it unjudged, its deviation and tolerance NaN.)
    for (let k = 0; k < n; k++) {
      const id = mesh.edges[k]!.entityId;
      if (id === null) continue;
      const i = rowOf[k]!, at = EDGE_OUT * k;
      out.tolerance[i] = O[at + 1]!;
      if (O[at + 2]! & 1) {
        out.deviation[i] = Number.isNaN(out.deviation[i]!) ? O[at]! : Math.max(out.deviation[i]!, O[at]!);
      }
      out.segments[i] = out.segments[i]! + O[at + 3]!, out.samples += O[at + 4]!, out.work += O[at + 5]!;
    }
    return out;
  }

  /** Face row `face`'s area, perimeter and flags (oracle.h's face). */
  face(face: number): FaceMeasure {
    const o = new Float64Array(10), why = new Int32Array(1);
    this.call('face', this.live(), face, { out: o }, { out: why });
    return faceMeasure(o, why[0]!);
  }

  /**
   * face(face), with faceFlux(face, center) where it comes with the area's pass (oracle.h's face with an integrand):
   * on a free-form face one pass for both, about half their cost, the flux the same bits as faceFlux's (the area could
   * differ from face(face)'s in the last place; on the corpus it doesn't). Elsewhere the measure alone, no flux.
   */
  faceAndFlux(face: number, center: [number, number, number] = [0, 0, 0]):
    { measure: FaceMeasure; flux?: [Estimate, Estimate, Estimate] } {
    const o = new Float64Array(20), why = new Int32Array(1);
    this.call('face_and_flux', this.live(), face, center[0], center[1], center[2], { out: o }, { out: why });
    const at = (k: number): Estimate => ({ value: o[10 + 3 * k]!, error: o[11 + 3 * k]!,
      status: STATUS[o[12 + 3 * k]!]! });
    const measure = faceMeasure(o, why[0]!);
    return o[19] ? { measure, flux: [at(0), at(1), at(2)] } : { measure };
  }
}
export { AREA_ORACLE_ID, areaOracle, JUDGE_PROJECT, JUDGE_PROJECT_BARE, JUDGE_REL_TOL, JUDGE_RELATIVE, type JudgedArea,
  meshJudge, type ModelLike } from './judge.ts';
export { shellBox, type ShellModel, shellVolumes, type ShellVolume, type ShellVolumeWhy, shellVolumeWhyWords,
  solidShells } from './shells.ts';
