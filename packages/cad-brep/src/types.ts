// The B-rep's rows as plain objects: what BrepBuilder takes, in a source's forms, and the decoders (decode.ts) give
// back in the canonical ones (README.md, "The canonical model": no senses on loops and uses, no poly
// loops or degenerate edges, shells' and bodies' kinds by topology beside what the source declared), and the JSON
// form (json.ts). References are row indices into the part's own tables, each to a row added before.
// Optional fields are absent where the buffer has -1, NaN or (an id) 0. Field names follow Part 42's attributes.

import type { CURVE_FORMS, SURFACE_FORMS, TRANSITIONS, TRIM_PREFERENCES } from './layout.ts';

/** STEP's LOGICAL: null is unknown. */
export type Logical = boolean | null;
/** A point or direction: 2 numbers for p-curves' geometry, 3 otherwise. */
export type Point = number[];

/**
 * A curve's or surface's frame: `origin`, `xDir` and, in 3D, `axis` (z), orthonormal and right-handed (y = axis x
 * xDir); in 2D, y is xDir turned +90 degrees.
 */
export interface Placement {
  /** The frame's origin. */
  origin: Point;
  /** The z direction, unit; 3D only. */
  axis?: Point;
  /** The x direction, unit. */
  xDir: Point;
}

/** A B-spline curve's form (Part 42's b_spline_curve_form). */
export type CurveForm = (typeof CURVE_FORMS)[number];
/** A B-spline surface's form (Part 42's b_spline_surface_form). */
export type SurfaceForm = (typeof SURFACE_FORMS)[number];
/** How a composite curve's segment meets the next (Part 42's transition_code). */
export type Transition = (typeof TRANSITIONS)[number];
/** Which of a trimmed curve's trims rules where both are given (Part 42's trimming_preference). */
export type TrimPreference = (typeof TRIM_PREFERENCES)[number];

/** A trimmed curve's end: its parameter on the basis, its point, or both, as the source gives them. */
export interface Trim {
  /** The end's parameter on the basis curve. */
  parameter?: number;
  /** The end's point. */
  point?: Point;
}

interface Row {
  /** The source's id for it (STEP: the #id). */
  id?: number;
}

/** A curve, 3D or 2D (a p-curve's geometry), by kind; references are curve rows. */
export type Curve = Row & (
  /** The parameter is distance along `direction` (unit) divided by `magnitude`. */
  | { kind: 'line'; point: Point; direction: Point; magnitude: number }
  | { kind: 'circle'; position: Placement; radius: number }
  | { kind: 'ellipse'; position: Placement; semiAxis1: number; semiAxis2: number }
  | { kind: 'hyperbola'; position: Placement; semiAxis: number; semiImagAxis: number }
  | { kind: 'parabola'; position: Placement; focalDist: number }
  /** Knots distinct and increasing with their multiplicities; `weights` only for a rational curve. */
  | { kind: 'bspline'; degree: number; knots: number[]; multiplicities: number[]; poles: Point[]; weights?: number[];
      closed: Logical; selfIntersect: Logical; form: CurveForm }
  | { kind: 'polyline'; points: Point[] }
  | { kind: 'trimmed'; basis: number; trim1: Trim; trim2: Trim; sense: boolean; preference: TrimPreference }
  | { kind: 'composite'; segments: { curve: number; sameSense: boolean; transition: Transition }[];
      selfIntersect: Logical }
  /** `refDirection` in 3D only. */
  | { kind: 'offset'; basis: number; distance: number; selfIntersect: Logical; refDirection?: Point }
);

/** A surface by kind; `curve`, `directrix` and `basis` are curve or surface rows as the kind's geometry needs. */
export type Surface = Row & (
  | { kind: 'plane'; position: Placement }
  | { kind: 'cylinder'; position: Placement; radius: number }
  /** `radius` at v = 0; v runs along the axis (Part 42: radius r + v tan(semiAngle)). */
  | { kind: 'cone'; position: Placement; radius: number; semiAngle: number }
  | { kind: 'sphere'; position: Placement; radius: number }
  /** `selectOuter` only for a degenerate torus (major radius under the minor). */
  | { kind: 'torus'; position: Placement; majorRadius: number; minorRadius: number; selectOuter?: boolean }
  /** `poles[i][j]` for u index i, v index j; `weights` likewise, only for a rational surface. */
  | { kind: 'bspline'; uDegree: number; vDegree: number; uKnots: number[]; vKnots: number[];
      uMultiplicities: number[]; vMultiplicities: number[]; poles: Point[][]; weights?: number[][];
      uClosed: Logical; vClosed: Logical; selfIntersect: Logical; form: SurfaceForm }
  | { kind: 'extrusion'; curve: number; direction: Point; magnitude: number }
  | { kind: 'revolution'; curve: number; axisOrigin: Point; axisDirection: Point }
  | { kind: 'offset'; basis: number; distance: number; selfIntersect: Logical }
  | { kind: 'rectangularTrimmed'; basis: number; u1: number; u2: number; v1: number; v2: number; uSense: boolean;
      vSense: boolean }
  | { kind: 'curveSwept'; curve: number; directrix: number; referenceSurface: number }
  | { kind: 'fixedReferenceSwept'; curve: number; directrix: number; fixedReference: Point }
);

