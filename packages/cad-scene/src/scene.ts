// The scene model: what every importer produces and every exporter (and later the viewer) consumes, independent of
// the source format. See the package's README.md.
//
// Structure: components (one per product or assembly definition) are defined once and placed by occurrences, so a
// subassembly used many times is stored once; `instances` expands the tree on demand. Parts (one per tessellation
// unit) are likewise defined once and referenced by components. Lengths in the scene are millimetres, parts' geometry
// (B-rep models and meshes) included: importers scale what they read in other units.
//
// A leaf product, a component whose only content is one part (STEP: a product and its shape representation), is no
// component of its own: its part is placed directly by a part reference in its parent's component, or among the roots
// (`rootParts`), carrying the instance's name, sources and properties and the product's apart (one node per placed
// part, as CAD systems and 3MF show them; `leafParts`, which every importer ends with).

import type { BrepAnalysis, BrepData } from '@ncotb/cad-brep';
import type { DiagnosticCode, DiagnosticData } from './codes.ts';
import type { SplitOfBy } from './split.ts';
import type { TargetName } from './targets.ts';
import type { Quantization } from './thin.ts';
import type { FaceRecords } from './tessellator.ts';
import type { ExpectedFrom } from './triage.ts';

/** A 4x4 matrix, column-major (as three.js and glTF): element (row r, column c) is m[c * 4 + r]. */
export type Mat4 = Float64Array;
/** A point or a direction, x, y, z (or an RGB colour, in `Material`). */
export type Vec3 = [number, number, number];

/** Where something came from: the source format and an id in it (a STEP instance id, say). */
export interface SourceId {
  /** The source format (`'step'`, ...). */
  format: string;
  /** An id in it (a STEP instance number). */
  id: number;
}

/** Free-form metadata, filled in by each importer; carried through to exporters. */
export type Properties = Record<string, PropertyValue>;
/** A JSON value: a plain value, a list of values or an object of named values. */
export type PropertyValue = string | number | boolean | null | PropertyValue[] | { [key: string]: PropertyValue };

/**
 * What an importer, tessellateScene or a pass says. Problems in input are diagnostics, never throws; a throw is a
 * caller's bug.
 */
export interface Diagnostic {
  /** How bad. */
  severity: 'error' | 'warning' | 'info';
  /** For people; logic tests `code` and reads `data` (codes.ts), never this. */
  message: string;
  /** The source entity it's about, where there is one. */
  source?: SourceId;
  /** What it says, for code (codes.ts). */
  code: DiagnosticCode;
  /** The code's data (DiagnosticData; `hasCode` narrows it). */
  data: DiagnosticData[DiagnosticCode];
}

/**
 * The whole model: a tree of components, each stored once and placed by any number of occurrences, the leaves part
 * references placing parts. Materials, layers and overrides are tables the rest refer to by index.
 */
export interface Scene {
  /** Lengths in the scene (transforms' translations, anything measured in scene space) are millimetres. */
  unit: 'millimetre';
  /** Component definitions; occurrences refer to them by index. */
  components: Component[];
  /** The top-level occurrences: the roots of the tree. */
  roots: Occurrence[];
  /** Parts placed at the top, beside the roots (a file of one part); in the scene's coordinates. */
  rootParts?: PartRef[];
  /** Part definitions; part references refer to them by index. */
  parts: Part[];
  /** Referred to by index from components, part references, parts and instance overrides. */
  materials: Material[];
  /** Named groups of parts and faces. */
  layers: Layer[];
  /** Changes to single instances, identified by their occurrence paths (see `instances`). */
  overrides: InstanceOverride[];
  /**
   * The whole model's bounding sphere, in millimetres (bounds.ts): a file's own (our extras), estimated before meshing
   * from what each placed part has, or from every placed part's mesh box. For fitting a view; approximate.
   */
  bounds?: SceneBounds;
  /**
   * The source file's length unit, in millimetres (25.4 for inches; glTF's metres 1000), where it has one: what an
   * export in a format that can name its unit is written in (3MF). Absent: millimetres.
   */
  sourceUnit?: number;
  /**
   * The file's own axes in the scene's, where they differ (glTF's Y up): a rotation, column-major, no
   * scale or translation (the unit is `sourceUnit`'s business). The file read, not the source it was exported from
   * (not carried in our extras). Absent: the scene's own axes (STEP, 3MF).
   */
  fileAxes?: Mat4;
  /**
   * The least id a fresh row in a part's B-rep model may take: one above every id in the source file (STEP's instance
   * ids), so a row made later (healing's split edges: cad-heal's HealOptions.firstFreshId) takes no other entity's id.
   * Absent: the models' own ids are the only ones.
   */
  firstFreshId?: number;
  /**
   * The next id a scene node (component, placement, part, material, layer) takes: above every node's id, never
   * lowered, so an id once given isn't given again (scene-ids.ts). Present, every node has an id (`validate`); absent,
   * a scene built by hand, its nodes' ids not checked for being given.
   */
  nextId?: number;
  /** File-level metadata. */
  properties: Properties;
  /** What the importer and the passes after it said. */
  diagnostics: Diagnostic[];
}

