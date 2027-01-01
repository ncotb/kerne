// Driving a tessellator over a scene: one request per brep part, with the part's origin and the deflection (all in
// millimetres, as the models are); the results become the parts' meshes, their faces joined exactly along the model
// edges where only their points differ (join.ts), with closed shells that are inside out (and can't be voids'
// boundaries) turned over, so every consumer of the meshes, not just the exporters, has them outward, and triangles
// with two corners at one position dropped first. Each mesh becomes its part's slot for the target (and its export
// mesh where asked: the scene holds its geometry, exact and meshed).

import { dropDegenerate, faceFailures, orientShells } from './mesh.ts';
import { notManifoldData, reported, shellDefects, shellsManifold } from './manifold.ts';
import { coded, type CriterionFinding, hasCode, messageOf, SUMMARY_ONLY, type TargetWords } from './codes.ts';
import { openEdgesCount } from './open-edges.ts';
import { failedPart, poolErrorIs, thrownData } from './errors.ts';
import { meshBox, sceneBounds } from './bounds.ts';
import type { BrepData } from '@ncotb/cad-brep';
import { Geometry, GeometryError, geomModule } from '@ncotb/cad-geom';
import { faceOutlines } from './outlines.ts';
import type { Brep, Diagnostic, FaceMeasures, Measures, Mesh, Part, Scene, TessellationParameters } from './scene.ts';
import { meshDeflections, type MeshProfile } from './profiles.ts';
import type { FaceRecords, MeshedBy, TessellationRequest, TessellationResult, Tessellator,
  TessellatorInfo } from './tessellator.ts';
import { AreaOracleError, ORACLE_DISAGREE, ORACLE_REPLACE } from './area-oracle.ts';
import { faceRecords, partSizeHere } from './records.ts';
import { sourceBrepHash } from './brep-hash.ts';
import { MeshJudgeError } from './mesh-judge.ts';
import { classifyAll, type Criterion, type CriterionClass, CRITERIA, deflectionFor, type FaceClass,
  type FaceClasses, modelSize, resolveTarget, type Target, type TargetName } from './targets.ts';
import { type CountExpected, type ExpectedFrom, reportedCounts, type Triage, triagePart, type TriageRequest,
  triageRequestOf } from './triage.ts';
import { shellsOriented } from './orient.ts';
import { type Tidier, tidyHere, type TidyRequest } from './tidy.ts';
import { fatMesh, type Thinner, thinMesh, vertexCount } from './thin-mesh.ts';
import { dispatchFirst, dispatchOrder, type PartOrder } from './order.ts';
import { partMeter, spanOf } from './work.ts';
import { describeWires, missingWires, noneMissing } from './wires.ts';

