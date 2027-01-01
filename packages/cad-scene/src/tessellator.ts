// The tessellator interface: one request per part, its payload parsed by the backend. See README.md. Backends implement
// it in their own packages (tess-kerne, kerne-occt, kerne-smlib); a part's B-rep model goes as `cad-brep`, which a
// backend reading STEP takes through step-export's StepTessellator (the model written as STEP).

import type { Diagnostic, EdgeKind, Vec3 } from './scene.ts';
import type { FaceDefect } from './codes.ts';
import type { SplitOfBy } from './split.ts';
import type { Criterion, Target } from './targets.ts';
import type { TriageCounts, TriageRequest } from './triage.ts';

/** `cad-brep`: a B-rep model's buffer (cad-brep's BrepData.buffer) as bytes. */
export type PayloadFormat = 'cad-brep' | 'step' | 'iges' | 'brep';

/** Whose triangles a result's faces have (TessellationResult's `meshedBy`; on a mesh, `facesFromFallback`). */
export interface MeshedBy {
  /** The primary backend's name and version (its result's `backend`). */
  primary: string;
  /** The fallback backend's name and version. */
  fallback: string;
  /** The faces whose mesh is the fallback's, by id, ascending. */
  faces: number[];
  /** The fallback's whole result taken (its faces with triangles all listed). */
  whole?: true;
}

/** What a tessellator is and what it can do, known before `init`. */
export interface TessellatorInfo {
  /** The backend's name (a FallbackTessellator's joins its two backends' for people: read `backends`). */
  name: string;
  /**
   * A FallbackTessellator's two backends, by name and version (its `name` and `version` join them for people; the
   * versions absent from an info that doesn't say them).
   */
  backends?: { primary: string; fallback: string; primaryVersion?: string; fallbackVersion?: string };
  /** The backend's version, which a cache keys on. */
  version: string;
  /** The backend's license as an SPDX expression (a FallbackTessellator's: both, joined where they differ). */
  license: string;
  /** The payload formats `tessellate` takes. */
  formats: PayloadFormat[];
  /** Whether results' `faces` name their source faces (`entityId`). */
  supportsFaceIds: boolean;
  /** Whether results include B-rep edges as polylines when asked (TessellationRequest.edges). */
  supportsEdges: boolean;
  /** Whether results include wireframe curves and points (`curves`, `points`). */
  supportsCurves: boolean;
  /**
   * Whether the backend reads a request's `analysis` (its meshes depend on it, so a cache keys on it); absent or
   * false: it ignores it.
   */
  readsAnalysis?: boolean;
  /**
   * The options the backend's init was given that change its meshes, by name (a FallbackTessellator's fallback's
   * under `fallback.` before the name), where it was given any: a cache keys on them. Absent: none given, the
   * backend's defaults, which its version keys.
   */
  meshOptions?: Record<string, boolean | number | string>;
  /**
   * The builds its results were made by, by module (a FallbackTessellator's fallback's under `fallback.` before the
   * name): the backend's own module as it ran ('native' or 'wasm', where it has both), and where its results carry
   * measures or records, cad-oracle's and cad-geom's in the thread making them (kerne-workers' pool adds those). A
   * cache counts them in the backend's version (tess-cache's keyPrefix): one build's meshes and measures differ from
   * the other's in their last bits. Absent: one build only.
   */
  builds?: Record<string, 'native' | 'wasm'>;
  /**
   * The limits the backend's init resolved and meshes under, set and unset ones alike (an unset one as the default
   * it actually uses): the most triangles a face's point cap allows (tess-kerne's capCeiling) and the part's memory
   * budget in bytes (a request's memoryBudget takes its place for that request). A cache clears the backend's
   * entries when either changes (tess-cache). Absent: none said (a FallbackTessellator's: each backend says its own).
   */
  limits?: TessellatorLimits;
}

/** TessellatorInfo.limits: each where the backend has it. */
export interface TessellatorLimits {
  /** The most triangles a face's point cap allows. */
  capCeiling?: number;
  /** The part's memory budget in bytes (0: none). */
  memoryBudget?: number;
}

