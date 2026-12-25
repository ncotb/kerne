import assert from 'node:assert/strict';
import test from 'node:test';
import { BrepBuilder, type BrepData } from '@ncotb/cad-brep';
import { init } from '@ncotb/cad-geom';
import { healPart } from '../src/index.ts';
import { collapseShortEdges, dropPoleEdges } from '../src/fix/collapse.ts';
import { healFix } from '@ncotb/cad-scene';
import { dataOf, fixErrors, healedAgain, rounded } from './util.ts';
import { poleEdges } from './fixtures.ts';

const module = await init();

/**
 * On the plane z = 0, uncertainty `tol` (0.05 by default), no edge or vertex tolerances: face 1 (id 1) the square (0,
 * 0) to (10, 10) with its corner cut, A (0.03, 0) -> B (10, 0) -> C (10, 10) -> D (0, 10) -> E (0, 0.03) and back to A
 * along the cut (edge 15); face 2 (id 2) the corner triangle O (0, 0) -> A (edge 16) -> E (the cut back) -> O (edge
 * 17), 0.03 mm legs. Vertices O, A, B, C, D, E ids 101 to 106; edges AB 11, BC 12, CD 13, DE 14. `chain`: face 1's
 * bottom AB instead ten edges from A of 0.015, 0.016, ... 0.024 (ids 21 to 30, their ends vertices 31 to 40), then on
 * to B (id 11). `alone`: face 2 alone in its sheet; `item`: face 2 alone, a face item (no shell). `arc`: the cut a half
 * circle bulging away from O (chord 0.042, length 0.067). `hole`: face 1 with a hole, a circle of radius 0.005 about
 * (5, 5) from vertex 107 (id) back to it (edge 18).
 */
function cornered({ tol = 0.05, chain = false, alone = false, item = false, arc = false, hole = false } = {}):
  BrepData {
  const b = new BrepBuilder({ uncertainty: tol });
  const plane = b.addSurface({ kind: 'plane', position: { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] } });
  const vx = (x: number, y: number, id: number) => b.addVertex({ point: [x, y, 0], id });
  const O = vx(0, 0, 101), A = vx(0.03, 0, 102), B = vx(10, 0, 103), C = vx(10, 10, 104), D = vx(0, 10, 105),
    E = vx(0, 0.03, 106);
  const at = new Map([[O, [0, 0]], [A, [0.03, 0]], [B, [10, 0]], [C, [10, 10]], [D, [0, 10]], [E, [0, 0.03]]]);
  const edge = (s: number, e: number, id: number) => {
    const p = at.get(s)!, q = at.get(e)!, l = Math.hypot(q[0]! - p[0]!, q[1]! - p[1]!);
    return b.addEdge({ curve: b.addCurve({ kind: 'line', point: [p[0]!, p[1]!, 0], direction: [(q[0]! - p[0]!) / l,
      (q[1]! - p[1]!) / l, 0], magnitude: 1 }), range: [0, l], start: s, end: e, sameSense: true, id });
  };
  let bottom: number[];
  if (chain) {
    let prev = A;
    bottom = [];
    let x = 0.03;
    for (let k = 1; k <= 10; k++) {
      x += 0.015 + 0.001 * (k - 1);
      const v = vx(x, 0, 30 + k);
      at.set(v, [x, 0]);
      bottom.push(edge(prev, v, 20 + k));
      prev = v;
    }
    bottom.push(edge(prev, B, 11));
  } else bottom = [edge(A, B, 11)];
  const bc = edge(B, C, 12), cd = edge(C, D, 13), de = edge(D, E, 14);
  // (The half circle about the cut's middle from A at 0 through the side away from O to E at pi, run back.)
  const r = 0.015 * Math.SQRT2, h = Math.SQRT1_2;
  const cut = arc ? b.addEdge({ curve: b.addCurve({ kind: 'circle', position: { origin: [0.015, 0.015, 0],
    axis: [0, 0, 1], xDir: [h, -h, 0] }, radius: r }), range: [0, Math.PI], start: E, end: A, sameSense: false,
    id: 15 })
    : edge(E, A, 15);
  const oa = edge(O, A, 16), eo = edge(E, O, 17);
  const use = (e: number, orientation: 'forward' | 'reversed' = 'forward') => ({ edge: e, orientation });
  const face = (id: number, coedges: ReturnType<typeof use>[]) => ({ face: b.addFace({ surface: plane, sameSense: true,
    id, loops: [{ kind: 'edge', bound: 'outer', coedges }] }), sense: true });
  const H = hole ? vx(5.005, 5, 107) : -1;
  const holes = hole ? [{ kind: 'edge' as const, bound: 'inner' as const, coedges: [use(b.addEdge({ curve: b.addCurve({
    kind: 'circle', position: { origin: [5, 5, 0], axis: [0, 0, 1], xDir: [1, 0, 0] }, radius: 0.005 }),
    range: [0, 2 * Math.PI], start: H, end: H, sameSense: true, id: 18 }), 'reversed')] }] : [];
  const corner = [use(oa), use(cut, 'reversed'), use(eo)];
  if (item) {
    b.addItem({ kind: 'face', ref: b.addFace({ surface: plane, sameSense: true, id: 2, loops: [{ kind: 'edge',
      bound: 'outer', coedges: corner }] }), id: 2 });
    return b.finish();
  }
  const outer = { kind: 'edge' as const, bound: 'outer' as const, coedges: [...bottom.map((e) => use(e)), use(bc),
    use(cd), use(de), use(cut)] };
  const faces = [...alone ? [] : [{ face: b.addFace({ surface: plane, sameSense: true, id: 1,
    loops: [outer, ...holes] }), sense: true }], face(2, corner)];
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: b.addShell({ kind: 'open', faces }),
    sense: true }] }) });
  return b.finish();
}

