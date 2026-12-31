// Each face's record for mesh triage (the package's README.md's criteria): what a backend's mesh of the face measures
// by every criterion but crit-oriented and crit-self-intersection, whoever made it. faceRecords measures a result as
// its backend shipped it (kerne-workers' worker, after the request, with TessellationRequest.records); crit-manifold's
// sewn part and crit-oriented exist only once the result is joined and its shells oriented, so whoever joins it writes
// them (recordSewn, recordOriented), and whoever tidies it the edges wound against another face's (recordAcross).
// targets.ts classes the records.

import type { BrepData } from '@ncotb/cad-brep';
import { Geometry, GeometryError, geomModule } from '@ncotb/cad-geom';
import { type BulgeCache, chordBulge, newBulgeCache } from './bulge.ts';
import { IdMap, KeyIndex } from './coincident.ts';
import { coded } from './codes.ts';
import { BOUNDARY_SLACK, BULGE_FACTOR, EXCESS_FRACTION, MAX_PLAUSIBLE_AREA, MISSING_FRACTION, weld } from './mesh.ts';
import { requiredMeshJudge } from './mesh-judge.ts';
import { shellDefects } from './manifold.ts';
import { edgeUsers } from './open-edges.ts';
import { fansOf, mergedIndices, splitByPosition } from './split.ts';
import type { Diagnostic, Mesh } from './scene.ts';
import type { EdgeRecords, FaceRecords, TessellationRequest, TessellationResult } from './tessellator.ts';

/**
 * Names how faceRecords measures: bumped whenever a record's values change for some result, so a cache holding
 * records (tess-cache) measures again rather than answer with old ones.
 */
export const RECORDS_VERSION = 14;

/**
 * A part's size for records measured on this thread (tessellateScene's, FallbackTessellator's where a backend gave
 * none): cad-geom's partSize, the module a pool's worker takes it from (kerne-workers' serve.ts), so records made here
 * and in a pool agree to the bit; undefined, with a warning pushed to `diagnostics` (the part's `source` on it), where
 * cad-geom can't give it. The host loads cad-geom (as for outlines): not loaded, GeometryError 'notReady', thrown.
 */
export function partSizeHere(model: BrepData, diagnostics: Diagnostic[], source?: Diagnostic['source']):
  number | undefined {
  try {
    using g = new Geometry(geomModule(), new Uint8Array(model.buffer));
    return g.partSize();
  } catch (e) {
    if (e instanceof GeometryError && e.code === 'notReady') throw e;
    diagnostics.push({ ...coded('warning', 'pool.recordInputsFailed', { error: e instanceof Error ? e.message
      : String(e) }), ...(source ? { source } : {}) });
    return undefined;
  }
}

/**
 * crit-area's classes, as FaceRecords stores them: unverified where the oracle trusts no area; unmeasurable where it
 * trusts none and the backend's own measure of the face (TessellationResult.measures) says its geometry is unsound.
 */
export const AREA = { pass: 0, short: 1, over: 2, unverified: 3, unmeasurable: 4 } as const;
/**
 * How a face's worst distance from its surface and worst normal angle were found (crit-distance, crit-angle):
 * - unmeasured: nobody measured it, so it can be judged later without meshing again (a thread without a mesh judge,
 *   NO_MESH_JUDGE; a check not run);
 * - measured: the face's worst, exactly;
 * - bounded: an upper bound on the face's worst (tess-kerne's derivative bounds): within the limit it proves a pass;
 * - sampled: the worst at samples, a lower bound on the face's worst: past the limit it proves a failure (the mesh
 *   judge's crit-distance within the deflection may overstate it: mesh-judge.ts);
 * - unmeasurable: a measurement was tried and can't be made (no evaluable surface, every sample at a pole; the judge
 *   refusing the face);
 * - notApplicable: no triangles, or no B-rep (the mesh is the shape: its value 0 by definition, not measured).
 * Read whether a check carries its value with hasValue, never by comparing to one code. 0, the default of a fresh
 * record, is unmeasured.
 */
export const CHECK = { unmeasured: 0, measured: 1, bounded: 2, sampled: 3, unmeasurable: 4, notApplicable: 5 } as const;

/**
 * Whether a crit-distance, crit-angle or crit-edge-distance check carries its value: measured, bounded, sampled or not
 * applicable.
 */
export const hasValue = (check: number): boolean => check === CHECK.measured || check === CHECK.bounded
  || check === CHECK.sampled || check === CHECK.notApplicable;

/** Radians as the records' degrees. */
const toDegrees = (r: number): number => r * 180 / Math.PI;

/**
 * crit-oriented: as the backend shipped it (judged right, or not judged: orient.ts's wrongShells), or turned by
 * orientResult.
 */
export const ORIENTATION = { asShipped: 0, turned: 1 } as const;

/**
 * What faceRecords takes besides the result: the part's size (cad-geom's partSize, crit-longest-edge's reference).
 * crit-triangles' expected counts aren't the records': triage counts them (triage.ts).
 */
export interface RecordInputs {
  /** The part's size (cad-geom's partSize); absent, unknown: the records' partSize NaN. */
  partSize?: number;
  /** false: no edge records (a caller keeping its own, recordFilled's). */
  edges?: false;
}

