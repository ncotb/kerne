// Mesh triage's targets (the package's README.md): what each consumer tolerates of a face's mesh, criterion by
// criterion, as warn and error levels (multiples of the criterion's true limit), the meshing limits asked of the
// backends and when the fallback is asked; classify, which classes a face's triage record (records.ts) under a
// target; and chooseFace, the choice between two backends' meshes of a face by their classes (the same README).
// The one place the levels are defined.

import type { BrepData } from '@ncotb/cad-brep';
import { AREA, CHECK, hasValue, ORIENTATION } from './records.ts';
import type { FaceRecords } from './tessellator.ts';

/** A target's name: the purpose a mesh is made for. */
export type TargetName = 'rendering' | 'manufacturing' | 'analysis';
/** Every target's name. */
export const TARGET_NAMES: readonly TargetName[] = ['rendering', 'manufacturing', 'analysis'];

/** The criteria, in the package's README.md's order (the tie-break's too). */
export type Criterion = 'crit-complete'
  | 'crit-manifold'
  | 'crit-oriented'
  | 'crit-area'
  | 'crit-distance'
  | 'crit-edge-distance'
  | 'crit-angle'
  | 'crit-turned'
  | 'crit-folds'
  | 'crit-smallest-angle'
  | 'crit-longest-edge'
  | 'crit-triangles'
  | 'crit-degenerate'
  | 'crit-self-intersection';
/** Every criterion, in the package's README.md's order, which compareFaces's tie-break follows. */
export const CRITERIA: readonly Criterion[] = [
  'crit-complete',
  'crit-manifold',
  'crit-oriented',
  'crit-area',
  'crit-distance',
  'crit-edge-distance',
  'crit-angle',
  'crit-turned',
  'crit-folds',
  'crit-smallest-angle',
  'crit-longest-edge',
  'crit-triangles',
  'crit-degenerate',
  'crit-self-intersection',
];

/**
 * A face's class under one criterion: within its limit, warned of, in error; `unchecked` where it wasn't measured or
 * can't be, `unverified` where the reference to judge it by is missing (the oracle's area, the part's size, an
 * expected count). Unchecked and unverified don't make a face's overall class worse.
 */
export type FaceClass = 'pass' | 'warn' | 'error' | 'unchecked' | 'unverified';

/**
 * A criterion's levels: past `warn` times its true limit a face is warned of, past `error` times it the face's mesh
 * is an error; absent, never. Criteria without a magnitude (crit-complete, crit-manifold, crit-oriented, crit-turned,
 * crit-degenerate) are past their limit or not: a level of 1. crit-area's and crit-folds' error is a fraction of
 * the face's area (`errorFraction`) where the target sets one, else their true limit; crit-folds' warning too
 * (`warnFraction`: a fold covering no more is passed).
 */
export interface Level {
  /** Warned of past this multiple of the true limit; absent, never. */
  warn?: number;
  /** In error past this multiple of the true limit; absent, never. */
  error?: number;
  /** crit-area, crit-folds: in error past this fraction of the face's area, in place of `error`. */
  errorFraction?: number;
  /** crit-folds: warned of only past this fraction of the face's area. */
  warnFraction?: number;
}

