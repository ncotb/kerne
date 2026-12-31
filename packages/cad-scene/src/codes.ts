// What a diagnostic says, for code: its `code` (a namespaced name) and its `data` (typed per code), beside the message
// for people. Logic tests the code and reads the data, never the message, so a message can be reworded or translated
// without changing what anything does. Each code's message is made by its builder here (DIAGNOSTIC_MESSAGES), shared
// by every producer, so the same thing is said the same way whichever backend says it.

import { HEAL_MESSAGES, type HealDiagnosticData } from './heal-codes.ts';
import { IMPORT_MESSAGES, type ImportDiagnosticData } from './import-codes.ts';
import { EXPORT_MESSAGES, type ExportDiagnosticData } from './export-codes.ts';
import { KERNE_MESSAGES, type KerneDiagnosticData } from './kerne-codes.ts';
import { EDIT_MESSAGES, type EditDiagnosticData } from './edit-codes.ts';
import { IDS_NAMED, namedIds } from './named-ids.ts';

export { IDS_NAMED, namedIds };
import type { PoolErrorCode, TidyStep } from './errors.ts';
import type { SourceId } from './scene.ts';
import type { Criterion } from './targets.ts';
import { describeWires, type MissingWires } from './wires.ts';

/** A face that failed to mesh and why: tess-kerne's status (result.h's Status, by name) and the backend's cause. */
export interface FaceCause {
  /** The face's id (0 for a face without one). */
  face: number;
  /** tess-kerne's status for the face, by name. */
  status: string;
  /** None where the backend gave none. */
  cause?: string;
  /**
   * The cause's kind, where the backend names one (tess-kerne's FaceCause: `boundaryCrossing`, `outOfMemory`, ...):
   * what logic decides on, the cause's words being for people.
   */
  kind?: string;
}

/**
 * A face kept with defects, as TessellationResult.defects holds it: `what` in words; `pastLimits` where the defect is
 * past the backend's own limits for keeping it; as numbers where the backend gives them (tess-kerne): its triangles
 * turned against the surface, its deviation over max(d, tol) (a lower bound where past the limits), whether it's at
 * its point cap, and the edge or vertex (by id) farthest off its surface and how far in mm.
 */
export interface FaceDefect {
  /** The face's id. */
  entityId: number;
  /** Whether the defect is past the backend's own limits for keeping the face. */
  pastLimits: boolean;
  /** The defects in words, for people. */
  what: string;
  /** How many of its triangles are turned against the surface. */
  turned?: number;
  /** Its mesh's deviation from the surface over max(d, tol); a lower bound where past the limits. */
  deviation?: number;
  /** Whether its mesh stopped at its point cap. */
  capped?: boolean;
  /** The edge or vertex (by id) farthest off the face's surface, and its distance from it in millimetres. */
  offSurface?: { kind: 'edge' | 'vertex'; id: number; distance: number };
}

/** A mesh edge at a manifold defect: its kind, the faces using it with how often, the model edges it may lie on. */
export interface DefectEdgeUse {
  /** `misoriented`, used twice the same way; `nonManifold`, used more than twice. */
  kind: 'misoriented' | 'nonManifold';
  /** The faces using the mesh edge, each `[face id, times used]`, most uses first. */
  uses: [number, number][];
  /** The ids of the model edges the mesh edge may lie on; empty where it lies on none. */
  on: number[];
}

/** A criterion a face's mesh is past, and by how much (targets.ts's CriterionClass, as a message needs it). */
export interface CriterionFinding {
  /** The criterion. */
  criterion: Criterion;
  /**
   * The face's value and its limit, in the records' units: millimetres (crit-distance), degrees (crit-angle), radians
   * (crit-smallest-angle), square millimetres (crit-area), counts otherwise.
   */
  value?: number;
  /** See `value`; for crit-area the measured (oracle's) area. */
  limit?: number;
  /**
   * How far past: the value over the limit (crit-smallest-angle the limit over the value); for crit-area the
   * difference from the limit as a fraction of it, for crit-folds the folded triangles' share of the mesh's area.
   */
  ratio?: number;
  /** crit-area unmeasurable: past by an amount not measured. */
  unmeasured?: boolean;
  /** The value the worst at samples, a lower bound on the face's worst. */
  sampled?: boolean;
  /** crit-edge-distance: the face's edge the value is of (the worst against its limit). */
  edge?: number;
}

/** What a target's messages say of it: its name and the meshing limits its criteria words name. */
export interface TargetWords {
  /** The target's name. */
  name: string;
  /** The smallest triangle angle it allows, in radians. */
  minAngle: number;
  /** The longest edge it allows, as a fraction of the part's size; absent where it sets none. */
  maxEdge?: number;
}

/** Faces past a criterion (a target summary's count by criterion). */
export interface CriterionFaces {
  /** The criterion. */
  criterion: Criterion;
  /** The ids of the faces past it. */
  faces: number[];
}

/**
 * An error a request threw, as data: its message (`error`), and where it's a PoolError or TessellationError, its
 * `errorCode`, its time limit (`timeoutMs`) where it has one, and a lost worker's signal or exit code (errors.ts's
 * thrownData).
 */