const errors = (d: BrepData) => fixErrors(d).map((x) => x.message);
const rows = (xs: ArrayLike<number>, id: number) => Array.from(xs).flatMap((x, i) => x === id ? [i] : []);

/** Each loop running end to end (each coedge's end its next's start). */
function chained(d: BrepData): boolean {
  for (let l = 0; l < d.loop.kind.length; l++) {
    const ends: [number, number][] = [];
    for (let c = d.loop.first[l]!; c < d.loop.first[l]! + d.loop.count[l]!; c++) {
      const e = d.coedge.edge[c]!, rev = d.coedge.orientation[c] !== 0;
      ends.push(rev ? [d.edge.end[e]!, d.edge.start[e]!] : [d.edge.start[e]!, d.edge.end[e]!]);
    }
    for (let k = 0; k < ends.length; k++) if (ends[k]![1] !== ends[(k + 1) % ends.length]![0]) return false;
  }
  return true;
}

test('shortEdgeCollapse: a corner triangle under the tolerance collapsed to a vertex, its neighbour closed at it',
  () => {
  const d = cornered();
  assert.deepEqual(errors(d), []);
  const r = collapseShortEdges(module, d)!;
  assert.ok(r, 'found');
  // (Shortest first: the legs, 0.03, then the cut, 0.042, its vertices already one.)
  assert.deepEqual(r.collapsed.map((c) => c.edge), [16, 17, 15]);
  for (const c of r.collapsed) assert.equal(c.tolerance, 0.05);
  assert.ok(Math.abs(r.collapsed[2]!.length - 0.03 * Math.SQRT2) < 1e-12, `${r.collapsed[2]!.length}`);
  assert.equal(r.vertices, 2);
  assert.deepEqual(r.removed, [2]);
  const m = r.model;
  assert.deepEqual(errors(m), []);
  assert.ok(chained(m));
  assert.deepEqual(Array.from(m.face.id), [1]);
  assert.equal(m.loop.count[0], 4);
  // O (the cluster's lowest row) kept where it is, A and E merged into it, its tolerance reaching both (0.03 away, at
  // 0.05 each).
  assert.deepEqual(Array.from(m.vertex.id), [101, 103, 104, 105]);
  assert.deepEqual(Array.from(m.vertex.point.slice(0, 3)), [0, 0, 0]);
  assert.ok(Math.abs(m.vertex.tolerance[0]! - 0.08) < 1e-12, `${m.vertex.tolerance[0]}`);
  assert.deepEqual(Array.from(m.edge.id), [11, 12, 13, 14]);
  assert.deepEqual(Array.from(r.vertexFrom), [0, 2, 3, 4]);
  assert.deepEqual(Array.from(r.faceFrom), [0]);
});

