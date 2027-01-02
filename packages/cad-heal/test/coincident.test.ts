import assert from 'node:assert/strict';
import test from 'node:test';
import { analysisFor, BrepBuilder, type BrepData, brepFromJson, brepSourceOf, brepToJson, PROVENANCE, validateBrep,
  writeBrep } from '@ncotb/cad-brep';
import { Geometry, init } from '@ncotb/cad-geom';
import { healPart } from '../src/index.ts';
import { AT_VERTEX, CROSS_PART, FOLD_ANGLE, isLens, LENGTH, LENS_WIDTH, lastCrossing, measure, MIN_LENGTH,
  mergeCoincident, PART, RETRACE, Topo } from '../src/fix/coincident.ts';
import { box } from '../../cad-brep/test/models.ts';
import { tolerances } from '../src/measure.ts';
import { GROWTH } from '../src/fix/tolerance.ts';
import { healFix, type Scene } from '@ncotb/cad-scene';
import { dataOf, fixErrors, freshIdsApart, healedAgain, rounded } from './util.ts';

const module = await init();

const line = (a: number[], b: number[]) => ({ kind: 'line' as const, point: a,
  direction: [b[0]! - a[0]!, b[1]! - a[1]!, 0].map((x, _, v) => x / Math.hypot(...v)), magnitude: 1 });
const quad = (p: number[][]) => ({ kind: 'bspline' as const, degree: 2, knots: [0, 1], multiplicities: [3, 3],
  poles: p, closed: false, selfIntersect: false, form: 'unspecified' as const });

/**
 * Three faces on the plane z = 0: F (id 1) between A, the x axis from (L, 0) to V = (0, 0), and B, the parabola
 * y = k x^2 from V to (L, k L^2), closed by C down x = L; F_a (id 2) below A, to y = -5; F_b (id 3) above B, to
 * y = k L^2 + 5. F's loop runs out of V along A's way back: a cusp, B within `tol` of A for sqrt(tol / k) from V.
 * Edges A, B, C ids 11, 12, 13, each of tolerance `tol`; uncertainty 1e-6. (B's slope at L, 2 k L, kept well under
 * 10: steeper, B and C would make a cusp at their corner too.) `disk`: a fourth face (id 4), a disk on z = 10 bounded
 * by a circle edge without vertices (a curve-bounded surface's boundary). `pcurve`: A's uses given p-curves (the
 * plane's (u, v) is (x, y)), B-spline lines at half its parameter, and no range (as sources give them); 'line': lines
 * at its parameter, unbounded, and B's uses theirs at its parameter too, none with a range. `mirror`: its mirror image
 * in y = 0 (y negated, every loop reversed so the faces still face +z): F's loop then has B before A at V.
 */
function cusp(k: number, tol: number, L = 10, disk = false, pcurve: boolean | 'line' = false, mirror = false):
  BrepData {
  const b = new BrepBuilder({ uncertainty: 1e-6 });
  const plane = b.addSurface({ kind: 'plane', position: { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] } });
  const h = k * L * L, top = h + 5, my = mirror ? -1 : 1;
  const pts: number[][] = [];
  const P = (x: number, y: number) => (pts.push([x, my * y, 0]), b.addVertex({ point: [x, my * y, 0] }));
  const V = P(0, 0), P0 = P(L, 0), Q = P(L, h), a1 = P(L, -5), a2 = P(0, -5), b1 = P(0, top), b2 = P(L, top);
  const E = (c: ReturnType<typeof line> | ReturnType<typeof quad>, s: number, e: number, id = 0) =>
    b.addEdge({ curve: b.addCurve(c), start: s, end: e, sameSense: true, tolerance: tol, ...(id ? { id } : {}) });
  const pt = (v: number) => pts[v]!;
  const A = E(line([L, 0, 0], [0, 0, 0]), P0, V, 11);
  const B = E(quad([[0, 0, 0], [L / 2, 0, 0], [L, my * h, 0]]), V, Q, 12);
  const C = E(line([L, my * h, 0], [L, 0, 0]), Q, P0, 13);
  const ea = [E(line(pt(P0), pt(a1)), P0, a1), E(line(pt(a1), pt(a2)), a1, a2), E(line(pt(a2), pt(V)), a2, V)];
  const eb = [E(line(pt(V), pt(b1)), V, b1), E(line(pt(b1), pt(b2)), b1, b2), E(line(pt(b2), pt(Q)), b2, Q)];
  const fwd = (edge: number) => ({ edge, orientation: 'forward' as const });
  const rev = (edge: number) => ({ edge, orientation: 'reversed' as const });
  type Use = { edge: number; orientation: 'forward' | 'reversed'; pcurve?: number };
  const back = (us: Use[]) => us.reverse().map((u) => ({ ...u, orientation: u.orientation === 'forward'
    ? 'reversed' as const : 'forward' as const }));
  const face = (id: number, coedges: Use[]) => ({ face: b.addFace({ surface: plane, sameSense: true, id,
    loops: [{ kind: 'edge', bound: 'outer', coedges: mirror ? back(coedges) : coedges }] }), sense: true });
  // (A bounded p-curve: a line's has no ends to tell the use's start by.)
  const pc = () => pcurve === 'line' ? { pcurve: b.addCurve({ kind: 'line', point: [L, 0], direction: [-1, 0],
    magnitude: 1 }) } : pcurve ? { pcurve: b.addCurve({ kind: 'bspline', degree: 1, knots: [0, L / 2],
    multiplicities: [2, 2], poles: [[L, 0], [0, 0]], closed: false, selfIntersect: false, form: 'unspecified' }) } : {};
  const pcB = () => pcurve === 'line' ? { pcurve: b.addCurve({ ...quad([[0, 0], [L / 2, 0], [L, h]]) }) } : {};
  const faces = [face(1, [{ ...fwd(A), ...pc() }, { ...fwd(B), ...pcB() }, fwd(C)]),
    face(2, [{ ...rev(A), ...pc() }, ...ea.map(fwd)]), face(3, [{ ...rev(B), ...pcB() }, ...eb.map(fwd)])];
  if (disk) {
    const at = { origin: [0, 0, 10], axis: [0, 0, 1], xDir: [1, 0, 0] };
    const circle = b.addEdge({ curve: b.addCurve({ kind: 'circle', position: at, radius: 1 }), sameSense: true,
      range: [0, 2 * Math.PI] });
    faces.push({ face: b.addFace({ surface: b.addSurface({ kind: 'plane', position: at }), sameSense: true, id: 4,
      loops: [{ kind: 'edge', bound: 'outer', coedges: [fwd(circle)] }] }), sense: true });
  }
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: b.addShell({ kind: 'open', faces }),
    sense: true }] }) });
  const d = b.finish();
  if (!disk) return d;
  // (The builder gives the circle a vertex; a source's curve-bounded boundary has none: -1, its vertex left unused.)
  const e = d.edge.curve.length - 1, none = (xs: Int32Array) => xs.map((v, i) => i === e ? -1 : v);
  const start = none(d.edge.start), end = none(d.edge.end);
  return writeBrep((c) => c.table === 'edge' && c.column === 'start' ? start : c.table === 'edge' && c.column === 'end'
    ? end : (d as unknown as Record<string, Record<string, ArrayLike<number>>>)[c.table]![c.column]!);
}

/** A sliver F (id 1) between A, the x axis from (0, 0) to (10, 0), and B back from (10, 0) to (0, 0) bulging `bulge`
 * in y; F_a (id 2) below A, F_b (id 3) above B; `apart`: F_a's plane z = -apart, F_b's z = apart (their edges still on
 * z = 0, each side's curve that far from the other side's face). */
function sliver(bulge: number, tol: number, apart = 0): BrepData {
  const b = new BrepBuilder({ uncertainty: 1e-6 });
  const plane = b.addSurface({ kind: 'plane', position: { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] } });
  const pts: number[][] = [];
  const P = (x: number, y: number) => (pts.push([x, y, 0]), b.addVertex({ point: [x, y, 0] }));
  const v0 = P(0, 0), v1 = P(10, 0), a1 = P(10, -5), a2 = P(0, -5), b1 = P(10, 5), b2 = P(0, 5);
  const E = (c: ReturnType<typeof line> | ReturnType<typeof quad>, s: number, e: number, id = 0) =>
    b.addEdge({ curve: b.addCurve(c), start: s, end: e, sameSense: true, tolerance: tol, ...(id ? { id } : {}) });
  const pt = (v: number) => pts[v]!;
  const A = E(line([0, 0, 0], [10, 0, 0]), v0, v1, 11);
  const B = E(quad([[10, 0, 0], [5, 2 * bulge, 0], [0, 0, 0]]), v1, v0, 12);
  const ea = [E(line(pt(v1), pt(a1)), v1, a1), E(line(pt(a1), pt(a2)), a1, a2), E(line(pt(a2), pt(v0)), a2, v0)];
  const eb = [E(line(pt(v0), pt(b2)), v0, b2), E(line(pt(b2), pt(b1)), b2, b1), E(line(pt(b1), pt(v1)), b1, v1)];
  const fwd = (edge: number) => ({ edge, orientation: 'forward' as const });
  const rev = (edge: number) => ({ edge, orientation: 'reversed' as const });
  const at = (z: number) => apart ? b.addSurface({ kind: 'plane', position: { origin: [0, 0, z], axis: [0, 0, 1],
    xDir: [1, 0, 0] } }) : plane;
  const face = (id: number, coedges: { edge: number; orientation: 'forward' | 'reversed' }[], surface = plane) =>
    ({ face: b.addFace({ surface, sameSense: true, id, loops: [{ kind: 'edge', bound: 'outer', coedges }] }),
      sense: true });
  const faces = [face(1, [fwd(A), fwd(B)]), face(2, [rev(A), ...ea.slice().reverse().map(rev)], at(-apart)),
    face(3, [rev(B), ...eb.slice().reverse().map(rev)], at(apart))];
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: b.addShell({ kind: 'open', faces }),
    sense: true }] }) });
  return b.finish();
}

const errors = (d: BrepData) => fixErrors(d).map((x) => x.message);
const loopOf = (d: BrepData, id: number) => {
  const f = [...d.face.id].indexOf(id), l = d.face.firstLoop[f]!;
  return Array.from({ length: d.loop.count[l]! }, (_, k) => d.loop.first[l]! + k);
};
const usesOf = (d: BrepData, e: number) => [...d.coedge.edge].filter((x) => x === e).length;
const at = (d: BrepData, v: number) => [0, 1, 2].map((k) => d.vertex.point[3 * v + k]!);