/** How tessellateScene meshes a scene's parts: the target, the limits, which parts, how many at once. */
export interface TessellateOptions {
  /** The meshing profile (profiles.ts), default DEFAULT_MESH_PROFILE; the deflections below replace its values. */
  profile?: MeshProfile;
  /** Maximum distance between mesh and surface, in millimetres (default the profile's). */
  linearDeflection?: number;
  /** Maximum angle between adjacent mesh normals, in radians (default the profile's). */
  angularDeflection?: number;
  /**
   * Maximum angle an edge's tangent may turn across a chord, in radians (default the profile's, even where
   * angularDeflection is given: meshDeflections).
   */
  edgeAngularDeflection?: number;
  /** The smallest angle asked of the triangles, radians (TessellationRequest's minAngle); default the target's. */
  minAngle?: number;
  /** Each part's memory budget in bytes (TessellationRequest's memoryBudget); default the backend's. */
  memoryBudget?: number;
  /** Also give the meshes their B-rep edges as polylines (Mesh.edges). Default false. */
  edges?: boolean;
  /** Only these parts (indices); default every brep part the backend supports. */
  parts?: readonly number[];
  /** Requests in flight at once; set it to a worker pool's size. Default 1. */
  concurrency?: number;
  /**
   * The order the parts go out in (order.ts): 'file' (the default), 'largest' (the largest model first, which ends a
   * run sooner where a large part would start last, and shows the first meshes later) or 'cached' (the parts the
   * tessellator `holds` first, asked before dispatch, then the largest first). The result is the same.
   */
  order?: PartOrder;
  /**
   * Turn shells facing into the material over, with a warning per part: by the model, solids' shells whose closed
   * meshes enclose volume of the wrong sign (orientResult: the outer shell's to be positive, a void's negative; the
   * B-rep keeps the source's orientation), then by the mesh alone, inside-out closed pieces no other encloses
   * (orientShells). Default true; false keeps the meshes as the backend gave them.
   */
  orient?: boolean;
  /**
   * Drop triangles with two corners at one position (dropDegenerate), with an info diagnostic per part. Default true;
   * false keeps them.
   */
  dropDegenerate?: boolean;
  /**
   * Check each part's mesh, as kept (after dropDegenerate and orient), is a closed, oriented manifold over its model's
   * closed shells (manifold.ts's shellDefects), with a diagnostic per part where it isn't (an error; a warning under a
   * target whose crit-manifold only warns, rendering's) and its defects on the mesh (Mesh.defectFaces,
   * defectEdgePositions). Default true.
   */
  manifold?: boolean;
  /**
   * Where faces fail to mesh (no triangles), or a whole part does (an error, a timeout): the outlines of those faces in
   * the mesh (`faceOutlines`), and for a part that failed a mesh of its faces with no triangles, only outlines (so a
   * viewer can show where they are). Default false.
   */
  outlines?: boolean;
  /**
   * Keep each face's measures on the exact geometry (area, perimeter, soundness), which every request asks the backend
   * for (the target's records judge areas by them), as the part's (Part.measures), so faces are judged by them
   * (faceFailures). Default true; a part that has measures (read from one of our exports, or measured before) keeps
   * its own.
   */
  measures?: boolean;
  /**
   * The target (targets.ts, the package's README.md) each part's mesh is for: its meshing limits sent in each
   * request (its minAngle unless `minAngle` is given, its longest edge and elementary faces' stretch cap), each face's
   * triage record asked for and kept with the mesh (Mesh.faceTriageRecords: the backend's, measured where it ran,
   * else here without the part's size or expected counts, tess-kerne not being loaded on this thread), a tessellator
   * choosing among backends choosing each face's mesh by it (FallbackTessellator), and each face classed by it
   * (classifyAll) on the result: a face in error under it withheld (its triangles left out; kept with
   * `keepFailingFaces`), with an error per face and a warning per part counting the faces withheld and warned of. The
   * mesh keeps the target's
   * name (its tessParams) and the faces withheld (withheldFaces). Required: every mesh is made for a purpose.
   */
  target: TargetName | Target;
  /**
   * Keep the faces in error under `target` in the mesh rather than withholding them, each still said as an error
   * (`face.verdict`, `face.noTriangles`) and the part's summary naming them as kept (`target.summary`'s `kept`); the
   * target otherwise as given (its limits, its choice of backend per face). For debugging a backend's meshes.
   * Default false.
   */
  keepFailingFaces?: boolean;
  /**
   * Where each part's mesh is triaged under `target` (triage.ts): a pool's triage job, which counts crit-triangles'
   * expected triangles in its worker where the backend didn't report them; default triagePart on this thread, which
   * can't count (tess-kerne isn't loaded here): crit-triangles then without a count where the backend reported none.
   */
  triage?: Triage;
  /**
   * Where each part's expected triangles are counted before it's posted, under a target with `limits.msPerTriangle`
   * (manufacturing, analysis): by default the tessellator's own countExpected (a pool's counting job, run in its
   * workers under its own limits: PooledTessellator's, passed on by FallbackTessellator, CachedTessellator and
   * StepTessellator), none where it has none (a backend on this thread); `false` never. The request then carries
   * `timeLimit`, that many ms a triangle (each face's count at most the target's ceiling), which a pooled backend
   * raises its limits to, primary and fallback alike. A part the tessellator already holds (a cache's) isn't counted;
   * where counting fails, the backends' own limits.
   */
  countExpected?: CountExpected | false;
  /**
   * Also make each part's mesh its `meshForExport` (besides its target's slot), cleared where the part fails. Default
   * false.
   */
  forExport?: boolean;
  /**
   * In the measures kept, a face's area and perimeter by the area oracle (the result's `oracle`, where it trusts
   * them) in place of the backend's where the backend's are unsound or missing, or more than ORACLE_DISAGREE off an
   * oracle area whose error is within ORACLE_REPLACE of it, with a warning per part: a backend can mesh a face wrongly
   * and measure it as wrongly. Default true; false keeps the backend's.
   */
  oracle?: boolean;
  /**
   * Join the meshes of faces along the model edges where they don't meet but each reaches the whole edge (joinEdges:
   * the faces' points along it made the same, T-junctions split, points within JOIN_SNAP of the deflection one),
   * with a note per part; the open-edge error then counts the edges still open. The backend is asked for edges to join
   * by, which the meshes keep only if `edges` asks. Default true; false keeps the meshes as the backend gave them.
   */
  join?: boolean;
  /**
   * Fill the faces no backend meshed that are narrower than the deflection (fillFaces: triangles between their rim's
   * points, their neighbours', so they meet them exactly; kept only where their area agrees with the face's exact
   * one), with a warning per part naming them; the faces-failed error then counts those left. The backend is asked
   * for edges (the rims), which the meshes keep only if `edges` asks. Default true; false leaves those faces out.
   */
  fill?: boolean;
  /**
   * With `fill`, also fill faces wider than the deflection that are narrower than their own tolerance (fill.ts's
   * faceTolerance: the largest of the face's, its edges' and their vertices'). Default true.
   */
  fillTolerance?: boolean;
  /**
   * Where each part's join, fill and orientation run (a Tidier, tidy.ts: poolTidier, in a pool's workers under its
   * limits): there, a part whose tidying fails or times out fails, an error saying so, and is never tidied on this
   * thread instead. Without one, on this thread. The same output either way.
   */
  tidier?: Tidier;
  /**
   * Store each mesh's normals as oct16 (Mesh.octNormals, about 0.64 degrees off at worst). Default true. Every mesh
   * is made thin whatever this says (thinMesh: its triangles reordered for the vertex cache, its vertices renumbered
   * in order of first use, its indices 16 bits where they fit); this and `quantizePositions` choose only the lossy
   * parts.
   */
  octNormals?: boolean;
  /**
   * Under the rendering target, move each mesh's positions to a 16-bit grid (Mesh.quantizedPositions) where its error
   * is within GRID_FRACTION of the part's linear deflection (thin.ts), dropping the triangles it collapses; its
   * tessParams.positionStep the grid's step, positionError what that adds to the records' distances. Default true;
   * other targets keep float positions.
   */
  quantizePositions?: boolean;
  /**
   * Where each mesh is made thin (a Thinner, thin-mesh.ts: poolThinner, in a pool's workers under its limits): there,
   * a part whose thinning fails or times out fails, an error saying so (`tessellation.failed`, its data's `thinning`),
   * and is never thinned on this thread instead. Without one, on this thread. The same output either way.
   */
  thinner?: Thinner;
  /** Called after each part, in the order parts finish, for progress reporting. */
  onPart?: (part: number, mesh: Mesh | undefined, done: number, total: number) => void;
  /**
   * The parts as they become ready to mesh (indices; a partFeed fed by cad-heal's healScene's onReady), so each is
   * meshed once it's healed while others heal: a part goes out only once given, among those given in `order` ('cached'
   * asking `holds` as each arrives), at most `concurrency` at once; when the feed ends, the parts it didn't give go out
   * then. Parts given that aren't to be meshed, or given again, are ignored. A feed that throws stops the dispatch: the
   * parts in flight finish, and tessellateScene throws its error, filling no slots. The result is the same however the
   * parts arrive. Default: every part ready at once.
   */
  ready?: AsyncIterable<number>;
  /**
   * Stops the dispatch: the parts in flight finish (or end with the pool, which the caller disposes), and
   * tessellateScene throws the signal's reason, filling no slots. A pool disposed without it (a PoolError 'disposed')
   * fails tessellateScene with that error, not the part.
   */
  signal?: AbortSignal;
}

/** What tessellateScene made: the meshes, and what went wrong. */
export interface TessellateResult {
  /**
   * The meshes this call made, by part index, also the parts' slots (meshForExport with `forExport`). Parts that
   * failed are absent; their problems are in `diagnostics`.
   */
  meshes: Map<number, Mesh>;
  /** Every part's diagnostics: what was left out, faces in error, parts that failed. */
  diagnostics: Diagnostic[];
}

