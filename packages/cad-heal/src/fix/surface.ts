// surfaceFace: a part's bare surfaces (surface items: a geometric set's B-spline surfaces, which a backend meshes each
// on its own as a face over its natural bounds) made faces over those bounds where edgeSew would sew them to each
// other (or to the part's faces), so they become one sheet, or a solid where they close (bug28366_fuselage.stp #368).
// Only where the part has two or more such surfaces, and only those whose boundary edgeSew sews to another face's: a
// surface that would stay alone stays a surface item, as given.
//
// Each face's loop runs counter-clockwise in (u, v) along the surface's four boundary curves (v = v0 forward, u = u1
// forward, v = v1 back, u = u0 back), each edge on the B-spline curve of that boundary's poles (exact: every B-spline
// is clamped, cad-brep's rule 6, so its boundary is the curve of its boundary row), over the knots' range, with a line
// p-curve at the edge's parameter. A boundary whose poles are one point (a pole) has no edge (cad-brep's rule 7): its
// corners are one vertex. Two opposite boundaries on the same poles (a closed direction) are one seam edge used twice.
// Corners are the corner poles. The faces take fresh ids, copies of their surfaces' (cad-brep's copy table), so
// consumers reach the source's.
//
// Which surfaces sew is found by sewing the model with every candidate made a face (sew.ts's sewEdges), then the model
// is made again with only those faces; edgeSew, which runs next in healing, sews them for real (the same pairs: its
// rule depends only on the edges, and the faces left out touch none of them). Rows are only appended (curves, vertices,
// edges, coedges, loops, faces), and the surface items made face items: every given row keeps its index.

import { type BrepData, BOUND, CURVE_KIND, decode, ITEM_KIND, LOGICAL, LOOP_KIND, ORIENTATION, rowCount,
  SURFACE_KIND, writeBrep } from '@ncotb/cad-brep';
import type { GeomModule } from '@ncotb/cad-geom';
import { ModelEdit } from '../edit.ts';
import { tolerances } from '../measure.ts';
import { type CoincidentResult, Topo } from './coincident.ts';
import { sewEdges } from './sew.ts';

/** What surfaceFace did: the model with the surfaces made faces, and which (ids, paired by index). */
export type SurfaceResult = Pick<CoincidentResult, 'model' | 'vertexFrom' | 'edgeFrom' | 'coedgeFrom' | 'faceFrom'> & {
  /** The surfaces made faces (their ids, 0 where none). */
  surfaces: number[];
  /** The faces made of them (their fresh ids), in the same order. */
  faces: number[];
};

type Vec = [number, number, number];

/** One boundary of a surface: its poles (and weights) from its start to its end, the knots it runs over. */
interface Side {
  poles: Vec[];
  weights?: number[];
  degree: number;
  knots: number[];
  mults: number[];
  /** The p-curve's line: its start (u, v) and direction. */
  at: [number, number];
  dir: [number, number];
}

/** A B-spline surface's four boundaries (v0, u1, v1, u0, each as the loop runs it from its start), or undefined for
 * other kinds. */
function sidesOf(d: BrepData, s: number): Side[] | undefined {
  if (d.surface.kind[s] !== SURFACE_KIND.bspline) return undefined;
  const x = decode.surface(d, s);
  if (x.kind !== 'bspline') return undefined;
  const { uDegree: p, vDegree: q, uKnots, vKnots, uMultiplicities: um, vMultiplicities: vm, poles, weights } = x;
  const nu = poles.length, nv = poles[0]!.length;
  const u0 = uKnots[0]!, u1 = uKnots[uKnots.length - 1]!, v0 = vKnots[0]!, v1 = vKnots[vKnots.length - 1]!;
  const row = (i: number) => ({ poles: poles[i]!.map((P) => [...P] as Vec), weights: weights?.[i]!.slice() });
  const col = (j: number) => ({ poles: poles.map((r) => [...r[j]!] as Vec), weights: weights?.map((r) => r[j]!) });
  // (Each side's curve runs with the surface's parameter; the loop runs v1 and u0 back, by its uses.)
  const vSide = (j: number, v: number): Side => ({ ...col(j), degree: p, knots: uKnots, mults: um, at: [0, v],
    dir: [1, 0] });
  const uSide = (i: number, u: number): Side => ({ ...row(i), degree: q, knots: vKnots, mults: vm, at: [u, 0],
    dir: [0, 1] });
  return [vSide(0, v0), uSide(nu - 1, u1), vSide(nv - 1, v1), uSide(0, u0)];
}