test('coincidentEdges: a cusp merged up to where its edges part, the stretch one edge shared by the neighbours',
  async () => {
    // y = x^2 / 100 within 0.01 of the axis for x < 1.
    const d = cusp(0.01, 0.01);
    assert.deepEqual(errors(d), []);
    const r = mergeCoincident(module, d)!;
    assert.ok(r, 'merged');
    assert.equal(r.merged.length, 1);
    const m = r.merged[0]!;
    assert.deepEqual([m.face, ...m.edges], [1, 11, 12]);
    // B is within the tolerance for x < 1 (y = 0.01), and parts from A past a tenth of it at x = 0.316 (y = 0.001):
    // merged up to there, measured along B.
    assert.ok(Math.abs(m.length - Math.sqrt(0.1)) < 0.001, `length ${m.length}`);
    assert.ok(Math.abs(m.distance - 0.001) < 1e-6, `distance ${m.distance}`);
    const x = r.model;
    assert.deepEqual(errors(x), []);
    assert.deepEqual(r.removed, []);
    // One vertex and one edge more: A and B split, B's stretch gone into A's.
    assert.equal(x.vertex.id.length, d.vertex.id.length + 1);
    assert.equal(x.edge.id.length, d.edge.id.length + 1);
    // F keeps three uses (A's and B's far pieces and C), meeting at the new vertex near (0.316, 0.0005); F_a and F_b
    // one more each, the shared stretch used once each way.
    const F = loopOf(x, 1), Fa = loopOf(x, 2), Fb = loopOf(x, 3);
    assert.equal(F.length, 3);
    assert.equal(Fa.length, 5);
    assert.equal(Fb.length, 5);
    const shared = Fa.map((c) => x.coedge.edge[c]!).filter((e) => Fb.some((c) => x.coedge.edge[c] === e));
    assert.equal(shared.length, 1);
    const s = shared[0]!;
    assert.equal(usesOf(x, s), 2);
    const [ca, cb] = [Fa, Fb].map((l) => l.find((c) => x.coedge.edge[c] === s)!);
    assert.notEqual(x.coedge.orientation[ca!], x.coedge.orientation[cb!]);
    const P = x.edge.start[s] === 0 ? x.edge.end[s]! : x.edge.start[s]!;
    const p = at(x, P);
    assert.ok(Math.abs(p[0]! - Math.sqrt(0.1)) < 0.001 && Math.abs(p[1]! - 0.0005) < 1e-4, `the parting vertex ${p}`);
    // The new vertex's tolerance reaches both split points (0.001 apart): half that.
    assert.ok(Math.abs(x.vertex.tolerance[P]! - 0.0005) < 1e-5, `its tolerance ${x.vertex.tolerance[P]}`);
    // The stretch is on A's curve (the x axis), its end at V.
    const g = new Geometry(module, new Uint8Array(x.buffer));
    const ends = [x.edge.start[s]!, x.edge.end[s]!].map((v) => at(x, v));
    assert.ok(ends.some((q) => Math.hypot(...q) < 1e-12), 'one end V');
    g.dispose();
    // Ids: each split's second piece a copy with a fresh id (cad-brep's rule 12), its source the edge's: by source the
    // stretch A's (11 twice, B's far piece 12); every id once.
    const src = brepSourceOf(x);
    assert.deepEqual([...x.edge.id].map(src).filter((i) => i === 11 || i === 12).sort(), [11, 11, 12],
      `${[...x.edge.id]}`);
    for (const ids of [x.edge.id.filter((i) => i), x.coedge.id.filter((i) => i)]) {
      assert.equal(new Set(ids).size, ids.length);
    }
    assert.equal(src(x.edge.id[s]!), 11);
    assert.deepEqual(validateBrep(x).filter((y) => y.code === 'brep.duplicateId'), []);
    // A (from (10, 0) to V, its parameter the distance from (10, 0)) split at 10 - 0.316: its own piece from 0, the
    // stretch to 10.
    const a = [...x.edge.id].indexOf(11);
    assert.ok(Math.abs(x.edge.range[2 * a]!) < 1e-12
      && Math.abs(x.edge.range[2 * a + 1]! - (10 - Math.sqrt(0.1))) < 0.001,
      `A's range ${x.edge.range.slice(2 * a, 2 * a + 2)}`);
    assert.ok(Math.abs(x.edge.range[2 * s]! - x.edge.range[2 * a + 1]!) < 1e-12 && x.edge.range[2 * s + 1] === 10,
      `the stretch's range ${x.edge.range.slice(2 * s, 2 * s + 2)}`);
  });

test('coincidentEdges: a split use\'s p-curve at another parameter than its edge\'s, without a range, cut at the split '
  + 'point\'s', () => {
  const d = cusp(0.01, 0.01, 10, false, true);
  assert.deepEqual(errors(d), []);
  const r = mergeCoincident(module, d)!;
  assert.ok(r);
  assert.equal(r.pcurvesDropped, 0);
  const x = r.model, a = [...x.edge.id].indexOf(11);
  // A's own piece, from (10, 0) to x = 0.316 (its parameter 0 to 9.684): the p-curve's 0 to 4.842, in both its uses
  // (F's runs it forward, F_a's back).
  const uses = [...x.coedge.edge.keys()].filter((c) => x.coedge.edge[c] === a);
  assert.equal(uses.length, 2);
  for (const c of uses) assert.ok(x.coedge.pcurve[c]! >= 0, 'kept');
  // The stretch's uses (F_a's, and F_b's from B) are bare.
  const g = new Geometry(module, new Uint8Array(x.buffer));
  // (A coedge's range is in its edge's start-to-end order whichever way the use runs: the piece's start, (10, 0),
  // first.)
  for (const c of uses) {
    assert.ok(Math.abs(x.coedge.range[2 * c]!) < 1e-9
      && Math.abs(x.coedge.range[2 * c + 1]! - (10 - Math.sqrt(0.1)) / 2) < 0.001,
      `range ${x.coedge.range.slice(2 * c, 2 * c + 2)}`);
    const p = g.evalCoedge(c, [x.coedge.range[2 * c]!], 0).values;
    assert.ok(Math.hypot(p[0]! - 10, p[1]!) < 1e-9, `the piece starts at (10, 0): ${p[0]}, ${p[1]}`);
  }
  g.dispose();
});

test('coincidentEdges: a split use\'s p-curve at its edge\'s parameter, without a range, unbounded: cut at the split',
  () => {
  const d = cusp(0.01, 0.01, 10, false, 'line');
  assert.deepEqual(errors(d), []);
  const r = mergeCoincident(module, d)!;
  assert.ok(r);
  assert.equal(r.pcurvesDropped, 0);
  const x = r.model, a = [...x.edge.id].indexOf(11);
  const uses = [...x.coedge.edge.keys()].filter((c) => x.coedge.edge[c] === a);
  assert.equal(uses.length, 2);
  const g = new Geometry(module, new Uint8Array(x.buffer));
  // A's own piece, its parameter 0 to 9.684: the p-curve's too, at both ends on the piece's points.
  // And B's far piece (its start the parting vertex, the new row's), from its uses in F and F_b.
  const src = brepSourceOf(x);
  const bFar = [...x.edge.id.keys()].find((e) => src(x.edge.id[e]!) === 12 && x.edge.start[e] === x.edge.end[a]);
  assert.ok(bFar !== undefined);
  const usesB = [...x.coedge.edge.keys()].filter((c) => x.coedge.edge[c] === bFar);
  assert.equal(usesB.length, 2);
  const P = g.evalCurve(x.edge.curve[a]!, [x.edge.range[2 * a]!, x.edge.range[2 * a + 1]!], 0).values;
  const PB = g.evalCurve(x.edge.curve[bFar!]!, [x.edge.range[2 * bFar!]!, x.edge.range[2 * bFar! + 1]!], 0).values;
  for (const c of usesB) {
    assert.ok(x.coedge.pcurve[c]! >= 0, 'kept');
    for (const k of [0, 1]) {
      const q = g.evalCoedge(c, [x.coedge.range[2 * c + k]!], 0).values;
      assert.ok(Math.hypot(q[0]! - PB[3 * k]!, q[1]! - PB[3 * k + 1]!) < 1e-9, `B's far piece's end ${k}`);
    }
  }
  for (const c of uses) {
    assert.ok(x.coedge.pcurve[c]! >= 0, 'kept');
    const q = [0, 1].map((k) => g.evalCoedge(c, [x.coedge.range[2 * c + k]!], 0).values);
    for (const k of [0, 1]) {
      assert.ok(Math.hypot(q[k]![0]! - P[3 * k]!, q[k]![1]! - P[3 * k + 1]!) < 1e-9,
        `end ${k}: (${q[k]![0]}, ${q[k]![1]}) against (${P[3 * k]}, ${P[3 * k + 1]})`);
    }
  }
  g.dispose();
});

test('coincidentEdges: a model with an edge without vertices (a curve-bounded face\'s) written again whole', () => {
  const d = cusp(0.01, 0.01, 10, true);
  assert.deepEqual(errors(d), []);
  const r = mergeCoincident(module, d)!;
  assert.ok(r);
  assert.deepEqual(errors(r.model), []);
  const circle = (m: BrepData) => [...m.edge.curve].findIndex((c) => m.curve.kind[c] === 2);
  const e0 = circle(d), e = circle(r.model);
  assert.deepEqual([d.edge.start[e0], d.edge.end[e0]], [-1, -1]);
  assert.deepEqual([r.model.edge.start[e], r.model.edge.end[e]], [-1, -1]);
});

test('coincidentEdges: a sliver within the tolerance end to end removed, its two edges one', async () => {
  // (Within a tenth of the tolerance end to end.)
  const d = sliver(0.0005, 0.01);
  assert.deepEqual(errors(d), []);
  const r = mergeCoincident(module, d)!;
  assert.ok(r);
  assert.deepEqual(r.removed, [1]);
  const x = r.model;
  assert.deepEqual(errors(x), []);
  assert.deepEqual([...x.face.id], [2, 3]);
  assert.equal(x.edge.id.length, d.edge.id.length - 1);
  assert.equal(x.vertex.id.length, d.vertex.id.length);
  // A (id 11) now F_a's and F_b's, once each way.
  const a = [...x.edge.id].indexOf(11);
  assert.equal(usesOf(x, a), 2);
  assert.ok(![...x.edge.id].includes(12));
  // The faces' maps to the given rows.
  assert.deepEqual([...r.faceFrom], [1, 2]);
});

test('coincidentEdges: the merged edge\'s tolerance grown to GROWTH x its distance from the other side\'s face where '
  + 'that\'s past its own', () => {
  // F_a and F_b 0.02 off z = 0 either way: A's curve 0.02 from F_b's plane, past the edges' 0.01.
  const r = mergeCoincident(module, sliver(0.0005, 0.01, 0.02))!;
  assert.ok(r);
  const m = r.merged[0]!;
  assert.ok(Math.abs(m.grown - GROWTH * 0.02) < 1e-9, `grown ${m.grown}`);
  const x = r.model, a = [...x.edge.id].indexOf(11);
  assert.equal(x.edge.tolerance[a], m.grown);
});

test('coincidentEdges: what isn\'t merged: a corner, a stretch under LENGTH x the tolerance or MIN_LENGTH, the '
  + 'sliver wider than its tolerance', () => {
  // The parabola y = 2 x^2 within 0.01 for x < 0.07: under 10 x the tolerance.
  assert.equal(mergeCoincident(module, cusp(2, 0.01, 1)), undefined);
  // y = x^2 / 10 at the part's 1e-6 (an edge's tolerance under it is widened to it): within it for 0.0032 mm, past
  // 10 x it but under MIN_LENGTH.
  assert.ok(Math.sqrt(1e-6 / 0.1) < MIN_LENGTH && Math.sqrt(1e-6 / 0.1) > LENGTH * 1e-6);
  assert.equal(mergeCoincident(module, cusp(0.1, 1e-7)), undefined);
  // y = x^2 / 100 there: within it for 0.01 mm, past MIN_LENGTH, but parting by a tenth of it at 0.0032 mm: what
  // would be merged is under MIN_LENGTH.
  assert.equal(mergeCoincident(module, cusp(0.01, 1e-7)), undefined);
  // y = x^2 / 1000 there: within a tenth of it for 0.01 mm: merged.
  assert.ok(mergeCoincident(module, cusp(0.001, 1e-7)));
  // A sliver bulging 0.05 at a tolerance of 0.01: its edges part.
  assert.equal(mergeCoincident(module, sliver(0.05, 0.01))?.removed.length ?? 0, 0);
});