/**
 * The record of every face of `model` (by source id, a face a backend split summed over its pieces; faces the result
 * doesn't mesh have a row with no triangles), measured on `r` as shipped: crit-complete, crit-manifold within
 * the face, crit-area (against the result's area oracle), crit-distance and crit-angle (the backend's own where it
 * reports them, TessellationResult.reported; else unchecked), crit-turned (against the shipped normals; unchecked
 * without them), crit-folds (from the facets alone), crit-smallest-angle, crit-longest-edge (its reference
 * the part's size, `inputs`'), crit-triangles' count (the expected one triage's) and crit-degenerate. Positions
 * are Float32 minus the origin, compared exactly: a degenerate triangle has two corners at one position, and mesh
 * edges are welded by position.
 */
export function faceRecords(req: Pick<TessellationRequest, 'linearDeflection'>
  & Partial<Pick<TessellationRequest, 'angularDeflection'>>, r: TessellationResult,
  model: BrepData | undefined, inputs: RecordInputs = {}): FaceRecords {
  const ids: number[] = [];
  const rowOf = new Map<number, number>();
  const row = (id: number) => {
    let k = rowOf.get(id);
    if (k === undefined) rowOf.set(id, k = ids.length), ids.push(id);
    return k;
  };
  if (model) for (const id of model.face.id) if (id) row(id);
  for (const f of r.faces) if (f.entityId !== null) row(f.entityId);
  const n = ids.length;
  const out = emptyRecords(ids, inputs.partSize);
  const p = r.positions, ix = r.indices, nm = r.normals;
  // Mesh vertices then the edge polylines' points, welded together: a polyline's points are mesh vertices.
  const nv = p.length / 3, ep = r.edges && r.edgePositions ? r.edgePositions : undefined;
  const all = ep ? new Float32Array(p.length + ep.length) : p;
  if (ep) all.set(p), all.set(ep, p.length);
  const w = weld(all).remap;
  // (A welded edge's number in `x`, either way round; numbered, not keyed by a Map: a part's, past a Map's limit.)
  const key = (x: KeyIndex, a: number, b: number) => (a < b ? x.add(a, b) : x.add(b, a));
  const found = (x: KeyIndex, a: number, b: number) => (a < b ? x.get(a, b) : x.get(b, a)) >= 0;
  // The mesh edges along a B-rep edge's polyline, where the result has them: a once-used edge off them is a hole in
  // its face.
  let onPolylines: KeyIndex | undefined;
  if (ep) {
    onPolylines = new KeyIndex(2);
    for (const e of r.edges!) for (let q = e.start; q + 1 < e.start + e.count; q++) {
      const a = w[nv + q]!, b = w[nv + q + 1]!;
      if (a !== b) key(onPolylines, a, b);
    }
  }
  const ranges: { start: number; count: number }[][] = Array.from({ length: n }, () => []);
  for (const f of r.faces) if (f.entityId !== null) ranges[rowOf.get(f.entityId)!]!.push(f);
  const v = (i: number, c: number) => p[3 * i + c]!;
  for (let k = 0; k < n; k++) {
    // By welded edge: uses, net direction, the first use's facet normal (unnormalized), triangle and its area.
    const edgeIds = new KeyIndex(2);
    const edges: { x: number; y: number; uses: number; net: number; n: number[]; t: number; a: number }[] = [];
    const folded = new IdMap<number>();  // crit-folds: the smaller triangle of each fold, by triangle, its area
    let triangles = 0, degenerate = 0, area = 0, turned = 0, smallest = Infinity, longest = 0, folds = 0;
    for (const { start, count } of ranges[k]!) {
      for (let t = start; t < start + count; t += 3) {
        const a = ix[t]!, b = ix[t + 1]!, c = ix[t + 2]!;
        triangles++;
        const wa = w[a]!, wb = w[b]!, wc = w[c]!;
        if (wa === wb || wb === wc || wc === wa) { degenerate++; continue; }
        const e1 = [v(b, 0) - v(a, 0), v(b, 1) - v(a, 1), v(b, 2) - v(a, 2)];
        const e2 = [v(c, 0) - v(a, 0), v(c, 1) - v(a, 1), v(c, 2) - v(a, 2)];
        const e3 = [v(c, 0) - v(b, 0), v(c, 1) - v(b, 1), v(c, 2) - v(b, 2)];
        const cr = [e1[1]! * e2[2]! - e1[2]! * e2[1]!, e1[2]! * e2[0]! - e1[0]! * e2[2]!,
          e1[0]! * e2[1]! - e1[1]! * e2[0]!];
        const twice = Math.hypot(cr[0]!, cr[1]!, cr[2]!);
        area += twice / 2;
        const la = Math.hypot(e1[0]!, e1[1]!, e1[2]!), lb = Math.hypot(e3[0]!, e3[1]!, e3[2]!);
        const lc = Math.hypot(e2[0]!, e2[1]!, e2[2]!);
        longest = Math.max(longest, la, lb, lc);
        // (The smallest angle is opposite the shortest side: its sine is twice the area over the other two.)
        const lmin = Math.min(la, lb, lc), lmax = Math.max(la, lb, lc), lmid = la + lb + lc - lmin - lmax;
        const angle = Math.asin(Math.min(1, twice / (lmid * lmax)));
        smallest = Math.min(smallest, angle);
        if (nm) {
          const s = [0, 1, 2].map((q) => nm[3 * a + q]! + nm[3 * b + q]! + nm[3 * c + q]!);
          if (cr[0]! * s[0]! + cr[1]! * s[1]! + cr[2]! * s[2]! < 0) turned++;
        }
        for (const [x, y] of [[wa, wb], [wb, wc], [wc, wa]] as const) {
          const id = key(edgeIds, x, y);
          if (id === edges.length) edges.push({ x, y, uses: 0, net: 0, n: cr, t, a: twice / 2 });
          const e = edges[id]!;
          const dir = x < y ? 1 : -1;
          // crit-folds, a fold: the second use, wound the other way (consistently), its facet facing away from the
          // first's.
          if (e.uses === 1 && e.net === -dir && cr[0]! * e.n[0]! + cr[1]! * e.n[1]! + cr[2]! * e.n[2]! < 0) {
            folds++;
            if (e.a <= twice / 2) folded.set(e.t, e.a);
            else folded.set(t, twice / 2);
          }
          e.uses++, e.net += dir;
        }
      }
    }
    let overused = 0, misoriented = 0, open = 0, holes = 0;
    for (const { x, y, uses, net } of edges) {
      if (uses > 2) overused++;
      else if (uses === 2 && net !== 0) misoriented++;
      else if (uses === 1) {
        open++;
        if (onPolylines && !found(onPolylines, x, y)) holes++;
      }
    }
    out.triangles[k] = triangles;
    out.degenerate[k] = degenerate;
    out.overusedEdges[k] = overused;
    out.misorientedEdges[k] = misoriented;
    out.openEdges[k] = open;
    out.holeEdges[k] = onPolylines ? holes : -1;
    out.area[k] = area;
    out.turned[k] = nm ? turned : -1;
    out.folds[k] = folds;
    let foldArea = 0;
    for (const a of folded.values()) foldArea += a;
    out.foldArea[k] = foldArea;
    out.minAngle[k] = smallest === Infinity ? NaN : smallest;
    out.longestEdge[k] = longest;
  }
  recordFans(out, r, ranges);
  if (model) faceTolerances(out, model);
  judgeAreas(out, r, model, req.linearDeflection);
  takeReported(out, r, rowOf);
  if (model) takeJudged(out, model, r, rowOf, req.linearDeflection, req.angularDeflection);
  notApplicable(out, model === undefined);
  if (inputs.edges !== false) out.edges = model ? edgeRecords(model, r) : emptyEdgeRecords();
  return out;
}