/** One part to mesh: its payload, the limits to mesh it within, and what to return besides the mesh. */
export interface TessellationRequest {
  /** The payload's format, one of the backend's `info.formats`. */
  format: PayloadFormat;
  /** One part's payload (a B-rep model's buffer, a STEP file); faces keep their source ids. */
  data: Uint8Array;
  /** The root entity in the payload (STEP: the shape representation). */
  rootId?: number;
  /**
   * Subtracted from every position, in double precision, before conversion to Float32: a point near the part, so
   * that parts modelled far from their origin keep their precision. In the payload's units. Default (0, 0, 0).
   */
  origin?: Vec3;
  /** Maximum distance between mesh and surface, in the payload's units. */
  linearDeflection: number;
  /** Maximum angle between adjacent mesh normals, in radians. */
  angularDeflection: number;
  /**
   * Maximum angle an edge's tangent may turn across one of its chords, in radians (profiles.ts); absent: edgeAngle's
   * default, half angularDeflection. Backends with one angle for both take the one their wrapper says.
   */
  edgeAngularDeflection?: number;
  /**
   * The smallest angle a backend that refines for shape aims for in its triangles, in radians (tess-kerne's minAngle:
   * 10 degrees by default, at most 30). Absent: the backend's default; backends without one ignore it.
   */
  minAngle?: number;
  /**
   * The longest a triangle's edge may be, as a fraction of the part's size (cad-geom's partSize; crit-longest-edge in
   * the package's README.md), for a backend that can aim at it (tess-kerne); others ignore it. Absent: none.
   */
  maxEdge?: number;
  /**
   * Elementary faces' (planes, cylinders, cones, spheres, tori) size metric's stretch capped at this from their first
   * meshing, for a backend with a size metric (tess-kerne); others ignore it. Absent: none.
   */
  elementaryStretchCap?: number;
  /**
   * Elementary faces' size held to this times their width (the median distance across the face, along it), for a
   * backend with a size metric (tess-kerne); others ignore it. Absent: none.
   */
  elementaryWidthSize?: number;
  /**
   * Free-form faces' (every other kind's) size metric's stretch capped at this from their first meshing, for a backend
   * with a size metric (tess-kerne); others ignore it. Absent: none.
   */
  freeFormStretchCap?: number;
  /**
   * Expected triangles past which an elementary face's stretch cap is raised a little (elementaryStretchBudget) and a
   * free-form face keeps its own stretch, with a warning naming it (freeFormStretchBudget), for a backend with a size
   * metric (tess-kerne); 0: none; absent: the backend's default. A user who would rather wait for an even mesh of a
   * screw thread than defeature it raises them.
   */
  elementaryStretchBudget?: number;
  /** As elementaryStretchBudget, for free-form faces. */
  freeFormStretchBudget?: number;
  /**
   * Each face's interior sides flipped for its facets' shape after meshing (their tilt off the surface, then their
   * least angle), for a backend that can (tess-kerne's flipShape); others ignore it. Absent: the backend's default.
   */
  flipShape?: boolean;
  /**
   * How far a facet thinner than the refinement floor may tilt against the surface, as a multiple of the angular
   * deflection, before it's refused, for a backend that bounds it (tess-kerne's thinTilt); 0 no bound, so the faces
   * that would refine under it mesh in a fraction of the time. Others ignore it. Absent: the backend's default.
   */
  thinTilt?: number;
  /**
   * The part's memory budget in bytes, for a backend that counts it (tess-kerne's memoryBudget: each face's point cap
   * lowered to fit what the part holds and its meshing takes, with a warning; kerne-smlib's: the part's linear
   * deflection coarsened to fit its estimate, or the part refused); 0: none; absent: the backend's default (both
   * WebAssembly's 4 GB less half a GB). Lower on phones.
   */
  memoryBudget?: number;
  /**
   * The part's expected triangles by the primary's triage, which FallbackTessellator gives its fallback where the
   * primary meshed the part, for a backend's memory budget (kerne-smlib's); others ignore
   * it. In a cache's key: a budget coarsens by it.
   */
  expectedTriangles?: ExpectedTriangles;
  /**
   * The least time limit the part's meshing is given in a pool's worker (tessellateScene's, by its expected triangles
   * under a target with `limits.msPerTriangle`): a pooled tessellator (kerne-workers' PooledTessellator) raises its
   * pool's limits to it where they're lower, its CPU limit (where it has one, else its wall limit) to `atLeastMs`
   * and its other limit by the same factor, and says so (mesh.timeLimitRaised). Never sent to a backend, nor in a
   * cache's key: a limit doesn't change the mesh.
   */
  timeLimit?: TimeLimitFloor;
  /**
   * The target (targets.ts) the mesh is for, which a tessellator choosing among backends chooses each face's mesh by
   * (FallbackTessellator, which then asks for records); backends ignore it, and it isn't in a cache's key (its meshing
   * limits, the fields above, are). Required: every mesh is made for a purpose.
   */
  target: Target;
  /**
   * The part's analysis buffer (cad-brep's analysis-layout.ts, `BrepAnalysis.buffer`), of `data`'s model, where
   * healing gave one: present only for a healed part, and may be absent for one (a caller that doesn't pass it, a
   * rigid copy, which drops it). A backend that reads it (TessellatorInfo.readsAnalysis) takes what it says of the
   * model (healed p-curves' provenance and tolerances, tolerances past repair) and must mesh the model as given
   * without it; others ignore it. Copied to workers with the request, not transferred.
   */
  analysis?: Uint8Array;
  /** Also return B-rep edges as polylines. */
  edges?: boolean;
  /**
   * Also return each source face's measures on the exact geometry (`measures`), where the backend can, and the area
   * oracle's areas (`oracle`), where it trusts them.
   */
  measures?: boolean;
  /**
   * Also return each face's triage record (`records`, records.ts), measured where the request runs (kerne-workers'
   * worker); with `measures` so crit-area has the area oracle's areas. Default false.
   */
  records?: boolean;
  /**
   * Told each job run for the request in a worker, from a worker taking it to its end (kerne-workers' pool strips it
   * before sending, and tells it; a tessellator passing the request on passes it with it): tessellateScene's measure
   * of a part's meshing time. Not in the cache's key.
   */
  meter?: WorkMeter;
}