test('coincidentEdges in healPart: said, switched off by name, healed again as it is',
  async () => {
    const d = cusp(0.01, 0.01);
    const on = await healPart(d, {}, module);
    assert.ok(on.changed);
    const said = on.diagnostics.filter((x) => healFix(x) === 'coincidentEdges');
    assert.equal(said.length, 1);
    assert.equal(said[0]!.severity, 'warning');
    assert.deepEqual(rounded(dataOf(said[0], 'heal.coincidentEdges')), { merged: [{ face: 1, edges: [11, 12],
      length: 0.316, distance: 0.001, tolerance: 0.01, grown: null, onImages: false }], removed: [], pcurvesDropped: 0,
    part: 1e-6 });
    const a = await analysisFor(on.model, on.analysis!);
    assert.equal(a.vertex.givenTolerance.length, on.model.vertex.id.length);
    const off = await healPart(d, { fixes: { coincidentEdges: false } }, module);
    assert.ok(!off.diagnostics.some((x) => healFix(x) === 'coincidentEdges'));
    assert.equal(off.model.edge.id.length, d.edge.id.length);
    // Healed again with the fix off: the merged model as it is, healed so; the unmerged one healed with it on: merged,
    // as healing the source with it does. Healing off: the healed model as it is.
    const again = await healedAgain(module, on, { fixes: { coincidentEdges: false } });
    assert.equal(again.model.edge.id.length, on.model.edge.id.length);
    const back = await healedAgain(module, off, {});
    assert.deepEqual(new Uint8Array(back.model.buffer), new Uint8Array(on.model.buffer));
    const none = await healPart(on.model, { heal: false }, module, undefined, on.analysis);
    assert.equal(none.model, on.model);
    // The same options again: nothing to do.
    const same = await healPart(on.model, {}, module, undefined, on.analysis);
    assert.equal(same.changed, false);
  });

test('coincidentEdges in healPart with pcurveMissingOnPlane on: the uses the merge leaves bare made in the same '
  + 'healing, so healing again has nothing to make', async () => {
  const d = cusp(0.01, 0.01), opts = { fixes: { pcurveMissingOnPlane: true } };
  const once = await healPart(d, opts, module);
  assert.ok(once.diagnostics.some((x) => healFix(x) === 'coincidentEdges'), 'merged');
  const bare = [...once.model.coedge.pcurve].filter((x) => x < 0).length;
  assert.equal(bare, 0, 'every use on the plane has its p-curve');
  const a = await analysisFor(once.model, once.analysis!);
  assert.ok([...a.coedge.pcurveFrom].every((x) => x !== PROVENANCE.none), 'the analysis says whose each is');
  const again = await healPart(once.model, opts, module);
  assert.deepEqual(freshIdsApart({ model: again.model }, { model: once.model }, d.part.nextId[0]!).problems, []);
});

test('coincidentEdges in healPart: a split\'s fresh ids from HealOptions.firstFreshId where above the model\'s; '
  + 'healScene gives the scene\'s where the options don\'t', async () => {
  const d = cusp(0.01, 0.01), j = brepToJson(d);
  const ids = [...j.curves, ...j.surfaces, ...j.vertices, ...j.edges, ...j.faces, ...j.shells, ...j.bodies, ...j.items]
    .map((x) => x.id ?? 0);
  for (const f of j.faces) {
    for (const l of f.loops) {
      ids.push(l.id ?? 0);
      if (l.kind === 'edge') for (const c of l.coedges) ids.push(c.id ?? 0);
    }
  }
  let top = 0;
  for (const x of ids) top = Math.max(top, x);
  const fresh = (m: BrepData) => [...m.copy.id];
  const plain = await healPart(d, {}, module), n = fresh(plain.model).length;
  assert.ok(n > 0, 'the merge split an edge');
  // (Above every id given, increasing; rows other fixes make take fresh ids from the same run, so there are gaps.)
  const got = fresh(plain.model);
  assert.ok(got.every((x, k) => x > top && (k === 0 || x > got[k - 1]!)), `${got} above ${top}`);
  const floor = top + 1000, above = await healPart(d, { firstFreshId: floor }, module);
  // (From the floor: its first the floor's, the rest as without it moved up alike.)
  assert.deepEqual(fresh(above.model), got.map((x) => x - got[0]! + floor));
  assert.deepEqual(validateBrep(above.model).filter((x) => x.code === 'brep.duplicateId'), []);
  // At or below the model's own: as without it.
  for (const low of [2, top + 1]) {
    const below = await healPart(d, { firstFreshId: low }, module);
    assert.deepEqual(new Uint8Array(below.model.buffer), new Uint8Array(plain.model.buffer), `${low}`);
  }
  const { healScene } = await import('../src/index.ts');
  const scene = (first?: number) => ({ unit: 'millimetre', components: [], roots: [], materials: [], layers: [],
    overrides: [], properties: {}, diagnostics: [], ...(first !== undefined ? { firstFreshId: first } : {}),
    parts: [{ name: 'p', sources: [], origin: [0, 0, 0], brep: { model: d } }] }) as unknown as Scene;
  const healed = async (s: Scene, o = {}) => (await healScene(s, o, module), fresh(s.parts[0]!.brep!.model));
  assert.deepEqual(await healed(scene(floor)), fresh(above.model));
  assert.deepEqual(await healed(scene()), fresh(plain.model));
  assert.deepEqual(await healed(scene(floor), { firstFreshId: floor + 5 }), fresh(above.model).map((x) => x + 5));
});

/**
 * A triangle F (id 1) as trj12_b3 #23876 has it: A along the x axis from W = (1, 0) to V = (0, 0), B from V to
 * Q = (0.9, q) within the tolerance 0.01 of A whole (within a tenth of it where q is), C from Q back to W. F_a (2)
 * below A, F_b (3) above B and C. Merging B into A leaves F a lens of A's piece from Q's foot to W and C, within q of
 * each other.
 */
function triangle(q: number, qx = 0.9): BrepData {
  const b = new BrepBuilder({ uncertainty: 1e-6 });
  const plane = b.addSurface({ kind: 'plane', position: { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] } });
  const pts: number[][] = [];
  const P = (x: number, y: number) => (pts.push([x, y, 0]), b.addVertex({ point: [x, y, 0] }));
  const W = P(1, 0), V = P(0, 0), Q = P(qx, q), a1 = P(1, -5), a2 = P(0, -5), b1 = P(0, 5), b2 = P(1, 5);
  const E = (c: ReturnType<typeof line> | ReturnType<typeof quad>, s: number, e: number, id = 0) =>
    b.addEdge({ curve: b.addCurve(c), start: s, end: e, sameSense: true, tolerance: 0.01, ...(id ? { id } : {}) });
  const L = (s: number, e: number, id = 0) => E(line(pts[s]!, pts[e]!), s, e, id);
  const A = L(W, V, 11), B = E(quad([[0, 0, 0], [qx / 2, 0, 0], [qx, q, 0]]), V, Q, 12), C = L(Q, W, 13);
  const fwd = (edge: number) => ({ edge, orientation: 'forward' as const });
  const rev = (edge: number) => ({ edge, orientation: 'reversed' as const });
  const face = (id: number, coedges: { edge: number; orientation: 'forward' | 'reversed' }[]) =>
    ({ face: b.addFace({ surface: plane, sameSense: true, id, loops: [{ kind: 'edge', bound: 'outer', coedges }] }),
      sense: true });
  const faces = [face(1, [fwd(A), fwd(B), fwd(C)]), face(2, [rev(A), fwd(L(W, a1)), fwd(L(a1, a2)), fwd(L(a2, V))]),
    face(3, [rev(B), fwd(L(V, b1)), fwd(L(b1, b2)), fwd(L(b2, W)), rev(C)])];
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: b.addShell({ kind: 'open', faces }),
    sense: true }] }) });
  return b.finish();
}

test('coincidentEdges: a face the merge leaves a lens within the tolerance removed, its two edges one', () => {
  const d = triangle(0.0005);
  assert.deepEqual(errors(d), []);
  const r = mergeCoincident(module, d)!;
  assert.ok(r);
  assert.deepEqual(r.removed, [1]);
  const x = r.model;
  assert.deepEqual(errors(x), []);
  assert.deepEqual([...x.face.id], [2, 3]);
  // C (13) gone into A's piece, B (12) into the stretch.
  assert.ok(![...x.edge.id].includes(12) && ![...x.edge.id].includes(13), `${[...x.edge.id]}`);
  // Each edge used once each way by F_a and F_b, along the x axis from W to V through Q's foot.
  for (const e of [...x.coedge.edge]) assert.ok(usesOf(x, e) <= 2);
});

test('coincidentEdges: an edge within the tolerance whole: the other split at its far vertex\'s foot', () => {
  // Q 0.0009 off A: B within a tenth of the tolerance of A whole, so Q stays and A is split at Q's own foot (0.9, 0);
  // the lens it leaves (C within 0.0009 of A's piece) removed too.
  const r = mergeCoincident(module, triangle(0.0009))!;
  assert.ok(r);
  assert.deepEqual(r.removed, [1]);
  const x = r.model, q = [...x.vertex.id].findIndex((_, v) => x.vertex.point[3 * v] === 0.9);
  assert.ok(q >= 0);
  const a = [...x.edge.id].indexOf(11);
  assert.ok(Math.abs(x.edge.range[2 * a + 1]! - 0.1) < 1e-6, `A's range ${x.edge.range.slice(2 * a, 2 * a + 2)}`);
  assert.ok(Math.abs(x.vertex.tolerance[q]! - 0.0009) < 1e-9, `Q's tolerance ${x.vertex.tolerance[q]}`);
});

test('coincidentEdges: a lens shorter than LENGTH x the tolerance left by a merge removed (only the lens rule does)',
  () => {
    // C 0.05 long beside A's piece: no pair of its own (under 10 x 0.01), the lens removed by the merge itself.
    const r = mergeCoincident(module, triangle(0.0005, 0.95))!;
    assert.ok(r);
    assert.deepEqual(r.removed, [1]);
    assert.deepEqual(errors(r.model), []);
  });

test('coincidentEdges: a loop not in trouble left (gate (b)): two edges leaving their vertex at 0.05 rad', () => {
  // B the line y = 0.05 x from V: within 0.01 of A for x < 0.2 (20 x the tolerance, past MIN_LENGTH), never crossing
  // it, the face API seeing nothing in the loop: no merge.
  const b = new BrepBuilder({ uncertainty: 1e-6 });
  const plane = b.addSurface({ kind: 'plane', position: { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] } });
  const pts: number[][] = [];
  const P = (x: number, y: number) => (pts.push([x, y, 0]), b.addVertex({ point: [x, y, 0] }));
  const V = P(0, 0), P0 = P(10, 0), Q = P(10, 0.5);
  const L = (s: number, e: number, id = 0) => b.addEdge({ curve: b.addCurve(line(pts[s]!, pts[e]!)), start: s, end: e,
    sameSense: true, tolerance: 0.01, ...(id ? { id } : {}) });
  const face = b.addFace({ surface: plane, sameSense: true, id: 1, loops: [{ kind: 'edge', bound: 'outer', coedges: [
    { edge: L(P0, V, 11), orientation: 'forward' }, { edge: L(V, Q, 12), orientation: 'forward' },
    { edge: L(Q, P0, 13), orientation: 'forward' }] }] });
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: b.addShell({ kind: 'open',
    faces: [{ face, sense: true }] }), sense: true }] }) });
  assert.equal(mergeCoincident(module, b.finish()), undefined);
});

/**
 * One face on the plane z = 0, its loop A (the x axis from (10, 0) to V = (0, 0)), B, C (back down to (10, 0)). B's
 * curve leaves V upward, (s, 0, 0.2 s) then (10, 3, 0.2 s), 11 degrees off A in space, its tolerance 0.25; its use's
 * p-curve (0, 0), (s, lean), (10, 3): with no lean, on the face B's image runs along A's for s (B's parameter 0 to 0.3,
 * of 0 to 2). A's use has a p-curve too (the x axis); `bare`: B's hasn't; `flat`: B's curve and C's on the face (B's
 * image), the curves within the tolerance.
 */