/** Edge records with no rows: a model without edges, or no model (the mesh is the shape). */
export function emptyEdgeRecords(): EdgeRecords {
  return { entityId: new Uint32Array(0), segments: new Uint32Array(0), tolerance: new Float64Array(0),
    maxEdgeDeflectionMillimeters: new Float64Array(0), edgeDeflectionCheck: new Uint8Array(0),
    faceStart: new Uint32Array(1), faceIds: new Uint32Array(0) };
}

/**
 * The part's tolerance as tess-kerne's Tolerances has it: its uncertainty (else 1e-5), at least 1e-9 x its vertices'
 * box diagonal.
 */
function partTolerance(model: BrepData): number {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  const p = model.vertex.point;
  let any = false;
  for (let v = 0; v < p.length / 3; v++) {
    const x = [p[3 * v]!, p[3 * v + 1]!, p[3 * v + 2]!];
    if (!x.every(Number.isFinite)) continue;
    any = true;
    for (let c = 0; c < 3; c++) lo[c] = Math.min(lo[c]!, x[c]!), hi[c] = Math.max(hi[c]!, x[c]!);
  }
  const floor = any ? 1e-9 * Math.hypot(hi[0]! - lo[0]!, hi[1]! - lo[1]!, hi[2]! - lo[2]!) : 0;
  const u = model.part.uncertainty[0]!;
  return Math.max(Number.isFinite(u) && u > 0 ? u : 1e-5, floor);
}

/** A tolerance where the model gives one: finite and positive; else 0. */
const given = (t: number | undefined) => (t !== undefined && Number.isFinite(t) && t > 0 ? t : 0);

/**
 * The record of every edge `model`'s faces use (by id; an id on several rows of the model one record), measured on
 * `r`'s polylines as shipped: not applicable where the edge has no 3D curve; else bounded where the backend bounds it
 * (TessellationResult.reportedEdges), sampled by this thread's mesh judge (judgeEdges) where it doesn't, unmeasurable
 * where the judge gives NaN, and unmeasured where nothing measures it (no polyline in the result, a judge without
 * judgeEdges, NO_MESH_JUDGE). With no judge set and edges to judge, MeshJudgeError, as for faces.
 */