test('shortEdgeCollapse: a face alone in its shell, or a face item, left, not removed', () => {
  for (const o of [{ alone: true }, { item: true }]) {
    const d = cornered(o);
    assert.deepEqual(errors(d), [], JSON.stringify(o));
    assert.equal(collapseShortEdges(module, d), undefined, JSON.stringify(o));
  }
});

test('shortEdgeCollapse: an arc whose chord is within the tolerance but not its length kept; a closed edge kept',
  () => {
  // (The legs collapse, O, A and E one vertex: the arc, 0.067 long, a closed edge there; face 2 a half disc.)
  const r = collapseShortEdges(module, cornered({ arc: true }))!;
  assert.ok(r, 'found');
  assert.deepEqual(r.collapsed.map((c) => c.edge), [16, 17]);
  assert.deepEqual(r.removed, []);
  const m = r.model;
  assert.deepEqual(errors(m), []);
  assert.ok(chained(m));
  const e = rows(m.edge.id, 15)[0]!;
  assert.equal(m.edge.start[e], m.edge.end[e]);
  // (A hole 0.031 around, one closed edge: not between two vertices, left; the corner as before.)
  const h = collapseShortEdges(module, cornered({ hole: true }))!;
  assert.deepEqual(h.collapsed.map((c) => c.edge), [16, 17, 15]);
  assert.deepEqual(errors(h.model), []);
  assert.equal(rows(h.model.edge.id, 18).length, 1);
  assert.equal(h.model.face.loopCount[rows(h.model.face.id, 1)[0]!], 2);
});

test('shortEdgeCollapse: edges past the tolerance left; a chain merged only within the tolerance of itself', () => {
  assert.equal(collapseShortEdges(module, cornered({ tol: 0.02 })), undefined, 'past the tolerance');
  const r = collapseShortEdges(module, cornered({ chain: true }))!;
  assert.ok(r, 'found');
  // Shortest first, each cluster no wider than 0.05: the chain's edges as {A, 31, 32, 33} (0.048 across), {34, 35, 36},
  // {37, 38, 39} (24, 27, 30 would make 0.066, 0.060, 0.069); then of the legs only EO ({O, E}): OA and the cut would
  // put O 0.078 from 33. No face removed: face 2 left a lens of OA and the cut between O and A.
  assert.deepEqual(r.collapsed.map((c) => c.edge), [21, 22, 23, 25, 26, 28, 29, 17]);
  assert.equal(r.vertices, 8);
  assert.deepEqual(r.removed, []);
  const m = r.model;
  assert.deepEqual(errors(m), []);
  assert.ok(chained(m));
  assert.deepEqual(Array.from(m.vertex.id).sort((a, b) => a - b), [34, 37, 40, 101, 102, 103, 104, 105]);
  const f2 = rows(m.face.id, 2)[0]!;
  assert.equal(m.loop.count[m.face.firstLoop[f2]!], 2);
  });

test('shortEdgeCollapse in healPart: off by default, its diagnostic on, healing again, and off again', async () => {
  const d = cornered();
  const plain = await healPart(d, {}, module);
  assert.equal(plain.diagnostics.find((x) => healFix(x) === 'shortEdgeCollapse'), undefined);
  assert.deepEqual(Array.from(plain.model.face.id), [1, 2]);
  const on = { fixes: { shortEdgeCollapse: true } };
  const r = await healPart(d, on, module);
  const said = r.diagnostics.filter((x) => healFix(x) === 'shortEdgeCollapse');
  assert.equal(said.length, 1);
  assert.equal(said[0]!.severity, 'warning');
  assert.deepEqual(rounded(dataOf(said[0], 'heal.shortEdgeCollapse'), 2), { collapsed: [{ edge: 16, length: 0.03 },
    { edge: 17, length: 0.03 }, { edge: 15, length: 0.042 }], vertices: 2, removed: [2] });
  assert.deepEqual(Array.from(r.model.face.id), [1]);
  assert.deepEqual(errors(r.model), []);
  const again = await healPart(r.model, on, module, undefined, r.analysis);
  assert.equal(again.changed, false);
  // With the fix off: the healed model healed so, the face still gone.
  const back = await healedAgain(module, r, {});
  assert.deepEqual(Array.from(back.model.face.id), [1]);
});