export interface Thrown {
  /** The error's message. */
  error: string;
  /** The PoolError's or TessellationError's code; absent for any other error. */
  errorCode?: PoolErrorCode;
  /** A timeout's limit in milliseconds (wall or CPU time, as `errorCode` says). */
  timeoutMs?: number;
  /** A lost worker's (errorCode 'workerLost'): the signal that ended its process. */
  signal?: string;
  /** A lost worker's (errorCode 'workerLost'): the code its process exited with, where no signal ended it. */
  exitCode?: number;
  /** A tidy's (cad-scene's poolTidier) error: the steps it was taking. */
  tidySteps?: TidyStep[];
  /** Set where the part's mesh failed in being made thin (tessellateScene's thinner, or thinMesh on its thread). */
  thinning?: true;
}

/** What was wrong with a backend's mesh of a part (fallback.ts's judgeResult and the target's choice), by kind. */
export type MeshProblem =
  /** The request threw. */
  | ({ kind: 'threw' } & Thrown)
  /** The part without triangles (said by none of its errors). */
  | { kind: 'noTriangles' }
  /** `count` faces without triangles (`how` 'failed'), meshed only in part, or over their area. */
  | { kind: 'faces'; how: 'failed' | 'partly' | 'excess'; count: number }
  /** Faces the backend kept with a defect past its own limits. */
  | { kind: 'pastLimits'; count: number }
  /** Mesh edges open. */
  | { kind: 'open'; count: number }
  /** A closed shell's mesh not a closed, oriented manifold: mesh.notManifold's data. */
  | { kind: 'notManifold'; shells: DiagnosticData['mesh.notManifold'] }
  /** Faces the target wants replaced: in error (`on` 'error'), or missing a true limit. */
  | { kind: 'target'; count: number; on: 'error' | 'warn'; target: string }
  /** An error the result said: its words, code and data. */
  | { kind: 'said'; text: string; code: string; data: unknown };