export function edgeRecords(model: BrepData, r: TessellationResult): EdgeRecords {
  const users = edgeUsers(model);
  const ids = [...users.keys()];
  const n = ids.length, rowOf = new Map<number, number>();
  ids.forEach((id, k) => rowOf.set(id, k));
  const faceStart = new Uint32Array(n + 1);
  let total = 0;
  // (edgeUsers names each face once, a seam's included.)
  ids.forEach((id, k) => { total += users.get(id)!.length; faceStart[k + 1] = total; });
  const faceIds = new Uint32Array(total);
  ids.forEach((id, k) => { faceIds.set(users.get(id)!, faceStart[k]!); });
  // Tolerances and whether any row of the id has a 3D curve.
  const part = partTolerance(model), tolerance = new Float64Array(n).fill(part), curved = new Uint8Array(n);
  const e = model.edge, vt = model.vertex.tolerance;
  for (let row = 0; row < e.id.length; row++) {
    const k = rowOf.get(e.id[row]!);
    if (k === undefined) continue;
    const s = e.start[row]!, t = e.end[row]!;
    tolerance[k] = Math.max(tolerance[k]!, given(e.tolerance[row]), s >= 0 ? given(vt[s]) : 0,
      t >= 0 ? given(vt[t]) : 0);
    if (e.curve[row]! >= 0) curved[k] = 1;
  }
  const out: EdgeRecords = { entityId: Uint32Array.from(ids), segments: new Uint32Array(n), tolerance,
    maxEdgeDeflectionMillimeters: new Float64Array(n).fill(NaN), edgeDeflectionCheck: new Uint8Array(n),
    faceStart, faceIds };
  const meshed = new Uint8Array(n);
  for (const x of r.edges && r.edgePositions ? r.edges : []) {
    const k = x.entityId === null ? undefined : rowOf.get(x.entityId);
    if (k === undefined || x.count < 2) continue;
    out.segments[k] = out.segments[k]! + x.count - 1;
    meshed[k] = 1;
  }
  for (let k = 0; k < n; k++) {
    if (curved[k]) continue;
    out.edgeDeflectionCheck[k] = CHECK.notApplicable, out.maxEdgeDeflectionMillimeters[k] = 0;
  }
  const rep = r.reportedEdges;
  if (rep) for (let i = 0; i < rep.entityId.length; i++) {
    const k = rowOf.get(rep.entityId[i]!), b = rep.bound[i]!;
    if (k === undefined || !curved[k] || !meshed[k] || Number.isNaN(b)) continue;
    out.edgeDeflectionCheck[k] = CHECK.bounded, out.maxEdgeDeflectionMillimeters[k] = b;
  }
  const want = (k: number | undefined) => k !== undefined && curved[k] === 1 && meshed[k] === 1
    && out.edgeDeflectionCheck[k] === CHECK.unmeasured;
  const polylines = (r.edges ?? []).filter((x) => x.entityId !== null && x.count >= 2 && want(rowOf.get(x.entityId)));
  if (polylines.length) judgeEdgesInto(out, model, r, polylines, rowOf);
  return out;
}

/**
 * crit-edge-distance by this thread's mesh judge for `polylines` (pieces of `r`'s edges): sampled, unmeasurable where
 * it gives NaN; unmeasured where the judge has no judgeEdges or is NO_MESH_JUDGE.
 */
function judgeEdgesInto(out: EdgeRecords, model: BrepData, r: TessellationResult,
  polylines: NonNullable<TessellationResult['edges']>, rowOf: ReadonlyMap<number, number>): void {
  const judge = requiredMeshJudge();
  if (!judge?.judgeEdges) return;
  const j = judge.judgeEdges(model, { origin: r.origin, edgePositions: r.edgePositions!, edges: polylines });
  for (let i = 0; i < j.entityId.length; i++) {
    const k = rowOf.get(j.entityId[i]!);
    if (k === undefined) continue;
    const d = j.deviation[i]!;
    out.edgeDeflectionCheck[k] = Number.isNaN(d) ? CHECK.unmeasurable : CHECK.sampled;
    out.maxEdgeDeflectionMillimeters[k] = d;
  }
}

/**
 * The edge records with the edges `ids` measured again on `r` (the joined result, whose polylines along them the join
 * made of the points it joined): by this thread's mesh judge, sampled, as a backend's own bound no longer holds for
 * them; unmeasured where nothing measures them.
 */
export function recordEdgesAgain(records: EdgeRecords, model: BrepData, r: TessellationResult,
  ids: readonly number[]): EdgeRecords {
  if (!ids.length) return records;
  const rowOf = new Map<number, number>();
  records.entityId.forEach((id, k) => rowOf.set(id, k));
  const out = { ...records, maxEdgeDeflectionMillimeters: records.maxEdgeDeflectionMillimeters.slice(),
    edgeDeflectionCheck: records.edgeDeflectionCheck.slice(), segments: records.segments.slice() };
  const again = new Set<number>();
  for (const id of ids) {
    const k = rowOf.get(id);
    if (k === undefined || out.edgeDeflectionCheck[k] === CHECK.notApplicable) continue;
    again.add(id);
    out.edgeDeflectionCheck[k] = CHECK.unmeasured, out.maxEdgeDeflectionMillimeters[k] = NaN, out.segments[k] = 0;
  }
  const polylines = (r.edges && r.edgePositions ? r.edges : []).filter((x) => x.entityId !== null && x.count >= 2
    && again.has(x.entityId));
  for (const x of polylines) {
    const k = rowOf.get(x.entityId!)!;
    out.segments[k] = out.segments[k]! + x.count - 1;
  }
  if (polylines.length) judgeEdgesInto(out, model, r, polylines, rowOf);
  return out;
}

/**
 * crit-distance and crit-angle not applicable: for the faces without triangles, and for every face where there's no
 * B-rep (`all`: the mesh is the shape, its distance and angle 0 by definition).
 */
function notApplicable(out: FaceRecords, all: boolean): void {
  for (let k = 0; k < out.entityId.length; k++) {
    if (!all && out.triangles[k]! > 0) continue;
    out.deflectionCheck[k] = CHECK.notApplicable, out.surfaceAngleCheck[k] = CHECK.notApplicable;
    out.maxSurfaceDeflectionMillimeters[k] = 0, out.maxSurfaceAngleDeviationDegrees[k] = 0;
  }
}