/** Where a request's or job's times in workers are told: each from its start to its end, on performance.now(). */
export interface WorkMeter {
  /** One job's time in a worker, from its start to its end, in milliseconds on performance.now(). */
  add(startMs: number, endMs: number): void;
}

/**
 * Each face's triage record (the package's README.md's criteria), a row per source face id, columns per value (so
 * a worker transfers them). Counts and lengths in the payload's units, angles in radians; NaN or -1 where absent.
 */
export interface FaceRecords {
  /** Each row's source face id. */
  entityId: Uint32Array;
  /** crit-longest-edge's reference: the part's size (cad-geom's partSize), NaN where unknown. */
  partSize: number;
  /** crit-complete and crit-triangles: its triangles, degenerate ones included. */
  triangles: Uint32Array;
  /** crit-degenerate: triangles with two corners at one position. */
  degenerate: Uint32Array;
  /**
   * crit-manifold (within the face), its mesh edges welded by position, degenerate triangles left out: edges used three
   * times or more; edges used twice the same way; edges used once (its boundary, or holes); of those, the ones on no
   * B-rep edge's polyline (a hole; -1 where the result has no edges).
   */
  overusedEdges: Uint32Array;
  /** crit-manifold (within the face): mesh edges used twice the same way. */
  misorientedEdges: Uint32Array;
  /** crit-manifold (within the face): mesh edges used once (its boundary, or holes). */
  openEdges: Uint32Array;
  /** crit-manifold (within the face): its open edges on no B-rep edge's polyline (a hole); -1 where the result has no
   * edges. */
  holeEdges: Int32Array;
  /**
   * crit-manifold (within the face), by the result's vertex classes (`splitOf`; split by position and fan where it has
   * none): the face's vertices whose triangles in the face form more than one fan (split.ts' fansOf) and at which the
   * part's whole mesh does too (not a face wrapping round a vertex whose neighbours fill the gaps between its fans).
   */
  nonManifoldVertices: Uint32Array;
  /**
   * crit-area: its mesh's area, the area oracle's (times its shells' uses; NaN where it trusts none), records.ts's
   * AREA.
   */
  area: Float64Array;
  /** crit-area: the area oracle's area of the face, times its shells' uses; NaN where it trusts none. */
  oracleArea: Float64Array;
  /** crit-area: the mesh's area against the oracle's, as records.ts's AREA. */
  areaClass: Uint8Array;
  /**
   * crit-distance's face tolerance: tess-kerne's Tolerances::face, the part's (its uncertainty, else 1e-5, at least
   * 1e-9 x its vertices' box) widened by the face's own; NaN without the model.
   */
  tolerance: Float64Array;
  /**
   * crit-distance and crit-angle: the face's worst distance from its surface (millimetres) and worst angle between a
   * facet's normal and the surface's (degrees), each found as records.ts's CHECK says (NaN where it has no value).
   */
  maxSurfaceDeflectionMillimeters: Float64Array;
  /** crit-distance: how maxSurfaceDeflectionMillimeters was found, as records.ts's CHECK. */
  deflectionCheck: Uint8Array;
  /** crit-angle: the worst angle between a facet's normal and the surface's, in degrees (NaN where it has no value). */
  maxSurfaceAngleDeviationDegrees: Float64Array;
  /** crit-angle: how maxSurfaceAngleDeviationDegrees was found, as records.ts's CHECK. */
  surfaceAngleCheck: Uint8Array;
  /**
   * crit-angle's triangles left out of the angle and counted apart, not judged, as the backend's measure or the mesh
   * judge says (the angle rule's exemptions: below the refinement floor, pole and apex fans, by a fold, unresolved in
   * float32, uncertain under the rounding bound, and the like); 0 where neither counts them.
   */
  angleExcludedTriangles: Uint32Array;
  /** crit-turned: facets against the mean of their corners' shipped normals (-1: no normals). */
  turned: Int32Array;
  /**
   * crit-folds: folds, pairs of its triangles sharing an edge, wound consistently across it, whose facets face away
   * from each other (normals more than 90 degrees apart), and the area of the smaller triangle of each (each triangle
   * once). A coarse mesh of a small blend can turn that far without folding, so targets judge the area's share.
   */
  folds: Uint32Array;
  /** crit-folds: the summed area of the smaller triangle of each fold, each triangle once. */
  foldArea: Float64Array;
  /** crit-smallest-angle: its smallest triangle angle (radians). */
  minAngle: Float64Array;
  /** crit-longest-edge: its longest edge. */
  longestEdge: Float64Array;
  /**
   * crit-manifold (sewn): its mesh edges on a model edge not shared exactly with that edge's other uses once joined
   * (-1: not joined); crit-oriented: records.ts's ORIENTATION, written where the result is joined and oriented.
   */
  unsewnEdges: Int32Array;
  /**
   * crit-manifold (across faces): the face's vertices at which the part's whole mesh, by its vertex classes, forms more
   * than one fan where the face's own triangles form one (a shell pinched there, or two touching shells' fans in one
   * class); measured on the result as shipped, again once joined.
   */
  pinchedVertices: Uint32Array;
  /**
   * crit-manifold (across faces): the face's mesh edges over its model's closed shells that it and another face both
   * use the same way (wound against each other: shellDefects' misoriented edges between faces, each counted for every
   * face using it, since an edge can't tell which of them is wrong); -1 where not measured (the result not tidied).
   * Written by tidyResult once the result is joined, filled and oriented.
   */
  misorientedAcrossEdges: Int32Array;
  /** crit-oriented: as records.ts's ORIENTATION, written where the result is joined and oriented. */
  orientation: Uint8Array;
  /**
   * crit-complete: 1 where only the sliver fill meshed the face (fill.ts's fillResult: no backend did), its row then
   * measured on the filled mesh; 0 otherwise.
   */
  filled: Uint8Array;
  /**
   * crit-edge-distance: the records of the model's edges, its faces' boundary judged edge by edge; absent where not
   * recorded (records read from a file form that doesn't carry them), so the criterion is unchecked.
   */
  edges?: EdgeRecords;
}