/** Each code's data. Lists are whole (a message may name only the first few). */
export interface DiagnosticData extends HealDiagnosticData, ImportDiagnosticData, ExportDiagnosticData,
  KerneDiagnosticData, EditDiagnosticData {
  /**
   * Faces that failed to mesh: `count` of them, `faces` the ids known (every one, or fewer where a backend only
   * counts, none where it gives no ids).
   */
  'mesh.facesFailed': { count: number; faces: number[] };
  /** A mesh open along `count` model edges, `edges` their ids where known. */
  'mesh.openEdges': { count: number; edges?: number[] };
  /**
   * A mesh not a closed, oriented manifold over its closed shells: its mesh edges used once, used twice the same way
   * and used more than twice, its vertices whose triangles aren't one fan, the faces at them (ids, most first), and
   * the edges used twice the same way or more than twice; `apart`, where any, the open edges closed by position but
   * not by the mesh's vertex classes (the model's topology: faces whose points only coincide).
   */
  'mesh.notManifold': { open: number; misoriented: number; nonManifold: number; vertices: number; faces: number[];
    edges: DefectEdgeUse[]; apart?: number };
  /** Each face that failed to mesh, with its status and cause (tess-kerne's). */
  'mesh.causes': { causes: FaceCause[] };
  /** Each face kept with defects (tess-kerne's keepDefects). */
  'mesh.keptDefects': { defects: FaceDefect[] };
  /** Model edges joined exactly (joinResult): `edges` their ids. */
  'mesh.joined': { edges: number[] };
  /** Model edges zipped (zipResult): `edges` their ids, `faces` the faces from the other backend made again. */
  'mesh.zipped': { edges: number[]; faces: number[] };
  /** Open edges of three or more faces not zipped, each with its polylines and how far apart they are. */
  'mesh.manyFaces': { edges: { edge: number; polylines: number; gap: number }[] };
  /**
   * Faces no backend meshed, filled (fillResult): `faces` all of them, `wide` those wider than the deflection filled
   * as narrower than their tolerance, `folded` those whose fill has a triangle turned over.
   */
  'mesh.filled': { faces: number[]; wide: number[]; folded: number[] };
  /**
   * Solids' shells facing into the material, turned over in the mesh (orientResult): their ids (null for a shell
   * without one), and `healed`, the backend whose mesh was against the healed model's orientation, where healing
   * oriented them.
   */
  'mesh.turned': { shells: (number | null)[]; healed?: string };
  /** Closed shells of a mesh turned over (orientShells: inside out, inside no other shell). */
  'mesh.shellsTurned': { count: number };
  /** Degenerate triangles dropped. */
  'mesh.degenerate': { count: number };
  /** Faces meshed short of or over their measured areas. */
  'mesh.areaOff': { faces: number[] };
  /** Faces' measured areas replaced by the area oracle's, the backend's more than `beyond` (a fraction) off. */
  'mesh.measuresReplaced': { count: number; beyond: number };
  /** The model's wireframe curves and points a backend's result left out. */
  'mesh.wiresMissing': { curves: number[]; points: number[]; backend: string };
  /** A part a backend failed whole: `kind` the backend's own class of failure, `reason` in words. */
  'mesh.partFailed': { backend: string; kind: string; reason: string };
  /**
   * A part's time limit in a backend's worker raised for its expected triangles (`expected`, at `msPerTriangle` each,
   * the target's): from `fromMs` to `toMs` (`cpu`: of the worker thread's CPU time, the wall limit raised in step;
   * else of wall time).
   */
  'mesh.timeLimitRaised': { backend: string; fromMs: number; toMs: number; cpu: boolean; expected: number;
    msPerTriangle: number };
  /**
   * A backend's builder's warning (kerne-smlib's, kerne-occt's): `kind` the builder's own, `left` what it left out
   * (SMLib's), `entity` what it's of (OCCT's), `ids` those entities' ids, `fields` the kind's own (a curve's or
   * surface's kind, a status), `reason` in words (the backend's table, from the rest).
   */
  'build.warning': { builder: string; kind: string; left?: string; entity?: string; ids: number[];
    fields?: Record<string, string | number>; reason: string };
  /** Outlining the faces that failed to mesh threw: its error (Thrown); the mesh kept without outlines. */
  'mesh.outlineFailed': Thrown;
  /** A part's tessellation threw (a backend's failure or time limit): its error (Thrown). */
  'tessellation.failed': Thrown;
  /** B-rep parts not meshed: the backend doesn't take B-rep models, only `formats`. */
  'tessellation.brepRefused': { count: number; backend: string; formats: string[] };
  /**
   * Parts failing an export's target (applyFailing): each part and its source id where it has one; `written` false
   * where the export is refused (nothing written), else `meshes` whether they're written with their meshes (else
   * without).
   */
  'target.partsFailing': { target: string; parts: { part: number; id?: number }[]; written: boolean;
    meshes?: boolean };
  /** The area oracle (cad-oracle) failed to load in a worker, cad-scene's used instead (kerne-workers): its error. */
  'pool.oracleFailed': { error: string };
  /**
   * An appearance file not read (appearance.ts's readAppearance): where (`at`: a field's place, `overrides[2].alpha`;
   * empty for the whole text) and why: not JSON, not an appearance file, its overrides not a list, a value of the
   * wrong type or out of range, a field it doesn't have.
   */
  'appearance.malformed': { at: string; reason: 'json' | 'notAppearance' | 'notList' | 'type' | 'range' | 'unknown' };
  /** An appearance file of another version than those read. */
  'appearance.version': { version: string; supported: number[] };
  /**
   * An appearance file made on another model than the one it's applied to (another SHA-256, or without one another
   * name): the file's model's name, where it says one.
   */
  'appearance.otherModel': { name?: string };
  /** An appearance override's key naming no node of the scene: its override left out. */
  'appearance.noMatch': { key: string };
  /**
   * A key's bare name (`segment`) naming the first of `count` siblings of that name: written by hand, it may mean
   * another.
   */
  'appearance.firstOfSeveral': { key: string; segment: string; count: number };
  /**
   * What the export's formats can't say: faces hidden in a placement still shown (`count` of them), triangle edges
   * drawn.
   */
  'appearance.unwritable': { what: 'faceHidden' | 'triangleEdges'; count: number };
  /**
   * The triage records' inputs (part size, expected counts) couldn't be measured, in a worker (kerne-workers) or, for
   * records tessellateScene measures itself, on the calling thread.
   */
  'pool.recordInputsFailed': { error: string };
  /** A file mesh's judging (judgeFileMeshes) failed or timed out: the mesh left without records, its error. */
  'pool.judgeFailed': { error: string };
  /** A part's measures not made without meshing (measureScene): the error, and its code where it has one. */
  'pool.measureFailed': { error: string; code?: string };
  /** A face judged under a target: why (its findings), whose mesh, and how the fallback's mesh of it fails too. */
  'face.verdict': { face: number; target: TargetWords; error: boolean; by: string; findings: CriterionFinding[];
    fallback?: { by: string; criteria: Criterion[] }; kept?: true };
  /** A face without triangles under a target: who didn't mesh it, and how the fallback's mesh of it fails. */
  'face.noTriangles': { face: number; by: string[]; fallback?: { by: string; criteria: Criterion[] }; target:
    TargetWords };
  /**
   * A part's faces in error under a target (withheld, or with keepFailingFaces `kept` in the mesh) and warned of,
   * counted by criterion.
   */
  'target.summary': { target: TargetWords; withheld: number[]; kept?: number[]; warned: number[];
    errors: CriterionFaces[]; warnings: CriterionFaces[] };
  /**
   * A part meshed by the fallback backend: `problems` what was wrong with the primary's mesh (its verdict's),
   * `wires` the wireframe curves and points the primary left out.
   */
  'fallback.part': { primary: string; fallback: string; problems?: MeshProblem[]; wires?: MissingWires };
  /** Faces meshed by the fallback backend under a target. */
  'fallback.faces': { primary: string; fallback: string; target: string; problems: MeshProblem[]; faces: number[] };
  /** A wireframe curve or point the primary left out, meshed by the fallback backend. */
  'fallback.wire': { kind: 'curve' | 'point'; id: number; primary: string; fallback: string };
  /** The fallback backend did no better, so the primary's mesh is kept: the fallback's problems, under a target. */
  'fallback.noBetter': { primary: string; fallback: string; problems: MeshProblem[]; target: string };
  /** The fallback backend's request threw too: its error (Thrown). */
  'fallback.failedToo': { fallback: string } & Thrown;
  /** Faces SMLib meshed badly in their shells, meshed again alone, `improved` of them better so (kerne-smlib). */
  'smlib.retried': { retried: number; improved: number };
  /** Triangles SMLib made twice or folded back on themselves, removed (kerne-smlib). */
  'smlib.folded': { count: number };
  /**
   * The native build was asked for (runAs 'native', or a `native` file given) and not loaded, or by default its file
   * was there and it failed to load or is of another API version, so the WebAssembly module meshes (kerne-smlib): no
   * binary for this platform, one that failed to load (`reason`, the loader's words), one of another API version, or
   * not Node.
   */
  'smlib.nativeUnavailable': { kind: 'missing' | 'loadFailed' | 'apiVersion' | 'notNode'; file: string;
    reason: string };
  /**
   * The part's estimated memory (bytes, from tess-kerne's expected triangles) passed its memory budget, so SMLib meshed
   * it at a coarser linear deflection, `from` -> `to` mm, its estimate there by the 1/d rule `estimate` (kerne-smlib).
   */
  'smlib.memoryCoarsened': { budget: number; estimate: number; from: number; to: number };
  /**
   * The part's estimated memory passed its memory budget, by the 1/d rule, even at the coarsest linear deflection the
   * budget allows (`linearDeflection` mm, a hundredth of the part's size, or the request's where that's coarser),
   * its estimate there `estimate`, so SMLib meshed nothing (kerne-smlib).
   */
  'smlib.memoryRefused': { budget: number; estimate: number; linearDeflection: number };
  /**
   * SMLib's tessellator (SmApiTessellate) returned statuses other than success (kerne-smlib): each status with how many
   * of the part's calls returned it, and the faces whose call was theirs alone (a face meshed again alone); a shell's
   * call names no face.
   */
  'smlib.tessellateStatus': { statuses: { status: number; count: number }[]; faces: number[] };
  /**
   * The native build was asked for (runAs 'native', or a `native` file given) and not loaded, or by default its file
   * was there and it failed to load or is of another API version, so the WebAssembly module meshes (kerne-occt): no
   * binary for this platform, one that failed to load (`reason`, the loader's words), one of another API version, or
   * not Node.
   */
  'occt.nativeUnavailable': { kind: 'missing' | 'loadFailed' | 'apiVersion' | 'notNode'; file: string;
    reason: string };
  /**
   * A message OCCT printed while meshing a part (kerne-occt), as printed less the asterisks around it: `text` what's
   * kept of it, `charsLeftOut` how many characters past the part's limit were left out.
   */
  'occt.printed': { text: string; charsLeftOut: number };
  /** Messages OCCT printed past the part's limit, left out (kerne-occt). */
  'occt.printedLeftOut': { count: number };
  /** Faces OCCT meshed that it couldn't map to a STEP entity id (kerne-occt's STEP route). */
  'occt.facesUnmapped': { count: number };
  /** Wireframe curves OCCT made that it couldn't map to a STEP entity id (kerne-occt's STEP route). */
  'occt.curvesUnmapped': { count: number };
  /** Wireframe curves OCCT failed to discretize, left out (kerne-occt). */
  'occt.curvesNoPolygon': { count: number };
}