/**
 * crit-manifold's vertices (nonManifoldVertices, pinchedVertices) written into `out` from `r`'s mesh by its vertex
 * classes (by position and fan where it has none, so coincidence alone never joins fans): per face, the vertices of
 * more than one fan among its own triangles (`ranges`, row k's index ranges) where the whole mesh forms more than one
 * fan too (a face wrapping round a vertex, its wedges' gaps filled by its neighbours, is one fan there and manifold),
 * and those of more than one fan in the whole mesh where the face's own triangles form one. Linear: a fan pass over
 * the mesh and one per face's corners.
 */
function recordFans(out: FaceRecords, r: TessellationResult, ranges: readonly { start: number; count: number }[][]):
  void {
  const merged = mergedIndices(r.splitOfBy ? r : { ...splitByPosition(r.positions, r.indices), indices: r.indices });
  const nv = r.positions.length / 3;
  const whole = new Uint8Array(nv);
  for (const v of fansOf(merged, nv).multiFan) whole[v] = 1;
  // (Each vertex counted once per face: stamped with the face's row + 1.)
  const seen = new Int32Array(nv);
  for (let k = 0; k < ranges.length; k++) {
    let corners = 0;
    for (const x of ranges[k]!) corners += x.count - x.count % 3;
    if (!corners) continue;
    const own = new Uint32Array(corners);
    let at = 0;
    for (const x of ranges[k]!) {
      const end = x.start + x.count - x.count % 3;
      for (let c = x.start; c < end; c++) own[at++] = merged[c]!;
    }
    const multi = fansOf(own, nv).multiFan;
    let split = 0;
    for (const v of multi) {
      seen[v] = k + 1;
      if (whole[v]) split++;
    }
    out.nonManifoldVertices[k] = split;
    let pinched = 0;
    for (let c = 0; c < corners; c++) {
      const v = own[c]!;
      if (whole[v] && seen[v] !== k + 1) seen[v] = k + 1, pinched++;
    }
    out.pinchedVertices[k] = pinched;
  }
}

/**
 * crit-distance and crit-angle by this thread's mesh judge (setMeshJudge) for the faces with triangles the backend
 * doesn't report, sampled (a face in several pieces its pieces' worst), unmeasurable where the judge gives NaN; with
 * NO_MESH_JUDGE they stay unmeasured, and with none set (a host's wiring bug) this throws MeshJudgeError.
 */
function takeJudged(out: FaceRecords, model: BrepData, r: TessellationResult, rowOf: ReadonlyMap<number, number>,
  deflection: number, angle: number | undefined): void {
  const reported = new Set<number>();
  for (const x of r.reported ?? []) reported.add(x.entityId);
  const faces = r.faces.filter((f) => f.entityId !== null && f.count > 0 && !reported.has(f.entityId));
  if (!faces.length) return;
  const judge = requiredMeshJudge();
  if (!judge) return;
  const j = judge.judge(model, { origin: r.origin, positions: r.positions, indices: r.indices, faces }, deflection,
    angle);
  for (let i = 0; i < faces.length; i++) {
    const k = rowOf.get(faces[i]!.entityId!);
    if (k === undefined) continue;
    const d = j.deviation[i]!, a = toDegrees(j.normalAngle[i]!);
    // (A face in several pieces: its pieces' excluded summed; sampled where any piece was, its pieces' worst;
    // unmeasurable only where none was.)
    out.angleExcludedTriangles[k] = out.angleExcludedTriangles[k]! + (j.angleExcluded?.[i] ?? 0);
    if (!Number.isNaN(d)) {
      out.maxSurfaceDeflectionMillimeters[k] = out.deflectionCheck[k] === CHECK.sampled
        ? Math.max(out.maxSurfaceDeflectionMillimeters[k]!, d) : d;
      out.deflectionCheck[k] = CHECK.sampled;
    } else if (out.deflectionCheck[k] !== CHECK.sampled) out.deflectionCheck[k] = CHECK.unmeasurable;
    if (!Number.isNaN(a)) {
      out.maxSurfaceAngleDeviationDegrees[k] = out.surfaceAngleCheck[k] === CHECK.sampled
        ? Math.max(out.maxSurfaceAngleDeviationDegrees[k]!, a) : a;
      out.surfaceAngleCheck[k] = CHECK.sampled;
    } else if (out.surfaceAngleCheck[k] !== CHECK.sampled) out.surfaceAngleCheck[k] = CHECK.unmeasurable;
  }
}

/** Records with a row per id and every value absent or zero. */
export function emptyRecords(ids: number[], partSize: number | undefined): FaceRecords {
  const n = ids.length;
  const f64 = (x: number) => new Float64Array(n).fill(x);
  return { entityId: Uint32Array.from(ids), partSize: partSize ?? NaN, triangles: new Uint32Array(n),
    degenerate: new Uint32Array(n), overusedEdges: new Uint32Array(n), misorientedEdges: new Uint32Array(n),
    openEdges: new Uint32Array(n), nonManifoldVertices: new Uint32Array(n), pinchedVertices: new Uint32Array(n),
    holeEdges: new Int32Array(n).fill(-1), tolerance: f64(NaN), area: f64(0), oracleArea: f64(NaN),
    areaClass: new Uint8Array(n),
    maxSurfaceDeflectionMillimeters: f64(NaN), deflectionCheck: new Uint8Array(n),
    maxSurfaceAngleDeviationDegrees: f64(NaN), surfaceAngleCheck: new Uint8Array(n),
    angleExcludedTriangles: new Uint32Array(n),
    turned: new Int32Array(n).fill(-1), folds: new Uint32Array(n), foldArea: f64(0), minAngle: f64(NaN),
    longestEdge: f64(0), unsewnEdges: new Int32Array(n).fill(-1),
    misorientedAcrossEdges: new Int32Array(n).fill(-1),
    orientation: new Uint8Array(n), filled: new Uint8Array(n) };
}

