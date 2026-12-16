// The reference area oracle on the B-rep model (reference/area-model.ts), the one cad-oracle is judged by: faces whose
// areas are known in closed form, and its limits where they show.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { BrepBuilder, curveEvaluator, decode, openBrep, rowCount } from '@ncotb/cad-brep';
import { modelFaceArea, referenceAreas, sampledEdgeParams, sampledParam } from './reference/area-model.ts';

test('the oracle on a thin cone to its apex, the apex vertex a little off the axis (its points miss by more)',
  async () => {
  // A cone of radius 0.3 at v = 0 and semi-angle 0.5 degrees (its apex 34.4 from the origin), a face from the apex
  // to an arc of 2 radians of the circle at v = 0, the apex vertex 3e-9 off the axis: its area r^2 / (2 sin a) * 2.
  const r = 0.3, a = 0.5 * Math.PI / 180, apex = -r / Math.tan(a), du = 2;
  const b = new BrepBuilder();
  const position = { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] };
  const cone = b.addSurface({ kind: 'cone', position, radius: r, semiAngle: a });
  const A = b.addVertex({ point: [3e-9, 0, apex] }), B = b.addVertex({ point: [r, 0, 0] });
  const C = b.addVertex({ point: [r * Math.cos(du), r * Math.sin(du), 0] });
  const line = (p: number[], q: number[]) => b.addCurve({ kind: 'line', point: p,
    direction: q.map((x, i) => x - p[i]!), magnitude: 1 });
  const ab = b.addEdge({ curve: line([0, 0, apex], [r, 0, 0]), start: A, end: B, sameSense: true, id: 1 });
  const ac = b.addEdge({ curve: line([0, 0, apex], [r * Math.cos(du), r * Math.sin(du), 0]), start: A, end: C,
    sameSense: true, id: 2 });
  const arc = b.addEdge({ curve: b.addCurve({ kind: 'circle', position, radius: r }), start: B, end: C,
    sameSense: true, id: 3 });
  const face = (orientations: ('forward' | 'reversed')[]) => b.addFace({ surface: cone, sameSense: true, id: 9,
    loops: [{ kind: 'edge', bound: 'outer', sense: true, coedges: [{ edge: ab, orientation: orientations[0]! },
      { edge: ac, orientation: orientations[1]! }, { edge: arc, orientation: orientations[2]! }] }] });
  const f = face(['reversed', 'forward', 'reversed']);
  b.addItem({ kind: 'face', ref: f });
  const m = b.finish();
  const got = modelFaceArea(m, [...m.face.id].indexOf(9));
  const want = (r * r) / (2 * Math.sin(a)) * du;
  assert.ok(got.ok && Math.abs(got.area - want) < 1e-6 * want, JSON.stringify({ got, want }));
});

test('the oracle on a cone: an edge off it taken to its nearest points, not to the cone at its height', async () => {
  // A band of the cone of radius 2 at z = 0 and semi-angle b (70 degrees: shallow) up to z = H, its top circle moved d
  // off along the cone's normal (radius r + d cos b at height H - d sin b): its nearest points are the cone's circle at
  // H, so the area is the band's, pi (2 + r) H / cos b (the same height's is short by about d tan b times the circle's
  // length: 0.2 at d = 1e-2). The seam's line from the bottom vertex to the top one.
  const b = 70 * Math.PI / 180, H = 1, r = 2 + H * Math.tan(b), want = Math.PI * (2 + r) * H / Math.cos(b);
  for (const d of [0, 1e-3, 1e-2]) {
    const B = new BrepBuilder({ uncertainty: 1e-6 });
    const axis = { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] };
    const zt = H - d * Math.sin(b), rt = r + d * Math.cos(b), len = Math.hypot(rt - 2, zt);
    const v0 = B.addVertex({ point: [2, 0, 0] }), v1 = B.addVertex({ point: [rt, 0, zt] });
    const eb = B.addEdge({ curve: B.addCurve({ kind: 'circle', position: axis, radius: 2 }), start: v0, end: v0,
      sameSense: true, id: 1 });
    const et = B.addEdge({ curve: B.addCurve({ kind: 'circle', position: { ...axis, origin: [0, 0, zt] }, radius: rt }),
      start: v1, end: v1, sameSense: true, id: 2 });
    const es = B.addEdge({ curve: B.addCurve({ kind: 'line', point: [2, 0, 0], direction: [(rt - 2) / len, 0, zt / len],
      magnitude: 1 }), start: v0, end: v1, sameSense: true, range: [0, len], id: 3 });
    const cone = B.addSurface({ kind: 'cone', radius: 2, semiAngle: b, position: axis });
    const face = B.addFace({ surface: cone, sameSense: true, id: 9, loops: [{ kind: 'edge', bound: 'outer', sense: true,
      coedges: [{ edge: eb, orientation: 'forward' }, { edge: es, orientation: 'forward' },
        { edge: et, orientation: 'reversed' }, { edge: es, orientation: 'reversed' }] }] });
    const shell = B.addShell({ kind: 'open', faces: [{ face, sense: true }] });
    B.addItem({ kind: 'body', ref: B.addBody({ kind: 'sheet', members: [{ ref: shell, sense: true }] }) });
    const m = B.finish(), got = modelFaceArea(m, 0);
    assert.ok('area' in got && Math.abs(got.area - want) <= 1e-6 * want,
      `d ${d}: ${JSON.stringify(got)} against ${want}`);
  }
});