/**
 * A diagnostic's code: what it says, namespaced (`mesh.`, the meshes' defects; `smlib.`, kerne-smlib's own; `occt.`,
 * kerne-occt's; `pool.`, kerne-workers'; `import.`, an importer's; `cache.`, a mesh cache's;
 * `edit.`, the scene editor's).
 */
export type DiagnosticCode = keyof DiagnosticData;

/** The opening words of mesh.causes' message: "<status>: <cause> <n> (#id, ...)" entries follow, joined by "; ". */
export const CAUSES_HEAD = 'faces failed to mesh, by cause: ';
/** The opening words of mesh.keptDefects' message: "<n> (#id (defects), ...)" follows. */
export const KEPT_HEAD = 'faces kept with defects: ';
/** mesh.notManifold's edges a message describes, at most. */
export const EDGES_DESCRIBED = 3;


/**
 * A defect edge in words: where it lies and who uses it how often ("on edge #7, used 4 times: twice by #1, ..."; one
 * used twice the same way, "on edge #7, by #1 and #2").
 */
function edgeWords(e: DefectEdgeUse): string {
  const where = e.on.length ? `on edge ${e.on.map((x) => `#${x}`).join(' or ')}`
    : e.uses.length === 1 ? `inside face #${e.uses[0]![0]}` : 'on no edge its faces share';
  const n = e.uses.reduce((t, [, k]) => t + k, 0);
  const times = (k: number) => (k === 1 ? 'once' : k === 2 ? 'twice' : `${k} times`);
  const by = e.uses.map(([f, k]) => `${times(k)} by #${f}`).join(', ');
  return e.kind === 'misoriented' ? `${where}, by ${e.uses.map(([f]) => `#${f}`).join(' and ')}`
    : `${where}, used ${n} times: ${by}`;
}

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

/** A mesh's problems in words, joined. */
export function problemsWords(problems: readonly MeshProblem[]): string {
  const faces = (n: number) => `${n} ${plural(n, 'face', 'faces')}`;
  return problems.map((x) => {
    switch (x.kind) {
      case 'threw': return `failed: ${x.error}`;
      case 'noTriangles': return 'no triangles';
      case 'faces': return `${faces(x.count)} ${x.how === 'failed' ? 'without triangles' : x.how === 'partly'
        ? 'meshed only in part' : `meshed over ${plural(x.count, 'its', 'their')} area`}`;
      case 'pastLimits': return `${faces(x.count)} kept with a defect past the backend's limits`;
      case 'open': return `open along ${x.count} ${plural(x.count, 'edge', 'edges')}`;
      case 'notManifold': return DIAGNOSTIC_MESSAGES['mesh.notManifold'](x.shells);
      case 'target': return `${faces(x.count)} ${x.on === 'error' ? 'in error' : 'missing a true limit'} under the `
        + `${x.target} target`;
      case 'said': return x.text;
    }
  }).join('; ');
}