function retrace(s: number, { bare = false, lean = 0, uncertainty = 1e-6, flat = false } = {}): BrepData {
  const b = new BrepBuilder({ uncertainty });
  const plane = b.addSurface({ kind: 'plane', position: { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] } });
  const z = flat ? 0 : 0.2 * s;
  const V = b.addVertex({ point: [0, 0, 0] }), P0 = b.addVertex({ point: [10, 0, 0] });
  const Q = b.addVertex({ point: [10, 3, z] });
  const poly = (poles: number[][]) => ({ kind: 'bspline' as const, degree: 1, knots: [0, 0.3, 2],
    multiplicities: [2, 1, 2], poles, closed: false, selfIntersect: false, form: 'unspecified' as const });
  const A = b.addEdge({ curve: b.addCurve(line([10, 0, 0], [0, 0, 0])), start: P0, end: V, sameSense: true,
    tolerance: 1e-6, id: 11 });
  const B = b.addEdge({ curve: b.addCurve(poly([[0, 0, 0], [s, lean, z], [10, 3, z]])), start: V, end: Q,
    sameSense: true, tolerance: 0.25, id: 12 });
  const C = b.addEdge({ curve: b.addCurve({ kind: 'line', point: [10, 3, z], direction: [0, -3 / Math.hypot(3, z),
    -z / Math.hypot(3, z)], magnitude: 1 }), start: Q, end: P0, sameSense: true, tolerance: 0.25, id: 13 });
  const pa = b.addCurve({ kind: 'line', point: [10, 0], direction: [-1, 0], magnitude: 1 });
  const pb = b.addCurve(poly([[0, 0], [s, lean], [10, 3]]));
  const face = b.addFace({ surface: plane, sameSense: true, id: 1, loops: [{ kind: 'edge', bound: 'outer', coedges: [
    { edge: A, orientation: 'forward', pcurve: pa },
    { edge: B, orientation: 'forward', ...(bare ? {} : { pcurve: pb }) }, { edge: C, orientation: 'forward' }] }] });
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: b.addShell({ kind: 'open',
    faces: [{ face, sense: true }] }), sense: true }] }) });
  return b.finish();
}

test('coincidentEdges on the images: two edges apart in space whose images on the face retrace each other, merged '
  + 'up to where the images are PART x the tolerance apart', () => {
  // (0.02 mm, as Albatros #832's: the face API's own test, which leaves out the stretch beside each vertex, doesn't
  // see it; the retrace puts the loop in trouble.)
  for (const s of [1, 0.02]) {
    const d = retrace(s);
    assert.deepEqual(errors(d), []);
    const r = mergeCoincident(module, d)!;
    assert.ok(r, `merged (${s})`);
    assert.equal(r.merged.length, 1);
    const m = r.merged[0]!;
    assert.ok(m.onImages && !m.crossed && m.face === 1 && m.tolerance === 0.25, JSON.stringify(m));
    // (Past s by where B's image, leaving A's at atan(3 / (10 - s)), is PART x 0.25 from it.)
    const want = s + PART * 0.25 / Math.sin(Math.atan2(3, 10 - s));
    assert.ok(Math.abs(m.length - want) < 1e-4 && m.distance <= PART * 0.25 && m.distance > 0.9 * PART * 0.25,
      `length ${m.length} (${want}), distance ${m.distance}`);
    assert.deepEqual(errors(r.model), []);
    // The spike gone: A's piece from (10, 0) to the parting vertex, B's on from it, C.
    assert.equal(r.model.loop.count[0], 3);
  }
});

test('coincidentEdges on the images: not where they retrace each other for under MIN_LENGTH, a use is bare, or the '
  + 'images only lean together, within the part\'s uncertainty but not rounding', () => {
  assert.ok(MIN_LENGTH > 0.004 && RETRACE * 0.25 < 1e-6);
  // (Leaning 0.002 over 1 mm, under MAX_ANGLE: within the part's 0.01 for 5 mm, within RETRACE x 0.25 for 1e-4 mm. And
  // controls: no lean merges at that uncertainty, and so does a stretch just past MIN_LENGTH.)
  for (const [what, d, merges] of [['0.004 mm', retrace(0.004), false], ['0.006 mm', retrace(0.006), true],
    ['B bare', retrace(1, { bare: true }), false], ['leaning', retrace(1, { lean: 0.002, uncertainty: 0.01 }), false],
    ['not leaning', retrace(1, { uncertainty: 0.01 }), true]] as const) {
    assert.deepEqual(errors(d), [], what);
    const r = mergeCoincident(module, d);
    assert.equal(!!r, merges, what);
    if (r) assert.ok(r.merged.length === 1 && r.merged[0]!.onImages, what);
  }
});

test('coincidentEdges on the images: healPart says how many were merged by their images', async () => {
  const h = await healPart(retrace(1), {}, module);
  const said = dataOf(h.diagnostics.find((x) => healFix(x) === 'coincidentEdges'), 'heal.coincidentEdges');
  assert.deepEqual(said.merged.map((m) => m.onImages), [true]);
});

test('coincidentEdges on the images: a pair the curves measure is theirs', () => {
  // (B on the face along A's image for 3 mm, then leaving it: within 0.25 of A for about 3.9 mm, over LENGTH x it, so
  // the curves measure it; the face API sees the 3 mm overlap. Merged as on the curves, not the images.)
  const d = retrace(3, { flat: true });
  assert.deepEqual(errors(d), []);
  assert.ok(3 + 0.25 / Math.sin(Math.atan2(3, 7)) > LENGTH * 0.25);
  const r = mergeCoincident(module, d)!;
  assert.ok(r && r.merged.length === 1 && !r.merged[0]!.onImages, JSON.stringify(r?.merged));
});

/**
 * One face (id 1) on the plane z = 0, its loop A (the x axis from (10, 0) to V = (0, 0)), B (the parabola
 * y = 1e-3 x (x - c) from V to x = 10, crossing A at x = c), C (back down to (10, 0)); the edges' tolerance 0.1. The
 * face API sees no crossing in the loop: only the pair's own crossing test can put it in trouble.
 */
function crossingAt(c: number): BrepData {
  const b = new BrepBuilder({ uncertainty: 1e-6 });
  const plane = b.addSurface({ kind: 'plane', position: { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] } });
  const k = 1e-3, L = 10, yL = k * L * (L - c);
  const V = b.addVertex({ point: [0, 0, 0] }), P0 = b.addVertex({ point: [L, 0, 0] });
  const Q = b.addVertex({ point: [L, yL, 0] });
  const E = (curve: ReturnType<typeof line> | ReturnType<typeof quad>, s: number, e: number, id: number) =>
    b.addEdge({ curve: b.addCurve(curve), start: s, end: e, sameSense: true, tolerance: 0.1, id });
  const A = E(line([L, 0, 0], [0, 0, 0]), P0, V, 11);
  const B = E(quad([[0, 0, 0], [L / 2, -k * c * L / 2, 0], [L, yL, 0]]), V, Q, 12);
  const C = E(line([L, yL, 0], [L, 0, 0]), Q, P0, 13);
  const face = b.addFace({ surface: plane, sameSense: true, id: 1, loops: [{ kind: 'edge', bound: 'outer',
    coedges: [A, B, C].map((edge) => ({ edge, orientation: 'forward' as const })) }] });
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: b.addShell({ kind: 'open',
    faces: [{ face, sense: true }] }), sense: true }] }) });
  return b.finish();
}

test('coincidentEdges: a crossing within AT_VERTEX x the tolerance of the vertex puts no loop in trouble', () => {
  for (const c of [1e-9, 1e-5]) {
    const d = crossingAt(c), g = new Geometry(module, new Uint8Array(d.buffer));
    const api = g.selfIntersectFace(0, 0);
    g.dispose();
    assert.ok(api.status === 'ok' && api.crossings === 0 && api.overlaps === 0, JSON.stringify(api));
    const r = mergeCoincident(module, d);
    // (Crossing at 1e-9 the samples see it under 1e-7 = AT_VERTEX x 0.1 from V: the two meeting there. At 1e-5, past
    // it: in trouble, merged, the crossing said.)
    assert.ok(1e-9 < AT_VERTEX * 0.1 && 1e-5 > AT_VERTEX * 0.1);
    if (c < AT_VERTEX * 0.1) assert.equal(r, undefined, JSON.stringify(r?.merged));
    else assert.ok(r?.merged.length === 1 && r.merged[0]!.crossed, JSON.stringify(r?.merged));
  }
});

/**
 * One face on the plane z = 0, its loop A (the x axis from (L, 0) to V = (0, 0)), B, C (back down to (L, 0)): B the
 * parabola y = k x (x - c) from V, below A up to x = c, crossing it there, and above past it. Edges 11, 12, 13 of
 * tolerance `tol`; uncertainty 1e-6. With L under c, B ends short of the crossing.
 */
function strayCross(k: number, c: number, tol: number, L = 10): BrepData {
  const b = new BrepBuilder({ uncertainty: 1e-6 });
  const plane = b.addSurface({ kind: 'plane', position: { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] } });
  const yL = k * L * (L - c);
  const V = b.addVertex({ point: [0, 0, 0] }), P0 = b.addVertex({ point: [L, 0, 0] });
  const Q = b.addVertex({ point: [L, yL, 0] });
  const E = (curve: ReturnType<typeof line> | ReturnType<typeof quad>, s: number, e: number, id: number) =>
    b.addEdge({ curve: b.addCurve(curve), start: s, end: e, sameSense: true, tolerance: tol, id });
  const A = E(line([L, 0, 0], [0, 0, 0]), P0, V, 11);
  const B = E(quad([[0, 0, 0], [L / 2, -k * c * L / 2, 0], [L, yL, 0]]), V, Q, 12);
  const C = E(line([L, yL, 0], [L, 0, 0]), Q, P0, 13);
  const face = b.addFace({ surface: plane, sameSense: true, id: 1, loops: [{ kind: 'edge', bound: 'outer',
    coedges: [A, B, C].map((edge) => ({ edge, orientation: 'forward' as const })) }] });
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: b.addShell({ kind: 'open',
    faces: [{ face, sense: true }] }), sense: true }] }) });
  return b.finish();
}

const near = (a: number, b: number, eps: number, what: string) => assert.ok(Math.abs(a - b) <= eps, `${what}: ${a}`);

/** The arc length of y = k x (x - c) from 0 to x (Simpson's rule on its speed). */
function strayLength(k: number, c: number, x: number): number {
  const n = 2000, h = x / n, f = (t: number) => Math.hypot(1, k * (2 * t - c));
  let sum = f(0) + f(x);
  for (let i = 1; i < n; i++) sum += (i % 2 ? 4 : 2) * f(i * h);
  return sum * h / 3;
}

/** The pair at V of strayCross's face (A then B), measured each way. */
function strayMeasure(d: BrepData) {
  using g = new Geometry(module, new Uint8Array(d.buffer));
  const l = d.face.firstLoop[0]!, c = d.loop.first[l]!;
  const params = (e: number) => {
    const r = g.edgeParams(e);
    return r.status === 'ok' ? [r.t0, r.t1] as [number, number] : undefined;
  };
  return measure(g, params, d, { f: 0, l, a: c, b: c + 1, v: 0 }, tolerances(d).edge);
}