/** What one consumer tolerates of a face's mesh, and what it asks of the backends (the package's README.md). */
export interface Target {
  /** Which target it is. */
  name: TargetName;
  /** Each criterion's warn and error levels. */
  levels: Readonly<Record<Criterion, Level>>;
  /**
   * What the target asks of the backends' meshing (the package's README.md: backends are told the true limits):
   * the smallest angle (f's true limit too), the longest edge as a fraction of the part's size (g's; absent: none),
   * elementary faces' size metric's stretch capped from the start and their size held to a multiple of their width,
   * free-form faces' stretch capped from the start, the budgets past which those caps give way, shape flips after
   * meshing, the thin facets' tilt bound; sent in each request (TessellationRequest's minAngle, maxEdge,
   * elementaryStretchCap, elementaryWidthSize, freeFormStretchCap, elementaryStretchBudget, freeFormStretchBudget,
   * flipShape, thinTilt), which
   * backends that can't aim at one ignore. `deflectionFloor`: the linear deflection's floor as a fraction of the
   * part's size (deflectionFor), so a very large part meshes coarser; absent: none.
   */
  meshing: { minAngle: number; maxEdge?: number; elementaryStretchCap?: number; elementaryWidthSize?: number;
    freeFormStretchCap?: number; elementaryStretchBudget?: number; freeFormStretchBudget?: number;
    flipShape?: boolean; thinTilt?: number; deflectionFloor?: number };
  /**
   * Where FallbackTessellator asks the fallback for a part: wherever a primary face is in error under the target
   * (`error`), or wherever one misses any true limit, warned of or in error (`warn`); and wherever the part failed.
   */
  fallbackOn: 'error' | 'warn';
  /** crit-triangles' ceiling, triangles per face: 10M on desktops, 2M on phones and tablets. */
  ceiling: number;
  /**
   * The resources a part may take under it where they differ from the host's defaults: `timeoutMs` a part's meshing
   * in a worker (absent: the pool's, kerne-workers' DEFAULT_TIMEOUT_MS). A host with a lower limit of its own keeps
   * it (targetTimeoutMs). `msPerTriangle`: a part's time limits in a pool's workers raised to this many ms per
   * expected triangle where that's more (tessellateScene's `countExpected` counts them before the part is posted;
   * TessellationRequest's `timeLimit`), so a huge part meshes at the deflection asked; absent, never raised.
   */
  limits?: { timeoutMs?: number; msPerTriangle?: number };
}

const deg = (d: number) => (d * Math.PI) / 180;
const DESKTOP_CEILING = 10_000_000;
/** crit-triangles' floor and multiple: min(ceiling, max(H_FLOOR, H_MULTIPLE x the face's expected count)). */
export const H_FLOOR = 200_000;
/** crit-triangles' multiple of the face's expected count (H_FLOOR's formula). */
export const H_MULTIPLE = 64;
/**
 * Manufacturing's and analysis's `limits.msPerTriangle`: the time a part may take a triangle it's expected to have,
 * twice the slowest seen per expected triangle among parts of 100,000 expected triangles or more (bug29979_firetherm_12
 * #206858: 166,347 expected in 38.3 s of CPU, 0.2305 ms each, healed, meshed under rendering, one worker), for a
 * slower core and a loaded host.
 */
export const MS_PER_EXPECTED_TRIANGLE = 0.461;

// (Rendering: crit-smallest-angle neither warned of nor an error, as thin triangles draw as well as any; its minAngle
// still asked. Its thinTilt 0: no bound on thin facets' tilt, whose refinement can take many times a face's time
// for a few percent of its area; manufacturing and analysis ask 2, tess-kerne's per-face budget limiting its cost.)
const common = { 'crit-complete': { error: 1 }, 'crit-oriented': { warn: 1 }, 'crit-turned': { warn: 1 },
  'crit-triangles': { error: 1 }, 'crit-degenerate': { warn: 1 }, 'crit-self-intersection': {} };
/** The targets, by name: the one place their levels and meshing limits are defined. */
export const TARGETS: Readonly<Record<TargetName, Target>> = {
  rendering: { name: 'rendering', ceiling: DESKTOP_CEILING, fallbackOn: 'error',
    meshing: { minAngle: deg(10), thinTilt: 0, deflectionFloor: 1e-5 },
    levels: { ...common, 'crit-manifold': { warn: 1 }, 'crit-area': { warn: 1, errorFraction: 0.25 },
      'crit-distance': { warn: 1, error: 10 }, 'crit-edge-distance': { warn: 1, error: 10 }, 'crit-angle': { warn: 1 },
      'crit-folds': { warn: 1, warnFraction: 0.001, errorFraction: 0.05 }, 'crit-smallest-angle': {},
      'crit-longest-edge': { warn: 1 } } },
  manufacturing: { name: 'manufacturing', ceiling: DESKTOP_CEILING, fallbackOn: 'error',
    limits: { msPerTriangle: MS_PER_EXPECTED_TRIANGLE },
    meshing: { minAngle: deg(10), elementaryStretchCap: 16, thinTilt: 2 },
    levels: { ...common, 'crit-manifold': { error: 1 }, 'crit-area': { warn: 1, errorFraction: 0.15 },
      'crit-distance': { warn: 1, error: 2 }, 'crit-edge-distance': { warn: 1, error: 2 },
      'crit-angle': { warn: 1, error: 2 },
      'crit-folds': { warn: 1, errorFraction: 0.01 }, 'crit-smallest-angle': { warn: 1 },
      'crit-longest-edge': { warn: 1 } } },
  analysis: { name: 'analysis', ceiling: DESKTOP_CEILING, fallbackOn: 'warn',
    limits: { timeoutMs: 900_000, msPerTriangle: MS_PER_EXPECTED_TRIANGLE },
    meshing: { minAngle: deg(10), maxEdge: 0.05, elementaryStretchCap: 1, elementaryWidthSize: 1, freeFormStretchCap: 1,
      elementaryStretchBudget: 200_000, freeFormStretchBudget: 200_000, flipShape: true, thinTilt: 2 },
    levels: { ...common, 'crit-manifold': { error: 1 }, 'crit-area': { error: 1 },
      'crit-distance': { warn: 1, error: 2 }, 'crit-edge-distance': { warn: 1, error: 2 },
      'crit-angle': { warn: 1, error: 2 },
      'crit-folds': { warn: 1, errorFraction: 0.001 }, 'crit-smallest-angle': { warn: 1, error: 1.5 },
      'crit-longest-edge': { warn: 1, error: 1.5 } } },
};