/** An axis-aligned box. */
export interface Box {
  /** Its smallest corner. */
  min: Vec3;
  /** Its largest corner. */
  max: Vec3;
}

/** A sphere. */
export interface Sphere {
  /** Its centre. */
  center: Vec3;
  /** Its radius. */
  radius: number;
}

/** The whole model's bounding sphere, in millimetres (bounds.ts), and where it came from. */
export interface SceneBounds extends Sphere {
  /** A file's, an estimate (some parts by their B-rep's vertices), or every part's mesh box. */
  from: 'source' | 'estimated' | 'meshes';
}

/** A product or assembly definition: its own parts, and occurrences of other components. */
export interface Component {
  /**
   * The node's id, unique among the scene's components, placements, parts, materials and layers, below `Scene.nextId`
   * (scene-ids.ts). Importers and SceneBuilder give every node one; absent in a scene built by hand without a counter.
   */
  id?: number;
  /** Its name. */
  name: string;
  /** Where it came from (STEP: its product definition). */
  sources: SourceId[];
  /** Its metadata (STEP: part number, life-cycle stage, ...). */
  properties: Properties;
  /**
   * An id the file means to keep across its revisions (3MF's production UUID, our own files' node id), as written;
   * absent where it has none. What matching a revision's nodes to an earlier one's pairs first after the same bytes;
   * exporters don't write it.
   */
  persistentId?: string;
  /** Geometry of this component itself, each with its placement in the component's coordinates. */
  parts: PartRef[];
  /** Sub-components. */
  children: Occurrence[];
  /** The component's geometry is in another file. */
  external?: ExternalReference;
  /** An index into `Scene.materials`: the whole subtree's colour (walk.ts's partInstances). */
  material?: number;
}

/** One use of a component. */
export interface Occurrence {
  /**
   * The node's id, unique among the scene's components, placements, parts, materials and layers, below `Scene.nextId`
   * (scene-ids.ts). Importers and SceneBuilder give every node one; absent in a scene built by hand without a counter.
   */
  id?: number;
  /** Index into `Scene.components`. */
  component: number;
  /** From the component's coordinates to its parent's (or the scene's, for a root), in millimetres. */
  transform: Mat4;
  /** Its own name (STEP: its NEXT_ASSEMBLY_USAGE_OCCURRENCE's). */
  name?: string;
  /** Where it came from (STEP: its NEXT_ASSEMBLY_USAGE_OCCURRENCE). */
  sources: SourceId[];
  /** Its metadata. */
  properties: Properties;
  /**
   * An id the file means to keep across its revisions (3MF's production UUID, our own files' node id), as written;
   * absent where it has none. What matching a revision's nodes to an earlier one's pairs first after the same bytes;
   * exporters don't write it.
   */
  persistentId?: string;
  /**
   * The file's own id for this use (STEP: its NEXT_ASSEMBLY_USAGE_OCCURRENCE's `id`), as written; absent where it
   * has none. Not promised to stay across revisions; exporters don't write it.
   */
  occurrenceId?: string;
}