/** A tessellation result as a scene mesh. */
export function toMesh(r: TessellationResult): Mesh {
  const mesh: Mesh = {
    origin: r.origin, positions: r.positions, indices: r.indices,
    faces: r.faces.map((f) => ({ source: f.entityId, start: f.start, count: f.count })),
  };
  if (r.normals) mesh.normals = r.normals;
  if (r.splitOf) mesh.splitOf = r.splitOf;
  mesh.splitOfBy = r.splitOfBy;
  if (r.edgePositions && r.edges) {
    mesh.edgePositions = r.edgePositions;
    mesh.edges = r.edges.map((e) => {
      const out: NonNullable<Mesh['edges']>[number] = { source: e.entityId, start: e.start, count: e.count,
        kind: e.kind };
      if (e.dihedral !== undefined) out.dihedral = e.dihedral;
      return out;
    });
  }
  if (r.curvePositions && r.curves) {
    mesh.curvePositions = r.curvePositions;
    mesh.curves = r.curves.map((c) => ({ source: c.entityId, start: c.start, count: c.count }));
  }
  if (r.points && r.pointIds) {
    mesh.points = r.points;
    mesh.pointSources = r.pointIds;
  }
  if (r.outlinePositions && r.outlines?.length) {
    mesh.faceOutlinePositions = r.outlinePositions;
    mesh.faceOutlines = r.outlines.flatMap((o) => o.entityId === null ? [] : [{ source: o.entityId, start: o.start,
      count: o.count }]);
  }
  return mesh;
}

/**
 * Each target's slot on a part (Part.meshForRendering, ...): where tessellateScene puts the mesh it makes under the
 * target, and chooseFileMeshes the file mesh it chooses for it.
 */
export const TARGET_SLOTS = { rendering: 'meshForRendering', manufacturing: 'meshForManufacturing',
  analysis: 'meshForAnalysis' } as const satisfies Record<TargetName, keyof Part>;

/** Radians as degrees the way a setting gives them: rounded to 12 significant digits (15, not 14.999999999999998). */
const degrees = (r: number): number => Number((r * 180 / Math.PI).toPrecision(12));

/**
 * What tessellateScene records on every mesh it makes (Mesh.tessParams) for a run with `opts` by a tessellator of
 * `info`: its backends and their versions (a FallbackTessellator's both), the target, and the deflection and angles
 * asked, the deflection as given (before a part's floor under the target) and the rest resolved as the run resolves
 * them (the profile's where not given, the target's smallest corner angle where none is).
 */
export function tessellationParameters(info: TessellatorInfo, opts: Pick<TessellateOptions, 'target' | 'profile'
  | 'linearDeflection' | 'angularDeflection' | 'edgeAngularDeflection' | 'minAngle' | 'keepFailingFaces'>):
  TessellationParameters {
  const { linearDeflection, angularDeflection, edgeAngularDeflection } = meshDeflections(opts);
  const target = resolveTarget(opts.target);
  const minAngle = opts.minAngle ?? target.meshing.minAngle;
  return { primaryBackend: info.backends?.primary ?? info.name,
    ...(info.backends ? { fallbackBackend: info.backends.fallback } : {}),
    primaryBackendVersion: info.backends?.primaryVersion ?? info.version,
    ...(info.backends?.fallbackVersion !== undefined ? { fallbackBackendVersion: info.backends.fallbackVersion } : {}),
    target: target.name, deflectionLimitMillimeters: linearDeflection,
    surfaceAngleLimitDegrees: degrees(angularDeflection), edgeAngleLimitDegrees: degrees(edgeAngularDeflection),
    minTriCornerLimitDegrees: degrees(minAngle),
    keepFailingFaces: opts.keepFailingFaces ?? false };
}

/**
 * A part's mesh with the outlines of its faces that failed (faceFailures, against the part's own face list from its
 * model, the faces left out given a range of none, and by the part's measures where it has them): a
 * face that failed wholly by the backend's polylines where it gave them (a failed piece's own edges, meeting its
 * neighbours' meshes), else the model's (outlines.ts's faceOutlines); one that failed otherwise (partly, excess,
 * unverified) by the model's whole outline. For a part that failed (no mesh), a mesh of its faces with only their
 * outlines. As it was if nothing failed, less any backend outlines of faces that didn't. Outlining is approximate and
 * must never fail a part: its errors are diagnostics. faceOutlines asks cad-geom, so the thread must have its module
 * loaded (cad-geom's init; kerne-workers' oracleHere), else GeometryError 'notReady', thrown.
 */
function outlined(part: Part & { brep: NonNullable<Part['brep']> }, mesh: Mesh | undefined, linearDeflection: number,
  edgeAngularDeflection: number, diagnostics: Diagnostic[], source: Diagnostic['source'],
  measures: Measures | undefined): Mesh | undefined {
  try {
    // (Outlines are edges' curves: at the edges' angle.)
    const d = { linearDeflection, angularDeflection: edgeAngularDeflection };
    // (Every face of the model by its id, in row order; a face without one (0) can't be told in the mesh, so none.)
    const all = Array.from(part.brep.model.face.id).filter((id) => id !== 0);
    if (!mesh && !all.length) return mesh;
    const base: Mesh = mesh ?? { origin: part.origin, positions: new Float32Array(), indices: new Uint32Array(),
      faces: [] };
    const failures = faceFailures(base, { expected: all,
      ...(measures ? { measured: { measures, deflection: linearDeflection } } : {}) });
    const { faceOutlinePositions: bp, faceOutlines: bo, ...bare } = base;
    // (The backend's outlines are its empty pieces' edges: for a face that failed wholly.)
    const backend = (bo ?? []).filter((o) => failures.get(o.source) === 'failed');
    if (!failures.size) return bo ? bare : mesh;
    const covered = new Set(backend.map((o) => o.source));
    const fromSource = new Set([...failures.keys()].filter((f) => !covered.has(f)));
    const o = fromSource.size ? faceOutlines(part.brep.model, part.origin, d, fromSource)
      : { positions: new Float32Array(), outlines: [] };
    // The backend's polylines, then the source's, in one array.
    const counts = backend.reduce((n, l) => n + l.count, 0);
    const positions = new Float32Array(3 * counts + o.positions.length);
    const outlines: NonNullable<Mesh['faceOutlines']> = [];
    let at = 0;
    for (const l of backend) {
      positions.set(bp!.subarray(3 * l.start, 3 * (l.start + l.count)), 3 * at);
      outlines.push({ source: l.source, start: at, count: l.count });
      at += l.count;
    }
    positions.set(o.positions, 3 * at);
    for (const l of o.outlines) outlines.push({ ...l, start: l.start + at });
    const end = base.indices.length;
    const present = new Set(base.faces.map((f) => f.source));
    const absent = all.filter((f) => !present.has(f)).map((f) => ({ source: f, start: end, count: 0 }));
    return { ...bare, faces: [...base.faces, ...absent],
      ...(outlines.length ? { faceOutlinePositions: positions, faceOutlines: outlines } : {}) };
  } catch (e) {
    // (Except cad-geom not loaded on this thread: the host's wiring bug, not the part's.)
    if (e instanceof GeometryError && e.code === 'notReady') throw e;
    diagnostics.push({ ...coded('warning', 'mesh.outlineFailed', thrownData(e as Error)),
      ...(source ? { source } : {}) });
    return mesh;
  }
}