/**
 * A part's size for the deflection floor: the diagonal of its B-rep vertices' box (finite points; 0 for none), from the
 * model itself, so it follows the model's hash (a cache's key, meshing again) and nothing else.
 */
export function modelSize(model: BrepData): number {
  const p = model.vertex.point, lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  let any = false;
  for (let i = 0; i + 2 < p.length; i += 3) {
    const x = p[i]!, y = p[i + 1]!, z = p[i + 2]!;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
    any = true;
    if (x < lo[0]!) lo[0] = x;
    if (x > hi[0]!) hi[0] = x;
    if (y < lo[1]!) lo[1] = y;
    if (y > hi[1]!) hi[1] = y;
    if (z < lo[2]!) lo[2] = z;
    if (z > hi[2]!) hi[2] = z;
  }
  return any ? Math.hypot(hi[0]! - lo[0]!, hi[1]! - lo[1]!, hi[2]! - lo[2]!) : 0;
}

/**
 * The linear deflection a part is meshed and judged at under `target`: the one asked, or the target's floor
 * (meshing.deflectionFloor x `size`, the part's: modelSize) where that's larger. Every request and judgement under a
 * target takes it from here, so triage judges against the deflection the mesh was made at.
 */
export function deflectionFor(target: Target | undefined, linearDeflection: number, size: number): number {
  const f = target?.meshing.deflectionFloor;
  return f === undefined || !(size > 0) ? linearDeflection : Math.max(linearDeflection, f * size);
}

/**
 * A part's time limit in a worker under `target`, ms: the target's (Target.limits), the host's own (`hostMs`, where it
 * sets one) where lower; undefined where neither sets one (the pool's default). 0 is none, so higher than any.
 */
export function targetTimeoutMs(target: Target | undefined, hostMs?: number): number | undefined {
  const own = target?.limits?.timeoutMs;
  if (own === undefined) return hostMs;
  if (hostMs === undefined || hostMs === 0) return own;
  return Math.min(own, hostMs);
}

/** One criterion's class for a face: with the measured value, its true limit and their ratio where it has them. */
export interface CriterionClass {
  /** The face's class under the criterion. */
  class: FaceClass;
  /** The measured value (a count, an area, a distance in mm, an angle in degrees, the smallest angle in radians). */
  value?: number;
  /** The true limit the value is judged against, in the value's unit. */
  limit?: number;
  /** How far past the limit: the value over the limit (crit-smallest-angle the limit over the value; crit-area and
   * crit-folds the fraction of the area off or folded). */
  ratio?: number;
  /**
   * crit-area unmeasurable: past the limit by an amount not measured (no value, so the choice between two such meshes
   * goes to the next criterion).
   */
  unmeasured?: boolean;
  /** The value the worst at samples (CHECK.sampled): a lower bound on the face's worst. */
  sampled?: boolean;
  /** The value an upper bound on the face's worst (CHECK.bounded). */
  bounded?: boolean;
  /**
   * crit-distance, crit-angle, crit-edge-distance: not applicable (CHECK.notApplicable: no triangles, or no B-rep; an
   * edge without a 3D curve, a face without edges), so passed.
   */
  notApplicable?: boolean;
  /** crit-edge-distance: the face's edge whose value it is classed by (the worst against its limit). */
  edge?: number;
}