/** A part reference: one placement of a part in a component, or at the top (`Scene.rootParts`). */
export interface PartRef {
  /**
   * The node's id, unique among the scene's components, placements, parts, materials and layers, below `Scene.nextId`
   * (scene-ids.ts). Importers and SceneBuilder give every node one; absent in a scene built by hand without a counter.
   */
  id?: number;
  /** Index into `Scene.parts`. */
  part: number;
  /** From the part's coordinates to the component's. */
  transform: Mat4;
  /** An index into `Scene.materials`: this placement's colour. */
  material?: number;
  /** False: hidden (STEP: an invisible style). */
  visible?: boolean;
  /** The placement's own name (STEP: its NAUO's), where it has one; else the product's, else the part's. */
  name?: string;
  /** The placement's sources (STEP: its NAUO). */
  sources?: SourceId[];
  /** The placement's metadata. */
  properties?: Properties;
  /**
   * An id the file means to keep across its revisions (3MF's production UUID, our own files' node id), as written;
   * absent where it has none. What matching a revision's nodes to an earlier one's pairs first after the same bytes;
   * exporters don't write it.
   */
  persistentId?: string;
  /**
   * The file's own id for this use (STEP: its NEXT_ASSEMBLY_USAGE_OCCURRENCE's `id`), as written; absent where it
   * has none. Not promised to stay across revisions; exporters don't write it.
   */
  occurrenceId?: string;
  /** The leaf product it places (STEP: its product definition), where the source has one: what its component held. */
  product?: Product;
}

/** A leaf product, as a part reference places it: what its component would hold besides the part. */
export interface Product {
  /** The product's name. */
  name: string;
  /** Where it came from (STEP: its product definition). */
  sources: SourceId[];
  /** Its metadata (part number, life-cycle stage, ...). */
  properties: Properties;
}

/** A component's geometry in another file. */
export interface ExternalReference {
  /** The referenced file, as the source names it (often a bare file name, relative to the source file). */
  uri: string;
  /** Its format, where the source says. */
  format?: string;
}

/**
 * A leaf of the scene: geometry with an origin, as exact geometry a backend can tessellate (`brep`), as meshes, or
 * both (the package's README.md): meshes from the source file (`meshesFromFile`) or made from the B-rep by a
 * tessellator for a purpose (the slots: tessellateScene fills them). Curves and points alone are a mesh with no
 * triangles. A part with neither is empty.
 */