/** Face id's loop as [edge id, start vertex id, end vertex id] per use, as it runs. */
function loopIds(d: BrepData, id: number): [number, number, number][] {
  const f = Array.from(d.face.id).indexOf(id), l = d.face.firstLoop[f]!, out: [number, number, number][] = [];
  for (let c = d.loop.first[l]!; c < d.loop.first[l]! + d.loop.count[l]!; c++) {
    const e = d.coedge.edge[c]!, rev = d.coedge.orientation[c] !== 0;
    out.push([d.edge.id[e]!, d.vertex.id[rev ? d.edge.end[e]! : d.edge.start[e]!]!,
      d.vertex.id[rev ? d.edge.start[e]! : d.edge.end[e]!]!]);
  }
  return out;
}

test('poleEdgeDrop: an edge on a curve that is one point at the pole dropped, its two vertices merged', () => {
  const d = poleEdges();
  const r = dropPoleEdges(module, d)!;
  assert.ok(r, 'dropped');
  assert.deepEqual(r.collapsed.map((c) => [c.edge, c.length]), [[15, 0]]);
  assert.equal(r.vertices, 1);
  assert.deepEqual(r.removed, []);
  const m = r.model;
  assert.deepEqual(fixErrors(m), []);
  assert.deepEqual(Array.from(m.vertex.id), [5, 6, 7]);
  assert.deepEqual(Array.from(m.edge.id), [11, 12, 13, 14]);
  // Each half closed through the one pole vertex, its loop chained.
  assert.deepEqual(loopIds(m, 1), [[11, 5, 6], [13, 6, 7], [14, 7, 5]]);
  assert.deepEqual(loopIds(m, 2), [[12, 6, 5], [14, 5, 7], [13, 7, 6]]);
  assert.deepEqual(Array.from(r.vertexFrom), [0, 1, 2]);
  assert.deepEqual(Array.from(r.edgeFrom), [0, 1, 2, 3]);
});

test('poleEdgeDrop: a closed edge at the pole dropped with no vertex merged; one off the pole left', () => {
  const r = dropPoleEdges(module, poleEdges({ one: true }))!;
  assert.ok(r, 'closed edge');
  assert.deepEqual(r.collapsed.map((c) => c.edge), [15]);
  assert.equal(r.vertices, 0);
  assert.deepEqual(loopIds(r.model, 1), [[11, 5, 6], [13, 6, 7], [14, 7, 5]]);
  // (A curve that is one point, 0.05 mm off the pole at 0.01: shortEdgeCollapse's, not this fix's.)
  assert.equal(dropPoleEdges(module, poleEdges({ off: 0.05 })), undefined);
  assert.deepEqual(collapseShortEdges(module, poleEdges({ off: 0.05 }))?.collapsed.map((c) => c.edge), [15]);
  // Within the tolerance of it, dropped.
  assert.deepEqual(dropPoleEdges(module, poleEdges({ off: 0.005 }))?.collapsed.map((c) => c.edge), [15]);
  // At the pole of one of its faces but not of the other (a plane there): left.
  assert.equal(dropPoleEdges(module, poleEdges({ flat: true })), undefined);
  // An edge no face uses: no face's pole it's at, left.
  assert.deepEqual(dropPoleEdges(module, poleEdges({ loose: true }))?.collapsed.map((c) => c.edge), [15]);
});

test('poleEdgeDrop in healPart: on by default, said, off by its switch, healed again as it is', async () => {
  const d = poleEdges();
  const h = await healPart(d, {}, module);
  const said = h.diagnostics.filter((x) => healFix(x) === 'poleEdgeDrop');
  assert.equal(said.length, 1);
  assert.deepEqual(dataOf(said[0], 'heal.poleEdgeDrop'), { dropped: [{ edge: 15, length: 0 }], vertices: 1,
    removed: [] });
  assert.deepEqual(fixErrors(h.model), []);
  assert.ok(!Array.from(h.model.edge.id).includes(15));
  const off = await healPart(d, { fixes: { poleEdgeDrop: false } }, module);
  assert.equal(off.diagnostics.filter((x) => healFix(x) === 'poleEdgeDrop').length, 0);
  assert.ok(Array.from(off.model.edge.id).includes(15));
  const again = await healPart(h.model, {}, module, undefined, h.analysis);
  assert.equal(again.changed, false);
  const fresh = await healedAgain(module, h, {});
  assert.equal(fresh.diagnostics.filter((x) => healFix(x) === 'poleEdgeDrop').length, 0);
});