/** The error for faces meshed short of or over their measured areas (by id: at most 10 named). */
export const areaMessage = (ids: readonly number[]): string => messageOf('mesh.areaOff', { faces: [...ids] });

/** Criterion `x`'s class as a verdict's data: what its words need, nothing undefined. */
function finding(x: Criterion, c: CriterionClass): CriterionFinding {
  return { criterion: x, ...(c.value !== undefined ? { value: c.value } : {}),
    ...(c.limit !== undefined ? { limit: c.limit } : {}), ...(c.ratio !== undefined ? { ratio: c.ratio } : {}),
    ...(c.unmeasured ? { unmeasured: true } : {}), ...(c.sampled ? { sampled: true } : {}),
    ...(c.edge !== undefined ? { edge: c.edge } : {}) };
}

/**
 * A result judged by a target (tessellateScene's `target`): each face classed by its record (`faces`, the part's
 * triage, triagePart's; classifyAll here where not given), the faces in error withheld (their triangles left out, their
 * ranges kept with none). Each face in error gets an error and each face warned of a warning of its own, but for
 * crit-smallest-angle and crit-longest-edge (smallest angles and longest edges, warned of on most faces of most meshes:
 * counted in the part's warning alone), its source the face (`format`'s id), saying why and whose mesh it is
 * (TessellationResult.meshedBy, else `backend`) and, where the fallback meshed a withheld face too, how its mesh fails;
 * and the part a warning counting the faces withheld and warned of by criterion. The backend's own errors that faces
 * failed to mesh leave out the faces judged here (one diagnostic per face: a face without triangles is in error under
 * every target). The records stay the meshes' as judged, the withheld faces' included.
 */
export function judgeByTarget(r: TessellationResult, target: Target, ctx: { linearDeflection: number;
  angularDeflection: number; backend?: string; format?: string; keepFailingFaces?: boolean;
  faces?: readonly FaceClasses[] }): {
  result: TessellationResult; withheld: number[]; diagnostics: Diagnostic[] } {
  if (!r.records) return { result: r, withheld: [], diagnostics: [] };
  const faces = ctx.faces ?? classifyAll(r.records, target, ctx).faces;
  const errors = faces.filter((f) => f.overall === 'error'), warned = faces.filter((f) => f.overall === 'warn');
  const words: TargetWords = { name: target.name, minAngle: target.meshing.minAngle,
    ...(target.meshing.maxEdge !== undefined ? { maxEdge: target.meshing.maxEdge } : {}) };
  // Faces past each criterion at `cls`, by criterion (a summary's count).
  const tally = (list: typeof faces, cls: FaceClass) => CRITERIA.map((criterion) => ({ criterion,
    faces: list.filter((f) => f.criteria[criterion].class === cls).map((f) => f.entityId).sort((p, q) => p - q) }))
    .filter((x) => x.faces.length);
  const by = r.meshedBy, fromFallback = new Set(by?.faces ?? []);
  const who = (id: number) => (by ? (fromFallback.has(id) ? by.fallback : by.primary) : ctx.backend ?? 'the backend');
  const fe = r.fallbackErrors, also = new Map((fe?.faces ?? []).map((x) => [x.entityId, x.criteria]));
  const format = ctx.format ?? 'step';
  const diagnostics: Diagnostic[] = [];
  for (const f of [...errors, ...warned].sort((a, b) => a.entityId - b.entityId)) {
    const err = f.overall === 'error', cls = err ? 'error' : 'warn', w = who(f.entityId);
    const theirs = err ? also.get(f.entityId) : undefined;
    // A face without triangles: that alone (its other criteria follow from it), and who didn't mesh it.
    if (err && f.criteria['crit-complete'].class === 'error' && !(f.criteria['crit-complete'].value! > 0)) {
      const names = fe && theirs?.includes('crit-complete') ? [w, fe.by] : [w];
      diagnostics.push({ ...coded('error', 'face.noTriangles', { face: f.entityId, by: names, target: words,
        ...(fe && theirs && !theirs.includes('crit-complete') && theirs.length
          ? { fallback: { by: fe.by, criteria: theirs } } : {}) }), source: { format, id: f.entityId } });
      continue;
    }
    const findings = CRITERIA.filter((x) => f.criteria[x].class === cls && (err || !SUMMARY_ONLY.has(x)))
      .map((x) => finding(x, f.criteria[x]));
    if (!findings.length) continue;
    diagnostics.push({ ...coded(err ? 'error' : 'warning', 'face.verdict', { face: f.entityId, target: words,
      error: err, by: w, findings, ...(theirs ? { fallback: { by: fe!.by, criteria: theirs } } : {}),
      ...(err && ctx.keepFailingFaces ? { kept: true as const } : {}) }),
    source: { format, id: f.entityId } });
  }
  const inError = errors.map((f) => f.entityId).sort((a, b) => a - b);
  const withheld = ctx.keepFailingFaces ? [] : inError;
  if (errors.length || warned.length) {
    diagnostics.push(coded('warning', 'target.summary', { target: words, withheld,
      ...(ctx.keepFailingFaces && inError.length ? { kept: inError } : {}),
      warned: warned.map((f) => f.entityId).sort((a, b) => a - b), errors: tally(errors, 'error'),
      warnings: tally(warned, 'warn') }));
  }
  const said = new Set(diagnostics.flatMap((d) => (d.source ? [d.source.id as number] : [])));
  const failed = new Set<number>();
  r.records.entityId.forEach((id, k) => { if (r.records!.triangles[k] === 0) failed.add(id); });
  const own = withoutJudged(r.diagnostics, said, failed);
  if (own !== r.diagnostics) r = { ...r, diagnostics: own };
  if (!withheld.length) return { result: r, withheld, diagnostics };
  const out = new Set(withheld);
  const kept: number[] = [];
  const ranges = r.faces.map((f) => {
    const start = kept.length;
    if (f.entityId === null || !out.has(f.entityId)) for (let t = f.start; t < f.start + f.count; t++) {
      kept.push(r.indices[t]!);
    }
    return { entityId: f.entityId, start, count: kept.length - start };
  });
  return { result: { ...r, indices: Uint32Array.from(kept), faces: ranges }, withheld, diagnostics };
}

