// A part's mesh as AP242 tessellated geometry (docs/dev-notes.md), as step-import's tessellated.ts reads
// it: each source face a TRIANGULATED_FACE (its source id kept where free, ranges of one face together), in a
// TESSELLATED_SOLID where the part is closed, else a TESSELLATED_SHELL; curves a TESSELLATED_CURVE_SET each, points
// one TESSELLATED_POINT_SET each; a TESSELLATED_SHAPE_REPRESENTATION (with accuracy parameters where the level has its
// deflections, or those its records prove where given) in the unit asked for. Each face has its own COORDINATES_LIST:
// one list for a whole part would be one instance, so one string, of up to millions of numbers. Positions are the
// mesh's plus its origin, in double precision. The mesh's edges in the shell or solid, as the CAx-IF practice has them
// (section 5.4.2): an edge between two faces (a seam: one face twice) a TESSELLATED_CONNECTING_EDGE on its faces'
// coordinates lists (face1's its own), the rest a TESSELLATED_EDGE (STEP has no kind for a seam or a degenerate edge:
// they read back as shared and free).

import { IdMap, KeyIndex, type Lod, type Mesh, type Part, pointKey } from '@ncotb/cad-scene';
import { type Instance, makeList, type Value } from '@ncotb/step-parser';
import type { MeshAccuracy } from './accuracy.ts';
import { stepContext, type StepIds } from './geometry.ts';

export interface StepMesh {
  rootId: number;
  instances: Instance[];
  /** The representation's items, its origin placement last. */
  items: number[];
  /** Each written face's id by its source id. */
  faceIds: Map<number, number>;
  contextId: number;
  /** What the faces written measure, in the unit written: their facets, area, area-weighted centre and box. */
  validation: TessellatedValidation;
}

/** A mesh's tessellated validation properties (the CAx-IF's 3D Tessellated Geometry), in the unit written. */
export interface TessellatedValidation {
  facets: number;
  area: number;
  /** Undefined where the area is 0. */
  centroid?: [number, number, number];
  /** Undefined without facets. */
  box?: { min: [number, number, number]; max: [number, number, number] };
}

const str = (v = ''): Value => ({ k: 'str', v });
const real = (v: number): Value => ({ k: 'real', v });
const int = (v: number): Value => ({ k: 'int', v });
const ref = (v: number): Value => ({ k: 'ref', v });
const list = (vs: Value[]): Value => makeList(vs);
const UNSET: Value = { k: 'unset' };
/** Whether faces meet smoothly along an edge: not known to a mesh. */
const UNKNOWN: Value = { k: 'enum', v: 'U' };

export interface StepMeshOptions {
  ids: StepIds;
  name?: string;
  /** The representation's id, kept if free: its source's. */
  id?: number;
  /** Faces of a B-rep the mesh is of: each face's geometric link, by its source id. */
  links?: Map<number, number>;
  /** The length unit written, in millimetres per unit. Default 1. */
  unit?: number;
  /** Counts the faces looked at for edges' points, where given. */
  work?: { visited: number };
  /** A representation context to share (the B-rep's: an alternative shape in the same context), else its own. */
  context?: number;
  /** The accuracy parameters to state in place of the level's deflections (accuracy.ts's measuredAccuracy). */
  accuracy?: MeshAccuracy;
}