/** One face classed under a target (classify). */
export interface FaceClasses {
  /** The face's source id. */
  entityId: number;
  /** Its class under each criterion. */
  criteria: Record<Criterion, CriterionClass>;
  /** The worst of pass, warn and error over the criteria; unchecked and unverified ones don't make it worse. */
  overall: 'pass' | 'warn' | 'error';
}

/**
 * What classify needs besides the record: the request's deflections (crit-distance's and crit-angle's true limits),
 * and crit-triangles' expected counts by face id where triage has them (triagePart); a face without one has no
 * count.
 */
export interface ClassifyContext {
  /** The linear deflection the mesh was made at (deflectionFor's), in mm. */
  linearDeflection: number;
  /** The angular deflection, in radians. */
  angularDeflection: number;
  /** crit-triangles' expected count by face id; absent, or a face missing or at 0: no count. */
  expected?: ReadonlyMap<number, number>;
}

/** A magnitude's class by its ratio to the true limit: past error, past warn, else passed. */
function byRatio(level: Level, ratio: number): FaceClass {
  if (level.error !== undefined && ratio > level.error) return 'error';
  if (level.warn !== undefined && ratio > level.warn) return 'warn';
  return 'pass';
}

/** A criterion without a magnitude, past its limit: its target's worst level for it, else passed. */
const past = (level: Level): FaceClass => (level.error !== undefined ? 'error' : level.warn !== undefined ? 'warn'
  : 'pass');

/**
 * Each face's edge rows of `records.edges` (by face id), for crit-edge-distance; undefined where the records have no
 * edges.
 */
export function edgesByFace(records: FaceRecords): Map<number, number[]> | undefined {
  const e = records.edges;
  if (!e) return undefined;
  const out = new Map<number, number[]>();
  for (let k = 0; k < e.entityId.length; k++) for (let q = e.faceStart[k]!; q < e.faceStart[k + 1]!; q++) {
    const f = e.faceIds[q]!;
    (out.get(f) ?? out.set(f, []).get(f)!).push(k);
  }
  return out;
}

/**
 * crit-edge-distance for a face: its edges' rows (`rows`, of `records.edges`), each against max(d, the edge's
 * tolerance); the face classed by the worst of those with a value; unchecked where none has one but some is measured
 * by nobody or can't be; passed as not applicable where every edge is (no 3D curve), it has none, or no triangles.
 */
function edgeClass(records: FaceRecords, rows: readonly number[] | undefined, triangles: number, level: Level,
  d: number): CriterionClass {
  const e = records.edges;
  if (!e) return triangles > 0 ? { class: 'unchecked' } : { class: 'pass', notApplicable: true };
  if (!triangles) return { class: 'pass', notApplicable: true };
  let worst = -1, ratio = -Infinity, unknown = false;
  for (const k of rows ?? []) {
    const code = e.edgeDeflectionCheck[k]!, v = e.maxEdgeDeflectionMillimeters[k]!;
    if (code === CHECK.notApplicable) continue;
    if (!hasValue(code) || Number.isNaN(v)) { unknown = true; continue; }
    const t = e.tolerance[k]!, x = v / Math.max(d, Number.isFinite(t) ? t : 0);
    if (x > ratio) ratio = x, worst = k;
  }
  if (worst < 0) return unknown ? { class: 'unchecked' } : { class: 'pass', notApplicable: true };
  const code = e.edgeDeflectionCheck[worst]!, t = e.tolerance[worst]!, limit = Math.max(d, Number.isFinite(t) ? t : 0);
  return { class: byRatio(level, ratio), value: e.maxEdgeDeflectionMillimeters[worst]!, limit, ratio,
    edge: e.entityId[worst]!, ...(code === CHECK.sampled ? { sampled: true } : {}),
    ...(code === CHECK.bounded ? { bounded: true } : {}) };
}

/**
 * crit-distance's limit for face row `k` of `records` at deflection `d`: max(d, the face's tolerance, the largest of
 * its edges' tolerances, each its end vertices' too). Where healing grew an edge's or vertex's tolerance to cover a
 * gap, the face's mesh is to close the gap within it, so the face is held to it as well. `byFace`,
 * edgesByFace(records), where the caller asks of many faces (else made here, a pass over the edges).
 */