/**
 * A backend's errors that faces failed to mesh (mesh.facesFailed) less the faces `said`, which the judge gives a
 * diagnostic of their own: dropped where every face they count is, else counting and naming the rest. `failed` is the
 * faces without triangles by the records, for the faces an error counts but doesn't name. The same array where
 * nothing changes.
 */
function withoutJudged(ds: Diagnostic[], said: ReadonlySet<number>, failed: ReadonlySet<number>): Diagnostic[] {
  let changed = false;
  const out: Diagnostic[] = [];
  for (const d of ds) {
    if (!(d.severity === 'error' && hasCode(d, 'mesh.facesFailed'))) { out.push(d); continue; }
    const { count, faces: named } = d.data;
    const all = new Set(named.length === count ? named : [...named, ...failed]);
    const rest = [...all].filter((id) => !said.has(id));
    const n = rest.length + Math.max(0, count - all.size);
    changed = true;
    if (n === 0) continue;
    out.push({ ...d, ...coded('error', 'mesh.facesFailed', { count: n, faces: rest }) });
  }
  return changed ? out : ds;
}

/** How many shells use each face, by its id (faces with no id or in no shell left out). */
export function faceUses(d: BrepData): Map<number, number> {
  const out = new Map<number, number>();
  for (const f of d.faceUse.face) {
    const id = d.face.id[f]!;
    if (id) out.set(id, (out.get(id) ?? 0) + 1);
  }
  return out;
}


/** The meshing limits a target asks of a backend, as a request's fields (those it sets). */
export function meshingLimits(target: Target): Pick<TessellationRequest, 'maxEdge' | 'elementaryStretchCap'
  | 'elementaryWidthSize' | 'freeFormStretchCap' | 'elementaryStretchBudget' | 'freeFormStretchBudget' | 'flipShape'
  | 'thinTilt'> {
  const m = target.meshing;
  return { ...(m.maxEdge !== undefined ? { maxEdge: m.maxEdge } : {}),
    ...(m.elementaryStretchCap !== undefined ? { elementaryStretchCap: m.elementaryStretchCap } : {}),
    ...(m.elementaryWidthSize !== undefined ? { elementaryWidthSize: m.elementaryWidthSize } : {}),
    ...(m.freeFormStretchCap !== undefined ? { freeFormStretchCap: m.freeFormStretchCap } : {}),
    ...(m.elementaryStretchBudget !== undefined ? { elementaryStretchBudget: m.elementaryStretchBudget } : {}),
    ...(m.freeFormStretchBudget !== undefined ? { freeFormStretchBudget: m.freeFormStretchBudget } : {}),
    ...(m.flipShape !== undefined ? { flipShape: m.flipShape } : {}),
    ...(m.thinTilt !== undefined ? { thinTilt: m.thinTilt } : {}) };
}

/**
 * `req` with its time limit (TessellationRequest's `timeLimit`) where `target` scales it and `count` counts the part's
 * expected triangles: each face's count, at most the target's ceiling, summed, at the target's ms per triangle. As
 * given where the target doesn't, nothing counts, the count fails (the backends' limits then hold) or it's none.
 */
export async function timeLimited(req: TessellationRequest, target: Target, count?: CountExpected):
  Promise<TessellationRequest> {
  const msPerTriangle = target.limits?.msPerTriangle;
  if (!msPerTriangle || !count) return req;
  let counts: Awaited<ReturnType<CountExpected>>;
  try {
    counts = await count(triageRequestOf(req));
  } catch {
    return req;
  }
  let expected = 0;
  for (const n of counts.count) if (n > 0) expected += Math.min(n, target.ceiling);
  return expected > 0 ? { ...req, timeLimit: { atLeastMs: expected * msPerTriangle, expected, msPerTriangle } } : req;
}

/** What of a part its request is made from (partRequest): its B-rep model, its analysis if healed, its origin. */
export type RequestPart = Pick<Part, 'origin'> & { brep: Brep };

/** What partRequest makes a part's request from: tessellateScene's options that reach a request. */
export type PartRequestOptions = Pick<TessellateOptions, 'target' | 'profile' | 'linearDeflection'
  | 'angularDeflection' | 'edgeAngularDeflection' | 'minAngle' | 'memoryBudget' | 'edges' | 'join' | 'fill'>;

/**
 * A B-rep part's request as tessellateScene sends it under `opts` (before its time limit: timeLimited): the profile's
 * deflections, the linear one floored by the target for the part's size (deflectionFor), the target's smallest angle
 * and meshing limits, the analysis, edges where joining, filling or `edges` asks, measures and records. A check or
 * tool that means to mesh a part as users get it makes its request here, so the two can't drift apart.
 */
export function partRequest(part: RequestPart, opts: PartRequestOptions): TessellationRequest {
  const target = resolveTarget(opts.target);
  return requestFor(part, target, opts, deflectionFor(target, meshDeflections(opts).linearDeflection,
    modelSize(part.brep.model)));
}