export interface Part {
  /**
   * The node's id, unique among the scene's components, placements, parts, materials and layers, below `Scene.nextId`
   * (scene-ids.ts). Importers and SceneBuilder give every node one; absent in a scene built by hand without a counter.
   */
  id?: number;
  /** Its name. */
  name: string;
  /** Where it came from (STEP: its shape representation). */
  sources: SourceId[];
  /** Its metadata. */
  properties: Properties;
  /**
   * An id the file means to keep across its revisions (3MF's production UUID, our own files' node id), as written;
   * absent where it has none. What matching a revision's nodes to an earlier one's pairs first after the same bytes;
   * exporters don't write it.
   */
  persistentId?: string;
  /**
   * Whether its details' ids (its file meshes' faces', edges', curves' and points') are its file's own and kept across
   * our writes (our own files' with their extras), so the same id in a revision is the same detail; absent where they
   * are numbered by the file's order (mesh-ids.ts), which a revision can change. Exporters don't write it.
   */
  detailIdsKept?: boolean;
  /**
   * A point near the part's geometry, in its own coordinates: tessellators subtract it before converting to Float32.
   */
  origin: Vec3;
  /** An index into `Scene.materials`: the part's colour. */
  material?: number;
  /** Materials of individual faces, by the face's source id (a STEP ADVANCED_FACE, say); override `material`. */
  faceMaterials?: { face: number; material: number }[];
  /**
   * Whether the part's faces bound solids, as the source states it (STEP: every face in a closed shell, a solid's or a
   * surface model's; false if any is in an open shell); absent when it doesn't say (no faces, faces in no shell,
   * tessellated faces, a mesh). What a section can be capped on (the viewer), whatever small gaps the meshes have.
   */
  closed?: boolean;
  /** Exact geometry, tessellated on demand by a backend. */
  brep?: Brep;
  /**
   * A part without a B-rep model: the next id its file meshes' faces, edges, curves and points may take (mesh-ids.ts),
   * above every id they hold and never lowered, as a B-rep model's counter (cad-brep's `part.nextId`) is for its rows.
   * Absent where the part has a B-rep model (its counter is the model's) or was built by hand without one.
   */
  nextId?: number;
  /** Every mesh the importer read for the part (each `provenance` 'file'). */
  meshesFromFile?: Mesh[];
  /**
   * The part's mesh for each purpose: one of `meshesFromFile`, or one a tessellator made (`provenance` 'tessellated').
   * tessellateScene writes its target's slot (and `meshForExport` where asked), and clears it where the part fails, so
   * no older mesh stands for this run's. Absent: none for that purpose.
   */
  meshForRendering?: Mesh;
  /** The part's mesh for manufacturing, as `meshForRendering` is for rendering. */
  meshForManufacturing?: Mesh;
  /** The part's mesh for analysis, as `meshForRendering` is for rendering. */
  meshForAnalysis?: Mesh;
  /**
   * The mesh exporters write for the part (export.ts's exportView): filled by chooseFileMeshes or tessellateScene
   * with `forExport`. Absent or empty: nothing to draw.
   */
  meshForExport?: Mesh;
  /**
   * Its faces' measures on the exact geometry, which meshes are judged by (faceFailures): from a backend that meshed
   * the B-rep, or read from one of our exports; kept when the B-rep isn't.
   */
  measures?: Measures;
  /**
   * A stretch baked into the part (stretch.ts: a placement's, rigid.ts, or the scene editor's stretchPart): the
   * stretch (column-major, no translation), applied about the part's coordinates' origin: a mirror, a scale or a
   * shear; `of` the part it's a copy of, where that part is in the scene too (rigid.ts: where it's placed too;
   * otherwise the part itself was stretched). Absent where the only stretch was an even scale (a conversion: a file's
   * unit, say).
   */
  stretched?: { stretch: Mat4; of?: number };
  /**
   * The last healing's and meshing's time on the part (healScene's, tessellateScene's; work.ts sums them). In memory
   * only and maybe absent: it changes with the host's load, so it's never saved (kerne's own file format included)
   * nor written to any output, and two loads of the same input may differ only in it and `Brep.healMs`.
   */
  work?: { heal?: WorkSpan; mesh?: WorkSpan };
}

/**
 * A part's time in one phase: `ms` the time it took, counted from when a worker took each of its jobs to the job's
 * end (so not its time waiting in a queue), plus its time on this thread (a backend run here, tessellateScene's own
 * work on its result); `startMs` when its first job began and `endMs` when it was done, on this thread's
 * performance.now().
 */
export interface WorkSpan {
  /** When its first job began. */
  startMs: number;
  /** When it was done. */
  endMs: number;
  /** The time it took, in milliseconds. */
  ms: number;
}

/** A part's measures on its exact geometry (the package's README.md). */
export interface Measures {
  /** Who measured: a backend's name and version, or `source` for a file that stated them. */
  by: string;
  /** By the face's source id, as `Mesh.faces` and `faceMaterials` are keyed. */
  faces: Map<number, FaceMeasures>;
  /**
   * The model the measures are of, with its analysis (`Mesh.sourceBrepHash`'s hash): a part's file meshes are judged
   * against its unhealed model and a tessellation is made from the healed one. Absent: not known.
   */
  sourceBrepHash?: string;
}

/** One face's measures, in millimetres: summed over the pieces a backend's shape healing split it into. */
export interface FaceMeasures {
  /** Its surface area, in square millimetres. */
  area: number;
  /** The length of its boundary (every edge of every loop, a seam twice), in millimetres. */
  perimeter: number;
  /** The measuring backend found the face's geometry sound (OCCT: BRepCheck_Analyzer); false: not to be trusted. */
  valid: boolean;
  /**
   * How many times the face is meshed, where more than once: a face several shells use (AP209's solids sharing faces)
   * is meshed once in each, under its one id, so its triangles are judged against `area` times this.
   */
  uses?: number;
  /**
   * The area oracle's area and its error estimate (mm^2), where it trusts the face (TessellationResult's `oracle`):
   * what a user is shown beside `area`, which is the oracle's too where the backend's was off or unsound.
   */
  oracle?: { area: number; error: number };
}