/**
 * Each model edge's record for crit-edge-distance (records.ts' edgeRecords), a row per edge id the model's faces use,
 * columns per value: how far its polyline in the result lies from its 3D curve, and the faces it classes.
 */
export interface EdgeRecords {
  /** Each row's source edge id. */
  entityId: Uint32Array;
  /** The polyline's chords in the result (its pieces' summed); 0 where the result has none for it. */
  segments: Uint32Array;
  /**
   * The edge's tolerance: the largest of its own, its end vertices' and the part's (faceTolerance's part); on an id
   * several rows of the model share, the largest of theirs.
   */
  tolerance: Float64Array;
  /**
   * The worst distance of its polyline from its 3D curve (millimetres), found as records.ts's CHECK says (NaN where it
   * has no value; 0 where not applicable: no 3D curve).
   */
  maxEdgeDeflectionMillimeters: Float64Array;
  /** crit-edge-distance: how maxEdgeDeflectionMillimeters was found, as records.ts's CHECK. */
  edgeDeflectionCheck: Uint8Array;
  /** The ids of the faces using each edge: those of row k at `faceIds[faceStart[k]]` to `faceIds[faceStart[k + 1]]`. */
  faceStart: Uint32Array;
  /** The faces' ids, row after row, as faceStart delimits them. */
  faceIds: Uint32Array;
}

/**
 * A part's expected triangles by face, as triage had them for another backend's mesh of the same request (the counts
 * tess-kerne's point cap meshed each face to, or tess-kerne's size metric's), with the part's size.
 */
export interface ExpectedTriangles {
  /** The counted faces' ids. */
  entityId: Float64Array | Uint32Array;
  /** Their expected triangles, in the same order (NaN or 0: no count). */
  expected: Float64Array;
  /** The part's size (FaceRecords' partSize: cad-geom's), NaN where unknown. */
  partSize: number;
}

/** TessellationRequest's `timeLimit`: the least time limit and what it's made from. */
export interface TimeLimitFloor {
  /** The least limit, ms: `expected` x `msPerTriangle`. */
  atLeastMs: number;
  /** The part's expected triangles. */
  expected: number;
  /** The target's ms per expected triangle. */
  msPerTriangle: number;
}