/** partRequest's request at a linear deflection already floored (`lin`: tessellateScene's, cached per model). */
function requestFor(part: RequestPart, target: Target, opts: PartRequestOptions, lin: number):
  TessellationRequest {
  const { angularDeflection, edgeAngularDeflection } = meshDeflections(opts);
  const minAngle = opts.minAngle ?? target.meshing.minAngle;
  return {
    format: 'cad-brep', data: new Uint8Array(part.brep.model.buffer), origin: part.origin,
    linearDeflection: lin, angularDeflection, edgeAngularDeflection,
    ...(minAngle !== undefined ? { minAngle } : {}),
    ...meshingLimits(target), target, ...(opts.memoryBudget !== undefined ? { memoryBudget: opts.memoryBudget } : {}),
    ...(part.brep.analysis ? { analysis: new Uint8Array(part.brep.analysis.buffer) } : {}),
    edges: (opts.join ?? true) || (opts.fill ?? true) || opts.edges,
    measures: true, records: true,
  };
}

/**
 * Tessellate a scene's B-rep parts, `concurrency` at a time; their meshes their slots for the target. Requests carry
 * each part's B-rep model (`cad-brep`): a backend that reads another format goes behind a tessellator that writes it
 * (step-export's StepTessellator, for STEP); one that takes none of them meshes nothing, with an error saying so.
 */