/**
 * Each face's tolerance as tess-kerne's Tolerances::face (cad-geom's tolerance.h) has it: the part's, its uncertainty
 * (else 1e-5) and at least 1e-9 x its vertices' box diagonal, widened by the face's own where that's larger. A face
 * id on several rows of the model takes the largest.
 */
function faceTolerances(out: FaceRecords, model: BrepData): void {
  const part = partTolerance(model);
  const rowOf = new Map<number, number>();
  out.entityId.forEach((id, k) => rowOf.set(id, k));
  for (let f = 0; f < model.face.id.length; f++) {
    const k = rowOf.get(model.face.id[f]!);
    if (k === undefined) continue;
    const t = model.face.tolerance[f]!;
    const tol = Number.isFinite(t) && t > part ? t : part;
    out.tolerance[k] = Number.isNaN(out.tolerance[k]!) ? tol : Math.max(out.tolerance[k]!, tol);
  }
}

/** A result's triangles as a scene mesh, for bulge.ts (tessellate.ts's toMesh, not imported: a cycle). */
const asMesh = (r: TessellationResult): Mesh => ({ origin: r.origin, positions: r.positions, indices: r.indices,
  faces: r.faces.map((f) => ({ source: f.entityId, start: f.start, count: f.count })) });

/**
 * crit-area: each face's mesh area against the result's area oracle (TessellationResult.oracle), by faceFailures' rules
 * (a face used by several shells meshed once in each; over judged against its boundary chords' bulge where `model` lets
 * it be measured, BULGE_FACTOR); unverified where the oracle trusts no area, unmeasurable where besides the backend's
 * own measure finds the face unsound (TessellationResult.measures' `valid`).
 */
function judgeAreas(out: FaceRecords, r: TessellationResult, model: BrepData | undefined, d: number): void {
  // (Each face's uses by shells, as tessellate.ts's faceUses: not imported, which would make a cycle through join.ts.)
  const uses = new Map<number, number>();
  if (model) for (const f of model.faceUse.face) {
    const id = model.face.id[f]!;
    if (id) uses.set(id, (uses.get(id) ?? 0) + 1);
  }
  const oracle = new Map((r.oracle ?? []).map((o) => [o.entityId, o]));
  const unsound = new Set((r.measures ?? []).filter((m) => !m.valid).map((m) => m.entityId));
  // (The bulge's cache opened on the first face that needs it, and disposed of below: it holds the model's Geometry.)
  let cache: BulgeCache | undefined, meshOf: Mesh | undefined;
  try {
    for (let k = 0; k < out.entityId.length; k++) {
      const id = out.entityId[k]!, o = oracle.get(id);
      if (!o || !Number.isFinite(o.area) || o.area < 0 || o.area > MAX_PLAUSIBLE_AREA || !(o.perimeter >= 0)) {
        out.areaClass[k] = unsound.has(id) ? AREA.unmeasurable : AREA.unverified;
        continue;
      }
      const m = uses.get(id) ?? 1, a = o.area * m, perimeter = o.perimeter * m, mesh = out.area[k]!;
      out.oracleArea[k] = a;
      const slack = BOUNDARY_SLACK * d * perimeter;
      // (Over by more than 10 % but within d x P, a face one shell uses: against its boundary chords' bulge where it
      // can be measured, as faceFailures judges it, since on a narrow face d x P can exceed its whole area.)
      const bulge = mesh - a > EXCESS_FRACTION * a && mesh - a <= slack && m === 1 && model
        ? chordBulge(model, meshOf ??= asMesh(r), id, cache ??= newBulgeCache(model)) : undefined;
      out.areaClass[k] = a < d * d ? AREA.pass : a - mesh > Math.max(MISSING_FRACTION * a, slack) ? AREA.short
        : mesh - a > Math.max(EXCESS_FRACTION * a, bulge === undefined ? slack : BULGE_FACTOR * bulge) ? AREA.over
          : AREA.pass;
    }
  } finally {
    cache?.[Symbol.dispose]();
  }
}

/**
 * crit-distance and crit-angle where the backend reports its own (TessellationResult.reported: tess-kerne's): its
 * distance and angle checks as CHECK says, the angle made degrees. (Its expected counts are triage's to take:
 * triage.ts's reportedCounts.)
 */
function takeReported(out: FaceRecords, r: TessellationResult, rowOf: ReadonlyMap<number, number>): void {
  for (const x of r.reported ?? []) {
    const k = rowOf.get(x.entityId);
    if (k === undefined) continue;
    out.deflectionCheck[k] = x.deflectionCheck;
    out.maxSurfaceDeflectionMillimeters[k] = x.maxSurfaceDeflectionMillimeters;
    out.surfaceAngleCheck[k] = x.surfaceAngleCheck;
    out.maxSurfaceAngleDeviationDegrees[k] = toDegrees(x.maxSurfaceAngleDeviationRadians);
    out.angleExcludedTriangles[k] = x.angleExcluded ?? 0;
  }
}

/**
 * The records with crit-manifold (sewn) written: each face's model edges along which the joined result's mesh is still
 * open (`open`, edge ids: openEdges'), 0 for the rest, left -1 where the result has no edge polylines to judge by; and
 * its vertices measured again on `joined`, the joined result (recordFans).
 */