/** kerne-smlib's counts of its run (TessellationResult.smlib), each 0 where nothing happened. */
export interface SmlibStats {
  /** Faces SMLib meshed without triangles, and faces the builder left out (its warnings say why). */
  failures: number;
  /** Faces the builder left out of SMLib's B-rep. */
  leftOut: number;
  /** Faces meshed badly in their shells and meshed again alone (the retry), and those of them better so. */
  retried: number;
  /** Of the retried faces, those whose mesh alone was better. */
  improved: number;
  /** Faces whose meshes were off their areas measured coarsely (to 1e-3), measured again finely (to 1e-6) before being
   * judged, and those of them no longer off. */
  remeasured: number;
  /** Of the remeasured faces, those no longer off once measured finely. */
  remeasuredFine: number;
  /** Triangles SMLib made twice or folded back on themselves, removed. */
  folded: number;
  /** Model edges along which the meshes of the faces they join don't meet. */
  unjoined: number;
  /** SMLib's own times in milliseconds (building, meshing, measuring), with the `times` init option. */
  times?: { buildMs: number; tessellateMs: number; measuresMs: number };
}

/**
 * The figures a tess-kerne failed face's cause states, each only where it states it: triangles turned against the
 * surface; past the deflection, at least `timesD` x d, past `limit` x max(d, tol) = `within` mm; an edge or vertex
 * off its surface, `distance` mm, `ratio` x max(d, tol); a pole's fan's edges used twice the same way; edges used
 * twice the same way or more than twice; at its point cap, the triangles it stopped at, its cap, the expected count
 * and the cap the memory budget lowered it from; out of memory or an exception, its cap and the memory in use (GiB).
 */
export interface KerneCauseFigures {
  /** Triangles turned against the surface. */
  turned?: number;
  /** Past the deflection d: at least `timesD` x d, past `limit` x max(d, tol), which is `within` mm. */
  deviation?: { timesD: number; limit: number; within: number };
  /** An edge or vertex (by id) off the face's surface by `distance` mm, `ratio` x max(d, tol). */
  offSurface?: { kind: 'edge' | 'vertex'; id: number; distance: number; ratio: number };
  /** A pole's fan's edges used twice the same way. */
  foldedEdges?: number;
  /** Edges used twice the same way or more than twice. */
  windingFaults?: number;
  /** At its point cap: the triangles it stopped at, the cap, the expected count, and the cap the memory budget
   * lowered it from. */
  capped?: { triangles: number; cap: number; expected: number; capBefore?: number };
  /** Out of memory or an exception: its cap, the expected count, the cap before the memory budget lowered it, and
   * the memory in use (GiB). */
  thrown?: { cap: number; expected: number; capBefore?: number; memoryGiB?: number };
}

/**
 * tess-kerne's account of its own run on a part (TessellationResult.kerne), as data: what its diagnostics say in words.
 * Face ids as the source names them (0: none). A composed result (FallbackTessellator, compose.ts) keeps the primary's,
 * which describes the primary's run, not the composed mesh.
 */