/** A topological point. */
export interface Vertex extends Row {
  /** Its position, 3 numbers. */
  point: Point;
  /** How far from `point` its geometry may lie, in millimetres, where the source gives it. */
  tolerance?: number;
}

/** A bounded piece of a 3D curve between two vertices. */
export interface Edge extends Row {
  /** A 3D curve; absent where the source has trims in parameter space only. */
  curve?: number;
  /** The start vertex; absent on a curve-bounded surface's boundaries. */
  start?: number;
  /** The end vertex; absent where `start` is. */
  end?: number;
  /** Start to end runs with the curve's parameter. */
  sameSense: boolean;
  /** Of no length (a pole's, an apex's): left out of loops by the builder. */
  degenerate?: boolean;
  /** The curve's parameters at start and end. */
  range?: [number, number];
  /** How far from its curve its geometry may lie, in millimetres, where the source gives it. */
  tolerance?: number;
}

/** A coedge's use of its edge (layout.ts's ORIENTATION). */
export type Orientation = 'forward' | 'reversed' | 'internal' | 'external';
/** A loop's role in its face (layout.ts's BOUND). */
export type Bound = 'outer' | 'inner' | 'unknown';

/** An edge's use in a loop: forward runs from its start to its end. */
export interface Coedge extends Row {
  /** The edge used. */
  edge: number;
  /** Whether it's used from start to end (forward) or end to start (reversed). */
  orientation: Orientation;
  /** A 2D curve in the face's surface's (u, v). */
  pcurve?: number;
  /** The p-curve's parameters at the coedge's two ends, in the edge's start-to-end order. */
  range?: [number, number];
}

interface LoopBase extends Row {
  bound: Bound;
  /** False: the loop runs against its coedges' order (STEP: FACE_BOUND.orientation); the builder reverses it. */
  sense?: boolean;
}

/** A face's boundary: a cycle of coedges, one vertex, or a polygon of vertices (made into edges by the builder). */
export type Loop =
  | (LoopBase & { kind: 'edge'; coedges: Coedge[] })
  | (LoopBase & { kind: 'vertex'; vertex: number })
  | (LoopBase & { kind: 'poly'; vertices: number[] });

/** A bounded piece of a surface. */
export interface Face extends Row {
  /** The surface it lies on. */
  surface: number;
  /** Whether the face's normal is the surface's (false: its opposite). */
  sameSense: boolean;
  /** None: bounded by the surface's own extent. A poly loop's sides become shared line edges in the builder. */
  loops: Loop[];
  /** How far from its surface its geometry may lie, in millimetres, where the source gives it. */
  tolerance?: number;
}

/** A shell's kind: closed or open, or (only as the source's claim) a face set said to be neither. */
export type ShellKind = 'closed' | 'open' | 'faceSet';

/**
 * Given to the builder, `kind` is the source's claim (or `declared`, where given); decoded, `kind` is by topology
 * (closed or open) and `declared` the source's. A use with `sense` false is a face used reversed.
 */
export interface Shell extends Row {
  /** Given, the source's claim; decoded, closed or open by topology. */
  kind: ShellKind;
  /** The source's claim: given, it takes precedence over `kind` as the claim; decoded, always there. */
  declared?: ShellKind;
  /** Its faces and how each is used. */
  faces: { face: number; sense?: boolean }[];
}

/** A body's kind (layout.ts's BODY_KIND). */
export type BodyKind = 'solid' | 'sheet' | 'wire';

/**
 * A solid's members are shells, the outer first, a sheet's shells, a wire's edges; `sense` false a shell used
 * reversed. Decoded, `declared` is the source's kind (a sheet of one closed shell is a solid).
 */
export interface Body extends Row {
  /** Given, the source's kind; decoded, the model's (a sheet of one closed shell a solid). */
  kind: BodyKind;
  /** The source's kind: given, it takes precedence over `kind` as the source's; decoded, always there. */
  declared?: BodyKind;
  /** Its shells, or a wire's edges, and how each is used. */
  members: { ref: number; sense?: boolean }[];
}

/** 12 numbers, affine, column-major: the x, y and z columns, then the translation. */
export type Transform = number[];

/**
 * One of the part's roots: a body, curve, surface or face row, a point, or an instance (an item added before, drawn
 * again); with a transform, or an instance, baked by the builder into copies.
 */
export type Item = Row & { transform?: Transform } & (
  | { kind: 'body' | 'curve' | 'surface' | 'face' | 'instance'; ref: number }
  | { kind: 'point'; point: Point }
);

/** A baked copy's fresh id: the source id it copies and the instances it came through, outermost first. */
export interface Copy {
  /** The copy's fresh id. */
  id: number;
  /** The id it copies. */
  source: number;
  /** The ids of the instances it came through, outermost first. */
  path: number[];
}

/** What a part's model holds beside its rows: its uncertainty and id counter. */
export interface PartInfo {
  /** The source's uncertainty, in millimetres. */
  uncertainty?: number;
  /** The id counter (layout.ts, `part.nextId`): a builder given it gives no fresh id below it. */
  nextId?: number;
}