test('the oracle on a cone beyond its apex (the other nappe), past a semi-angle of 45 degrees too', async () => {
  // The sector between the apex and the circle at v = vb < -r / tan a (rho = r + vb tan a < 0, its points at angle
  // u + pi), over beta: area beta rho^2 / (2 sin a). Past 45 degrees a point on this nappe has its foot on the near
  // nappe's generator on that generator's own side of the apex.
  for (const [r, a, beta, vb] of [[1, Math.PI / 6, 1, -4], [1, 1.2, 1, -2], [2, Math.PI / 3, 2, -3]] as const) {
    const B = new BrepBuilder();
    const position = { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] };
    const s = B.addSurface({ kind: 'cone', radius: r, semiAngle: a, position });
    const apex = [0, 0, -r / Math.tan(a)], rho = r + vb * Math.tan(a);
    const rim = (u: number) => [rho * Math.cos(u), rho * Math.sin(u), vb];
    const A = B.addVertex({ point: apex }), P0 = B.addVertex({ point: rim(0) }), Pb = B.addVertex({ point: rim(beta) });
    const generator = (to: number[], end: number, id: number) => B.addEdge({ curve: B.addCurve({ kind: 'line',
      point: apex, direction: to.map((x, i) => x - apex[i]!), magnitude: 1 }), start: A, end, sameSense: true, id });
    const g0 = generator(rim(0), P0, 1), gb = generator(rim(beta), Pb, 2);
    const arc = B.addEdge({ curve: B.addCurve({ kind: 'circle', position: { ...position, origin: [0, 0, vb] },
      radius: -rho }), start: P0, end: Pb, sameSense: true, range: [Math.PI, Math.PI + beta], id: 3 });
    const face = B.addFace({ surface: s, sameSense: true, id: 9, loops: [{ kind: 'edge', bound: 'outer', sense: true,
      coedges: [{ edge: arc, orientation: 'forward' }, { edge: gb, orientation: 'reversed' },
        { edge: g0, orientation: 'forward' }] }] });
    const shell = B.addShell({ kind: 'open', faces: [{ face, sense: true }] });
    B.addItem({ kind: 'body', ref: B.addBody({ kind: 'sheet', members: [{ ref: shell, sense: true }] }) });
    const m = B.finish(), got = modelFaceArea(m, 0), want = beta * rho * rho / (2 * Math.sin(a));
    assert.ok('area' in got && Math.abs(got.area - want) <= 1e-6 * want, `${r} ${a} ${vb}: ${JSON.stringify(got)} `
      + `against ${want}`);
  }
});

test('the oracle on a sphere: a face over a hemisphere flagged (its loops bound its complement alike); a loose face '
  + 'flagged', async () => {
  // A unit sphere's face (in a sheet's shell) bounded by the circle at latitude -0.5, its loop either way round: one
  // side 2 pi (1 - sin 0.5) = 3.27, trusted; the other 2 pi (1 + sin 0.5) = 9.30, over a hemisphere, flagged. As a
  // face item in no shell, either way flagged loose.
  const face = (o: 'forward' | 'reversed', loose = false) => {
    const b = new BrepBuilder();
    const z = -Math.sin(0.5), rr = Math.cos(0.5);
    const sphere = b.addSurface({ kind: 'sphere', position: { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] },
      radius: 1 });
    const v = b.addVertex({ point: [rr, 0, z] });
    const e = b.addEdge({ curve: b.addCurve({ kind: 'circle', position: { origin: [0, 0, z], axis: [0, 0, 1],
      xDir: [1, 0, 0] }, radius: rr }), start: v, end: v, sameSense: true, id: 1 });
    const f = b.addFace({ surface: sphere, sameSense: true, id: 9, loops: [{ kind: 'edge', bound: 'outer',
      sense: true, coedges: [{ edge: e, orientation: o }] }] });
    if (loose) b.addItem({ kind: 'face', ref: f });
    else {
      const shell = b.addShell({ kind: 'open', faces: [{ face: f, sense: true }] });
      b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: shell, sense: true }] }) });
    }
    const m = b.finish();
    return modelFaceArea(m, [...m.face.id].indexOf(9));
  };
  const areas = (['forward', 'reversed'] as const).map((o) => face(o));
  for (const o of ['forward', 'reversed'] as const) {
    const r = face(o, true);
    assert.ok(r.ok && r.flags.includes('loose'), JSON.stringify(r));
  }
  const small = 2 * Math.PI * (1 - Math.sin(0.5)), big = 2 * Math.PI * (1 + Math.sin(0.5));
  const byArea = [...areas].sort((x, y) => (x.ok ? x.area : 0) - (y.ok ? y.area : 0));
  assert.ok(byArea[0]!.ok && Math.abs(byArea[0]!.area - small) < 1e-6 && byArea[0]!.flags.length === 0,
    JSON.stringify(byArea[0]));
  assert.ok(byArea[1]!.ok && Math.abs(byArea[1]!.area - big) < 1e-6 && byArea[1]!.flags.includes('sphere-side'),
    JSON.stringify(byArea[1]));
});