export interface KerneStats {
  /**
   * Where the part failed whole (no faces' results, every list empty): why, by kind (`notModel`, the data not a
   * cad-brep model; `outOfMemory`; `exception`, another one past the faces' own catch) and in words.
   */
  failedPart?: { kind: string; reason: string };
  /**
   * Each face that failed: its status (result.h's Status by name), its cause's kind (tess-kerne's FaceCause by name:
   * `boundaryCrossing`, `outOfMemory`, ...; `noTriangles` where it meshed to none), its cause in words, and the
   * figures those words state as numbers (KerneCauseFigures), what consumers read.
   */
  failedFaces: ({ entityId: number; status: string; kind: string; cause: string } & KerneCauseFigures)[];
  /** Faces still wanting their edges split when the rounds ran out. */
  unsplit: number[];
  /** Faces that failed with refinement stopped at their point cap. */
  capped: number[];
  /** Faces meshed with a seam whose side in (u, v) their neighbours didn't settle. */
  unsettled: number[];
  /** Faces meshed with their deviation from the surface sampled, not bounded. */
  sampled: number[];
  /** Faces with split requests no edge's, crease's or ring's segment took, and how many each. */
  splitsDropped: { entityId: number; count: number }[];
  /**
   * Faces meshed with triangles their criteria still refuse: the faces, the triangles, of those the slivers in a
   * pole's fan, and the triangles by why (criteria.h's Refusal: `deviationClosedForm`, `deviationSampled`,
   * `deviationBounded`, `deviationNearPole`, `normalFacet`, `normalSpread`; those with none left out).
   */
  refused: { faces: number[]; triangles: number; poleSlivers: number; by: Record<string, number> };
  /**
   * The uses without p-curves, by how they were sampled: projected within 0.05 x the deflection, projected past it,
   * by inversion.
   */
  projections: { within: number; past: number; byInversion: number };
  /** Faces whose uses were fitted again at their edges' tolerance after their boundary crossed itself. */
  loosened: number[];
  /**
   * Faces no larger than the part's tolerance fanned from their boundary's samples, not meshed (fanUnderTolerance).
   * Always given by tess-kerne; optional for results cached before it was.
   */
  fanned?: number[];
  /**
   * Faces narrower than the part's tolerance zipped between two sides of their boundary, not meshed
   * (fanUnderTolerance), each with its width (mm); as `fanned`, always given.
   */
  stripped?: { entityId: number; width: number }[];
  // (The rest of what its diagnostics say, as data: each always given by tess-kerne, optional for results cached
  // before it was.)
  /** Wireframe curves left out (unbounded, or not made), or a composite's segments; 0 where a curve has no id. */
  curvesLeftOut?: number[];
  /** Wireframe curves sampled past the deflection where refinement ran out; 0 where a curve has no id. */
  curvesUnconverged?: number[];
  /** Faces whose refinement asked a pole ring's fixed segment split, and in how many rounds. */
  ringBlocked?: { entityId: number; rounds: number }[];
  /**
   * Faces with triangles accepted only by the surface's distance by inversion, the deviation's sample or bound
   * refusing them (tess-kerne's Deflections::byInversion), and how many each.
   */
  byInversion?: { entityId: number; triangles: number }[];
  /** The runs of edge splits at an edge's end split as a chain in one round (tess-kerne's PartOptions::chainSplits). */
  chainsSplit?: number;
  /**
   * Free-form faces meshed at their own stretch past freeFormStretchBudget: an even mesh's expected count, the
   * budget.
   */
  overBudget?: { entityId: number; expected: number; budget: number }[];
  /** Faces whose point cap memoryBudget lowered, stopped at it: the cap from and to (triangles). */
  memoryCapped?: { entityId: number; from: number; to: number }[];
  /** The memory budget (bytes) where it lowered a cap. */
  memoryBudget?: number;
  /** Elementary faces meshed at a larger stretch cap past elementaryStretchBudget, and that cap. */
  graded?: { entityId: number; stretch: number }[];
  /**
   * Faces meshed without the thin facets' tilt bound past thinTiltBudget: their triangles under the bound, and without
   * it; `restored` where the bound was given back after the rounds, the face still over its patch without it.
   */
  thinTiltDropped?: { entityId: number; bounded: number; unbounded: number; restored: boolean }[];
  /**
   * Record only: the faces whose mesh is over its patch (its triangles' area over the surface's under them) by 1 % or
   * more, with that ratio and their triangles.
   */
  overPatch?: { entityId: number; ratio: number; triangles: number }[];
  /**
   * With countAngles: per face with triangles under the minimum angle, how many, by degrees (under 1, 1-2, 2-5, 5-8,
   * 8-10, 10 and up), every corner on the boundary, an edge frozen, within the floor, refused beside a segment within
   * the size, exempt (the boundary's own angle), and their area (mm^2).
   */
  angles?: { entityId: number; triangles: number; byDegrees: number[]; boundary: number; frozen: number; floor: number;
    beside: number; exempt: number; area: number }[];
  /**
   * Samples of uses traced sample by sample whose local step fell back on the global search: why, by kind (edges.h's
   * FallbackKind by name) and in words.
   */
  traceFallbacks?: { edge: number; t: number; distance: number; kind: string; why: string }[];
  /** The samples traced locally and by the global search. */
  traced?: { local: number; global: number };
  /**
   * Edges' tangles stepped over: the edge, its span, how far the mesh reaches from the curve (mm), the faces using
   * it.
   */
  tangles?: { edge: number; lo: number; hi: number; reach: number; faces: number[] }[];
  /** Faces with boundary folds repaired, and the folds in all. */
  folded?: number[];
  /** The boundary folds repaired, over all the faces in `folded`. */
  folds?: number;
  /** Faces bounded by holes only, meshed as their surface's natural extent less them. */
  holesOnly?: number[];
  /** Faces cut along an iso-line's span between two adjacent crossings of their winding loops. */
  segmentCut?: number[];
  /** Per face of `segmentCut`, the pairs where the two tests of the face between the crossings disagreed. */
  cutDisagreements?: number[];
  /** Faces with a loop against the face's sense, meshed as the face's sense has it. */
  againstSense?: number[];
  /** Faces overlapping themselves, meshed as their two loops (meshCurls). */
  curled?: number[];
  /** With countInsertions: the points inserted, by what queued their triangle (tess-kerne's INSERTED_KINDS). */
  inserted?: Record<string, number>;
  /** With countRounds: the part's rounds of splitting edges and meshing their faces again. */
  rounds?: number;
  /** With listPoles: every face's poles and apexes, 5 numbers each (face id, cad-geom's kind, x, y, z, absolute). */
  poles?: number[];
  /** With countExpected: each meshed face's id, its expected triangles and its triangles meshed, 3 numbers each. */
  expected?: number[];
  /**
   * With countStages: the part's meshing by stage (tess-kerne's STAGES, in that order, each inclusive): its calls,
   * milliseconds of wall time and triangles made.
   */
  stages?: { stage: string; calls: number; ms: number; triangles: number }[];
}

