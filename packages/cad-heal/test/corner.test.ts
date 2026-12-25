import assert from 'node:assert/strict';
import test from 'node:test';
import { type BrepData, ORIENTATION, rowCount } from '@ncotb/cad-brep';
import { Geometry, init } from '@ncotb/cad-geom';
import { healFix } from '@ncotb/cad-scene';
import { healPart } from '../src/index.ts';
import { type CornerStats, splitCorners } from '../src/fix/corner.ts';
import { corners, grid } from './fixtures.ts';
import { dataOf, fixErrors, healedAgain, rounded } from './util.ts';

const module = await init();

const row = (xs: ArrayLike<number>, id: number) => Array.from(xs).indexOf(id);
const near = (a: number, b: number, eps: number, what: string) => assert.ok(Math.abs(a - b) <= eps, `${what}: ${a}`);
const pointOf = (d: BrepData, v: number) => [0, 1, 2].map((k) => d.vertex.point[3 * v + k]!);
const dist = (a: number[], b: number[]) => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!);

/** Each loop's edges (ids), by face id, and whether each use starts where the last one ended. */
function loops(d: BrepData): Map<number, { edges: number[]; closed: boolean }> {
  const out = new Map<number, { edges: number[]; closed: boolean }>();
  for (let f = 0; f < rowCount(d, 'face'); f++) {
    const l = d.face.firstLoop[f]!, first = d.loop.first[l]!, n = d.loop.count[l]!, edges: number[] = [];
    let closed = true;
    const ends = (c: number) => {
      const e = d.coedge.edge[c]!, s = d.edge.start[e]!, t = d.edge.end[e]!;
      return d.coedge.orientation[c] === ORIENTATION.reversed ? [t, s] : [s, t];
    };
    for (let k = 0; k < n; k++) {
      edges.push(d.edge.id[d.coedge.edge[first + k]!]!);
      if (ends(first + k)[1] !== ends(first + (k + 1) % n)[0]) closed = false;
    }
    out.set(d.face.id[f]!, { edges, closed });
  }
  return out;
}

/** The face API's self-crossings and overlaps of each face's loop, by face id. */
function troubles(d: BrepData): Map<number, number> {
  using g = new Geometry(module, new Uint8Array(d.buffer));
  const out = new Map<number, number>();
  for (let f = 0; f < rowCount(d, 'face'); f++) {
    const s = g.selfIntersectFace(f, 0);
    assert.equal(s.status, 'ok');
    out.set(d.face.id[f]!, s.crossings + s.overlaps);
  }
  return out;
}