test('coincidentEdges: sides straying past the tolerance, within CROSS_PART x it, before they cross: merged up to '
  + 'the crossing', () => {
  // B 1.2 x the tolerance below A at its deepest (x = c / 2, k c^2 / 4), crossing at c = 1: within the tolerance only
  // up to x = 0.30, so no crossing there; merged up to the crossing, the stretch within 1.2 x it.
  const tol = 0.01, c = 1, m = 1.2, k = 4 * m * tol / (c * c);
  assert.ok(m < CROSS_PART);
  const r = mergeCoincident(module, strayCross(k, c, tol));
  const first = r?.merged[0];
  assert.ok(first, JSON.stringify(r?.merged));
  assert.deepEqual(first.edges, [11, 12]);
  assert.ok(first.crossed);
  // (The crossing is found between samples, by their chords: to a hundredth of the tolerance.)
  near(first.length, strayLength(k, c, c), tol / 100, 'up to the crossing');
  near(first.distance, m * tol, 1e-6, 'its sides 1.2 x the tolerance apart');
  // (The control at half the tolerance, crossing within it, merged up to the crossing as before.)
  const half = mergeCoincident(module, strayCross(2 * tol, c, tol))?.merged[0];
  assert.ok(half?.crossed);
  near(half.length, strayLength(2 * tol, c, c), tol / 100, 'the control');
  // The crossing past the tolerance's stretch doesn't itself put the loop in trouble, where one within it does:
  // measured, it's crossed but not crossed away.
  const s = strayMeasure(strayCross(k, c, tol)), h = strayMeasure(strayCross(2 * tol, c, tol));
  assert.ok(s?.crossed && !s.crossedAway, JSON.stringify(s));
  assert.ok(h?.crossed && h.crossedAway, JSON.stringify(h));
});

test('coincidentEdges: sides straying past CROSS_PART x the tolerance before they cross, or not crossing, merged '
  + 'only to where they part by PART x it', () => {
  const tol = 0.01, c = 1;
  // Where B is PART x the tolerance below A: k x (c - x) = PART tol.
  const parting = (k: number) => (c - Math.sqrt(c * c - 4 * PART * tol / k)) / 2;
  // 1.7 x the tolerance below A before crossing: past CROSS_PART.
  const k = 4 * 1.7 * tol / (c * c);
  assert.ok(1.7 > CROSS_PART);
  const r = mergeCoincident(module, strayCross(k, c, tol));
  assert.equal(r?.merged.length, 1, JSON.stringify(r?.merged));
  assert.ok(!r!.merged[0]!.crossed);
  near(r!.merged[0]!.length, strayLength(k, c, parting(k)), 1e-6, '1.7 x');
  // B 1.2 x below A, ending at x = 0.9, short of the crossing: measured to the PART point, not crossed.
  const k2 = 4 * 1.2 * tol / (c * c), s = strayMeasure(strayCross(k2, c, tol, 0.9));
  assert.ok(s && !s.crossed, JSON.stringify(s));
  near(s.length, strayLength(k2, c, parting(k2)), 1e-6, 'no crossing');
  // (Just past the tolerance, within 1.5 x it, B crossing at c: the stretch goes on to the crossing.)
  near(strayMeasure(strayCross(k2, c, tol))!.length, strayLength(k2, c, c), tol / 100, 'the control');
});

/**
 * Two cusps' three faces each, as cusp(0.001, 1e-7) has them, in one sheet: the second 100 along x, its face and edge
 * ids 100 more. Each its own merge, so two rounds.
 */
function twoCusps(): BrepData {
  const b = new BrepBuilder({ uncertainty: 1e-6 }), k = 0.001, tol = 1e-7, L = 10, h = k * L * L, top = h + 5;
  const plane = b.addSurface({ kind: 'plane', position: { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] } });
  const faces: { face: number; sense: boolean }[] = [];
  for (const [dx, n] of [[0, 0], [100, 100]] as const) {
    const pts = new Map<number, number[]>();
    const P = (x: number, y: number) => { const v = b.addVertex({ point: [x + dx, y, 0] }); pts.set(v, [x + dx, y, 0]);
      return v; };
    const V = P(0, 0), P0 = P(L, 0), Q = P(L, h), a1 = P(L, -5), a2 = P(0, -5), b1 = P(0, top), b2 = P(L, top);
    const at = (v: number) => pts.get(v)!;
    const E = (c: ReturnType<typeof line> | ReturnType<typeof quad>, s: number, e: number, id = 0) =>
      b.addEdge({ curve: b.addCurve(c), start: s, end: e, sameSense: true, tolerance: tol, ...(id ? { id } : {}) });
    const Ln = (s: number, e: number, id = 0) => E(line(at(s), at(e)), s, e, id);
    const A = Ln(P0, V, 11 + n);
    const B = E(quad([[dx, 0, 0], [dx + L / 2, 0, 0], [dx + L, h, 0]]), V, Q, 12 + n), C = Ln(Q, P0, 13 + n);
    const fwd = (edge: number) => ({ edge, orientation: 'forward' as const });
    const rev = (edge: number) => ({ edge, orientation: 'reversed' as const });
    const face = (id: number, coedges: { edge: number; orientation: 'forward' | 'reversed' }[]) =>
      ({ face: b.addFace({ surface: plane, sameSense: true, id, loops: [{ kind: 'edge', bound: 'outer', coedges }] }),
        sense: true });
    faces.push(face(1 + n, [fwd(A), fwd(B), fwd(C)]),
      face(2 + n, [rev(A), fwd(Ln(P0, a1)), fwd(Ln(a1, a2)), fwd(Ln(a2, V))]),
      face(3 + n, [rev(B), fwd(Ln(V, b1)), fwd(Ln(b1, b2)), fwd(Ln(b2, Q))]));
  }
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: b.addShell({ kind: 'open', faces }),
    sense: true }] }) });
  return b.finish();
}

test('coincidentEdges given a geometry: its first round on it where it\'s on the same bytes, its own for the rest '
  + 'and where it\'s on another model, the result the same; the geometry the caller\'s, left open', () => {
  const d = twoCusps(), plain = mergeCoincident(module, d)!;
  assert.deepEqual(errors(d), []);
  assert.equal(plain.merged.length, 2);
  const same = new Geometry(module, new Uint8Array(d.buffer));
  // (A copy of the bytes: the same model, another object.)
  const copy = { ...d, buffer: d.buffer.slice(0) } as BrepData;
  const r = mergeCoincident(module, d, undefined, { geometry: same, model: copy })!;
  assert.deepEqual(new Uint8Array(r.model.buffer), new Uint8Array(plain.model.buffer));
  assert.deepEqual(r.merged, plain.merged);
  assert.equal(same.faceInfo(0).status, 'ok', 'still open');
  same.dispose();
  // On another model (a cusp's): not used.
  const other = cusp(0.001, 1e-7), g = new Geometry(module, new Uint8Array(other.buffer));
  const o = mergeCoincident(module, d, undefined, { geometry: g, model: other })!;
  assert.deepEqual(new Uint8Array(o.model.buffer), new Uint8Array(plain.model.buffer));
  g.dispose();
});

test('coincidentEdges: a pair measured alike in its mirror copy (its loop\'s order reversed), each way along both '
  + 'edges, near the gate', () => {
  // The cusp at 0.05: B within the tolerance of A for about sqrt(0.05 / k), along B a little longer than along A, so
  // near k = 0.2 the stretch passes LENGTH x the tolerance measured along one and not the other (LMP1 #172719 and its
  // mirror #172922).
  const said = new Set<boolean>();
  for (let k = 0.195; k <= 0.2051; k += 0.0005) {
    const passes = (mirror: boolean) => {
      const d = cusp(k, 0.05, 10, false, false, mirror);
      using g = new Geometry(module, new Uint8Array(d.buffer));
      const f = [...d.face.id].indexOf(1), l = d.face.firstLoop[f]!, c = d.loop.first[l]!;
      const params = (e: number) => {
        const r = g.edgeParams(e);
        return r.status === 'ok' ? [r.t0, r.t1] as [number, number] : undefined;
      };
      // (V is the first vertex; F's loop A, B, C, or mirrored C, B, A reversed.)
      const p = mirror ? { f, l, a: c + 1, b: c + 2, v: 0 } : { f, l, a: c, b: c + 1, v: 0 };
      return measure(g, params, d, p, tolerances(d).edge) !== undefined;
    };
    const x = passes(false);
    assert.equal(passes(true), x, `k ${k}`);
    said.add(x);
  }
  assert.deepEqual([...said].sort(), [false, true]);
  // Their crossing in (u, v) (what puts the loop in trouble) either way's: y = x^2 / 10 at 0.01 merged in both copies,
  // up to where it parts by a tenth of the tolerance.
  const merged = (mirror: boolean) => mergeCoincident(module, cusp(0.1, 0.01, 10, false, false, mirror))?.merged
    .map((m) => [+m.length.toFixed(4), m.crossed]);
  assert.deepEqual([merged(false), merged(true)], [[[0.1, true]], [[0.1, true]]]);
});

test('Topo.split: the second piece and each use\'s second copies with fresh ids, above every id, sources through '
  + 'copies', () => {
  // A unit cube whose coedges have ids (100 on, above the fresh ids its other rows were given), its edge row 0 (id 9)
  // given id 400, a copy of 9 through instance 77 (the given copy table's row), and face 21 given `faceId`.
  const cube = (faceId: number, copyId: number) => {
    const b = new BrepBuilder();
    b.addItem({ kind: 'body', ref: b.addBody({ kind: 'solid', members: [{ ref: box(b, [1, 1, 1]), sense: true }] }) });
    const j = brepToJson(b.finish());
    let k = 100;
    for (const f of j.faces) for (const l of f.loops) if (l.kind === 'edge') for (const c of l.coedges) c.id = k++;
    j.edges[0]!.id = copyId, j.faces[0]!.id = faceId;
    j.copies = [{ id: copyId, source: 9, path: [77] }];
    return brepFromJson(j);
  };
  const splitFirst = (d: BrepData, drop?: number, floor?: number) => {
    const t = new Topo(d, floor);
    t.v.push({ point: [0.5, 0, 0], tol: 1e-7, id: 0, from: -1 });
    const { hi } = t.split(0, 0, 1, 0.5, t.v.length - 1);
    if (drop !== undefined) t.removedFaces.add(drop);
    return { m: t.write().model, hi };
  };
  const copies = (m: BrepData) => Array.from({ length: m.copy.id.length }, (_, k) => [m.copy.id[k], m.copy.source[k],
    Array.from(m.pool.copyPath.subarray(m.copy.first[k]!, m.copy.first[k]! + m.copy.count[k]!))]);
  // Fresh ids from one above the largest: the copy table's (400), else another table's (a face's 300); from the
  // least fresh id given where that's above (900), not where it's below (200).
  for (const [faceId, copyId, fresh, floor] of [[300, 400, 401, undefined], [300, 150, 301, undefined],
    [300, 400, 900, 900], [300, 400, 401, 200]] as const) {
    const d = cube(faceId, copyId), uses = [...d.coedge.edge.keys()].filter((c) => d.coedge.edge[c] === 0);
    const { m } = splitFirst(d, undefined, floor);
    // The edge's second piece copies 9 (its id's source) through 77; each use's second copies the use's id.
    assert.deepEqual(copies(m), [[copyId, 9, [77]], [fresh, 9, [77]], [fresh + 1, d.coedge.id[uses[0]!], []],
      [fresh + 2, d.coedge.id[uses[1]!], []]]);
    assert.deepEqual(validateBrep(m).filter((x) => x.code === 'brep.duplicateId'), []);
    const src = brepSourceOf(m);
    assert.deepEqual([...m.edge.id].map(src).filter((x) => x === 9).length, 2);
  }
  // A face using the split edge removed after: its use's copy row dropped, the edge's and the other use's kept.
  const d = cube(300, 400), f = [...d.face.id].indexOf(300);
  const l = d.face.firstLoop[f]!, own = (c: number) => c >= d.loop.first[l]! && c < d.loop.first[l]! + d.loop.count[l]!;
  const kept = [...d.coedge.edge.keys()].find((c) => d.coedge.edge[c] === 0 && !own(c))!;
  const { m } = splitFirst(d, f);
  assert.deepEqual(copies(m).map((x) => x[1]), [9, 9, d.coedge.id[kept]]);
  assert.deepEqual(copies(m).map((x) => x[0]).filter((x) => !m.coedge.id.includes(x as number)
    && !m.edge.id.includes(x as number)), [], 'every copy row an id of the model');
  // A second pass (coincidentEdges' merges) making the first piece (400, a row of the given copy table) a use of the
  // second (401): 400's row gone, so its copy row too, the rest kept.
  const split = splitFirst(cube(300, 400)).m, t = new Topo(split);
  t.replace([...split.edge.id].indexOf(400), [...split.edge.id].indexOf(401));
  const merged = t.write().model;
  assert.deepEqual(copies(merged).map((x) => x[0]), [401, 402, 403]);
  assert.deepEqual(validateBrep(merged).filter((x) => x.code === 'brep.copyWithoutRow'), []);
});