export async function tessellateScene(scene: Scene, tess: Tessellator,
  opts: TessellateOptions): Promise<TessellateResult> {
  const { linearDeflection, angularDeflection, edgeAngularDeflection } = meshDeflections(opts);
  const target = resolveTarget(opts.target);
  const minAngle = opts.minAngle ?? target.meshing.minAngle;
  const params = tessellationParameters(tess.info, opts);
  const breps = (opts.parts ?? scene.parts.map((_, i) => i)).filter((i) => !!scene.parts[i]?.brep);
  const takes = tess.info.formats.includes('cad-brep');
  const todo = takes ? breps : [];
  const perPart: Diagnostic[][] = todo.map(() => []);
  const found: (Mesh | undefined)[] = [];
  // And whose triangles each face has, where the result says (FallbackTessellator's meshedBy).
  const whose: (MeshedBy | undefined)[] = [];
  const recordsOf: (FaceRecords | undefined)[] = [];
  const withheldOf: (number[] | undefined)[] = [];
  const expectedFromOf: (ExpectedFrom | undefined)[] = [];
  // (A result may name another: FallbackTessellator's say which of its backends made them.)
  const backend = `${tess.info.name} ${tess.info.version}`;
  let done = 0;
  let next = 0;
  const join = opts.join ?? true, fill = opts.fill ?? true;
  // (Where each part's expected triangles are counted for its time limit: the option, else the tessellator's own.)
  const count = opts.countExpected === false ? undefined
    : opts.countExpected ?? (tess.countExpected ? (r: TriageRequest) => tess.countExpected!(r) : undefined);
  // A part's linear deflection under the target (its floor: deflectionFor), by its model.
  const floored = new WeakMap<BrepData, number>();
  const linearOf = (model: BrepData): number => {
    let d = floored.get(model);
    if (d === undefined) floored.set(model, d = deflectionFor(target, linearDeflection, modelSize(model)));
    return d;
  };
  // A part's request (also what 'cached' asks the tessellator about before dispatch).
  const requestOf = (part: Part & { brep: Brep }): TessellationRequest =>
    requestFor(part, target, opts, linearOf(part.brep.model));
  const one = async (k: number) => {
    const i = todo[k]!;
    const part = scene.parts[i]!;
    if (!part.brep) return;
    const brep = part.brep;
    // (The deflection it's meshed and judged at: the one asked, floored by the target where it has a floor.)
    const lin = linearOf(brep.model);
    const diagnostics = perPart[k]!;
    const source = part.sources[0];
    let mesh: Mesh | undefined;
    const measure = (opts.measures ?? true) && !part.measures;
    // (Its time: its jobs' in workers, then this thread's on the result from `back`; Part.work.)
    const meter = partMeter(), t0 = performance.now();
    let back: number | undefined;
    try {
      const plain = requestOf(part as Part & { brep: Brep });
      const asked = count && !(await tess.holds?.(plain)) ? await timeLimited(plain, target, count) : plain;
      let r = await tess.tessellate({ ...asked, meter });
      back = performance.now();
      // (A tessellator that didn't measure them, run on this thread: measured here, before the join, with the part's
      // size as a pool's worker takes it.)
      if (!r.records) {
        const partSize = partSizeHere(brep.model, diagnostics, source);
        r = { ...r, records: faceRecords({ linearDeflection: lin, angularDeflection: asked.angularDeflection,
          ...(minAngle !== undefined ? { minAngle } : {}) }, r, brep.model,
          partSize !== undefined ? { partSize } : {}) };
      }
      // Joined, filled and oriented: by the tidier where there is one (its failure the part's, caught below).
      if (join || fill || (opts.orient ?? true)) {
        const tr: TidyRequest = { model: new Uint8Array(brep.model.buffer), result: r, options: {
          deflection: lin, angularDeflection: asked.angularDeflection, zip: false, join, fill,
          fillTolerance: opts.fillTolerance ?? true,
          orient: opts.orient ?? true,
          ...(shellsOriented(brep.analysis) ? { healed: { backend: r.backend ?? backend } } : {}) } };
        r = (opts.tidier ? await opts.tidier(tr, meter) : tidyHere(brep.model, tr)).result;
      }
      if ((join || fill) && !opts.edges) { r = { ...r }; delete r.edges; delete r.edgePositions; }
      // (Which backend made it, for its measures: the tessellator, or the one the result names.)
      const by = r.backend ?? backend;
      whose[k] = r.meshedBy;
      recordsOf[k] = r.records;
      // (A part that failed whole already says so, its error the part's: no face of it judged, nor counted.)
      if (!failedPart(r)) {
        const context = { linearDeflection: lin, angularDeflection };
        const reported = reportedCounts(r);
        const triaged = r.records ? await (opts.triage ?? triagePart)({ request: triageRequestOf(asked),
          records: r.records, target, context, ...(reported ? { reported } : {}) }) : undefined;
        const faces = triaged?.faces;
        if (triaged) expectedFromOf[k] = triaged.expectedFrom;
        const judged = judgeByTarget(r, target, { ...context, backend: tess.info.name, ...(faces ? { faces } : {}),
          ...(source ? { format: source.format } : {}), ...(opts.keepFailingFaces ? { keepFailingFaces: true } : {}) });
        r = judged.result;
        withheldOf[k] = judged.withheld;
        // (A face's own diagnostics keep the face as their source; the part's summary takes the part's.)
        for (const d of judged.diagnostics) diagnostics.push(source && !d.source ? { ...d, source } : d);
      }
      for (const d of r.diagnostics) diagnostics.push(source && !d.source ? { ...d, source } : d);
      // The model's wireframe curves and points the result left out: no mesh of them, so the viewer and every export
      // lack them (a backend that meshes faces alone; FallbackTessellator asks its fallback for them first).
      const lacking = missingWires(brep.model, r);
      if (!noneMissing(lacking)) {
        diagnostics.push({ ...coded('warning', 'mesh.wiresMissing', { ...lacking, backend: tess.info.name }),
          ...(source ? { source } : {}) });
      }
      // (Kept at once, so `onPart` sees them.)
      if (measure && (r.measures?.length || r.oracle?.length)) {
        const uses = faceUses(brep.model);
        const faces = new Map<number, FaceMeasures>();
        const add = (id: number, m: { area: number; perimeter: number; valid: boolean }) => {
          const n = uses.get(id) ?? 1;
          faces.set(id, { area: m.area, perimeter: m.perimeter, valid: m.valid, ...(n > 1 ? { uses: n } : {}) });
        };
        for (const x of r.measures ?? []) add(x.entityId, x);
        let replaced = 0;
        if (opts.oracle ?? true) for (const o of r.oracle ?? []) {
          const m = faces.get(o.entityId);
          // (An area without an error estimate is one the oracle trusts at its own level.)
          const sure = o.error === undefined || o.error <= ORACLE_REPLACE * o.area;
          const keep = m && m.valid && Number.isFinite(m.area)
            && (!sure || Math.abs(m.area - o.area) <= ORACLE_DISAGREE * o.area);
          if (!keep) {
            // (A face the backend didn't measure isn't a disagreement.)
            if (m) replaced++;
            add(o.entityId, { area: o.area, perimeter: o.perimeter, valid: true });
          }
          // The oracle's area with its error, for users, whichever area is kept.
          if (Number.isFinite(o.error)) faces.get(o.entityId)!.oracle = { area: o.area, error: o.error! };
        }
        part.measures = { by: replaced ? `${by}, the area oracle's for ${replaced} ${replaced === 1 ? 'face' : 'faces'}`
          : by, faces };
        if (replaced) {
          diagnostics.push({ ...coded('warning', 'mesh.measuresReplaced', { count: replaced, beyond: ORACLE_DISAGREE }),
            ...(source ? { source } : {}) });
        }
      }
      if (r.indices.length || r.positions.length || r.curves?.length || r.points?.length) mesh = toMesh(r);
      // The model it was made from (a pool's worker hashed it; else here).
      if (mesh) mesh.sourceBrepHash = r.sourceBrepHash ?? await sourceBrepHash(asked.data, asked.analysis);
      if (mesh && (opts.dropDegenerate ?? true)) {
        const d = dropDegenerate(mesh);
        mesh = d.mesh;
        if (d.dropped) {
          diagnostics.push({ ...coded('info', 'mesh.degenerate', { count: d.dropped }),
            ...(source ? { source } : {}) });
        }
      }
      if (mesh && (opts.orient ?? true)) {
        const o = orientShells(mesh);
        mesh = o.mesh;
        if (o.turned) {
          diagnostics.push({ ...coded('warning', 'mesh.shellsTurned', { count: o.turned }),
            ...(source ? { source } : {}) });
        }
      }
      // (Under a target whose crit-manifold only warns, rendering's, the mesh's open edges and its other defects are
      // warnings.)
      const warnOnly = target.levels['crit-manifold'].error === undefined;
      if (mesh && (opts.manifold ?? true)) {
        const all = shellDefects(brep.model, fatMesh(mesh)), openSaid = openEdgesCount(diagnostics) > 0;
        const x = reported(all, openSaid);
        if (!shellsManifold(x)) {
          diagnostics.push({ ...coded(warnOnly ? 'warning' : 'error', 'mesh.notManifold', notManifoldData(x)),
            ...(source ? { source } : {}) });
        }
        // The faces and mesh edges at a defect, the open ones the open-edge diagnostic counts included.
        const faces = [...x.faces.map(([f]) => f), ...(openSaid ? all.facesBy.open.map(([f]) => f) : [])];
        const ends = [...x.edges.flatMap((e) => e.ends), ...(openSaid || x.open ? all.openEnds : [])];
        if (faces.length) mesh = { ...mesh, defectFaces: [...new Set(faces)],
          ...(ends.length ? { defectEdgePositions: Float32Array.from(ends) } : {}) };
      }
      if (warnOnly) {
        for (let k = 0; k < diagnostics.length; k++) {
          const d = diagnostics[k]!;
          if (d.severity === 'error' && openEdgesCount([d])) diagnostics[k] = { ...d, severity: 'warning' };
        }
      }
    } catch (e) {
      // (The pool disposed: the dispatch stopped, not this part's failure. With the signal aborted, tessellateScene
      // throws its reason; else the pool's error.)
      if (poolErrorIs(e, 'disposed')) {
        if (opts.signal?.aborted) return;
        throw e;
      }
      // (No mesh judge, area oracle or cad-geom on this thread: the host's wiring bug, not this part's failure.)
      if (e instanceof MeshJudgeError || e instanceof AreaOracleError) throw e;
      if (e instanceof GeometryError && e.code === 'notReady') throw e;
      diagnostics.push({ ...coded('error', 'tessellation.failed', thrownData(e as Error)),
        ...(source ? { source } : {}) });
    }
    // Faces meshed short of or over their area (by the part's measures): errors, as faces that fail to mesh are.
    // (Faces without triangles are the backend's to say.)
    if (mesh && part.measures) {
      const off = [...faceFailures(mesh, { measured: { measures: part.measures, deflection: lin } })]
        .filter(([, k]) => k === 'partly' || k === 'excess').map(([id]) => id).sort((a, b) => a - b);
      if (off.length) {
        diagnostics.push({ ...coded('error', 'mesh.areaOff', { faces: off }), ...(source ? { source } : {}) });
      }
    }
    if (opts.outlines) mesh = outlined({ ...part, brep }, mesh, lin, edgeAngularDeflection,
      diagnostics, source, part.measures);
    const box = mesh && meshBox(mesh);
    if (box) mesh!.box = box;
    // The mesh's facts (its sourceBrepHash set with it), so `onPart` sees them.
    if (mesh) {
      mesh.provenance = 'tessellated', mesh.tessParams = params;
      if (recordsOf[k]) mesh.faceTriageRecords = recordsOf[k];
      const whom = whose[k];
      if (whom?.whole) mesh.facesFromFallback = 'all';
      else if (whom?.faces.length) mesh.facesFromFallback = whom.faces;
      if (withheldOf[k]?.length) mesh.withheldFaces = withheldOf[k];
      if (expectedFromOf[k]) mesh.expectedFrom = expectedFromOf[k];
    }
    // Made thin last: everything above reads the mesh's arrays plain.
    // (By the thinner where there is one; its failure the part's, as a tidy's is. A mesh without vertices, a failed
    // part's outlines alone, here: nothing to thin, and a part out of time would lose its outlines in the pool.)
    if (mesh) {
      const tr = { mesh, options: { octNormals: opts.octNormals ?? true,
        ...((opts.quantizePositions ?? true) && target.name === 'rendering' ? { quantizeWithin: lin,
          ...(opts.dropDegenerate === false ? { keepCollapsed: true } : {}) } : {}) } };
      try {
        mesh = opts.thinner && vertexCount(mesh) ? await opts.thinner(tr, meter) : thinMesh(tr.mesh, tr.options);
      } catch (e) {
        if (poolErrorIs(e, 'disposed')) {
          if (opts.signal?.aborted) return;
          throw e;
        }
        diagnostics.push({ ...coded('error', 'tessellation.failed', { ...thrownData(e as Error), thinning: true }),
          ...(source ? { source } : {}) });
        mesh = undefined;
      }
      // The grid moves points by up to half a step: the box of the points as they now are.
      if (mesh?.quantizedPositions) {
        const moved = meshBox(mesh);
        if (moved) mesh.box = moved;
      }
    }
    const t1 = performance.now();
    part.work = { ...part.work, mesh: spanOf(meter, t0, t1, back === undefined ? 0 : t1 - back) };
    found[k] = mesh;
    opts.onPart?.(i, mesh, ++done, todo.length);
  };
  const signal = opts.signal;
  // The parts dispatched as `ready` gives them (TessellateOptions.ready), in `order` among those waiting.
  const fed = async (ready: AsyncIterable<number>, lanes: number) => {
    const at = new Map(todo.map((i, k) => [i, k]));
    const arrived: boolean[] = [], sizes: number[] = [], held: boolean[] = [], waiting: number[] = [];
    let ended = false, pending = 0, failure: { error: unknown } | undefined;
    const wakers: (() => void)[] = [];
    const wake = () => { for (const w of wakers.splice(0)) w(); };
    const arrive = (k: number) => {
      if (arrived[k]) return;
      arrived[k] = true;
      const part = scene.parts[todo[k]!]! as Part & { brep: Brep };
      sizes[k] = part.brep.model.buffer.byteLength;
      if (opts.order !== 'cached' || !tess.holds) return void (waiting.push(k), wake());
      pending++;
      void tess.holds(requestOf(part)).catch(() => false).then((h) => {
        held[k] = h;
        pending--;
        waiting.push(k);
        wake();
      });
    };
    signal?.addEventListener('abort', wake);
    void (async () => {
      try {
        for await (const i of ready) {
          if (signal?.aborted) break;
          const k = at.get(i);
          if (k !== undefined) arrive(k);
        }
        todo.forEach((_, k) => arrive(k));
      } catch (e) {
        failure = { error: e };
      }
      ended = true;
      wake();
    })();
    const take = async (): Promise<number | undefined> => {
      for (;;) {
        if (failure || signal?.aborted) return undefined;
        if (waiting.length) return waiting.splice(dispatchFirst(waiting, sizes, opts.order, held), 1)[0]!;
        if (ended && !pending) return undefined;
        await new Promise<void>((r) => wakers.push(r));
      }
    };
    const lane = async () => { for (let k = await take(); k !== undefined; k = await take()) await one(k); };
    try {
      await Promise.all(Array.from({ length: lanes }, lane));
    } finally {
      signal?.removeEventListener('abort', wake);
    }
    if (failure) throw failure.error;
  };
  const lanes = Math.max(1, Math.min(opts.concurrency ?? 1, todo.length));
  // (Each part's meshing time is this run's.)
  for (const i of todo) if (scene.parts[i]!.work?.mesh) delete scene.parts[i]!.work!.mesh;
  if (!opts.ready) {
    const held = opts.order === 'cached' && tess.holds ? await Promise.all(todo.map((i) => {
      const part = scene.parts[i]!;
      return part.brep ? tess.holds!(requestOf(part as Part & { brep: Brep })).catch(() => false) : false;
    })) : undefined;
    const order = dispatchOrder(todo.map((i) => scene.parts[i]!.brep?.model.buffer.byteLength ?? 0), opts.order, held);
    const lane = async () => { while (next < todo.length && !signal?.aborted) await one(order[next++]!); };
    await Promise.all(Array.from({ length: lanes }, lane));
  } else await fed(opts.ready, lanes);
  if (signal?.aborted) throw signal.reason;
  // In part order, whatever order the parts finished in: each mesh its part's slot for the target (and export mesh
  // with forExport); a part that failed loses the slot's earlier mesh (it would stand for this run's).
  const meshes = new Map<number, Mesh>();
  const slot = TARGET_SLOTS[target.name];
  todo.forEach((i, k) => {
    const part = scene.parts[i]!, mesh = found[k];
    if (mesh) {
      meshes.set(i, mesh);
      part[slot] = mesh;
      if (opts.forExport) part.meshForExport = mesh;
    } else {
      delete part[slot];
      if (opts.forExport) delete part.meshForExport;
    }
  });
  // The model's sphere again from the meshes alone, which can shrink an estimate (decision 3); a file's kept.
  if (scene.bounds?.from !== 'source') scene.bounds = sceneBounds(scene, { meshesOnly: true }) ?? scene.bounds;
  const refused: Diagnostic[] = takes || !breps.length ? [] : [coded('error', 'tessellation.brepRefused',
    { count: breps.length, backend, formats: [...tess.info.formats] })];
  return { meshes, diagnostics: [...refused, ...perPart.flat()] };
}