/** One part's mesh, with what was asked besides it and what went wrong. */
export interface TessellationResult {
  /** The origin that was subtracted (echoed from the request). */
  origin: Vec3;
  /** Positions minus `origin`, in the payload's units. */
  positions: Float32Array;
  /** A normal per vertex (three floats each), where the backend gives them. */
  normals?: Float32Array;
  /** Triangles, three vertex indices each. */
  indices: Uint32Array;
  /**
   * Which vertices are one point: vertex i is a split of `splitOf[i]`, its class's smallest index, every vertex of a
   * class at the same position (split.ts). Absent: every vertex its own.
   */
  splitOf?: Uint32Array;
  /** How the classes were made: every Tessellator gives them (split.ts's splitByPosition where it knows no better). */
  splitOfBy: SplitOfBy;
  /**
   * Index ranges per source face (STEP: ADVANCED_FACE); they partition `indices`. An entityId may repeat (a backend
   * can split one source face), and is null for ranges with no known source.
   */
  faces: { entityId: number | null; start: number; count: number }[];
  /**
   * Each source face's measures on the exact geometry, when requested and the backend can (OCCT): summed over the
   * pieces it split the face into, in the payload's units; `valid` when the backend found every piece sound.
   */
  measures?: { entityId: number; area: number; perimeter: number; valid: boolean }[];
  /**
   * With measures, faces' areas and perimeters by the thread's area oracle (oracleMeasures: independent of the
   * backend; in a pool's workers cad-oracle's, else cad-scene's own on planes and quadrics), where it trusts them for
   * judging, `error` the area's error estimate; in the payload's units.
   */
  oracle?: { entityId: number; area: number; perimeter: number; error?: number }[];
  /**
   * Faces meshed with a defect the backend kept rather than fail them (tess-kerne's keepDefects): `what` in words (a
   * few triangles turned against the surface, past the deflection by so much, at the point cap); `pastLimits` where
   * the defect is past the backend's own limits for keeping it, so that a fallback backend's mesh of the face is to
   * replace it where that one is better (fallback.ts). A face here has its triangles.
   */
  defects?: FaceDefect[];
  /**
   * What the backend measured of its own faces' meshes (tess-kerne's), for their triage records (records.ts): its
   * worst distance from the surface (crit-distance, millimetres) and worst normal angle (crit-angle, radians, as every
   * angle backends take and give), each with records.ts's CHECK by name (NaN only beside unmeasured), and the expected
   * count its point cap meshed the face to (0: none), and the triangles the angle leaves out (FaceRecords'
   * angleExcludedTriangles; absent, none).
   */
  reported?: { entityId: number; deflectionCheck: number; maxSurfaceDeflectionMillimeters: number;
    surfaceAngleCheck: number; maxSurfaceAngleDeviationRadians: number; expected: number; angleExcluded?: number }[];
  /**
   * What the backend bounds of its own edges' polylines (tess-kerne's): each edge's id and an upper bound on its
   * polyline's distance from its 3D curve (millimetres; NaN where it has none), a row per edge id it meshed.
   */
  reportedEdges?: { entityId: Uint32Array; bound: Float64Array };
  /** Each face's triage record, with TessellationRequest.records. */
  records?: FaceRecords;
  /**
   * The request's model and analysis (sourceBrepHash), for a `cad-brep` request: a pool's worker gives it, so the
   * hashing is done there; tessellateScene hashes them on its own thread where a result lacks it.
   */
  sourceBrepHash?: string;
  /**
   * SMLib's account of its own run (kerne-smlib's results), for tallies; a composed result keeps its primary's, so it
   * describes that backend's run, not the composed mesh.
   */
  smlib?: SmlibStats;
  /**
   * With a target, FallbackTessellator's faces kept as the primary's though the fallback (`by`) meshed them, for the
   * withheld message: each with the criteria the fallback's mesh of it is in error by (both in error; or put back, in
   * error once composed).
   */
  fallbackErrors?: { by: string; faces: { entityId: number; criteria: Criterion[] }[] };
  /**
   * Whose triangles each face has, wherever FallbackTessellator made the result: the primary's and the fallback's
   * names, and the faces whose mesh is the fallback's (none where it's the primary's; every face with triangles where
   * it took the fallback's whole). What to count by: `backend` is for people.
   */
  meshedBy?: MeshedBy;
  /** tess-kerne's own account of its run, as data (its diagnostics say it in words). */
  kerne?: KerneStats;
  /** B-rep edges as polylines, when requested; points coincide with mesh vertices. All polylines concatenated. */
  edgePositions?: Float32Array;
  /** The B-rep edges' polylines in edgePositions, when requested. */
  edges?: {
    /** Null for backend-made edges (OCCT seams, pole edges); may repeat if split. */
    entityId: number | null;
    /** In points, into edgePositions. */
    start: number;
    count: number;
    kind: EdgeKind;
    /** Shared edges: the largest angle (radians) between the two faces' normals along the edge. */
    dihedral?: number;
  }[];
  /**
   * Wireframe curves (STEP: a geometric set's or wireframe model's curves, not faces' edges) as polylines, minus
   * `origin`, whenever the part has them. All polylines concatenated.
   */
  curvePositions?: Float32Array;
  /** The wireframe curves' polylines in curvePositions. */
  curves?: {
    /** The curve as the source names it (STEP: the geometric set's element); null if unknown; may repeat if split. */
    entityId: number | null;
    /** In points, into curvePositions. */
    start: number;
    count: number;
  }[];
  /**
   * The edges of faces (or pieces of faces) with no triangles, as polylines minus `origin`, if the backend gives them
   * (OCCT): exact where a split face's piece failed, which the source's own face can't say.
   */
  outlinePositions?: Float32Array;
  /** The outlines' polylines in outlinePositions (points), by the face they bound, or null where unknown. */
  outlines?: { entityId: number | null; start: number; count: number }[];
  /** Isolated points (STEP: a geometric set's points), minus `origin`, whenever the part has them. */
  points?: Float32Array;
  /** Each point's source entity (STEP: CARTESIAN_POINT), or null. */
  pointIds?: (number | null)[];
  /** Warnings for what was left out; errors for faces that failed to mesh, or a part that did (`failedPart`). */
  diagnostics: Diagnostic[];
  /**
   * The backend that made this result, its name and version, where a tessellator chooses among several
   * (FallbackTessellator); absent: the tessellator's own (`info`).
   */
  backend?: string;
  /**
   * Which build of the backend made it, where it has more than one (tess-kerne: its native binding or its
   * WebAssembly module): provenance, for timings and comparisons; a cache reads the build from the backend's info
   * (TessellatorInfo.builds), not from here.
   */
  ranAs?: 'native' | 'wasm';
}