test('trj6_k1-md-214 #10\'s cylinder #581, an edge across its closed B-spline\'s junction: measured once the '
  + 'builder splits it there, as OCCT has it (3603.0)', () => {
  const file = path.join(import.meta.dirname, '..', '..', 'cad-scene', 'test', 'data', 'trj6-junction.cbr');
  const given = openBrep(new Uint8Array(fs.readFileSync(file)));
  assert.equal(referenceAreas(given).get(581), undefined);
  // (The model given to a builder again, row by row: the canonical model's rules applied.)
  const b = new BrepBuilder(decode.part(given));
  for (let k = 0; k < rowCount(given, 'curve'); k++) b.addCurve(decode.curve(given, k));
  for (let k = 0; k < rowCount(given, 'surface'); k++) b.addSurface(decode.surface(given, k));
  for (let k = 0; k < rowCount(given, 'vertex'); k++) b.addVertex(decode.vertex(given, k));
  for (let k = 0; k < rowCount(given, 'edge'); k++) b.addEdge(decode.edge(given, k));
  for (let k = 0; k < rowCount(given, 'face'); k++) b.addFace(decode.face(given, k));
  for (let k = 0; k < rowCount(given, 'shell'); k++) b.addShell(decode.shell(given, k));
  for (let k = 0; k < rowCount(given, 'body'); k++) b.addBody(decode.body(given, k));
  for (let k = 0; k < rowCount(given, 'item'); k++) b.addItem(decode.item(given, k));
  const split = b.finish();
  assert.equal(rowCount(split, 'edge'), rowCount(given, 'edge') + 1);
  const m = referenceAreas(split).get(581);
  assert.ok(m && Math.abs(m.area - 3603.0) < 0.5, `${m?.area}`);
});

test('referenceAreas: a face the reference flags left out, a trusted one kept, faces sharing an id left out', () => {
  // A unit sphere's face bounded by the circle at latitude -0.5: forward, 2 pi (1 + sin 0.5), over a hemisphere and
  // flagged; reversed, 2 pi (1 - sin 0.5), trusted. Then the trusted one twice under one id.
  const sphereFace = (b: BrepBuilder, o: 'forward' | 'reversed', id: number) => {
    const z = -Math.sin(0.5), rr = Math.cos(0.5);
    const v = b.addVertex({ point: [rr, 0, z] });
    const e = b.addEdge({ curve: b.addCurve({ kind: 'circle', position: { origin: [0, 0, z], axis: [0, 0, 1],
      xDir: [1, 0, 0] }, radius: rr }), start: v, end: v, sameSense: true, id: 100 + id });
    const f = b.addFace({ surface: b.addSurface({ kind: 'sphere', position: { origin: [0, 0, 0], axis: [0, 0, 1],
      xDir: [1, 0, 0] }, radius: 1 }), sameSense: true, id, loops: [{ kind: 'edge', bound: 'outer', sense: true,
      coedges: [{ edge: e, orientation: o }] }] });
    const shell = b.addShell({ kind: 'open', faces: [{ face: f, sense: true }] });
    b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: shell, sense: true }] }) });
  };
  const b = new BrepBuilder();
  sphereFace(b, 'forward', 1);
  sphereFace(b, 'reversed', 2);
  const m = b.finish(), big = modelFaceArea(m, [...m.face.id].indexOf(1));
  assert.ok(big.ok && big.area > 9 && big.flags.includes('sphere-side'), JSON.stringify(big));
  const got = referenceAreas(m);
  assert.deepEqual([...got.keys()], [2]);
  assert.ok(Math.abs(got.get(2)!.area - 2 * Math.PI * (1 - Math.sin(0.5))) < 1e-6, JSON.stringify(got.get(2)));
  const twice = new BrepBuilder();
  sphereFace(twice, 'reversed', 2);
  sphereFace(twice, 'reversed', 2);
  assert.equal(referenceAreas(twice.finish()).size, 0);
});