export function distanceLimit(records: FaceRecords, k: number, d: number,
  byFace = edgesByFace(records)): number {
  const rows = byFace?.get(records.entityId[k]!), et = records.edges?.tolerance;
  let tol = records.tolerance[k]!;
  if (!Number.isFinite(tol)) tol = 0;
  if (et) for (const e of rows ?? []) if (et[e]! > tol) tol = et[e]!;
  return Math.max(d, tol);
}

/**
 * Face row `k` of `records` classed under `target`: each criterion as the package's README.md defines it. `byFace`,
 * edgesByFace(records), where the caller classes many faces (else made here, a pass over the edges).
 */
export function classify(records: FaceRecords, k: number, target: Target, ctx: ClassifyContext,
  byFace = edgesByFace(records)): FaceClasses {
  const L = target.levels;
  const r = <K extends keyof FaceRecords>(name: K) => (records[name] as unknown as ArrayLike<number>)[k]!;
  const c: Partial<Record<Criterion, CriterionClass>> = {};
  const triangles = r('triangles');
  // crit-complete: a warning where only the sliver fill meshed it.
  c['crit-complete'] = { class: triangles > 0 ? (r('filled') ? 'warn' : 'pass') : past(L['crit-complete']),
    value: triangles };
  // crit-manifold: within the face (holes where known) and sewn into its shell (where joined); its non-manifold
  // vertices, within the face and across faces, only where crit-manifold is an error (a mesh we call manifold must be
  // so in its topology for slicers and kernels; a touching vertex doesn't spoil a rendering).
  // Its edges wound against another face's likewise only where it's an error (a face flipped against its neighbours
  // spoils a solid, not a rendering; -1, not measured, counts nothing).
  const strict = L['crit-manifold'].error !== undefined;
  const strictOnly = strict
    ? r('nonManifoldVertices') + r('pinchedVertices') + Math.max(0, r('misorientedAcrossEdges')) : 0;
  const within = r('overusedEdges') + r('misorientedEdges') + Math.max(0, r('holeEdges')) + strictOnly;
  const unsewn = r('unsewnEdges');
  c['crit-manifold'] = within > 0 || unsewn > 0
    ? { class: past(L['crit-manifold']), value: within + Math.max(0, unsewn) }
    : unsewn < 0 ? { class: 'unverified', value: 0 } : { class: 'pass', value: 0 };
  // crit-oriented: a shell turned over by orientResult (fixed, warned of).
  c['crit-oriented'] = { class: r('orientation') === ORIENTATION.turned ? past(L['crit-oriented']) : 'pass' };
  // crit-area: the record's class against the true limit, an error past the target's fraction of the area; an error
  // where it can't be measured (the backend finds the face unsound and the oracle has no area).
  const cls = r('areaClass');
  if (cls === AREA.unverified) c['crit-area'] = { class: 'unverified' };
  else if (cls === AREA.unmeasurable) c['crit-area'] = { class: 'error', unmeasured: true };
  else if (cls === AREA.pass) c['crit-area'] = { class: 'pass', value: r('area'), limit: r('oracleArea') };
  else {
    const a = r('oracleArea'), m = r('area'), off = Math.abs(m - a) / a;
    const lb = L['crit-area'];
    const cl: FaceClass = lb.errorFraction !== undefined ? (off > lb.errorFraction ? 'error' : lb.warn !== undefined
      ? 'warn' : 'pass') : past(lb);
    c['crit-area'] = { class: cl, value: m, limit: a, ratio: off };
  }
  // crit-distance, crit-angle: the backend's own values (tess-kerne's) or the mesh judge's; unchecked where unmeasured
  // or unmeasurable; passed where not applicable (no triangles, which crit-complete judges, or no B-rep). A bound is
  // classed by its value as a measure is (within the limit it proves a pass; past it, conservatively, as if exact).
  const check = (which: 'crit-distance' | 'crit-angle', code: number, value: number, limit: number): CriterionClass => {
    if (code === CHECK.notApplicable) return { class: 'pass', limit, notApplicable: true };
    if (!hasValue(code) || Number.isNaN(value)) return { class: 'unchecked' };
    return { class: byRatio(L[which], value / limit), value, limit, ratio: value / limit,
      ...(code === CHECK.sampled ? { sampled: true } : {}), ...(code === CHECK.bounded ? { bounded: true } : {}) };
  };
  // crit-distance's limit: distanceLimit's.
  const rows = byFace?.get(records.entityId[k]!);
  c['crit-distance'] = check('crit-distance', r('deflectionCheck'), r('maxSurfaceDeflectionMillimeters'),
    distanceLimit(records, k, ctx.linearDeflection, byFace));
  // crit-edge-distance: the face's edges' polylines against their 3D curves.
  c['crit-edge-distance'] = edgeClass(records, rows, triangles, L['crit-edge-distance'], ctx.linearDeflection);
  // (In degrees, the records' unit; the context's deflection in radians.)
  c['crit-angle'] = check('crit-angle', r('surfaceAngleCheck'), r('maxSurfaceAngleDeviationDegrees'),
    ctx.angularDeflection * 180 / Math.PI);
  // crit-turned: turned against the shipped normals.
  const turned = r('turned');
  c['crit-turned'] = turned < 0 ? { class: 'unchecked' }
    : { class: turned > 0 ? past(L['crit-turned']) : 'pass', value: turned };
  // crit-folds: neighbour facets facing away from each other, the folded triangles' share of the face's mesh area, an
  // error past the target's fraction, a warning past its warning's (any fold without one).
  const folds = r('folds'), meshArea = r('area'), share = meshArea > 0 ? r('foldArea') / meshArea : 0;
  if (folds === 0) c['crit-folds'] = { class: 'pass', value: 0 };
  else {
    const lm = L['crit-folds'];
    const warned = lm.warn !== undefined && (lm.warnFraction === undefined || share > lm.warnFraction);
    const cf: FaceClass = lm.errorFraction !== undefined ? (share > lm.errorFraction ? 'error' : warned ? 'warn'
      : 'pass') : past(lm);
    c['crit-folds'] = { class: cf, value: folds, ratio: share };
  }
  // crit-smallest-angle: the ratio the limit over the angle (past 1 where smaller).
  const angle = r('minAngle'), fl = target.meshing.minAngle;
  c['crit-smallest-angle'] = Number.isNaN(angle) ? { class: 'pass' }
    : { class: byRatio(L['crit-smallest-angle'], fl / angle), value: angle, limit: fl, ratio: fl / angle };
  // crit-longest-edge: against the target's fraction of the part's size (none: passed).
  const frac = target.meshing.maxEdge, size = records.partSize, longest = r('longestEdge');
  c['crit-longest-edge'] = frac === undefined ? { class: 'pass', value: longest }
    : !(size > 0) ? { class: 'unverified', value: longest }
    : { class: byRatio(L['crit-longest-edge'], longest / (frac * size)), value: longest, limit: frac * size,
      ratio: longest / (frac * size) };
  // crit-triangles: min(ceiling, max(floor, multiple x expected)); without a count, passed to the floor, an error past
  // the ceiling, unverified between.
  const counted = ctx.expected?.get(records.entityId[k]!);
  const expected = counted !== undefined && counted > 0 ? counted : NaN;
  if (Number.isFinite(expected)) {
    const limit = Math.min(target.ceiling, Math.max(H_FLOOR, H_MULTIPLE * expected));
    c['crit-triangles'] = { class: byRatio(L['crit-triangles'], triangles / limit), value: triangles, limit,
      ratio: triangles / limit };
  } else {
    c['crit-triangles'] = triangles > target.ceiling
      ? { class: past(L['crit-triangles']), value: triangles, limit: target.ceiling }
      : triangles > H_FLOOR ? { class: 'unverified', value: triangles } : { class: 'pass', value: triangles };
  }
  // crit-degenerate: degenerate triangles (dropped and counted).
  const degenerate = r('degenerate');
  c['crit-degenerate'] = { class: degenerate > 0 ? past(L['crit-degenerate']) : 'pass', value: degenerate };
  // crit-self-intersection: not checked.
  c['crit-self-intersection'] = { class: 'unchecked' };
  const criteria = c as Record<Criterion, CriterionClass>;
  const classes = CRITERIA.map((x) => criteria[x].class);
  const overall = classes.includes('error') ? 'error' : classes.includes('warn') ? 'warn' : 'pass';
  return { entityId: records.entityId[k]!, criteria, overall };
}