/**
 * A hole's wall grazing a side face, as bm2_ec_lever-A #0's: a cap F (id 1) on z = 0 between A, the x axis from
 * (L, 0) to V = (0, 0), and B, the circle of radius r about (0, r - dip) from V to x = L, closed by C down x = L (a
 * cusp at V; the circle dips `dip` below the axis, as lever-A's does by its source's rounding, so B crosses A about
 * sqrt(2 r dip) from V, which puts F's loop in trouble); F_a (id 2) below A on the plane through the x axis tilted
 * `tilt` (radians) from the vertical toward -y, its normal (0, -cos tilt, sin tilt); F_b (id 3) on the cylinder
 * through B, down to z = -H, `sense` true its normal out of the hole (toward -y at V), false into it (+y: F_a's
 * opposite, the two faces tangent along the cusp facing opposite ways where tilt is 0). Untilted, F_a and F_b share
 * their edge down from V. Edges A, B, C ids 11, 12, 13, tolerance tol. `flip`: every loop reversed (F's then has B
 * before A at V). `back`: B's edge from Q to V, against its circle (its sameSense false), so F uses it reversed and
 * F_b forward: the same face. `round`: F_a on a sphere of radius 1e5 tangent to its plane at V (within 1e-3 of it
 * over the face: a surface closing round, whose loops' winding can't be told), its sense `round`'s.
 */
function graze(r: number, tol: number, sense: boolean, tilt = 0, dip = 2e-10, L = 10, H = 10, flip = false,
  back = false, round?: boolean): BrepData {
  const b = new BrepBuilder({ uncertainty: 1e-6 });
  const xq = L, yq = r - dip - Math.sqrt(r * r - L * L);
  const down = [0, -Math.sin(tilt), -Math.cos(tilt)].map((x) => x * H);
  const V = b.addVertex({ point: [0, 0, 0] }), P0 = b.addVertex({ point: [L, 0, 0] });
  const Q = b.addVertex({ point: [xq, yq, 0] }), Vb = b.addVertex({ point: [0, 0, -H] });
  const Qb = b.addVertex({ point: [xq, yq, -H] });
  const Va = tilt ? b.addVertex({ point: down }) : Vb, P0a = b.addVertex({ point: [L, down[1]!, down[2]!] });
  const lineE = (p: number[], q: number[], s: number, e: number, id = 0) => b.addEdge({ curve: b.addCurve({
    kind: 'line', point: p, direction: q.map((x, i) => x - p[i]!).map((x, _, v) => x / Math.hypot(...v)),
    magnitude: 1 }), start: s, end: e, sameSense: true, tolerance: tol, ...(id ? { id } : {}) });
  const around = (z: number) => ({ origin: [0, r - dip, z], axis: [0, 0, 1], xDir: [0, -1, 0] });
  const arc = (z: number, s: number, e: number, id = 0, sameSense = true) => b.addEdge({ curve: b.addCurve({
    kind: 'circle', position: around(z), radius: r }), start: s, end: e, sameSense, tolerance: tol,
    ...(id ? { id } : {}) });
  const A = lineE([L, 0, 0], [0, 0, 0], P0, V, 11), B = back ? arc(0, Q, V, 12, false) : arc(0, V, Q, 12);
  const C = lineE([xq, yq, 0], [L, 0, 0], Q, P0, 13);
  const sideB = lineE([0, 0, 0], [0, 0, -H], V, Vb), bottomB = arc(-H, Vb, Qb), upB = lineE([xq, yq, -H], [xq, yq, 0],
    Qb, Q);
  const sideA = tilt ? lineE([0, 0, 0], down, V, Va) : sideB;
  const aDown = lineE([L, 0, 0], [L, down[1]!, down[2]!], P0, P0a), aBottom = lineE([L, down[1]!, down[2]!], down,
    P0a, Va);
  type Use = { edge: number; orientation: 'forward' | 'reversed' };
  const fwd = (edge: number): Use => ({ edge, orientation: 'forward' });
  const rev = (edge: number): Use => ({ edge, orientation: 'reversed' });
  const face = (id: number, surface: number, sameSense: boolean, coedges: Use[]) => ({
    face: b.addFace({ surface, sameSense, id, loops: [{ kind: 'edge', bound: 'outer', coedges: !flip ? coedges
      : coedges.reverse().map((u) => u.orientation === 'forward' ? rev(u.edge) : fwd(u.edge)) }] }), sense: true });
  const cap = b.addSurface({ kind: 'plane', position: { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] } });
  const R = 1e5, normal = [0, -Math.cos(tilt), Math.sin(tilt)];
  const side = round === undefined ? b.addSurface({ kind: 'plane', position: { origin: [0, 0, 0], axis: normal,
    xDir: [1, 0, 0] } }) : b.addSurface({ kind: 'sphere', position: { origin: normal.map((x) => -R * x),
    axis: [0, 0, 1], xDir: [1, 0, 0] }, radius: R });
  const wall = b.addSurface({ kind: 'cylinder', position: around(0), radius: r });
  const onB = back ? rev : fwd, wallB = back ? fwd : rev;
  const faces = [face(1, cap, true, [fwd(A), onB(B), fwd(C)]),
    face(2, side, round ?? true, [rev(A), fwd(aDown), fwd(aBottom), rev(sideA)]),
    face(3, wall, sense, [wallB(B), fwd(sideB), fwd(bottomB), fwd(upB)])];
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: b.addShell({ kind: 'open', faces }),
    sense: true }] }) });
  return b.finish();
}

test('coincidentEdges: a cusp whose neighbours lie on each other (a hole grazing a side face) left, whatever the '
  + 'wall\'s sense says', () => {
  // bm2_ec_lever-A #0's: radius 30, tolerance 1e-4. The wall's side is by its loop, which runs the same way in both:
  // its sense true is a face whose loop runs against it (orientShells' faces step flips it), the same face. B's edge
  // run against its circle (F's use reversed, F_b's forward) is the same model too.
  for (const [sense, back] of [[false, false], [true, false], [false, true], [true, true]] as const) {
    const d = graze(30, 1e-4, sense, 0, 2e-10, 10, 10, false, back);
    assert.deepEqual(errors(d), []);
    assert.equal(mergeCoincident(module, d), undefined, `sense ${sense}, B back ${back}: left`);
  }
});

/**
 * A slit's mouth: a lens F (id 1) on z = 0 between A, the x axis from (0, 0) to (10, 0), and B back from (10, 0) to
 * (0, 0) bulging `bulge` toward +y; walls down to z = -5 under each, facing each other across the slit: F_a (id 2) on
 * y = 0 facing +y, F_b (id 3) the extrusion of B facing -y, sharing their edges down from (0, 0) and (10, 0). Edges A
 * and B ids 11 and 12, tolerance tol; the part's uncertainty `unc`.
 */
function slit(bulge: number, tol: number, unc: number): BrepData {
  const b = new BrepBuilder({ uncertainty: unc }), H = 5;
  const v0 = b.addVertex({ point: [0, 0, 0] }), v1 = b.addVertex({ point: [10, 0, 0] });
  const w0 = b.addVertex({ point: [0, 0, -H] }), w1 = b.addVertex({ point: [10, 0, -H] });
  const E = (c: ReturnType<typeof line> | ReturnType<typeof quad>, s: number, e: number, id = 0) =>
    b.addEdge({ curve: b.addCurve(c), start: s, end: e, sameSense: true, tolerance: tol, ...(id ? { id } : {}) });
  const down = (x: number) => ({ kind: 'line' as const, point: [x, 0, 0], direction: [0, 0, -1], magnitude: 1 });
  const bow = (z: number) => [[10, 0, z], [5, 2 * bulge, z], [0, 0, z]];
  const A = E(line([0, 0, 0], [10, 0, 0]), v0, v1, 11), B = E(quad(bow(0)), v1, v0, 12);
  const s0 = E(down(0), v0, w0), s1 = E(down(10), v1, w1);
  const aBottom = E(line([0, 0, -H], [10, 0, -H]), w0, w1), bBottom = E(quad(bow(-H)), w1, w0);
  const fwd = (edge: number) => ({ edge, orientation: 'forward' as const });
  const rev = (edge: number) => ({ edge, orientation: 'reversed' as const });
  const face = (id: number, surface: number, coedges: { edge: number; orientation: 'forward' | 'reversed' }[]) =>
    ({ face: b.addFace({ surface, sameSense: true, id, loops: [{ kind: 'edge', bound: 'outer', coedges }] }),
      sense: true });
  const top = b.addSurface({ kind: 'plane', position: { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] } });
  const wallA = b.addSurface({ kind: 'plane', position: { origin: [0, 0, 0], axis: [0, 1, 0], xDir: [1, 0, 0] } });
  // (Along B, then down: its normal -y.)
  const wallB = b.addSurface({ kind: 'bspline', uDegree: 2, vDegree: 1, uKnots: [0, 1], vKnots: [0, H],
    uMultiplicities: [3, 3], vMultiplicities: [2, 2], poles: bow(0).map(([x, y]) => [[x!, y!, 0], [x!, y!, -H]]),
    uClosed: false, vClosed: false, selfIntersect: false, form: 'unspecified' });
  // (Each wall's loop wound about its normal, the lens's the other way round both: a shell oriented throughout.)
  const faces = [face(1, top, [rev(A), rev(B)]), face(2, wallA, [fwd(A), fwd(s1), rev(aBottom), rev(s0)]),
    face(3, wallB, [fwd(B), fwd(s0), rev(bBottom), rev(s1)])];
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: b.addShell({ kind: 'open', faces }),
    sense: true }] }) });
  return b.finish();
}

test('coincidentEdges: walls facing each other merged where they lie on each other whole (a slit, closed for '
  + 'flatPieceDrop), left where not', () => {
  // B within 0.0005 of A end to end, the edges' tolerance 0.01: the lens merged whole (as sliver's). The walls as far
  // apart: on each other within the part's tolerance at 0.001, not at 0.0001 (the edges' tolerance still 0.01).
  for (const [unc, merged] of [[0.001, true], [0.0001, false]] as const) {
    const d = slit(0.0005, 0.01, unc);
    assert.deepEqual(errors(d), []);
    const r = mergeCoincident(module, d);
    assert.equal(!!r, merged, `uncertainty ${unc}`);
    if (r) assert.deepEqual(r.removed, [1]);
  }
});