export function recordSewn(records: FaceRecords, model: BrepData, open: readonly number[], hasEdges: boolean,
  joined: TessellationResult): FaceRecords {
  const fans = { ...records, nonManifoldVertices: new Uint32Array(records.entityId.length),
    pinchedVertices: new Uint32Array(records.entityId.length) };
  const rowOf = new Map<number, number>();
  records.entityId.forEach((id, k) => rowOf.set(id, k));
  const ranges: { start: number; count: number }[][] = Array.from({ length: records.entityId.length }, () => []);
  for (const f of joined.faces) {
    const k = f.entityId === null ? undefined : rowOf.get(f.entityId);
    if (k !== undefined) ranges[k]!.push(f);
  }
  recordFans(fans, joined, ranges);
  if (!hasEdges) return fans;
  const unsewn = new Int32Array(records.entityId.length);
  if (open.length) {
    const users = edgeUsers(model), rowOf = new Map<number, number>();
    records.entityId.forEach((id, k) => rowOf.set(id, k));
    for (const e of open) for (const f of users.get(e) ?? []) {
      const k = rowOf.get(f);
      if (k !== undefined) unsewn[k]!++;
    }
  }
  return { ...fans, unsewnEdges: unsewn };
}

/**
 * The records with the faces the sliver fill meshed (fillResult) measured on `filled`, the result it made: each face
 * with no triangles in `records` and some in `filled` gets its row's measures of `filled` (k to l, but its sewing and
 * orientation, which the join and orientResult gave it), and `filled` set.
 */
export function recordFilled(records: FaceRecords, filled: TessellationResult, model: BrepData,
  linearDeflection: number, angularDeflection?: number): FaceRecords {
  const meshed = new Set(filled.faces.filter((f) => f.count > 0).map((f) => f.entityId));
  const ids = new Set<number>();
  records.entityId.forEach((id, k) => { if (records.triangles[k] === 0 && meshed.has(id)) ids.add(id); });
  if (!ids.size) return records;
  const fresh = faceRecords({ linearDeflection, ...(angularDeflection !== undefined ? { angularDeflection } : {}) },
    filled, model, { edges: false });
  const keep = new Set(['unsewnEdges', 'misorientedAcrossEdges', 'orientation', 'edges']);
  const out = composeRecords(records, fresh, ids) as unknown as Record<string, unknown>;
  for (const name of keep) out[name] = (records as unknown as Record<string, unknown>)[name];
  if (!records.edges) delete out.edges;
  const mark = records.filled.slice();
  records.entityId.forEach((id, k) => { if (ids.has(id)) mark[k] = 1; });
  return { ...(out as unknown as FaceRecords), filled: mark };
}

/**
 * The records with crit-manifold (across faces) written from `r`, the tidied result, over model `d`'s closed shells
 * (shellDefects): each face's mesh edges it and another face both use the same way, 0 for the rest (a face in no
 * judged shell included).
 */
export function recordAcross(records: FaceRecords, d: BrepData, r: TessellationResult): FaceRecords {
  const rowOf = new Map<number, number>();
  records.entityId.forEach((id, k) => rowOf.set(id, k));
  const across = new Int32Array(records.entityId.length);
  for (const e of shellDefects(d, r).edges) {
    if (e.kind !== 'misoriented' || e.uses.length < 2) continue;
    for (const [f] of e.uses) {
      const k = rowOf.get(f);
      if (k !== undefined) across[k]!++;
    }
  }
  return { ...records, misorientedAcrossEdges: across };
}

/** The records with crit-oriented written: the faces of the shells orientResult turned over (`faces`, ids) turned. */
export function recordOriented(records: FaceRecords, faces: ReadonlySet<number>): FaceRecords {
  const orientation = new Uint8Array(records.entityId.length);
  records.entityId.forEach((id, k) => { orientation[k] = faces.has(id) ? ORIENTATION.turned : ORIENTATION.asShipped; });
  return { ...records, orientation };
}

/**
 * `a`'s records with the faces `faces` (ids) `b`'s rows, as composeResults takes those faces' meshes from `b`; the
 * part's size `a`'s. A face `b` has no row for keeps `a`'s. Edges (where both have them, else none): an edge only
 * those faces use `b`'s record, one none of them uses `a`'s, one used by both sides the worse of the two
 * (composeEdges).
 */
export function composeRecords(a: FaceRecords, b: FaceRecords, faces: ReadonlySet<number>): FaceRecords {
  const rowOf = new Map<number, number>();
  b.entityId.forEach((id, k) => rowOf.set(id, k));
  const out = { ...a } as Record<string, unknown>;
  if (a.edges && b.edges) out.edges = composeEdges(a.edges, b.edges, faces);
  else delete out.edges;
  for (const [name, col] of Object.entries(a)) {
    if (!ArrayBuffer.isView(col) || name === 'entityId') continue;
    const from = (b as unknown as Record<string, ArrayLike<number>>)[name]!;
    const c = (col as unknown as { slice(): Float64Array }).slice();
    a.entityId.forEach((id, k) => {
      const j = faces.has(id) ? rowOf.get(id) : undefined;
      if (j !== undefined) c[k] = from[j]!;
    });
    out[name] = c;
  }
  return out as unknown as FaceRecords;
}

/**
 * The edge records of a composite (composeRecords): each edge's row from `b` where only `faces` use it, from `a` where
 * none of them does, else the worse of the two (the larger value where both have one, the one with a value where one
 * has, else `a`'s), with its check. Rows and faces `a`'s (one model); an edge `b` has no row for keeps `a`'s.
 */