/**
 * A part's exact geometry: its B-rep model, parsed at import into one buffer (cad-brep, its README.md), what
 * backends mesh and exporters write. Nothing in it refers to the source file, which its importer's caller can drop.
 */
export interface Brep {
  /** The model's buffer, in millimetres. */
  model: BrepData;
  /**
   * The model's analysis (cad-brep's analysis-layout.ts: what was measured of it and where each value came from,
   * the measures of the traces healing made among them), where one was made: healing's (cad-heal's healScene) of the
   * healed model. Tied to `model` by its hash: whatever replaces `model` must replace or drop it.
   */
  analysis?: BrepAnalysis;
  /**
   * How long the healing that made the model took (milliseconds of wall time in the thread or worker it healed in:
   * cad-heal's HealedPart.ms). Present exactly where cad-brep's healingOf(model, analysis) says the model is a healed
   * one (a healing row whose fixes aren't 0; a model healing off put back as its source is not): cad-heal's healScene
   * keeps it where healing again fails elsewhere or gives the model back as it was, and whatever replaces the model
   * with another (rigid.ts's copies) drops it with the analysis. Not part of the model or its analysis, and in memory
   * only, maybe absent: it changes with the host's load, so it's never saved (kerne's own file format included).
   */
  healMs?: number;
  /**
   * The box of the part's vertices (STEP: its VERTEX_POINTs, else all its points), in its coordinates: not a bound
   * (curved faces bulge past their vertices), an estimate of where it is before it's meshed (sceneBounds).
   */
  vertexBox?: Box;
}

/**
 * What a tessellated mesh was made with: the backends (each by its TessellatorInfo name, as `tess-kerne`, `occt`,
 * `smlib`, and version; no fallback: none), the target, the limits asked (the linear deflection in millimetres, the
 * angles in degrees, as a setting gives them: from radians rounded to 12 significant digits, so 15 reads back as 15)
 * and whether faces in error were kept. Not what the target derives (its longest edge, stretch caps and budgets: a
 * function of the target alone), the timeout (it decides nothing deterministically), nor the cap ceiling and memory
 * budget (a mesh cache store's parameters).
 */
export interface TessellationParameters {
  /** The primary backend, by its TessellatorInfo name. */
  primaryBackend: string;
  /** The fallback backend, by its TessellatorInfo name; absent: no fallback. */
  fallbackBackend?: string;
  /** The primary backend's version (TessellatorInfo.version). */
  primaryBackendVersion: string;
  /** The fallback backend's version (from TessellatorInfo.backends); absent: no fallback. */
  fallbackBackendVersion?: string;
  /** The target it was made for. */
  target: TargetName;
  /** The linear deflection asked (before the target's floor), in millimetres. */
  deflectionLimitMillimeters: number;
  /** The angular deflection asked of faces, in degrees. */
  surfaceAngleLimitDegrees: number;
  /** The angular deflection asked of edges, in degrees. */
  edgeAngleLimitDegrees: number;
  /** The smallest triangle angle asked (the target's, unless given), in degrees. */
  minTriCornerLimitDegrees: number;
  /** Whether faces in error under the target were kept in the mesh rather than withheld. */
  keepFailingFaces: boolean;
  /** Whether its normals were stored as oct16 (Mesh.octNormals); absent: as made. */
  octNormals?: boolean;
  /** The step of the grid its positions were moved to (Mesh.quantization), in millimetres; absent: none. */
  positionStep?: number;
}

/** A file mesh's accuracy as its source states it (STEP's chordal and angular deviation): shown, never deciding. */
export interface StatedAccuracy {
  /** Millimetres. */
  chordal?: number;
  /** Degrees. */
  angular?: number;
}