test('coincidentEdges: neighbours folded only within FOLD_ANGLE of back to back', () => {
  // A wider cusp (radius 50, tolerance 0.01: x = sqrt(2 r PART tol) = 0.316), F_a tilted half and one and a half
  // FOLD_ANGLE off F_b's opposite at V (F_b turning a further 0.316 / 50 along the stretch).
  // (Each way round: the pair's first edge A, then B, whose face turns 0.2 over its whole length.)
  // Turned up through pi, F_a goes up from A, tangent to F_b at V but on the stretch's other side: a smooth
  // continuation, merged.
  for (const [tilt, merged, flip] of [[0, false, false], [FOLD_ANGLE / 2, false, false],
    [1.5 * FOLD_ANGLE, true, false], [0, false, true], [Math.PI, true, false]] as const) {
    for (const back of [false, true]) {
      const d = graze(50, 0.01, false, tilt, 2e-10, 10, 10, flip, back);
      assert.deepEqual(errors(d), []);
      const r = mergeCoincident(module, d);
      assert.equal(!!r, merged, `tilt ${tilt}, flip ${flip}, B back ${back}`);
      if (!r) continue;
      assert.deepEqual(r.merged.map((m) => [m.face, ...m.edges]), [[1, 11, 12]]);
      // (Merged up to where the circle parts from the axis past PART x the tolerance: y = x^2 / 2 r.)
      const m = r.merged[0]!, want = Math.sqrt(2 * 50 * PART * 0.01);
      assert.ok(Math.abs(m.length - want) < 1e-3, `length ${m.length}, ${want}`);
    }
  }
});

test('coincidentEdges: neighbours folded only where back to back along the whole stretch', () => {
  // Radius 0.6, tolerance 0.001: the stretch sqrt(2 r PART tol) = 0.011 (past LENGTH x the tolerance), along which
  // F_b turns 0.011 / 0.6 = 0.018 about z. F_a tilted 0.099 about x: within FOLD_ANGLE of F_b's opposite at V, past
  // it at the stretch's end (sqrt(0.099^2 + 0.018^2) = 0.1007).
  const d = graze(0.6, 0.001, false, 0.099, 2e-10, 0.3, 1);
  assert.deepEqual(errors(d), []);
  const r = mergeCoincident(module, d);
  assert.ok(r, 'merged');
  assert.deepEqual(r.merged.map((m) => [m.face, ...m.edges]), [[1, 11, 12]]);
});

test('coincidentEdges: a neighbour whose loops\' winding can\'t be told read either way, a fold if either folds, so '
  + 'its sense, which orientShells may flip later, doesn\'t change the verdict', () => {
  // F_a on a sphere nearly its plane (a surface closing round: loopWinding can't tell). Turned up through pi, F_a
  // and F_b side by side (a continuation, merged on the plane) or back to back, as its sense would say: refused, its
  // sense either way. Tangent, F_a down (tilt 0): a fold either way. Past FOLD_ANGLE: not tangent, merged.
  for (const round of [true, false]) {
    for (const [tilt, merged] of [[Math.PI, false], [0, false], [1.5 * FOLD_ANGLE, true]] as const) {
      const d = graze(50, 0.01, false, tilt, 2e-10, 10, 10, false, false, round);
      assert.deepEqual(errors(d), []);
      assert.equal(!!mergeCoincident(module, d), merged, `tilt ${tilt}, F_a's sense ${round}`);
    }
  }
  // (On the plane, its winding told: the continuation merged.)
  assert.ok(mergeCoincident(module, graze(50, 0.01, false, Math.PI)));
});

/**
 * One face (id 1) on the plane z = 0: a square from (-1, -3) to (L + 1, 3) (edges 21 to 24) with a slit in it, A (id
 * 11) the x axis from V0 = (0, 0) to V1 = (L, 0) and B (id 12) the cubic back from V1 to V0 with poles (L, 0),
 * (2L / 3, s), (L / 3, -s), (0, 0): y = 3 s t (1 - t) (1 - 2 t) at x = L (1 - t), crossing A at L / 2 and up to
 * 0.2887 s from it. `bounds`: the slit's loop's and the square's. `squares`: a second square beside the first, its
 * size, marked inner; with `o.before`, that many such squares (each beside the last, ids from 31 by tens) listed
 * before the first. `o.slitAt`: the slit's loop's place in the face's loops (first by default). `o.other`: a second
 * face (id 2) no fix touches, a square from (-20, -3) to (-10, 3) (edges 51 to 54, marked outer) with a square hole
 * from (-17, -1) to (-13, 1) (edges 61 to 64, inner) listed first. The edges' tolerance and the uncertainty `tol`.
 * (Checking_Fixture #8462's marking: the slit first and outer, an inner square, then the real outer, marked outer.)
 */
type Bound = 'outer' | 'inner';
function slitFace(L: number, s: number, tol: number, bounds: [Bound, Bound] = ['outer', 'inner'], squares = 0,
  o: { before?: number; slitAt?: number; other?: boolean } = {}): BrepData {
  const before = o.before ?? 0;
  const b = new BrepBuilder({ uncertainty: tol });
  const plane = b.addSurface({ kind: 'plane', position: { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] } });
  const pts: number[][] = [];
  const P = (x: number, y: number) => (pts.push([x, y, 0]), b.addVertex({ point: [x, y, 0] }));
  const fwd = (edge: number) => ({ edge, orientation: 'forward' as const });
  const E = (c: ReturnType<typeof line> | ReturnType<typeof quad>, st: number, en: number, id: number) =>
    b.addEdge({ curve: b.addCurve(c), start: st, end: en, sameSense: true, tolerance: tol, id });
  const square = (x0: number, x1: number, id: number, y = 3) => {
    const q = [P(x0, -y), P(x1, -y), P(x1, y), P(x0, y)];
    return q.map((v, k) => fwd(E(line(pts[v]!, pts[q[(k + 1) % 4]!]!), v, q[(k + 1) % 4]!, id + k)));
  };
  const V0 = P(0, 0), V1 = P(L, 0);
  const A = E(line([0, 0, 0], [L, 0, 0]), V0, V1, 11);
  const B = E({ kind: 'bspline', degree: 3, knots: [0, 1], multiplicities: [4, 4],
    poles: [[L, 0, 0], [2 * L / 3, s, 0], [L / 3, -s, 0], [0, 0, 0]], closed: false, selfIntersect: false,
    form: 'unspecified' }, V1, V0, 12);
  const loops: { kind: 'edge'; bound: Bound; coedges: ReturnType<typeof fwd>[] }[] = [
    { kind: 'edge', bound: bounds[0], coedges: [fwd(A), fwd(B)] },
    { kind: 'edge', bound: bounds[1], coedges: square(-1, L + 1, 21) }];
  for (let k = 0; k < (squares ? Math.max(1, before) : 0); k++) {
    const x0 = L + 2 + k * (squares + 1);
    const coedges = square(x0, x0 + squares, 31 + 10 * k);
    loops.splice(before ? 1 + k : 2, 0, { kind: 'edge', bound: 'inner', coedges });
  }
  if (o.slitAt) loops.splice(o.slitAt, 0, loops.splice(0, 1)[0]!);
  const face = b.addFace({ surface: plane, sameSense: true, id: 1, loops }), faces = [{ face, sense: true }];
  if (o.other) {
    const hole = { kind: 'edge' as const, bound: 'inner' as const, coedges: square(-17, -13, 61, 1) };
    const rim = { kind: 'edge' as const, bound: 'outer' as const, coedges: square(-20, -10, 51) };
    faces.push({ face: b.addFace({ surface: plane, sameSense: true, id: 2, loops: [hole, rim] }), sense: true });
  }
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: b.addShell({ kind: 'open',
    faces }), sense: true }] }) });
  const d = b.finish();
  // (The builder writes a face's outer loop first, as the model's rules have it: face 2's rows swapped after, its
  // hole first as a file can give it.)
  if (o.other) {
    const l = d.face.firstLoop[[...d.face.id].indexOf(2)]!, lp = d.loop;
    for (const col of [lp.kind, lp.bound, lp.first, lp.count, lp.id] as { [i: number]: number }[]) {
      [col[l], col[l + 1]] = [col[l + 1]!, col[l]!];
    }
  }
  return d;
}

/** The face of id `id`'s loops: each one's bound and its coedges' edges' ids, sorted. */
const loopsOf = (d: BrepData, id = 1) => {
  const f = [...d.face.id].indexOf(id), out: [number, number[]][] = [];
  for (let l = d.face.firstLoop[f]!; l < d.face.firstLoop[f]! + d.face.loopCount[f]!; l++) {
    const ids = Array.from({ length: d.loop.count[l]! }, (_, k) => d.edge.id[d.coedge.edge[d.loop.first[l]! + k]!]!);
    out.push([d.loop.bound[l]!, ids.sort((x, y) => x - y)]);
  }
  return out;
};

test('coincidentEdges: a lens within LENS_WIDTH, past its tolerance, merged and its loop removed; the square, marked '
  + 'inner, the face\'s outer', () => {
  // The slit 8 mm long, its sides up to 2.9e-4 apart and crossing at 4: past 1e-5, within LENS_WIDTH.
  assert.ok(0.2887 * 1e-3 > 1e-5 && 0.2887 * 1e-3 < LENS_WIDTH && 8 > LENGTH * LENS_WIDTH);
  const d = slitFace(8, 1e-3, 1e-5);
  assert.deepEqual(errors(d), []);
  assert.ok(isLens(d, d.face.firstLoop[0]!) && !isLens(d, d.face.firstLoop[0]! + 1));
  const r = mergeCoincident(module, d)!;
  assert.ok(r, 'merged');
  assert.deepEqual(r.removed, []);
  assert.deepEqual(r.merged.map((m) => [...m.edges].sort()), [[11, 12]]);
  const x = r.model;
  assert.deepEqual(errors(x), []);
  // (BOUND: 1 outer.)
  assert.deepEqual(loopsOf(x), [[1, [21, 22, 23, 24]]]);
  assert.ok(![...x.edge.id].includes(11) && ![...x.edge.id].includes(12));
  assert.equal(x.vertex.id.length, d.vertex.id.length - 2);
  // Marked the usual way, the same, the square still the outer.
  const y = mergeCoincident(module, slitFace(8, 1e-3, 1e-5, ['inner', 'outer']))!;
  assert.ok(y);
  assert.deepEqual(loopsOf(y.model), [[1, [21, 22, 23, 24]]]);
  // With no loop marked outer (bug26451's one-loop faces' marking), none made so: no outer was lost.
  const z = mergeCoincident(module, slitFace(8, 1e-3, 1e-5, ['inner', 'inner']))!;
  assert.ok(z);
  assert.deepEqual(loopsOf(z.model), [[2, [21, 22, 23, 24]]]);
});

test('coincidentEdges: a lens not merged: wider than LENS_WIDTH, shorter than LENGTH x it, or its face\'s outer '
  + 'not clearly the largest loop', () => {
  // Up to 1.44e-3 apart.
  assert.ok(0.2887 * 5e-3 > LENS_WIDTH);
  assert.equal(mergeCoincident(module, slitFace(8, 5e-3, 1e-5)), undefined);
  // 0.008 mm long, up to 2.9e-5 apart (past 1e-5; within it near its vertices for 2.7e-4, under MIN_LENGTH): under
  // LENGTH x LENS_WIDTH; at 0.012 merged.
  assert.ok(0.008 < LENGTH * LENS_WIDTH && 0.008 > MIN_LENGTH && 0.012 > LENGTH * LENS_WIDTH);
  assert.equal(mergeCoincident(module, slitFace(0.008, 1e-4, 1e-5)), undefined);
  assert.ok(mergeCoincident(module, slitFace(0.012, 1e-4, 1e-5)));
  // A second square as large as the first (L + 2 = 10): no loop clearly the outer, left; a smaller one, merged.
  assert.equal(mergeCoincident(module, slitFace(8, 1e-3, 1e-5, ['outer', 'inner'], 10)), undefined);
  const r = mergeCoincident(module, slitFace(8, 1e-3, 1e-5, ['outer', 'inner'], 5))!;
  assert.ok(r);
  assert.deepEqual(loopsOf(r.model), [[1, [21, 22, 23, 24]], [2, [31, 32, 33, 34]]]);
});