/** A number in a message: 3 significant digits. */
const num = (x: number) => String(+x.toPrecision(3));
const pct = (x: number) => `${num(100 * x)} %`;
const gib = (bytes: number) => (bytes / 2 ** 30).toFixed(2);

/** Criteria whose warnings are counted in the part's summary alone: most faces of most meshes have them. */
export const SUMMARY_ONLY: ReadonlySet<Criterion> = new Set(['crit-smallest-angle', 'crit-longest-edge']);
/** How many faces a summary names for a criterion counted there alone (SUMMARY_ONLY). */
export const SUMMARY_NAMED = 5;

/**
 * Each criterion in a few words with its limit under `target`, as a summary counts faces by it and as a withheld face
 * names what the fallback's mesh of it fails; `warn`, the class counted is warnings (crit-complete warned of: only
 * the sliver fill meshed it).
 */
function criterionWords(x: Criterion, target: TargetWords, warn = false): string {
  const deg = (r: number) => num(r * 180 / Math.PI);
  switch (x) {
    case 'crit-complete': return warn ? 'meshed only by the sliver fill' : 'no triangles';
    case 'crit-manifold': return 'not manifold or not sewn into its shell';
    case 'crit-oriented': return 'its shell faced in (turned over)';
    case 'crit-area': return 'its area off the measured area';
    case 'crit-distance': return 'off its surface past the linear deflection';
    case 'crit-edge-distance': return 'an edge off its curve past the linear deflection';
    case 'crit-angle': return 'normals off past the angular deflection';
    case 'crit-turned': return 'triangles turned against its normals';
    case 'crit-folds': return 'folded';
    case 'crit-smallest-angle': return `a triangle angle under ${deg(target.minAngle)} deg`;
    case 'crit-longest-edge': return target.maxEdge !== undefined
      ? `an edge longer than ${num(100 * target.maxEdge)} % of the part's size` : 'an edge too long';
    case 'crit-triangles': return 'too many triangles';
    case 'crit-degenerate': return 'degenerate triangles';
    case 'crit-self-intersection': return 'self-intersecting';
  }
}

/** Why a face's mesh is past a criterion, in words; `who` the backend whose mesh it is. */
function reason(c: CriterionFinding, who: string): string {
  const v = c.value ?? NaN, l = c.limit ?? NaN;
  switch (c.criterion) {
    case 'crit-complete': return v > 0 ? 'meshed only by the sliver fill' : 'no triangles';
    case 'crit-manifold': return `${v} ${v === 1 ? 'edge' : 'edges'} not manifold or not sewn`;
    case 'crit-oriented': return 'its shell faced in (turned over)';
    case 'crit-area': return c.unmeasured
      ? `its mesh can't be checked against its area (${who} finds its geometry unsound)`
      : `its mesh's area ${num(v)} against ${num(l)} (${pct(c.ratio ?? 0)} ${v < l ? 'short' : 'over'})`;
    case 'crit-distance': return `up to ${num(v)} mm off its surface${c.sampled ? ' where sampled' : ''}, past `
      + `${num(l)}`;
    case 'crit-edge-distance': return `its edge${c.edge !== undefined ? ` #${c.edge}` : ''} up to ${num(v)} mm off `
      + `its curve${c.sampled ? ' where sampled' : ''}, past ${num(l)}`;
    case 'crit-angle': return `its normals up to ${num(v)} deg off${c.sampled ? ' where sampled' : ''}, past ${num(l)}`;
    case 'crit-turned': return `${v} ${v === 1 ? 'triangle' : 'triangles'} turned against its normals`;
    case 'crit-folds': return `folded (${v} ${v === 1 ? 'fold' : 'folds'}, ${pct(c.ratio ?? 0)} of its mesh's area)`;
    case 'crit-smallest-angle': return `smallest angle ${num(v * 180 / Math.PI)} deg, under ${num(l * 180 / Math.PI)}`;
    case 'crit-longest-edge': return `longest edge ${num(v)} mm, past ${num(l)}`;
    case 'crit-triangles': return `${v} triangles, past ${l}`;
    case 'crit-degenerate': return `${v} degenerate ${v === 1 ? 'triangle' : 'triangles'}`;
    case 'crit-self-intersection': return 'self-intersecting';
  }
}

/** "; the fallback's (by) mesh of it is in error too (words)", for a withheld face the fallback meshed too. */
const fallbackToo = (f: { by: string; criteria: Criterion[] } | undefined, target: TargetWords, any = true) =>
  (f && (any || f.criteria.length) ? `; the fallback's (${f.by}) mesh of it is in error too (${f.criteria
    .map((x) => criterionWords(x, target)).join(', ')})` : '');

/** A summary's count by criterion: each criterion's words and count, the faces named where counted there alone. */
function tally(list: CriterionFaces[], target: TargetWords, warn: boolean): string {
  return list.map(({ criterion: x, faces: ids }) => {
    const named = SUMMARY_ONLY.has(x) && warn ? `: ${ids.slice(0, SUMMARY_NAMED).map((i) => `#${i}`).join(', ')}`
      + (ids.length > SUMMARY_NAMED ? `, ... (${ids.length - SUMMARY_NAMED} more)` : '') : '';
    return `${criterionWords(x, target, warn)} ${ids.length}${named}`;
  }).join('; ');
}