test('cornerSplit: a vertex standing for two corners split at them, the stretch between a new edge', () => {
  const d = corners();
  assert.deepEqual(fixErrors(d), []);
  // The quads cross themselves where their edges run on past the corners.
  const before = troubles(d);
  assert.ok(before.get(3)! > 0 && before.get(4)! > 0, JSON.stringify([...before]));
  const r = splitCorners(module, d)!;
  assert.ok(r, 'split');
  assert.equal(r.split.length, 1);
  const s = r.split[0]!;
  assert.deepEqual(rounded({ ...s, tolAfter: undefined }), { vertex: 21, faces: [3, 4, 1, 2], edges: [11, 13, 14, 12],
    moved: [0.25, 0.25], tails: [0.25, 0.25, 0.25, 0.25], length: 0.5, offFaces: 0, tolerance: 1.1e-6, tolBefore: 0.3,
    tolAfter: undefined });
  // Both crossings exact: the vertices' tolerances what's left, under the uncertainty.
  assert.ok(s.tolAfter.every((x) => x < 1e-9), `${s.tolAfter}`);
  assert.equal(r.pcurvesDropped, 0);
  const m = r.model;
  assert.deepEqual(fixErrors(m), []);
  // One vertex, one edge, two uses more; the given model untouched.
  for (const [t, n] of [['vertex', 1], ['edge', 1], ['coedge', 2], ['loop', 0], ['face', 0]] as const) {
    assert.equal(rowCount(m, t), rowCount(d, t) + n, t);
  }
  assert.deepEqual(pointOf(d, row(d.vertex.id, 21)), [0, 0, 0]);
  // V at X1, the new vertex (the last row, no id yet) at X2, both at their tolerances.
  const v = row(m.vertex.id, 21), w = rowCount(m, 'vertex') - 1;
  assert.equal(m.vertex.id[w], 0);
  assert.equal(r.vertexFrom[w], -1);
  near(dist(pointOf(m, v), [-0.25, 0, 0]), 0, 1e-12, 'X1');
  near(dist(pointOf(m, w), [0.25, 0, 0]), 0, 1e-12, 'X2');
  assert.deepEqual([m.vertex.tolerance[v], m.vertex.tolerance[w]], s.tolAfter);
  // The trimmed edges' ranges (t1 and t2 lines from A1 and from the origin; s1 and s2 degree-1 B-splines, the
  // corners 2 / 2.1 of the way along their first spans and 0.1 / 2.1 along their second), each now ending at its
  // corner's vertex.
  const E = (id: number) => row(m.edge.id, id);
  const range = (id: number) => [m.edge.range[2 * E(id)]!, m.edge.range[2 * E(id) + 1]!];
  const ends = (id: number) => [m.edge.start[E(id)], m.edge.end[E(id)]];
  for (const [id, want, vs] of [[11, [0, 1.75], [-1, v]], [13, [0, 2 / 2.1], [-1, v]], [12, [0.25, 2], [w, -1]],
    [14, [1 + 0.1 / 2.1, 2], [w, -1]]] as const) {
    range(id).forEach((x, i) => near(x, want[i]!, 1e-9, `edge ${id}'s range`));
    vs.forEach((x, i) => { if (x >= 0) assert.equal(ends(id)[i], x, `edge ${id}'s end ${i}`); });
  }
  // The new edge: a line from X1 to X2 (the last edge row), used by the cap and the triangle between their edges.
  const n = rowCount(m, 'edge') - 1;
  assert.deepEqual([m.edge.id[n], m.edge.start[n], m.edge.end[n], r.edgeFrom[n]], [0, v, w, -1]);
  near(m.edge.range[2 * n + 1]! - m.edge.range[2 * n]!, 0.5, 1e-12, 'its length');
  near(m.edge.tolerance[n]!, s.tolerance, 0, 'its tolerance');
  // Each loop closed; the new edge (id 0 until healing's exit) between the cap's through edges and the triangle's
  // side lines. (Other edges' ids: corners()' order, from 60.)
  assert.deepEqual([...loops(m)], [[1, { edges: [12, 0, 11, 60, 62, 61], closed: true }],
    [2, { edges: [14, 63, 13, 0], closed: true }], [3, { edges: [11, 13, 64, 65], closed: true }],
    [4, { edges: [12, 66, 67, 14], closed: true }]]);
  // Every edge's curve ends at its vertices (its range's ends within their tolerances, at least the uncertainty).
  using g = new Geometry(module, new Uint8Array(m.buffer));
  for (let e = 0; e < rowCount(m, 'edge'); e++) {
    const q = g.evalCurve(m.edge.curve[e]!, [m.edge.range[2 * e]!, m.edge.range[2 * e + 1]!], 0).values;
    for (const [k, x] of [[0, m.edge.start[e]!], [1, m.edge.end[e]!]] as const) {
      const at = [q[3 * k]!, q[3 * k + 1]!, q[3 * k + 2]!];
      assert.ok(dist(at, pointOf(m, x)) <= Math.max(m.vertex.tolerance[x]!, 1e-6), `edge ${m.edge.id[e]}'s end ${k}`);
    }
  }
  // The through edges' uses in the quads keep p-curves at their edges' parameters, trimmed with them.
  for (const id of [11, 12]) {
    const e = E(id);
    const cs = Array.from(m.coedge.edge.keys()).filter((c) => m.coedge.edge[c] === e && m.coedge.pcurve[c]! >= 0);
    assert.equal(cs.length, 1, `edge ${id}'s use with a p-curve`);
    assert.deepEqual([m.coedge.range[2 * cs[0]!], m.coedge.range[2 * cs[0]! + 1]], range(id),
      `edge ${id}'s use's range`);
  }
  // No face crosses itself.
  assert.deepEqual([...troubles(m)], [[1, 0], [2, 0], [3, 0], [4, 0]]);
});