const dist = (a: Vec, b: Vec) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** The model with the given surface items made faces (`items`: item rows), its rows appended. */
function withFaces(d: BrepData, items: number[], firstFreshId: number | undefined): SurfaceResult {
  const tol = tolerances(d).part;
  const edit = new ModelEdit(d);
  // The curves first (ModelEdit appends them), then the topology on the model with them (Topo appends rows).
  const plans = items.map((i) => {
    const s = d.item.ref[i]!, sides = sidesOf(d, s)!;
    // (A side is a pole where its poles are one point; a seam where its poles are the opposite side's.)
    const pole = sides.map((x) => x.poles.every((P) => dist(P, x.poles[0]!) <= tol));
    const same = (a: Side, b: Side) => a.poles.length === b.poles.length
      && a.poles.every((P, k) => dist(P, b.poles[k]!) <= tol);
    const seamU = !pole[1] && !pole[3] && same(sides[1]!, sides[3]!);
    const seamV = !pole[0] && !pole[2] && same(sides[0]!, sides[2]!);
    const curve = sides.map((x, k) => {
      if (pole[k] || (seamU && k === 3) || (seamV && k === 2)) return -1;
      const rational = x.weights ? 1 : 0;
      return edit.addCurve3({ kind: CURVE_KIND.bspline,
        reals: [...x.knots, ...x.poles.flat(), ...(x.weights ?? [])],
        ints: [x.degree, x.poles.length, x.knots.length, rational, LOGICAL.unknown, LOGICAL.unknown, 0, ...x.mults] });
    });
    const pcurve = sides.map((x) => edit.addCurve2({ kind: CURVE_KIND.line, reals: [...x.at, ...x.dir, 1], ints: [] }));
    return { i, s, sides, pole, seamU, seamV, curve, pcurve };
  });
  const m = edit.finish();
  const t = new Topo(m, firstFreshId);
  const faceOfItem = new Map<number, number>(), surfaces: number[] = [], faces: number[] = [];
  for (const x of plans) {
    const { sides } = x;
    // The corners: v0's start and end, then v1's end and start (as the loop runs: (u0,v0), (u1,v0), (u1,v1), (u0,v1)).
    const pts: Vec[] = [sides[0]!.poles[0]!, sides[0]!.poles[sides[0]!.poles.length - 1]!,
      sides[2]!.poles[sides[2]!.poles.length - 1]!, sides[2]!.poles[0]!];
    const corner: number[] = [];
    for (let k = 0; k < 4; k++) {
      // (A corner on a pole side, or matching an earlier corner across a seam, is that corner's vertex.)
      const prev = corner.findIndex((_, j) => dist(pts[j]!, pts[k]!) <= tol);
      if (prev >= 0) {
        corner.push(corner[prev]!);
        continue;
      }
      corner.push(t.v.length);
      t.v.push({ point: pts[k]!, tol: NaN, id: 0, from: -1 });
    }
    // Each side's edge, from its start corner to its end corner as its curve runs (v0: 0 to 1, u1: 1 to 2, v1: 3 to
    // 2, u0: 0 to 3); a seam's second side the first's edge.
    const ends: [number, number][] = [[0, 1], [1, 2], [3, 2], [0, 3]];
    const edge: number[] = [];
    for (let k = 0; k < 4; k++) {
      if (x.pole[k]) { edge.push(-1); continue; }
      if (x.seamU && k === 3) { edge.push(edge[1]!); continue; }
      if (x.seamV && k === 2) { edge.push(edge[0]!); continue; }
      const kn = sides[k]!.knots;
      edge.push(t.e.length);
      t.e.push({ curve: x.curve[k]!, start: corner[ends[k]![0]]!, end: corner[ends[k]![1]]!, sameSense: 1,
        range: [kn[0]!, kn[kn.length - 1]!], tol: NaN, id: 0, from: -1 });
    }
    const coedges: number[] = [];
    for (let k = 0; k < 4; k++) {
      if (edge[k]! < 0) continue;
      const kn = sides[k]!.knots;
      coedges.push(t.c.length);
      t.c.push({ edge: edge[k]!, orientation: k < 2 ? ORIENTATION.forward : ORIENTATION.reversed,
        pcurve: x.pcurve[k]!, range: [kn[0]!, kn[kn.length - 1]!], id: 0, from: -1 });
    }
    const loop = t.l.length;
    t.l.push({ kind: LOOP_KIND.edge, bound: BOUND.outer, coedges, vertex: -1, id: 0 });
    const id = t.freshCopy(d.surface.id[x.s]!);
    faceOfItem.set(x.i, t.f.length);
    t.f.push({ surface: x.s, sameSense: 1, loops: [loop], tol: NaN, id, from: -1 });
    surfaces.push(d.surface.id[x.s]!), faces.push(id);
  }
  const w = t.write();
  // The items: each surface made a face its face's item (its id given at healing's exit: withFreshIds).
  const kind = Int32Array.from(w.model.item.kind), ref = Int32Array.from(w.model.item.ref);
  const ids = Uint32Array.from(w.model.item.id);
  for (const [i, f] of faceOfItem) kind[i] = ITEM_KIND.face, ref[i] = f, ids[i] = 0;
  const columns: Record<string, ArrayLike<number>> = { 'item.kind': kind, 'item.ref': ref, 'item.id': ids };
  const model = writeBrep((c) => columns[`${c.table}.${c.column}`]
    ?? (w.model as unknown as Record<string, Record<string, ArrayLike<number>>>)[c.table]![c.column]!);
  return { ...w, model, surfaces, faces };
}