/** A triangle mesh, with any wireframe curves and points, in the part's coordinates minus `origin`. */
export interface Mesh {
  /** The point subtracted from its positions, in the part's coordinates. */
  origin: Vec3;
  /** Read from the part's file, or made from its B-rep by a tessellator; absent: not said (a mesh made by hand). */
  provenance?: 'file' | 'tessellated';
  /**
   * What it was made with: present on every tessellated mesh; on a file mesh, where its file recorded them (our own
   * export read back), else absent.
   */
  tessParams?: TessellationParameters;
  /**
   * The B-rep model and analysis it was made from (a file mesh judged against a model: those), as sourceBrepHash
   * hashes them (brep-hash.ts): set by tessellateScene on every mesh it makes; absent where there's no B-rep, or it
   * isn't known.
   */
  sourceBrepHash?: string;
  /** Its faces' triage records (packages/tess-kerne/docs/dev-notes.md), where they were made. */
  faceTriageRecords?: FaceRecords;
  /** The faces whose triangles the fallback made, by id ascending, or 'all' for its whole result; absent: none. */
  facesFromFallback?: 'all' | number[];
  /** The faces withheld from it, in error under its target (their records still kept), by id; absent: none. */
  withheldFaces?: number[];
  /**
   * Where the expected counts its faces were triaged by came from (TriageOutput's): set by tessellateScene on a mesh
   * it triaged; absent where it wasn't.
   */
  expectedFrom?: ExpectedFrom;
  /** A file mesh's accuracy as its source states it; absent: none stated, or a tessellated mesh. */
  statedAccuracy?: StatedAccuracy;
  /** The box of everything it draws, in its coordinates (positions' frame); none if it draws nothing (meshBox). */
  box?: Box;
  /**
   * 3 numbers a vertex, minus `origin`; absent where `quantizedPositions` holds them (one of the two is always
   * present: read them through floatPositions where either may be).
   */
  positions?: Float32Array;
  /**
   * The positions as 3 grid numbers a vertex, on `quantization`'s grid (thin.ts), in place of `positions`;
   * absent: `positions` holds them.
   */
  quantizedPositions?: Uint16Array;
  /** The grid `quantizedPositions` are on; present exactly where they are. */
  quantization?: Quantization;
  /** 3 numbers a vertex: its normal. Absent where `octNormals` holds them, or there are none (floatNormals). */
  normals?: Float32Array;
  /** The normals as oct16, 2 numbers a vertex (thin.ts), in place of `normals`. */
  octNormals?: Int8Array;
  /**
   * 3 vertex indices a triangle: 16 bits where the mesh has at most 65535 vertices and was thinned (thinMesh), else 32
   * (wideIndices gives 32 bits whatever it holds).
   */
  indices: Uint16Array | Uint32Array;
  /**
   * Which vertices are one point: vertex i is a split of `splitOf[i]`, its class's smallest index, every vertex of a
   * class at the same position (split.ts). Absent with `splitOfBy` present: every vertex its own.
   */
  splitOf?: Uint32Array;
  /** How the classes were made (split.ts); absent: unknown (`splitOf` absent too). */
  splitOfBy?: SplitOfBy;
  /**
   * Index ranges per source face; they partition `indices`. A face may repeat. A mesh-only part's every range has an
   * id (mesh-ids.ts); a B-rep part's has its face's, null where no model face names it (OCCT's STEP reader's own).
   */
  faces: { source: number | null; start: number; count: number }[];
  /** The B-rep's edges' polylines, all concatenated, 3 numbers a point. */
  edgePositions?: Float32Array;
  /**
   * Each edge's points in `edgePositions` (`start` and `count` in points): its id, null where nothing in the source
   * names it (a backend's seam, an edge derived from a mesh: not referable), its kind, and for a shared edge
   * `dihedral`, the largest angle between the two faces' normals along it (radians).
   */
  edges?: { source: number | null; start: number; count: number; kind: EdgeKind; dihedral?: number }[];
  /** Wireframe curves (not faces' edges) as polylines, all concatenated. */
  curvePositions?: Float32Array;
  /**
   * Each curve's points in `curvePositions` (`start` and `count` in points) and its id: its item's, or its line
   * object's (every segment of a glTF lines primitive, say, the same); null only in a mesh built by hand.
   */
  curves?: { source: number | null; start: number; count: number }[];
  /** Isolated points, 3 numbers a point. */
  points?: Float32Array;
  /**
   * Each point's id: its item's, or its points object's (every point of a glTF points primitive, say, the same);
   * null only in a mesh built by hand.
   */
  pointSources?: (number | null)[];
  /**
   * Outlines of faces that failed to mesh (faceFailures), from the backend (a failed piece's edges) or else the
   * B-rep model (faceOutlines): polylines, all concatenated, one or more a face (its edges).
   */
  faceOutlinePositions?: Float32Array;
  /** Each outline's points in `faceOutlinePositions` (`start` and `count` in points), and its face's id. */
  faceOutlines?: { source: number; start: number; count: number }[];
  /**
   * The faces at a defect that keeps the mesh from being a closed, oriented manifold over its closed shells: those
   * the shell check's diagnostic names (all of them, where its message names ten), in its order, then those along
   * the mesh edges used once that the open-edge diagnostic counts (tessellateScene's check, manifold.ts's
   * `shellDefects`). None if it is one, or wasn't checked.
   */
  defectFaces?: number[];
  /**
   * Those defects' mesh edges (used once, twice the same way, or more than twice) as segments: each 6 numbers, its two
   * ends (as `positions` holds them). None where there are none, or it wasn't checked.
   */
  defectEdgePositions?: Float32Array;
}