/** Every face of `records` classed (classify), with the count of faces per criterion and class. */
export function classifyAll(records: FaceRecords, target: Target, ctx: ClassifyContext): {
  faces: FaceClasses[]; counts: Record<Criterion, Record<FaceClass, number>>;
} {
  const byFace = edgesByFace(records);
  const faces = Array.from(records.entityId, (_, k) => classify(records, k, target, ctx, byFace));
  const counts = Object.fromEntries(CRITERIA.map((x) => [x, { pass: 0, warn: 0, error: 0, unchecked: 0,
    unverified: 0 }])) as Record<Criterion, Record<FaceClass, number>>;
  for (const f of faces) for (const x of CRITERIA) counts[x][f.criteria[x].class]++;
  return { faces, counts };
}

/** Each criterion's true limit, as a formula, for describeTarget. */
const FORMULAS: Readonly<Record<Criterion, string>> = {
  'crit-complete': 'complete: the face has triangles (warned of where only the sliver fill meshed it)',
  'crit-manifold': 'manifold: within the face (no edge used 3+ times or twice one way, no hole) and sewn into its '
    + 'shell; where it is an error, no vertex of more than one fan (within the face or across faces)',
  'crit-oriented': 'oriented: a closed shell\'s mesh faces out (turned over where it faces in)',
  'crit-area': 'area: short by more than max(3 % of A, d x P), over by more than max(10 % of A, d x P) (within '
    + 'd x P, 1.5 x its boundary chords\' bulge where measured), A the oracle\'s; an error in every target where '
    + 'the backend finds the face unsound and the oracle has no area',
  'crit-distance': 'distance from the surface: max(d, the face\'s tolerance, its edges\' and their vertices\' '
    + 'tolerances) (unchecked for foreign backends)',
  'crit-edge-distance': 'distance of its edges\' polylines from their curves: max(d, the edge\'s tolerance), the '
    + 'worst of its edges (unchecked where no judge measures them)',
  'crit-angle': 'angle between normals: the angular deflection (unchecked for foreign backends)',
  'crit-turned': 'turned triangles (a facet against its corners\' normals): none',
  'crit-folds': 'folds (neighbour facets, wound consistently, more than 90 degrees apart): none; the smaller '
    + 'triangles\' share of the face\'s mesh area',
  'crit-smallest-angle': 'smallest triangle angle: the target\'s minAngle (the ratio the limit over the angle)',
  'crit-longest-edge': 'longest edge: the target\'s fraction of the part\'s size (partSize), where it sets one',
  'crit-triangles': `triangles per face: min(ceiling, max(${H_FLOOR.toLocaleString('en')}, ${H_MULTIPLE} x the face's `
    + 'expected count))',
  'crit-degenerate': 'degenerate triangles (two corners at one position): none',
  'crit-self-intersection': 'self-intersection: not checked',
};