/** Trial sews run, for the test that a part with fewer than two candidates pays only a scan of its items. */
export const surfaceWork = { trials: 0 };

/**
 * surfaceFace on a model: its bare B-spline surfaces made faces where edgeSew would sew them to another face (two or
 * more candidates needed), or undefined where none would.
 */
export function surfaceFaces(module: GeomModule, d: BrepData, firstFreshId?: number): SurfaceResult | undefined {
  const items: number[] = [];
  for (let i = 0; i < rowCount(d, 'item'); i++) {
    if (d.item.kind[i] === ITEM_KIND.surface && d.item.ref[i]! >= 0 && sidesOf(d, d.item.ref[i]!)) items.push(i);
  }
  if (items.length < 2) return undefined;
  // Every candidate made a face and sewn: those whose faces sewing puts in a shell are kept.
  surfaceWork.trials++;
  const all = withFaces(d, items, firstFreshId);
  const sewn = sewEdges(module, all.model, firstFreshId);
  if (!sewn?.sewn.length) return undefined;
  const m = sewn.model, inShell = new Set<number>();
  for (let s = 0; s < rowCount(m, 'shell'); s++) {
    for (let u = m.shell.first[s]!; u < m.shell.first[s]! + m.shell.count[s]!; u++) {
      const g = sewn.faceFrom[m.faceUse.face[u]!]!;
      if (g >= 0) inShell.add(g);
    }
  }
  const nf = rowCount(d, 'face');
  const kept = items.filter((_, k) => inShell.has(nf + k));
  if (!kept.length) return undefined;
  return kept.length === items.length ? all : withFaces(d, kept, firstFreshId);
}