/**
 * Where a backend is in a request: a phrase for people, and where it can say them, the face it's on (its entity id
 * and row), the round of its work and how many of the round's faces it has done.
 */
export interface TessellationProgress {
  /** Where the backend is, in words, for people (never read by code: read `phase`). */
  message: string;
  /**
   * The backend's phase, where it says one, what consumers read (never the message): tess-kerne's `surfaces`,
   * `edges`, `criteria`, `meshing`, `splitting`, `deviation` (part.h's PartProgress).
   */
  phase?: string;
  /** The face it's on, by entity id; null where the face has none. */
  faceId?: number | null;
  /** The face it's on, by its row in the model. */
  row?: number;
  /** The round of its work it's in. */
  round?: number;
  /** How many of the round's faces it has done. */
  facesDone?: number;
  /** How many faces the round has. */
  facesTotal?: number;
  /** In a phase over edges and their uses (tess-kerne's `edges`): how many done, of how many. */
  edgesDone?: number;
  /** In a phase over edges and their uses: how many in all. */
  edgesTotal?: number;
  /** In a phase over edge spans (tess-kerne's `splitting`): how many spans. */
  spans?: number;
}

/** A meshing backend, one part per request (see README.md). */
export interface Tessellator {
  /** What it is and can do, readable before `init`. */
  readonly info: TessellatorInfo;
  /** Load and compile the backend (WASM). */
  init(opts?: Record<string, unknown>): Promise<void>;
  /**
   * `onProgress`, optional: where the backend is, said as it goes (throttled by the backend), so a host that stops a
   * request (a timeout) can say how far it got. Backends may ignore it.
   */
  tessellate(req: TessellationRequest, onProgress?: (p: TessellationProgress) => void): Promise<TessellationResult>;
  /**
   * Counts a part's faces' expected triangles in its workers, under their own limits (kerne-workers'
   * PooledTessellator: tess-kerne's expected-counts job), which tessellateScene does before posting a part under a
   * target with `limits.msPerTriangle`, for its `timeLimit`. Optional: absent where nothing runs in workers (a
   * backend on the calling thread); a tessellator in front of others passes on theirs.
   */
  countExpected?(req: TriageRequest): Promise<TriageCounts>;
  /**
   * The backend's memory in bytes (WASM: its linear memory, which never shrinks), so a host can recycle an instance
   * that has grown too large. Optional.
   */
  memoryBytes?(): number;
  /**
   * Whether it would answer `req` without meshing it (a cache holding it), asked before dispatch so such parts go
   * first (tessellateScene's order 'cached'). Optional: absent, never.
   */
  holds?(req: TessellationRequest): Promise<boolean>;
  /** The time limit per request, in milliseconds, that this tessellator enforces (0: none). Absent if it has none. */
  readonly timeoutMs?: number;
  /** Free the backend's memory; the tessellator isn't used after. */
  dispose(): void;
}