/** The criteria past their limit or not, without a magnitude. */
const BINARY: ReadonlySet<Criterion> = new Set(['crit-complete', 'crit-manifold', 'crit-oriented', 'crit-turned',
  'crit-degenerate']);

/** A level in words: "warn past 1 x; error past 10 x", "error" (a criterion without a magnitude), "allowed". */
function levelWords(x: Criterion, l: Level): string {
  if (BINARY.has(x)) return l.error !== undefined ? 'error' : l.warn !== undefined ? 'warn' : 'allowed';
  const parts: string[] = [];
  if (l.warnFraction !== undefined) parts.push(`warn past ${100 * l.warnFraction} % of the area`);
  else if (l.warn !== undefined) parts.push(`warn past ${l.warn} x`);
  if (l.errorFraction !== undefined) parts.push(`error past ${100 * l.errorFraction} % of the area`);
  else if (l.error !== undefined) parts.push(`error past ${l.error} x`);
  return parts.length ? parts.join('; ') : x === 'crit-self-intersection' ? 'allowed' : 'never';
}

/** The target's effective settings, a line per criterion with its true limit's formula, and its meshing limits. */
export function describeTarget(t: Target): string {
  const lines = [`target ${t.name}:`];
  for (const x of CRITERIA) lines.push(`  ${x}  ${FORMULAS[x]}: ${levelWords(x, t.levels[x])}`);
  const m = t.meshing;
  lines.push(`  ceiling (crit-triangles): ${t.ceiling.toLocaleString('en')} triangles a face`);
  lines.push(`  meshing limits: smallest angle ${+(m.minAngle * 180 / Math.PI).toFixed(2)} deg`
    + `${m.maxEdge !== undefined ? `, longest edge ${100 * m.maxEdge} % of the part's size` : ''}`
    + `${m.elementaryStretchCap !== undefined ? `, elementary faces' stretch capped at ${m.elementaryStretchCap}`
      : ''}${m.elementaryWidthSize !== undefined ? `, their size at most ${m.elementaryWidthSize} x their width` : ''}`
    + `${m.freeFormStretchCap !== undefined ? `, free-form faces' stretch capped at ${m.freeFormStretchCap}` : ''}`
    + `${m.freeFormStretchBudget ? ` (their own where an even mesh would take over ${m.freeFormStretchBudget} `
      + 'triangles)' : ''}`
    + `${m.flipShape ? ', shape flips' : ''}`
    + `${m.thinTilt === undefined ? '' : `, thin facets' tilt ${m.thinTilt
      ? `at most ${m.thinTilt} x the angle` : 'unbounded'}`}`);
  if (t.limits?.msPerTriangle) {
    lines.push(`  time per part: raised to ${t.limits.msPerTriangle} ms per expected triangle where that's more`);
  }
  lines.push(`  fallback: asked where a face ${t.fallbackOn === 'error' ? 'is in error'
    : 'misses a true limit (warned of or in error)'}, or the part failed`);
  return lines.join('\n') + '\n';
}