function composeEdges(a: EdgeRecords, b: EdgeRecords, faces: ReadonlySet<number>): EdgeRecords {
  const rowOf = new Map<number, number>();
  b.entityId.forEach((id, k) => rowOf.set(id, k));
  const out = { ...a, segments: a.segments.slice(), maxEdgeDeflectionMillimeters:
    a.maxEdgeDeflectionMillimeters.slice(), edgeDeflectionCheck: a.edgeDeflectionCheck.slice() };
  const take = (k: number, j: number) => {
    out.segments[k] = b.segments[j]!;
    out.maxEdgeDeflectionMillimeters[k] = b.maxEdgeDeflectionMillimeters[j]!;
    out.edgeDeflectionCheck[k] = b.edgeDeflectionCheck[j]!;
  };
  for (let k = 0; k < a.entityId.length; k++) {
    const j = rowOf.get(a.entityId[k]!);
    if (j === undefined) continue;
    let mine = 0, theirs = 0;
    for (let q = a.faceStart[k]!; q < a.faceStart[k + 1]!; q++) {
      if (faces.has(a.faceIds[q]!)) theirs++;
      else mine++;
    }
    if (!theirs) continue;
    if (!mine) { take(k, j); continue; }
    const va = a.maxEdgeDeflectionMillimeters[k]!, vb = b.maxEdgeDeflectionMillimeters[j]!;
    const ha = hasValue(a.edgeDeflectionCheck[k]!) && !Number.isNaN(va);
    const hb = hasValue(b.edgeDeflectionCheck[j]!) && !Number.isNaN(vb);
    if (hb && (!ha || vb > va)) take(k, j);
  }
  return out;
}

/** The edge records' columns of one row per edge (all but the face lists), for the JSON form. */
const EDGE_ROWS = ['segments', 'tolerance', 'maxEdgeDeflectionMillimeters', 'edgeDeflectionCheck'] as const;

/** A column as JSON: a plain array, NaN as null. */
const columnJson = (col: ArrayLike<number>) => Array.from(col, (x) => (Number.isNaN(x) ? null : x));

/**
 * Records as JSON (each column a plain array, NaN as null; the edges' as an object of such columns), for a cache's
 * entry and our files' extras; recordsFromJson reads it back.
 */
export function recordsJson(r: FaceRecords): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [name, col] of Object.entries(r)) {
    if (name === 'edges') continue;
    out[name] = ArrayBuffer.isView(col) ? columnJson(col as unknown as ArrayLike<number>)
      : Number.isNaN(col) ? null : col;
  }
  if (r.edges) {
    const e = r.edges;
    out.edges = { entityId: columnJson(e.entityId), faceStart: columnJson(e.faceStart),
      faceIds: columnJson(e.faceIds), ...Object.fromEntries(EDGE_ROWS.map((x) => [x, columnJson(e[x])])) };
  }
  return out;
}

/** Edge records from recordsJson's JSON; undefined if it isn't that. */
export function edgesFromJson(j: unknown): EdgeRecords | undefined {
  if (!j || typeof j !== 'object') return undefined;
  const o = j as Record<string, unknown>;
  const nums = (v: unknown) => Array.isArray(v) && v.every((x) => x === null || typeof x === 'number');
  if (!nums(o.entityId) || !nums(o.faceStart) || !nums(o.faceIds)) return undefined;
  const n = (o.entityId as unknown[]).length, starts = o.faceStart as number[];
  if (starts.length !== n + 1 || starts[n] !== (o.faceIds as unknown[]).length) return undefined;
  const of = (v: unknown) => (v as (number | null)[]).map((x) => (x === null ? NaN : x));
  const template = emptyEdgeRecords() as unknown as Record<string, unknown>;
  const out: Record<string, unknown> = { entityId: Uint32Array.from(of(o.entityId)),
    faceStart: Uint32Array.from(of(o.faceStart)), faceIds: Uint32Array.from(of(o.faceIds)) };
  for (const name of EDGE_ROWS) {
    const v = o[name];
    if (!nums(v) || (v as unknown[]).length !== n) return undefined;
    const C = (template[name] as { constructor: new (a: ArrayLike<number>) => unknown }).constructor;
    out[name] = new C(of(v));
  }
  return out as unknown as EdgeRecords;
}

/** Records from recordsJson's JSON; undefined if it isn't that (its edges absent: none). */
export function recordsFromJson(j: unknown): FaceRecords | undefined {
  if (!j || typeof j !== 'object') return undefined;
  const o = j as Record<string, unknown>, ids = o.entityId;
  if (!Array.isArray(ids)) return undefined;
  const template = emptyRecords([], undefined) as unknown as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [name, col] of Object.entries(template)) {
    const v = o[name];
    if (!ArrayBuffer.isView(col)) {
      out[name] = typeof v === 'number' ? v : NaN;
      continue;
    }
    if (!Array.isArray(v) || v.length !== ids.length) return undefined;
    const C = (col as unknown as { constructor: new (a: ArrayLike<number>) => unknown }).constructor;
    out[name] = new C(v.map((x) => (x === null ? NaN : Number(x))));
  }
  if (o.edges !== undefined) {
    const edges = edgesFromJson(o.edges);
    if (!edges) return undefined;
    out.edges = edges;
  }
  return out as unknown as FaceRecords;
}