/**
 * A mesh edge's kind: between two faces (`shared`), a face's seam along a closed surface's period line (`seam`), used
 * by one face only (`free`), or collapsed to a point at a pole or apex (`degenerate`).
 */
export type EdgeKind = 'shared' | 'seam' | 'free' | 'degenerate';

/** A colour, referred to by index from components, part references, parts and instance overrides. */
export interface Material {
  /**
   * The node's id, unique among the scene's components, placements, parts, materials and layers, below `Scene.nextId`
   * (scene-ids.ts). Importers and SceneBuilder give every node one; absent in a scene built by hand without a counter.
   */
  id?: number;
  /** Its name. */
  name?: string;
  /** RGB in [0, 1], as the source gives it (STEP colours are sRGB). */
  color: Vec3;
  /** 1 opaque, 0 invisible. */
  opacity: number;
  /** Where it came from. */
  sources: SourceId[];
}

/** A named group of parts and faces (STEP's presentation layers). */
export interface Layer {
  /**
   * The node's id, unique among the scene's components, placements, parts, materials and layers, below `Scene.nextId`
   * (scene-ids.ts). Importers and SceneBuilder give every node one; absent in a scene built by hand without a counter.
   */
  id?: number;
  /** Its name. */
  name: string;
  /** Its description. */
  description?: string;
  /** Whether it's shown. */
  visible: boolean;
  /** Members: whole parts, by index into `Scene.parts`. */
  parts: number[];
  /** Members: single faces, `part` an index into `Scene.parts` and `face` a face id. */
  faces: { part: number; face: number }[];
  /** Where it came from. */
  sources: SourceId[];
}

/** A change to one instance in the expanded tree. */
export interface InstanceOverride {
  /**
   * Indices from the root: into `Scene.roots`, then into each component's `children`; empty with `ref`, a root part
   * (an index into `Scene.rootParts`).
   */
  path: number[];
  /**
   * Only this part reference of the component at `path` (an index into its `parts`), not the whole subtree (so
   * importers can say what a format says per placed part). Absent: everything beneath.
   */
  ref?: number;
  /** An index into `Scene.materials`: the instance's colour. */
  material?: number;
  /** False: the instance hidden; true or absent: as its part references say. */
  visible?: boolean;
  /** Per-face materials of this instance's parts (STEP: context-dependent overriding styles on faces). */
  faceMaterials?: { part: number; face: number; material: number }[];
  /** Where it came from. */
  sources: SourceId[];
}