/** A class's rank in the choice: passing (or not judged) before warned before in error. */
const rank = (c: FaceClass) => (c === 'error' ? 2 : c === 'warn' ? 1 : 0);

/**
 * Two meshes of one face compared criterion by criterion in CRITERIA's order (the package's README.md's
 * tie-break): by class, then within the class by the measured amount past the limit (the ratio where both have one,
 * else the value: a count of edges, triangles turned or degenerate), the first criterion that differs deciding.
 * Negative where `a` is the better, positive where `b` is, 0 on a full tie. crit-complete's value, the triangle
 * count, is no measure of a passing mesh and isn't compared.
 */
export function compareFaces(a: FaceClasses, b: FaceClasses): number {
  for (const x of CRITERIA) {
    const p = a.criteria[x], q = b.criteria[x];
    const d = rank(p.class) - rank(q.class);
    if (d) return d;
    if (x === 'crit-complete' || rank(p.class) === 0) continue;
    const u = p.ratio !== undefined && q.ratio !== undefined ? [p.ratio, q.ratio]
      : p.value !== undefined && q.value !== undefined ? [p.value, q.value] : undefined;
    if (u && u[0] !== u[1]) return u[0]! - u[1]!;
  }
  return 0;
}

/**
 * Which of a face's two meshes is used (the package's README.md, choosing a mesh): one passing every criterion,
 * the primary's first; else one warned of but in error under none; else, both warned of, the better by compareFaces
 * (the primary's on a tie); else (both in error) `withheld`, which the caller keeps the primary's for and withholds. A
 * face the fallback has no record of is in error there.
 */
export function chooseFace(primary: FaceClasses, fallback: FaceClasses | undefined): 'primary' | 'fallback'
  | 'withheld' {
  if (primary.overall === 'pass') return 'primary';
  if (!fallback) return primary.overall === 'warn' ? 'primary' : 'withheld';
  if (fallback.overall === 'pass') return 'fallback';
  if (primary.overall === 'warn' && fallback.overall === 'warn') return compareFaces(primary, fallback) <= 0
    ? 'primary' : 'fallback';
  if (primary.overall === 'warn') return 'primary';
  return fallback.overall === 'warn' ? 'fallback' : 'withheld';
}

/** Whether a face of the primary's sends the part to the fallback under `target` (Target.fallbackOn). */
export function wantsFallback(f: FaceClasses, target: Target): boolean {
  return f.overall === 'error' || (target.fallbackOn === 'warn' && f.overall === 'warn');
}

/** A target by name, or the target itself. */
export function resolveTarget(t: TargetName | Target): Target {
  return typeof t === 'string' ? TARGETS[t] : t;
}