/** A level of a part as a tessellated shape representation. */
export function stepMesh(part: Part, lod: Lod, opts: StepMeshOptions): StepMesh {
  const { ids } = opts;
  const mesh: Mesh = lod.mesh;
  const out: Instance[] = [];
  const emit = (id: number, type: string, attrs: Value[]) => { out.push({ id, type, attrs }); return id; };
  const fresh = () => ids.fresh();
  const rootId = opts.id !== undefined ? ids.claim(opts.id) : fresh(), contextId = opts.context ?? fresh();
  const o = mesh.origin, U = opts.unit ?? 1;
  const coords = (xs: ArrayLike<number>, at: number[]) => emit(fresh(), 'COORDINATES_LIST', [str(), int(at.length),
    list(at.map((v) => list([0, 1, 2].map((k) => real(U === 1 ? xs[3 * v + k]! + o[k]!
      : (xs[3 * v + k]! + o[k]!) / U)))))]);

  // Faces: the ranges of each source face together, in the order they first appear.
  const faceIds = new Map<number, number>();
  const ranges = new Map<number | null, { start: number; count: number }[]>();
  const unnamed: { start: number; count: number }[][] = [];
  for (const f of mesh.faces) {
    if (!f.count) continue;
    if (f.source === null) { unnamed.push([f]); continue; }
    ranges.set(f.source, [...ranges.get(f.source) ?? [], f]);
  }
  // Triangles in no face's range (a mesh without faces, from a file that has none) are a face without a source.
  const covered = [...mesh.faces].filter((f) => f.count).sort((a, b) => a.start - b.start);
  let at = 0;
  for (const f of [...covered, { start: mesh.indices.length, count: 0 }]) {
    if (f.start > at) unnamed.push([{ start: at, count: f.start - at }]);
    at = Math.max(at, f.start + f.count);
  }
  const faces: number[] = [];
  /** Each written face's coordinates list, and its points' indices there by position (an edge's points are on them). */
  const written: { id: number; list: number; at: IdMap<number> }[] = [];
  // (Points by number, the same where their coordinates are, and a face's vertices: past a Map's limit.)
  const points = new KeyIndex(6);
  const key = (xs: ArrayLike<number>, v: number) => pointKey(points, [xs[3 * v]!, xs[3 * v + 1]!, xs[3 * v + 2]!]);
  // (Each point's written faces, in order: an edge's faces are among its first point's, not looked for among all.)
  const facesAt = new IdMap<number[]>();
  // The validation properties, over the triangles as written (each corner as its coordinates are written).
  const v: TessellatedValidation = { facets: 0, area: 0 };
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity], c = [0, 0, 0];
  const at3 = (i: number) => [0, 1, 2].map((k) => (mesh.positions[3 * i + k]! + o[k]!) / U);
  const measure = (a: number, b: number, d: number) => {
    const p = at3(a), q = at3(b), r = at3(d);
    for (const x of [p, q, r]) {
      for (let k = 0; k < 3; k++) lo[k] = Math.min(lo[k]!, x[k]!), hi[k] = Math.max(hi[k]!, x[k]!);
    }
    const u = [0, 1, 2].map((k) => q[k]! - p[k]!), w = [0, 1, 2].map((k) => r[k]! - p[k]!);
    const area = Math.hypot(u[1]! * w[2]! - u[2]! * w[1]!, u[2]! * w[0]! - u[0]! * w[2]!,
      u[0]! * w[1]! - u[1]! * w[0]!) / 2;
    v.facets++, v.area += area;
    for (let k = 0; k < 3; k++) c[k] = c[k]! + area * (p[k]! + q[k]! + r[k]!) / 3;
  };
  const face = (source: number | null, rs: { start: number; count: number }[]) => {
    const local = new KeyIndex(1), used: number[] = [];
    const tris: Value[] = [];
    for (const r of rs) for (let t = r.start; t < r.start + r.count; t += 3) {
      // (Numbered from 1 in order of first use.)
      const corner = (v: number) => {
        const k = local.add(v);
        if (k === used.length) used.push(v);
        return int(k + 1);
      };
      tris.push(list([corner(mesh.indices[t]!), corner(mesh.indices[t + 1]!), corner(mesh.indices[t + 2]!)]));
      measure(mesh.indices[t]!, mesh.indices[t + 1]!, mesh.indices[t + 2]!);
    }
    const list_ = coords(mesh.positions, used);
    const n = mesh.normals;
    const normals = n ? list(used.map((v) => list([0, 1, 2].map((k) => real(n[3 * v + k]!))))) : list([]);
    const link = source !== null ? opts.links?.get(source) : undefined;
    const id = emit(ids.claim(source ?? undefined), 'TRIANGULATED_FACE', [str(), ref(list_), int(used.length),
      normals, link !== undefined ? ref(link) : UNSET, list([]), list(tris)]);
    if (source !== null && !faceIds.has(source)) faceIds.set(source, id);
    faces.push(id);
    const at = new IdMap<number>();
    used.forEach((v, k) => {
      const x = key(mesh.positions, v);
      if (!at.has(x)) at.set(x, k + 1), facesAt.getOr(x, () => []).push(written.length);
    });
    written.push({ id, list: list_, at });
  };
  for (const [source, rs] of ranges) face(source, rs);
  for (const rs of unnamed) face(null, rs);

  // Edges: by the faces whose points hold all of an edge's (shared: the first two; a seam: its face twice).
  const edges: number[] = [];
  const ep = mesh.edgePositions;
  if (faces.length && ep) for (const e of mesh.edges ?? []) {
    if (e.count < 2) continue;
    const pts = Array.from({ length: e.count }, (_, k) => key(ep, e.start + k));
    const holders = (facesAt.get(pts[0]!) ?? []).map((k) => written[k]!).filter((f) => {
      if (opts.work) opts.work.visited++;
      return pts.every((x) => f.at.has(x));
    });
    const strip = (f: { at: IdMap<number> }) => list(pts.map((x) => int(f.at.get(x)!)));
    const id = ids.claim(e.source ?? undefined);
    const f1 = holders[0], f2 = e.kind === 'seam' ? holders[0] : holders[1];
    if ((e.kind === 'shared' || e.kind === 'seam') && f1 && f2) {
      edges.push(emit(id, 'TESSELLATED_CONNECTING_EDGE', [str(), ref(f1.list), UNSET, strip(f1), UNKNOWN,
        ref(f1.id), ref(f2.id), strip(f1), strip(f2)]));
    } else if (f1) edges.push(emit(id, 'TESSELLATED_EDGE', [str(), ref(f1.list), UNSET, strip(f1)]));
    else {
      const l = coords(ep, Array.from({ length: e.count }, (_, k) => e.start + k));
      edges.push(emit(id, 'TESSELLATED_EDGE', [str(), ref(l), UNSET, list(pts.map((_, k) => int(k + 1)))]));
    }
  }

  const items: number[] = [];
  if (faces.length) {
    const members = list([...faces, ...edges].map(ref));
    items.push(part.closed ? emit(fresh(), 'TESSELLATED_SOLID', [str(part.name), members, UNSET])
      : emit(fresh(), 'TESSELLATED_SHELL', [str(part.name), members, UNSET]));
  }
  // Curves and points, one set per source.
  const strips = new Map<number | null, number[][]>();
  for (const c of mesh.curves ?? []) {
    const at = Array.from({ length: c.count }, (_, k) => c.start + k);
    strips.set(c.source, [...strips.get(c.source) ?? [], at]);
  }
  for (const [source, ss] of strips) {
    const flat = ss.flat();
    const l = coords(mesh.curvePositions!, flat);
    let k = 0;
    items.push(emit(ids.claim(source ?? undefined), 'TESSELLATED_CURVE_SET', [str(), ref(l),
      list(ss.map((s) => list(s.map(() => int(++k)))))]));
  }
  const pointsBy = new Map<number | null, number[]>();
  (mesh.pointSources ?? []).forEach((s, v) => pointsBy.set(s, [...pointsBy.get(s) ?? [], v]));
  if (mesh.points && !mesh.pointSources) {
    pointsBy.set(null, Array.from({ length: mesh.points.length / 3 }, (_, v) => v));
  }
  for (const [source, vs] of pointsBy) {
    const l = coords(mesh.points!, vs);
    items.push(emit(ids.claim(source ?? undefined), 'TESSELLATED_POINT_SET', [str(), ref(l),
      list(vs.map((_, k) => int(k + 1)))]));
  }
  const origin = emit(fresh(), 'AXIS2_PLACEMENT_3D', [str('origin'),
    ref(emit(fresh(), 'CARTESIAN_POINT', [str(), list([0, 0, 0].map(real))])),
    ref(emit(fresh(), 'DIRECTION', [str(), list([0, 0, 1].map(real))])),
    ref(emit(fresh(), 'DIRECTION', [str(), list([1, 0, 0].map(real))]))]);
  items.push(origin);
  if (opts.context === undefined) for (const x of stepContext(ids, contextId, U)) out.push(x);
  const stated: MeshAccuracy = opts.accuracy ?? { chordal: lod.linearDeflection, angular: lod.angularDeflection };
  const accuracy: Value[] = [];
  if (stated.chordal !== undefined) accuracy.push({ k: 'typed', type: 'CHORDAL_DEVIATION',
    v: real(stated.chordal / U) });
  if (stated.angular !== undefined) accuracy.push({ k: 'typed', type: 'ANGULAR_DEVIATION', v: real(stated.angular) });
  if (stated.maximumEdge !== undefined) accuracy.push({ k: 'typed', type: 'MAXIMUM_EDGE_LENGTH',
    v: real(stated.maximumEdge / U) });
  const head = [str(opts.name ?? part.name), list(items.map(ref)), ref(contextId)];
  if (accuracy.length) emit(rootId, 'TESSELLATED_SHAPE_REPRESENTATION_WITH_ACCURACY_PARAMETERS', [...head,
    list(accuracy)]);
  else emit(rootId, 'TESSELLATED_SHAPE_REPRESENTATION', head);
  if (v.area > 0) v.centroid = [c[0]! / v.area, c[1]! / v.area, c[2]! / v.area];
  if (v.facets) v.box = { min: [lo[0]!, lo[1]!, lo[2]!], max: [hi[0]!, hi[1]!, hi[2]!] };
  return { rootId, instances: out, items, faceIds, contextId, validation: v };
}