test('sampledParam: the nearest point to its last bits, on a curve that comes back near itself (the best sample '
  + 'in another basin)', () => {
  // A Lissajous curve; at 16 samples the sample nearest p lies near t = 0.625, the nearest point near 0.2875. The
  // expectation is a dense search's, refined by golden section.
  const c = { point: (t: number) => [Math.cos(2 * Math.PI * t), Math.sin(6 * Math.PI * t), 0],
    d1: (t: number) => [-2 * Math.PI * Math.sin(2 * Math.PI * t), 6 * Math.PI * Math.cos(6 * Math.PI * t), 0] };
  const p = [-0.374, -0.831, 0];
  const dist = (t: number) => Math.hypot(c.point(t)[0]! - p[0]!, c.point(t)[1]! - p[1]!);
  let best = 0;
  for (let k = 1; k <= 100000; k++) if (dist(k / 100000) < dist(best)) best = k / 100000;
  let lo = best - 1e-5, hi = best + 1e-5;
  for (let i = 0; i < 100; i++) {
    const a = lo + (hi - lo) * 0.382, b = lo + (hi - lo) * 0.618;
    if (dist(a) < dist(b)) hi = b;
    else lo = a;
  }
  const want = (lo + hi) / 2, t = sampledParam(c, p, [0, 1], 16);
  assert.ok(Math.abs(want - 0.2875) < 1e-3 && Math.abs(t - want) < 1e-7, `${t} ${want}`);
});

test('sampledEdgeParams: a closed B-spline\'s junction at a vertex taken at the end the edge\'s sense needs', () => {
  // The unit square as a closed B-spline of degree 1, t from 0 to 4 round it, its junction at (0, 0) and (1, 1) at
  // t = 2: each edge between them, either way, and once round from the junction.
  const b = new BrepBuilder();
  const sq = b.addCurve({ kind: 'bspline', degree: 1, knots: [0, 1, 2, 3, 4], multiplicities: [2, 1, 1, 1, 2],
    poles: [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 0]], closed: true, selfIntersect: false,
    form: 'unspecified' });
  const v0 = b.addVertex({ point: [0, 0, 0] }), v2 = b.addVertex({ point: [1, 1, 0] });
  const edges: [number, number, boolean][] = [[v2, v0, true], [v0, v2, false], [v0, v2, true], [v2, v0, false],
    [v0, v0, true], [v0, v0, false]];
  for (const [k, [s, e, same]] of edges.entries()) {
    b.addEdge({ curve: sq, start: s, end: e, sameSense: same, id: k + 1 });
  }
  const d = b.finish();
  const got = edges.map((_, e) => {
    const c = curveEvaluator(d, d.edge.curve[e]!)!;
    return sampledEdgeParams(d, e, c, (q) => sampledParam(c, q, [c.range[0], c.range[1]]))!.map((t) =>
      Math.round(t * 1e9) / 1e9);
  });
  assert.deepEqual(got, [[2, 4], [4, 2], [0, 2], [2, 0], [0, 4], [4, 0]]);
});

test('sampledEdgeParams: an edge from a vertex to itself on an open curve is its whole range by its sense', () => {
  // A degree 1 B-spline from (0, 0) round three sides of the unit square to (0, 1), t from 0 to 3, its ends a unit
  // apart; one vertex at (1, 0) (t = 1).
  const b = new BrepBuilder();
  const c = b.addCurve({ kind: 'bspline', degree: 1, knots: [0, 1, 2, 3], multiplicities: [2, 1, 1, 2],
    poles: [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]], closed: false, selfIntersect: false, form: 'unspecified' });
  const v = b.addVertex({ point: [1, 0, 0] });
  b.addEdge({ curve: c, start: v, end: v, sameSense: true, id: 1 });
  b.addEdge({ curve: c, start: v, end: v, sameSense: false, id: 2 });
  const d = b.finish();
  const got = [0, 1].map((e) => {
    const ev = curveEvaluator(d, d.edge.curve[e]!)!;
    return sampledEdgeParams(d, e, ev, (q) => sampledParam(ev, q, [ev.range[0], ev.range[1]]));
  });
  assert.deepEqual(got, [[0, 3], [3, 0]]);
});