test('cornerSplit: the straighter joining face\'s stretches replaced, the vertices\' tolerances over the p-curves\' '
  + 'ends', () => {
  // The side edges' tolerance wide enough for the triangle's stretches (0.1 off the line) to pass too: the cap's,
  // on the line, are the ones replaced, and the new edge's tolerance stays at the uncertainty's.
  for (const triangleFirst of [false, true]) {
    const wide = splitCorners(module, corners({ tolS: 0.15, triangleFirst }))!.split[0]!;
    assert.deepEqual(wide.faces.slice(2), [1, 2], `triangle first: ${triangleFirst}`);
    near(wide.tolerance, 1.1e-6, 1e-12, 'the new edge\'s tolerance');
  }
  // The through edges' p-curves 0.01 off their curves: each vertex's tolerance reaches its trimmed use's end.
  const off = splitCorners(module, corners({ pcOff: 0.01 }))!.split[0]!;
  off.tolAfter.forEach((x, i) => near(x, 0.011, 1e-9, `vertex ${i}'s tolerance`));
});

test('cornerSplit: only where its gates hold', () => {
  // The cap's stretches past the corners bent off the line (the triangle's are off it too); the triangle's plane
  // above the new edge's line by more than the vertex's tolerance; a fifth edge at V; the corners past V's tolerance;
  // no loop in trouble; a vertex loop at V.
  for (const opts of [{ bent: true }, { lift: 0.5 }, { fifth: true }, { tolV: 0.2 }, { calm: true }, { vloop: true }]) {
    const d = corners(opts);
    assert.deepEqual(fixErrors(d), [], JSON.stringify(opts));
    assert.equal(splitCorners(module, d), undefined, JSON.stringify(opts));
  }
  // The triangle's plane above the line within the tolerance: split, the new edge's tolerance covering it.
  const r = splitCorners(module, corners({ lift: 0.2 }))!;
  assert.equal(r?.split.length, 1);
  near(r.split[0]!.offFaces, 0.2, 1e-9, 'off the triangle');
  near(r.split[0]!.tolerance, 0.22, 1e-9, 'its tolerance');
});

test('healPart\'s cornerSplit: said where asked for, off by default and by its switch, healed again as it is',
  async () => {
  const d = corners();
  const on = { fixes: { cornerSplit: true } };
  const h = await healPart(d, on, module);
  const said = h.diagnostics.filter((x) => healFix(x) === 'cornerSplit');
  assert.equal(said.length, 1);
  const x = dataOf(said[0], 'heal.cornerSplit');
  assert.deepEqual(rounded(x.split.map((s) => [s.vertex, s.faces, s.edges, s.moved, s.length])),
    [[21, [3, 4, 1, 2], [11, 13, 14, 12], [0.25, 0.25], 0.5]]);
  assert.equal(x.dropped, 0);
  assert.deepEqual(fixErrors(h.model), []);
  // The new vertex and edge given fresh ids at healing's exit.
  assert.equal(rowCount(h.model, 'vertex'), rowCount(d, 'vertex') + 1);
  assert.ok(Array.from(h.model.vertex.id).every((id) => id > 0) && Array.from(h.model.edge.id).every((id) => id > 0));
  assert.deepEqual([...troubles(h.model).values()], [0, 0, 0, 0]);
  // Off by default, and off by its switch.
  for (const options of [{}, { fixes: { cornerSplit: false } }]) {
    const off = await healPart(d, options, module);
    assert.equal(off.diagnostics.filter((y) => healFix(y) === 'cornerSplit').length, 0);
    assert.equal(rowCount(off.model, 'vertex'), rowCount(d, 'vertex'));
  }
  // Healed again: as it is with the same options, and healing it afresh gives the same.
  const again = await healPart(h.model, on, module, undefined, h.analysis);
  assert.equal(again.changed, false);
  const fresh = await healedAgain(module, h, on);
  assert.equal(rowCount(fresh.model, 'vertex'), rowCount(h.model, 'vertex'));
});

test('cornerSplit: crossings searched for only at a vertex with a joint in trouble, not at every vertex of four edges',
  () => {
  // corners(): V's four joints, its crossing faces in trouble.
  const at: CornerStats = { searched: 0 };
  splitCorners(module, corners(), undefined, 1, at);
  // (The split vertices done: the second round searches nothing at them.)
  assert.equal(at.searched, 4);
  // A grid's inner vertices pass the topology's gates but are searched none, whatever its size.
  for (const n of [3, 12]) {
    const s: CornerStats = { searched: 0 };
    assert.equal(splitCorners(module, grid(n), undefined, 1, s), undefined);
    assert.equal(s.searched, 0, `grid ${n}`);
  }
});