/** "#a, #b, ..." of `ids`, the first `n` (IDS_NAMED by default). */
const listed = (ids: readonly (number | null)[], n = IDS_NAMED) => ids.slice(0, n).map((i) => `#${i}`).join(', ')
  + (ids.length > n ? ', ...' : '');

/** Each code's message from its data: the one wording every producer gives. */
export const DIAGNOSTIC_MESSAGES: { readonly [C in DiagnosticCode]: (data: DiagnosticData[C]) => string } = {
  ...HEAL_MESSAGES,
  ...IMPORT_MESSAGES,
  ...EXPORT_MESSAGES,
  ...KERNE_MESSAGES,
  ...EDIT_MESSAGES,
  'mesh.facesFailed': ({ count, faces }) => `${count} faces failed to mesh`
    + (faces.length ? `: ${namedIds(faces)}` : ''),
  'mesh.openEdges': ({ count }) => `${count} edges along which the meshes of the faces they join don't meet: the mesh `
    + 'is open there',
  'mesh.notManifold': (x) => {
    const edges = x.open + x.misoriented + x.nonManifold;
    const kinds = [[x.open, `used once${x.apart ? ` (${x.apart} of them closed only by position, not by the model)`
      : ''}`], [x.misoriented, 'used twice the same way'], [x.nonManifold,
      'used more than twice']].filter(([k]) => k).map(([k, w]) => `${k} ${w}`);
    const described = x.edges.slice(0, EDGES_DESCRIBED).map(edgeWords).join('; ')
      + (x.edges.length > EDGES_DESCRIBED ? '; ...' : '');
    const what = [edges ? `${edges} mesh ${edges === 1 ? 'edge' : 'edges'} (${kinds.join(', ')}${described
      ? `: ${described}` : ''})` : '',
    x.vertices ? `${x.vertices} ${x.vertices === 1 ? 'vertex' : 'vertices'} whose triangles aren't one fan` : '']
      .filter((s) => s).join(' and ');
    return `not a closed, oriented manifold over its closed shells: ${what}; faces ${namedIds(x.faces)}`;
  },
  'mesh.causes': ({ causes }) => {
    const by = new Map<string, number[]>();
    for (const c of causes) {
      const k = `${c.status}: ${c.cause ?? 'cause not given'}`;
      by.set(k, [...(by.get(k) ?? []), c.face]);
    }
    return CAUSES_HEAD + [...by].map(([k, ids]) => `${k} ${ids.length} (${ids.map((i) => `#${i}`).join(', ')})`)
      .join('; ');
  },
  'mesh.keptDefects': ({ defects }) => `${KEPT_HEAD}${defects.length} (`
    + `${defects.map((k) => `#${k.entityId} (${k.what})`).join(', ')})`,
  'mesh.joined': ({ edges: { length: n } }) => `${n} ${plural(n, 'edge', 'edges')} joined exactly: the meshes of the `
    + `faces ${plural(n, 'it joins', 'they join')} made to share their points along ${plural(n, 'it', 'them')}`,
  'mesh.zipped': ({ edges: { length: n }, faces }) => `${n} ${plural(n, 'edge', 'edges')} zipped: `
    + `${faces.length === 1 ? 'a face\'s mesh' : 'faces\' meshes'} from the other backend made again along `
    + `${plural(n, 'it', 'them')} to meet the neighbours' points (${listed(faces)})`,
  'mesh.manyFaces': ({ edges }) => {
    const n = edges.length;
    return `${n} open ${plural(n, 'edge', 'edges')} of three or more faces not zipped (not a manifold in the model: `
      + `left to the join): ${edges.slice(0, IDS_NAMED).map((e) => `#${e.edge} (${e.polylines < 2 ? `${e.polylines} `
        + `${plural(e.polylines, 'polyline', 'polylines')}` : `its ${e.polylines} polylines up to `
        + `${e.gap.toFixed(3)} apart`})`).join(', ')}${n > IDS_NAMED ? ', ...' : ''}`;
  },
  'mesh.filled': ({ faces, wide, folded }) => {
    const n = faces.length, its = (k: number) => plural(k, 'its', 'their');
    return `${n} ${plural(n, 'face', 'faces')} no backend meshed filled from ${its(n)} neighbours' points along `
      + `${its(n)} edges (narrower than the deflection`
      + (wide.length ? `, or than ${its(wide.length)} tolerance: ${listed(wide)}` : '') + `): ${listed(faces)}`
      + (folded.length ? `; ${its(folded.length)} rim's sides crossing within ${its(folded.length)} tolerance, a `
        + `triangle of the fill turned over: ${listed(folded)}` : '');
  },
  'mesh.turned': ({ shells, healed }) => {
    const n = shells.length, ids = shells.filter((t) => t !== null);
    const named = ids.length ? `: ${ids.slice(0, IDS_NAMED).map((i) => `#${i}`).join(', ')}`
      + (n > Math.min(ids.length, IDS_NAMED) ? ', ...' : '') : '';
    return healed !== undefined ? `${n} ${plural(n, 'shell', 'shells')} of solids meshed by ${healed} facing into the `
      + `material, against the healed model's orientation, turned over in the mesh${named}`
      : `${n} ${plural(n, 'shell', 'shells')} of solids facing into the material turned over in the mesh (its `
      + `volume of the wrong sign: the source gives ${plural(n, 'it', 'them')} facing the wrong way; the B-rep keeps `
      + `the source's orientation)${named}`;
  },
  'mesh.shellsTurned': ({ count: n }) => `${n} closed ${plural(n, 'shell', 'shells')} turned over (inside out, and `
    + 'inside no other shell)',
  'mesh.degenerate': ({ count: n }) => `${n} degenerate ${plural(n, 'triangle', 'triangles')} dropped (two corners `
    + 'at one position)',
  'mesh.areaOff': ({ faces }) => `${faces.length} ${plural(faces.length, 'face', 'faces')} meshed short of or over `
    + `${plural(faces.length, 'its', 'their')} measured area: ${listed(faces)}`,
  'mesh.measuresReplaced': ({ count: n, beyond }) => `${n} ${plural(n, 'face\'s', 'faces\'')} measured area replaced `
    + `by the area oracle's (the backend's more than ${100 * beyond}% off, or unsound)`,
  'mesh.wiresMissing': ({ curves, points, backend }) => `${describeWires({ curves, points })} not meshed by `
    + `${backend} (left out of its result)`,
  'mesh.partFailed': ({ backend, reason }) => `${backend}: ${reason}`,
  'mesh.timeLimitRaised': ({ backend, fromMs, toMs, cpu, expected }) => `${backend}: the part's time limit raised `
    + `from ${fromMs / 1000} s to ${toMs / 1000} s${cpu ? ' of CPU time' : ''} for its `
    + `${expected.toLocaleString('en')} expected triangles`,
  'build.warning': ({ builder, reason }) => `${builder}: ${reason}`,
  'mesh.outlineFailed': ({ error }) => `outlining the faces that failed: ${error}`,
  'tessellation.failed': ({ error }) => `tessellation failed: ${error}`,
  'tessellation.brepRefused': ({ count: n, backend, formats }) => `${n} B-rep ${n === 1 ? 'part' : 'parts'} not `
    + `meshed: the backend (${backend}) takes ${formats.join(', ')}, not B-rep models (cad-brep)`,
  'target.partsFailing': ({ target, parts,
    written, meshes }) => `${parts.length} ${parts.length === 1 ? 'part fails' : 'parts fail'} `
    + `the ${target} target (a face in error, a mesh not a closed manifold where the target says so, or no mesh), so `
    + (!written ? 'nothing is written (the export refused): '
      : `${parts.length === 1 ? 'it is' : 'they are'} written ${meshes ? 'with their meshes all the same'
        : 'without meshes'}: `)
    + parts.slice(0, 10).map(({ part, id }) => `#${id ?? `part ${part}`}`).join(', ')
    + (parts.length > 10 ? ', ...' : ''),
  'pool.oracleFailed': ({ error }) => `the area oracle (cad-oracle) failed to load, cad-scene's used: ${error}`,
  'appearance.malformed': ({ at, reason }) => `the appearance file ${{ json: 'isn\'t JSON',
    notAppearance: 'isn\'t an appearance file (no "kerne": "appearance")', notList: 'has no list of overrides',
    type: 'has a value of the wrong type', range: 'has an alpha outside 0 to 1', unknown: 'has a field it doesn\'t take',
  }[reason]}${at ? ` at ${at}` : ''}`,
  'appearance.version': ({ version, supported }) => `the appearance file's version ${version} isn't read (only `
    + `${supported.join(', ')})`,
  'appearance.otherModel': ({ name }) => `the appearance file was made on ${name ?? 'another model'}, not this one: `
    + 'its keys may name other nodes, or none',
  'appearance.noMatch': ({ key }) => `appearance: ${key} names no node of the model, its override left out`,
  'appearance.firstOfSeveral': ({ key, segment, count }) => `appearance: ${key}: ${segment} is the first of ${count} `
    + `of that name (${segment}:2 the second)`,
  'appearance.unwritable': ({ what, count }) => what === 'faceHidden' ? `${count} hidden ${count === 1 ? 'face'
    : 'faces'} written shown: the formats have no hiding of one face of a placed part`
    : 'triangle edges aren\'t written: the formats have no such setting',
  'pool.recordInputsFailed': ({ error }) => `triage records without part size and expected counts: ${error}`,
  'pool.judgeFailed': ({ error }) => `a mesh from the file not judged: ${error}`,
  'pool.measureFailed': ({ error }) => `the part's face measures not made: ${error}`,
  'face.verdict': ({ face, target, error, by, findings, fallback, kept }) => `face #${face}: `
    + `${findings.map((c) => reason(c, by)).join('; ')} (${by}'s mesh; ${error ? 'an error' : 'a warning'} under the `
    + `${target.name} target's limits${error ? (kept ? ', kept as asked' : ', so withheld') : ''})`
    + fallbackToo(fallback, target),
  'face.noTriangles': ({ face, by, fallback, target }) => `face #${face}: no triangles (${by.length > 1
    ? `neither ${by.join(' nor ')} meshed it` : `${by[0]} didn't mesh it`})` + fallbackToo(fallback, target, false),
  'target.summary': ({ target, withheld, kept, warned, errors, warnings }) => {
    const n = withheld.length, m = warned.length, under = `under the ${target.name} target's limits`;
    const k = kept?.length ?? 0;
    return [n ? `${n} ${plural(n, 'face', 'faces')} withheld as ${plural(n, 'an error', 'errors')} ${under} (`
      + `${tally(errors, target, false)})` : '', k ? `${k} ${plural(k, 'face', 'faces')} in error ${under} kept as `
      + `asked (${tally(errors, target, false)})` : '', m ? `${m} ${plural(m, 'face', 'faces')} warned of ${under} (`
      + `${tally(warnings, target, true)})` : ''].filter(Boolean).join('; ');
  },
  'fallback.part': ({ primary: p, fallback: f, problems, wires }) => `meshed by the fallback backend (${f}), `
    + [problems !== undefined ? `since ${p}'s mesh had problems: ${problemsWords(problems)}` : '',
      wires ? `${describeWires(wires)} left out of ${p}'s result` : ''].filter(Boolean).join('; '),
  'fallback.faces': ({ primary: p, fallback: f, target, problems, faces }) => `${faces.length} `
    + `${plural(faces.length, 'face', 'faces')} meshed by the fallback backend (${f}) under the ${target} target, `
    + `since ${p}'s mesh had problems: ${problemsWords(problems)}: ${listed(faces)}`,
  'fallback.wire': ({ kind, id, primary: p, fallback: f }) => `${kind === 'curve' ? 'wireframe curve' : 'point'} `
    + `#${id} meshed by the fallback backend (${f}), which ${p}'s result left out`,
  'fallback.noBetter': ({ primary: p, fallback: f, problems, target }) => `the fallback backend (${f}) did no `
    + `better than ${p} under the ${target} target (${problemsWords(problems)}), so ${p}'s mesh is kept`,
  'fallback.failedToo': ({ fallback, error }) => `the fallback backend (${fallback}) failed too: ${error}`,
  'smlib.retried': ({ retried, improved }) => `${retried} faces meshed badly in their shells, meshed again alone, `
    + `unhealed, healed, with shorter edges or larger (${improved} better so)`,
  'smlib.folded': ({ count }) => `${count} triangles SMLib made twice or folded back on themselves removed`,
  'smlib.nativeUnavailable': ({ kind, file, reason }) => 'SMLib meshed with its WebAssembly module, not its native '
    + `build: ${kind === 'missing' ? `no ${file} for this platform` : kind === 'notNode' ? 'not in Node'
      : kind === 'apiVersion' ? `${file} is of another API version: rebuild it (build.sh native)`
        : `${file} failed to load (${reason})`}`,
  'smlib.memoryCoarsened': ({ budget, estimate, from, to }) => `SMLib: the part's estimated memory passed its budget `
    + `(${gib(budget)} GiB, memoryBudget), so it was meshed at a linear deflection of ${num(to)} mm, not `
    + `${num(from)} mm (${gib(estimate)} GiB estimated)`,
  'smlib.memoryRefused': ({ budget, estimate, linearDeflection }) => `SMLib: the part's estimated memory `
    + `(${gib(estimate)} GiB) passes its budget (${gib(budget)} GiB, memoryBudget) even at a linear deflection of `
    + `${num(linearDeflection)} mm, so it was not meshed`,
  'smlib.tessellateStatus': ({ statuses, faces }) => 'SMLib\'s tessellator returned '
    + statuses.map(({ status, count }) => `status ${status}${count > 1 ? ` (${count} times)` : ''}`).join(', ')
    + (faces.length ? `: ${namedIds(faces)}` : ''),
  'occt.nativeUnavailable': ({ kind, file, reason }) => 'OCCT meshed with its WebAssembly module, not its native '
    + `build: ${kind === 'missing' ? `no ${file} for this platform` : kind === 'notNode' ? 'not in Node'
      : kind === 'apiVersion' ? `${file} is of another API version: rebuild it (build.sh native)`
        : `${file} failed to load (${reason})`}`,
  'occt.printed': ({ text, charsLeftOut }) => `OCCT: ${text}${charsLeftOut ? '...' : ''}`,
  'occt.printedLeftOut': ({ count }) => `OCCT: ${count} more messages left out`,
  'occt.facesUnmapped': ({ count }) => `${count} faces without a STEP entity id`,
  'occt.curvesUnmapped': ({ count }) => `${count} curves without a STEP entity id`,
  'occt.curvesNoPolygon': ({ count }) => `${count} curves failed to discretize`,
};

/** `code`'s message for `data`. */
export function messageOf<C extends DiagnosticCode>(code: C, data: DiagnosticData[C]): string {
  return (DIAGNOSTIC_MESSAGES[code] as (d: DiagnosticData[C]) => string)(data);
}

/** A diagnostic with a code: its message made from its data. */
export type CodedDiagnostic<C extends DiagnosticCode = DiagnosticCode> = { [K in C]: {
  severity: 'error' | 'warning' | 'info';
  message: string;
  /** As a Diagnostic's: kept through hasCode's narrowing. */
  source?: SourceId;
  code: K;
  data: DiagnosticData[K];
} }[C];

/** A diagnostic of `code` with `data`, its message the code's (the source added by the caller where it has one). */
export function coded<C extends DiagnosticCode>(severity: 'error' | 'warning' | 'info', code: C,
  data: DiagnosticData[C]): CodedDiagnostic<C> {
  return { severity, message: messageOf(code, data), code, data } as CodedDiagnostic<C>;
}

/** Whether `d` has code `code` (its `data` then that code's). */
export function hasCode<C extends DiagnosticCode>(d: { code?: DiagnosticCode }, code: C):
  d is CodedDiagnostic<C> {
  return d.code === code;
}