/**
 * A mesh's tessellated validation properties on its product's shape (`pds`), as the CAx-IF's 3D Tessellated Geometry
 * has them at the part level: the number of facets, the surface area, its centre and the bounding box, each a
 * PROPERTY_DEFINITION 'tessellated validation property' with its representation in `context`, whose length unit is
 * `length`.
 */
export function tessellatedValidation(ids: StepIds, v: TessellatedValidation, pds: number, context: number,
  length: number): Instance[] {
  const out: Instance[] = [];
  const emit = (type: string, attrs: Value[]) => { const id = ids.fresh(); out.push({ id, type, attrs }); return id; };
  const property = (what: string, repName: string, items: number[]) => emit('PROPERTY_DEFINITION_REPRESENTATION', [
    ref(emit('PROPERTY_DEFINITION', [str('tessellated validation property'), str(what), ref(pds)])),
    ref(emit('REPRESENTATION', [str(repName), list(items.map(ref)), ref(context)]))]);
  const point = (name: string, p: readonly number[]) => emit('CARTESIAN_POINT', [str(name), list(p.map(real))]);
  // (As an integer, as the subtype declares it, though the practice writes it with a decimal point, reading Part 21's
  // rule for redeclared attributes as NUMBER's: step-parser's binding checks it against INTEGER.)
  property('number of facets', 'number of facets', [emit('INTEGER_REPRESENTATION_ITEM', [str('number of facets'),
    int(v.facets)])]);
  if (v.area > 0) {
    const element = emit('DERIVED_UNIT_ELEMENT', [ref(length), real(2)]);
    const unit = ids.fresh();
    out.push({ id: unit, parts: [{ type: 'AREA_UNIT', attrs: [] },
      { type: 'DERIVED_UNIT', attrs: [list([ref(element)])] }] });
    property('tessellated surface area', 'surface area', [emit('MEASURE_REPRESENTATION_ITEM', [
      str('tessellated surface area'), { k: 'typed', type: 'AREA_MEASURE', v: real(v.area) }, ref(unit)])]);
  }
  if (v.centroid) property('centroid', 'centroid', [point('tessellated surface centre point', v.centroid)]);
  if (v.box) {
    property('bounding box', 'bounding box', [point('bounding box corner point', v.box.min),
      point('bounding box corner point', v.box.max)]);
  }
  return out;
}