test('coincidentEdges: a lens merged whose face\'s largest loop comes after a smaller one: the largest made the '
  + 'outer and moved first', () => {
  // The slit (marked outer), two smaller squares, then the first square: the outer bound must come first, from
  // third among the loops left.
  const d = slitFace(8, 1e-3, 1e-5, ['outer', 'inner'], 5, { before: 2 });
  assert.deepEqual(loopsOf(d).map(([, ids]) => ids[0]), [11, 31, 41, 21]);
  const r = mergeCoincident(module, d)!;
  assert.ok(r, 'merged');
  assert.deepEqual(validateBrep(r.model).filter((x) => x.severity === 'error').map((x) => x.code), []);
  assert.deepEqual(loopsOf(r.model), [[1, [21, 22, 23, 24]], [2, [31, 32, 33, 34]], [2, [41, 42, 43, 44]]]);
});

test('coincidentEdges: a lens merged from a face whose real outer is marked outer too (#8462\'s marking): the outer '
  + 'first, wherever the slit was; a face no fix touches left as it came', () => {
  const OUTER: [number, number[]] = [1, [21, 22, 23, 24]], SMALL: [number, number[]] = [2, [31, 32, 33, 34]];
  // The slit first and outer, the smaller square inner, the first square outer: two outer bounds, the first of them
  // first, so no error as given (outerBounds warns); the second face's outer bound second, the file's error.
  for (const slitAt of [0, 1]) {
    const d = slitFace(8, 1e-3, 1e-5, ['outer', 'outer'], 5, { before: 1, slitAt, other: true });
    assert.deepEqual(loopsOf(d).map(([, ids]) => ids[0]), slitAt ? [31, 11, 21] : [11, 31, 21]);
    assert.deepEqual(loopsOf(d).map(([bound]) => bound), slitAt ? [2, 1, 1] : [1, 2, 1]);
    const given = loopsOf(d, 2);
    assert.deepEqual(given, [[2, [61, 62, 63, 64]], [1, [51, 52, 53, 54]]]);
    const r = mergeCoincident(module, d)!;
    assert.ok(r, `merged, the slit at ${slitAt}`);
    assert.deepEqual(r.merged.map((m) => [...m.edges].sort()), [[11, 12]]);
    const errs = validateBrep(r.model).filter((x) => x.severity === 'error');
    // Only the untouched face's own outerNotFirst, from the file.
    assert.deepEqual(errs.map((x) => [x.code, (x.data as { id: number }).id]), [['brep.outerNotFirst', 2]]);
    assert.deepEqual(loopsOf(r.model), [OUTER, SMALL]);
    assert.deepEqual(loopsOf(r.model, 2), given);
  }
});

test('coincidentEdges: a lens within LENS_WIDTH whose loop isn\'t in trouble left (cr10 #38898\'s, its edges apart by '
  + 'under their tolerance and each a neighbour\'s too)', () => {
  // A sliver bulging 5e-4, never crossing its straight side: within LENS_WIDTH, but the face API sees nothing.
  const d = sliver(5e-4, 1e-5);
  assert.ok(isLens(d, d.face.firstLoop[[...d.face.id].indexOf(1)]!));
  assert.equal(mergeCoincident(module, d), undefined);
});

test('coincidentEdges: a hole of two arcs is a lens, and its arcs, leaving their vertices opposite ways, no pair at '
  + 'any width', () => {
  const b = new BrepBuilder({ uncertainty: 1e-5 });
  const plane = b.addSurface({ kind: 'plane', position: { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] } });
  const pts: number[][] = [];
  const P = (x: number, y: number) => (pts.push([x, y, 0]), b.addVertex({ point: [x, y, 0] }));
  const fwd = (edge: number) => ({ edge, orientation: 'forward' as const });
  const q = [P(-1, -3), P(9, -3), P(9, 3), P(-1, 3)];
  const sq = q.map((v, k) => fwd(b.addEdge({ curve: b.addCurve(line(pts[v]!, pts[q[(k + 1) % 4]!]!)), start: v,
    end: q[(k + 1) % 4]!, sameSense: true, tolerance: 1e-5 })));
  const at = { origin: [4, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] };
  const V0 = P(6, 0), V1 = P(2, 0), circle = b.addCurve({ kind: 'circle', position: at, radius: 2 });
  const arc1 = b.addEdge({ curve: circle, start: V0, end: V1, sameSense: true, range: [0, Math.PI], tolerance: 1e-5 });
  const arc2 = b.addEdge({ curve: circle, start: V1, end: V0, sameSense: true, range: [Math.PI, 2 * Math.PI],
    tolerance: 1e-5 });
  const face = b.addFace({ surface: plane, sameSense: true, id: 1, loops: [{ kind: 'edge', bound: 'outer',
    coedges: sq }, { kind: 'edge', bound: 'inner', coedges: [fwd(arc1), fwd(arc2)] }] });
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: b.addShell({ kind: 'open',
    faces: [{ face, sense: true }] }), sense: true }] }) });
  const d = b.finish(), l = d.face.firstLoop[0]! + 1, c = d.loop.first[l]!;
  assert.ok(isLens(d, l));
  using g = new Geometry(module, new Uint8Array(d.buffer));
  const params = (e: number) => {
    const r = g.edgeParams(e);
    return r.status === 'ok' ? [r.t0, r.t1] as [number, number] : undefined;
  };
  // (Each pair: one arc ending at its vertex, the other starting there; measured within 1 mm, half the radius.)
  for (const [a, b] of [[c, c + 1], [c + 1, c]] as const) {
    const v = d.edge.end[d.coedge.edge[a]!]!;
    assert.equal(measure(g, params, d, { f: 0, l, a, b, v }, () => 1), undefined, `at ${v}`);
  }
  assert.equal(mergeCoincident(module, d), undefined);
});

test('isLens: two coedges of two edges, not closed, joining the same two vertices', () => {
  // The slit's loop is; the square's and a triangle's aren't.
  const d = slitFace(8, 1e-3, 1e-5), first = d.face.firstLoop[0]!;
  assert.deepEqual([isLens(d, first), isLens(d, first + 1)], [true, false]);
  const t = triangle(0.0005);
  assert.equal(isLens(t, t.face.firstLoop[0]!), false);
  // The rows isLens reads, by hand: loop 0 of edge coedges given by `edges`, each edge's start and end given.
  const rows = (edges: number[], ends: [number, number][], kind = 1) => ({
    loop: { kind: [kind], count: [edges.length], first: [0] }, coedge: { edge: edges },
    edge: { start: ends.map((x) => x[0]), end: ends.map((x) => x[1]) } }) as unknown as BrepData;
  const lens: [number, number][] = [[0, 1], [1, 0]];
  assert.equal(isLens(rows([0, 1], lens), 0), true);
  // A third coedge; one edge twice; a vertex loop; a closed edge; edges sharing one vertex; no vertices.
  assert.equal(isLens(rows([0, 1, 1], lens), 0), false);
  assert.equal(isLens(rows([0, 0], lens), 0), false);
  assert.equal(isLens(rows([0, 1], lens, 2), 0), false);
  assert.equal(isLens(rows([0, 1], [[0, 0], [0, 1]]), 0), false);
  assert.equal(isLens(rows([0, 1], [[0, 1], [0, 2]]), 0), false);
  assert.equal(isLens(rows([0, 1], [[0, 2], [2, 1]]), 0), false);
  assert.equal(isLens(rows([0, 1], [[-1, -1], [-1, -1]]), 0), false);
});

test('coincidentEdges: a lens wider than its tolerance, itself past LENS_WIDTH, still merged by the ordinary rule at '
  + 'its ends', () => {
  // Sides up to 0.029 apart at 0.01, within it near each vertex for about 0.27 mm (past 10 x it), crossing at 4: at
  // LENS_WIDTH's width (its own) not within it end to end, so merged as any pair, up to where they part.
  const r = mergeCoincident(module, slitFace(8, 0.1, 0.01))!;
  assert.ok(r && r.merged.length > 0);
  for (const m of r.merged) assert.ok(m.length < 1, `${m.length}`);
});

/**
 * One face on the cylinder of radius 1 about z (u the angle from x, v = z) whose loops the face API can't read (its
 * third use, C from P to Q, has neither a curve nor a p-curve), but whose surface has its period, 2 pi. A and B both
 * leave V, at u = 0.1 and v = 0 (the pair lastCrossing reads: their own p-curves, not the loops). A's
 * p-curve the line v = 0 from V; B's the parabola v = t (0.5 t - 0.4) at u = 0.1 + 0.5 t, written a period on (u
 * from 0.1 + 2 pi): crossing A at t = 0.8, u = 0.5, once unwrapped. Each use's range its edge's, [0, 1].
 */
function crossingOverPeriod(): BrepData {
  const b = new BrepBuilder({ uncertainty: 1e-6 }), T = 2 * Math.PI;
  const cyl = b.addSurface({ kind: 'cylinder', position: { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] },
    radius: 1 });
  const at = (u: number, v: number) => [Math.cos(u), Math.sin(u), v];
  const V = b.addVertex({ point: at(0.1, 0) }), P = b.addVertex({ point: at(1.1, 0) });
  const Q = b.addVertex({ point: at(0.6, 0.1) });
  const E = (to: number, end: number[]) => b.addEdge({ curve: b.addCurve(line(at(0.1, 0), end)), start: V, end: to,
    sameSense: true, tolerance: 1e-3, range: [0, 1] });
  const A = E(P, at(1.1, 0)), B = E(Q, at(0.6, 0.1)), C = b.addEdge({ start: P, end: Q, sameSense: true });
  const pA = b.addCurve({ kind: 'line', point: [0.1, 0], direction: [1, 0], magnitude: 1 });
  const pB = b.addCurve(quad([[0.1 + T, 0], [0.35 + T, -0.2], [0.6 + T, 0.1]]));
  const face = b.addFace({ surface: cyl, sameSense: true, loops: [{ kind: 'edge', bound: 'outer', coedges: [
    { edge: A, orientation: 'forward', pcurve: pA, range: [0, 1] },
    { edge: B, orientation: 'forward', pcurve: pB, range: [0, 1] }, { edge: C, orientation: 'forward' }] }] });
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: b.addShell({ kind: 'open',
    faces: [{ face, sense: true }] }), sense: true }] }) });
  return b.finish();
}

test('lastCrossing: on a face whose loops can\'t be read, its uses unwrapped by the surface\'s own period', () => {
  const d = crossingOverPeriod();
  using g = new Geometry(module, new Uint8Array(d.buffer));
  // (The premise: the face API can't read the loops, and gives no period with them; the surface has its own.)
  assert.notEqual(g.faceInfo(0).status, 'ok');
  assert.equal(g.faceClosure(0).uPeriod, 2 * Math.PI);
  const t = lastCrossing(g, () => [0, 1], d, { f: 0, l: 0, a: 0, b: 1, v: 0 }, [0, 1], [0, 1], 1, 1);
  // (Found between samples, by their chords: 1/128 apart on B.)
  assert.ok(t !== undefined && Math.abs(t - 0.8) < 1e-2, `${t}`);
});
