// Oracle.judgeMesh (oracle.h's judgeFace): meshes of a cylinder and a hemisphere judged, against their sagitta and
// facet angles in closed form and against a reference judge written here from the contract, the feet and normals of
// both surfaces in closed form (a point's foot on a cylinder or a sphere is along its radius).
import assert from 'node:assert/strict';
import test from 'node:test';
import { type BrepData, BrepBuilder, type Loop } from '@ncotb/cad-brep';
import { cone, seamCylinder, spheres } from '../../cad-brep/test/models.ts';
import { init, type JudgedMesh, Oracle, OracleError } from '../src/index.ts';

const module = await init();
type V = [number, number, number];
const sub = (a: V, b: V): V => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: V, b: V): V => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (s: number, a: V): V => [s * a[0], s * a[1], s * a[2]];
const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: V) => Math.sqrt(dot(a, a));

/** A mesh of absolute points, positions as float32 relative to `origin`, one face. */
function meshOf(points: V[], tris: number[][], id: number | null, origin: V = [0.5, -0.25, 1]): JudgedMesh {
  const positions = new Float32Array(points.flatMap((p) => sub(p, origin)));
  return { origin, positions, indices: Uint32Array.from(tris.flat()),
    faces: [{ entityId: id, start: 0, count: 3 * tris.length }] };
}

/** `m` with its positions relative to `origin` (rounded to float32 there), the same points as near as that allows. */
function shifted(m: JudgedMesh, origin: V): JudgedMesh {
  const positions = new Float32Array(m.positions.length);
  for (let i = 0; i < positions.length; i++) positions[i] = m.positions[i]! + m.origin[i % 3]! - origin[i % 3]!;
  return { ...m, origin, positions };
}

/** The points as the judge reads them: float32 relative to the origin, plus the origin. */
const read = (m: JudgedMesh, v: number): V => [m.positions[3 * v]! + m.origin[0]!, m.positions[3 * v + 1]!
  + m.origin[1]!, m.positions[3 * v + 2]! + m.origin[2]!];

/** The fixtures' part tolerance: their models give no uncertainty, so cad-geom's Tolerances::part default. */
const PART_TOL = 1e-5;

/** x's foot on the surface: x moved its distance along the surface's normal there, whichever way lands on it. */
function footOn(surface: (x: V) => { distance: number; normal: V | null }, x: V): V {
  const f = surface(x);
  if (!f.normal || f.distance === 0) return x;
  const a = sub(x, mul(f.distance, f.normal)), b = add(x, mul(f.distance, f.normal));
  return surface(a).distance <= surface(b).distance ? a : b;
}

/**
 * The contract's judge (oracle.h's FaceJudgement), on a surface whose foot and normal are given in closed form
 * (`normal` null at a singularity): interior vertices (`interior`, known from how the test built the mesh), every
 * side's middle and every centroid for the distance; corners, middles and centroid for the angle, a triangle thinner
 * than `floor` only where turned past pi / 2, one with a corner at a singularity not at all; the facet from the corners
 * as allowed, each within `allow` of the surface (by its index; the part's tolerance, 1e-5, unless given) taken at its
 * foot.
 */
function reference(m: JudgedMesh, interior: Set<number>, surface: (x: V) => { distance: number; normal: V | null },
  sense: number, floor: number, allow: (v: number) => number = () => PART_TOL) {
  let deviation = 0, angle = 0;
  const ix = m.indices;
  for (const v of interior) deviation = Math.max(deviation, surface(read(m, v)).distance);
  for (let t = 0; t < ix.length / 3; t++) {
    const c = [0, 1, 2].map((i) => read(m, ix[3 * t + i]!));
    const mids = [mul(0.5, add(c[0]!, c[1]!)), mul(0.5, add(c[1]!, c[2]!)), mul(0.5, add(c[2]!, c[0]!))];
    const centroid = mul(1 / 3, add(add(c[0]!, c[1]!), c[2]!));
    for (const x of [...mids, centroid]) deviation = Math.max(deviation, surface(x).distance);
    if (c.some((x) => surface(x).normal === null)) continue;
    const q = [0, 1, 2].map((i) => {
      const x = c[i]!, f = surface(x);
      return f.distance <= allow(ix[3 * t + i]!) ? footOn(surface, x) : x;
    });
    const twice = len(cross(sub(c[1]!, c[0]!), sub(c[2]!, c[0]!))), n = cross(sub(q[1]!, q[0]!), sub(q[2]!, q[0]!));
    const longest = Math.max(len(sub(c[1]!, c[0]!)), len(sub(c[2]!, c[1]!)), len(sub(c[0]!, c[2]!)));
    const thin = twice / longest < floor;
    for (const x of [...c, ...mids, centroid]) {
      const N = surface(x).normal;
      if (!N) continue;
      const a = Math.acos(Math.max(-1, Math.min(1, sense * dot(mul(1 / len(n), n), N))));
      if (!(thin && a <= Math.PI / 2)) angle = Math.max(angle, a);
    }
  }
  return { deviation, angle };
}

const R = 2, H = 5;
/** seamCylinder's side (face id 9, radius 2, z from 0 to 5, outward), the axis z: a point's foot along its radius. */
const onCylinder = (x: V) => {
  const r = Math.hypot(x[0], x[1]);
  return { distance: Math.abs(r - R), normal: [x[0] / r, x[1] / r, 0] as V };
};

/**
 * seamCylinder's side meshed by n chords round and m rows up, the seam's vertices shared (the mesh closed round),
 * wound outward unless `inward`: the rows' vertices inside the mesh are the interior ones (the top and bottom rings
 * its boundary). `move` displaces vertices radially (by index).
 */
function cylinderMesh(n: number, m: number, opts: { inward?: boolean; move?: Map<number, number>;
  extra?: { points: V[]; tris: number[][] } } = {}) {
  const points: V[] = [], tris: number[][] = [], interior = new Set<number>();
  const at = (i: number, j: number) => j * n + (i % n);
  for (let j = 0; j <= m; j++)
    for (let i = 0; i < n; i++) {
      const th = (2 * Math.PI * i) / n, r = R + (opts.move?.get(at(i, j)) ?? 0);
      points.push([r * Math.cos(th), r * Math.sin(th), (H * j) / m]);
      if (j > 0 && j < m) interior.add(at(i, j));
    }
  for (let j = 0; j < m; j++)
    for (let i = 0; i < n; i++) {
      const q = [at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)];
      tris.push([q[0]!, q[1]!, q[2]!], [q[0]!, q[2]!, q[3]!]);
    }
  if (opts.extra) {
    const base = points.length;
    points.push(...opts.extra.points);
    for (const t of opts.extra.tris) tris.push(t.map((k) => k + base));
  }
  if (opts.inward) for (const t of tris) t.reverse();
  return { mesh: meshOf(points, tris, 9), interior, sides: n * (m + 1) + 2 * n * m, triangles: 2 * n * m,
    vertices: n * (m + 1) };
}

const near = (a: number, b: number, tol: number, what = '') => assert.ok(Math.abs(a - b) <= tol, `${what} ${a} ${b}`);
const floorOf = (deflection: number) => Math.max(1e-5, 0.1 * deflection);

test('judgeMesh: a cylinder\'s chords, the sagitta r(1 - cos(pi / n)) and the corners\' normals pi / n off the '
  + 'facets\', as the reference judge has them; wound inward pi (a ring chord\'s middle has the facet\'s normal '
  + 'exactly reversed); the face\'s sense turning both', () => {
  const d = seamCylinder().finish();
  using o = new Oracle(module, d.buffer);
  for (const n of [12, 24, 50]) {
    const { mesh, interior } = cylinderMesh(n, 3);
    const j = o.judgeMesh(mesh, 0.1);
    assert.deepEqual([...j.entityId], [9]);
    near(j.deviation[0]!, R * (1 - Math.cos(Math.PI / n)), 2e-6, `n ${n}`);
    near(j.normalAngle[0]!, Math.PI / n, 2e-6, `n ${n}`);
    const ref = reference(mesh, interior, onCylinder, 1, floorOf(0.1));
    near(j.deviation[0]!, ref.deviation, 1e-6), near(j.normalAngle[0]!, ref.angle, 1e-6);
    const inward = o.judgeMesh(cylinderMesh(n, 3, { inward: true }).mesh, 0.1);
    near(inward.normalAngle[0]!, Math.PI, 1e-3, `inward n ${n}`);
    near(inward.deviation[0]!, j.deviation[0]!, 1e-9);
  }
  // The face against its surface's normal: wound inward it's the one wound right.
  const turned = seamCylinder().finish();
  turned.face.sameSense[0] = 0;
  using t = new Oracle(module, turned.buffer);
  near(t.judgeMesh(cylinderMesh(24, 3, { inward: true }).mesh, 0.1).normalAngle[0]!, Math.PI / 24, 2e-6);
  near(t.judgeMesh(cylinderMesh(24, 3).mesh, 0.1).normalAngle[0]!, Math.PI, 1e-3);
});

test('judgeMesh: a vertex inside the mesh moved 0.05 off counts its distance; one on its boundary only seeds (its '
  + 'sides\' middles about half as far)', () => {
  const d = seamCylinder().finish();
  using o = new Oracle(module, d.buffer);
  const n = 24, m = 3, sag = R * (1 - Math.cos(Math.PI / n));
  const inside = cylinderMesh(n, m, { move: new Map([[n + 5, 0.05]]) });
  const ji = o.judgeMesh(inside.mesh, 0.1);
  near(ji.deviation[0]!, 0.05, 1e-6);
  near(ji.deviation[0]!, reference(inside.mesh, inside.interior, onCylinder, 1, floorOf(0.1)).deviation, 1e-6);
  const edge = cylinderMesh(n, m, { move: new Map([[5, 0.05]]) });
  const je = o.judgeMesh(edge.mesh, 0.1);
  near(je.deviation[0]!, reference(edge.mesh, edge.interior, onCylinder, 1, floorOf(0.1)).deviation, 1e-6);
  assert.ok(je.deviation[0]! < 0.025 + sag && je.deviation[0]! > 0.024, `${je.deviation[0]}`);
});

test('judgeMesh: each side\'s middle sampled once (shared by its two triangles), each vertex and centroid once; the '
  + 'boundary test three steps a triangle; most feet found locally', () => {
  const d = seamCylinder().finish();
  using o = new Oracle(module, d.buffer);
  for (const [n, m] of [[24, 3], [40, 7]] as const) {
    const c = cylinderMesh(n, m);
    const j = o.judgeMesh(c.mesh, 0.1);
    assert.equal(j.samples, c.vertices + c.sides + c.triangles, `${n} x ${m}`);
    assert.equal(j.boundaryWork, 3 * c.triangles);
    // (One global search to start; the rest local, within the deflection.)
    assert.equal(j.global, 1, `${n} x ${m}`);
    assert.equal(j.local, j.samples - 1);
    // At half the sagitta, the middles past it found again globally (one a chord round each row), each in a window
    // round its seed first: the same values.
    const fine = o.judgeMesh(c.mesh, R * (1 - Math.cos(Math.PI / n)) / 2);
    assert.ok(fine.global > n * (m + 1), `${fine.global}`);
    assert.equal(fine.windowed, fine.global - 1);
    assert.equal(j.windowed, 0);
    near(fine.deviation[0]!, j.deviation[0]!, 1e-9), near(fine.normalAngle[0]!, j.normalAngle[0]!, 1e-9);
  }
});

test('judgeMesh: the triangles in any order, the vertices still reached across the mesh: one search over the domain '
  + 'for a connected mesh, one for each of two pieces', () => {
  const d = seamCylinder().finish();
  using o = new Oracle(module, d.buffer);
  const c = cylinderMesh(24, 5);
  const ix = c.mesh.indices, t = ix.length / 3;
  // (Every 7th triangle in turn, 7 prime to the count: neighbours far apart in the order.)
  const order = Array.from({ length: t }, (_, k) => (7 * k) % t);
  const shuffled = { ...c.mesh, indices: Uint32Array.from(order.flatMap((k) => [ix[3 * k]!, ix[3 * k + 1]!,
    ix[3 * k + 2]!])) };
  const j = o.judgeMesh(shuffled, 0.1), ref = o.judgeMesh(c.mesh, 0.1);
  assert.equal(j.global, 1);
  assert.equal(j.samples, ref.samples);
  near(j.deviation[0]!, ref.deviation[0]!, 1e-12), near(j.normalAngle[0]!, ref.normalAngle[0]!, 1e-12);
  // Its bottom row and its top row alone: two pieces.
  const rows = Uint32Array.from([...ix.subarray(0, 3 * 48), ...ix.subarray(3 * 4 * 48)]);
  const two = { ...c.mesh, indices: rows, faces: [{ entityId: 9, start: 0, count: rows.length }] };
  assert.equal(o.judgeMesh(two, 0.1).global, 2);
});

test('judgeMesh: samples far outside the surface (its middle ring 5 radii out, the deflection past that) found by '
  + 'damped local feet: a neighbour\'s foot as the seed, the full Newton step overshoots', () => {
  using o = new Oracle(module, seamCylinder().finish().buffer);
  const n = 24, points: V[] = [], tris: number[][] = [];
  const at = (i: number, j: number) => j * n + (i % n);
  for (let j = 0; j <= 2; j++)
    for (let i = 0; i < n; i++) {
      const th = (2 * Math.PI * i) / n, r = R + (j === 1 ? 4 * R : 0);
      points.push([r * Math.cos(th), r * Math.sin(th), (H * j) / 2]);
    }
  for (let j = 0; j < 2; j++)
    for (let i = 0; i < n; i++) tris.push([at(i, j), at(i + 1, j), at(i + 1, j + 1)], [at(i, j), at(i + 1, j + 1),
      at(i, j + 1)]);
  const j = o.judgeMesh(meshOf(points, tris, 9), 50);
  near(j.deviation[0]!, 4 * R, 1e-5);
  assert.equal(j.global, 1);
  // (Undamped, half the samples stall and are searched in windows.)
  assert.ok(j.windowed < j.samples / 4, `${j.windowed} of ${j.samples}`);
});

/**
 * A frustum as a revolution of a segment about z, from radius 2 at z = 0 to 3 at z = 5, face id 3: periodic in u and
 * searched by branch and bound (not in closed form, as an elementary surface is).
 */
function frustum(): BrepData {
  const b = new BrepBuilder(), Z: V = [0, 0, 1];
  const s = Math.hypot(1, 5);
  const line = b.addCurve({ kind: 'line', point: [2, 0, 0], direction: [1 / s, 0, 5 / s], magnitude: s });
  const surface = b.addSurface({ kind: 'revolution', curve: line, axisOrigin: [0, 0, 0], axisDirection: Z });
  const ring = (r: number, z: number) => {
    const p = b.addVertex({ point: [r, 0, z] });
    const c = b.addCurve({ kind: 'circle', radius: r, position: { origin: [0, 0, z], axis: Z, xDir: [1, 0, 0] } });
    return b.addEdge({ curve: c, start: p, end: p, sameSense: true, range: [0, 2 * Math.PI] });
  };
  const loops: Loop[] = [{ kind: 'edge', bound: 'outer', coedges: [{ edge: ring(3, 5), orientation: 'reversed' }] },
    { kind: 'edge', bound: 'outer', coedges: [{ edge: ring(2, 0), orientation: 'forward' }] }];
  b.addFace({ surface, sameSense: true, loops });
  const d = b.finish();
  d.face.id[0] = 3;
  return d;
}

test('judgeMesh: a window round a failed local foot\'s seed searched with a fraction of the domain\'s work (counted '
  + 'in rectangles examined), its periodic direction included', () => {
  using o = new Oracle(module, frustum().buffer);
  const n = 24, m = 3, points: V[] = [], tris: number[][] = [];
  const at = (i: number, j: number) => j * n + (i % n);
  for (let j = 0; j <= m; j++)
    for (let i = 0; i < n; i++) {
      const th = (2 * Math.PI * i) / n, z = (5 * j) / m, r = 2 + z / 5;
      points.push([r * Math.cos(th), r * Math.sin(th), z]);
    }
  for (let j = 0; j < m; j++)
    for (let i = 0; i < n; i++) tris.push([at(i, j), at(i + 1, j), at(i + 1, j + 1)], [at(i, j), at(i + 1, j + 1),
      at(i, j + 1)]);
  // (The middles past a deflection under their chords' sagitta: each searched in a window, then over the domain.)
  const j = o.judgeMesh(meshOf(points, tris, 3), 0.005);
  assert.ok(j.windowed > 100 && j.global === j.windowed + 1, `${j.windowed} ${j.global}`);
  assert.ok(j.windowRects >= j.windowed && 4 * j.windowRects < j.globalRects, `${j.windowRects} ${j.globalRects}`);
});

test('judgeMesh: a triangle thinner than the refinement floor counts for the angle only where turned past 90 deg '
  + 'beyond its rounding',
  () => {
  const d = seamCylinder().finish();
  using o = new Oracle(module, d.buffer);
  // A sliver along the bottom ring (its corners at 1 deg apart), its middle corner 0.0009 up: about 1.6e-4 thin, its
  // facet about 60 deg off the surface's normal wound one way, 120 deg the other.
  const e = 0.5 * Math.PI / 180, sag = R * (1 - Math.cos(e)), up = sag / Math.tan(Math.PI / 3);
  const sliver = (turned: boolean) => {
    const pts: V[] = [[R * Math.cos(1), R * Math.sin(1), 1], [R * Math.cos(1 + e), R * Math.sin(1 + e), 1 + up],
      [R * Math.cos(1 + 2 * e), R * Math.sin(1 + 2 * e), 1]];
    return { points: pts, tris: [turned ? [0, 1, 2] : [0, 2, 1]] };
  };
  for (const turned of [false, true]) {
    const c = cylinderMesh(24, 3, { extra: sliver(turned) });
    for (const deflection of [0.1, 1e-5]) {
      const j = o.judgeMesh(c.mesh, deflection);
      const ref = reference(c.mesh, c.interior, onCylinder, 1, floorOf(deflection));
      near(j.normalAngle[0]!, ref.angle, 1e-5, `turned ${turned} at ${deflection}`);
      const thin = deflection === 0.1;
      if (thin && !turned) near(j.normalAngle[0]!, Math.PI / 24, 2e-6, 'exempt');
      else near(j.normalAngle[0]!, turned ? 2 * Math.PI / 3 : Math.PI / 3, 0.02, `counted ${turned} ${deflection}`);
      // (The exempt sliver's seven samples skipped: corners, middles, centroid.)
      assert.equal(j.skips.thin, thin && !turned ? 7 : 0);
      assert.equal(j.skips.degenerate + j.skips.singular + j.skips.noNormal, 0);
    }
  }
  // The same slivers 1000 from the origin their positions are relative to (float32 there within 3e-5 a coordinate):
  // the rounding could put either on either side of 90 deg (its facet's error past cos 60 deg), so their samples are
  // of uncertain side, neither counted nor exempt; the rest of the mesh its own angle.
  for (const turned of [false, true]) {
    const j = o.judgeMesh(shifted(cylinderMesh(24, 3, { extra: sliver(turned) }).mesh, [1000, 0, 0]), 0.1);
    near(j.normalAngle[0]!, Math.PI / 24, 1e-3, `far ${turned}`);
    assert.equal(j.skips.uncertain, 7, `far ${turned}`);
    assert.equal(j.uncertain[0], 7);
    // (Uncertain everywhere, turned nowhere: left out of the angle and counted.)
    assert.equal(j.angleExcluded[0], 1);
    assert.equal(j.skips.thin + j.skips.degenerate + j.skips.singular + j.skips.noNormal, 0);
  }
  // A sliver at 90 deg (in the plane z = 1, across the surface's normal, its middle corner 1e-4 out), near the
  // origin: its side is its rounding's, whichever way it's wound.
  for (const wound of [[0, 1, 2], [0, 2, 1]]) {
    const out = R + 1e-4;
    const pts: V[] = [[R * Math.cos(1), R * Math.sin(1), 1], [out * Math.cos(1 + e), out * Math.sin(1 + e), 1],
      [R * Math.cos(1 + 2 * e), R * Math.sin(1 + 2 * e), 1]];
    const j = o.judgeMesh(cylinderMesh(24, 3, { extra: { points: pts, tris: [wound] } }).mesh, 0.1);
    near(j.normalAngle[0]!, Math.PI / 24, 2e-6, `90 deg ${wound}`);
    assert.equal(j.skips.uncertain, 7, `90 deg ${wound}`);
    assert.equal(j.angleExcluded[0], 1);
    assert.equal(j.skips.thin, 0);
  }
  // A sliver 1000 from its origin tilted so its facet's dot with the surface's normal (unnormalized, at its centroid,
  // from its corners as read) is a given multiple of the bound oracle.h states (each corner within 2^-24 |p| of
  // where it was meant, the products' rounding, the normal's 1e-9): within the bound its side uncertain, past it
  // counted where turned and exempt where not.
  const far = (k: number) => {
    const A: V = [R * Math.cos(1), R * Math.sin(1), 1], C: V = [R * Math.cos(1 + 2 * e), R * Math.sin(1 + 2 * e), 1];
    const make = (w: number) => {
      const B: V = [(R + 1e-4) * Math.cos(1 + e), (R + 1e-4) * Math.sin(1 + e), 1 + w];
      const m = shifted(cylinderMesh(24, 3, { extra: { points: [A, B, C], tris: [[0, 1, 2]] } }).mesh, [1000, 0, 0]);
      const v = m.positions.length / 3 - 3;
      const P = [0, 1, 2].map((i) => [0, 1, 2].map((c) => m.positions[3 * (v + i) + c]!) as V);
      const n = cross(sub(P[1]!, P[0]!), sub(P[2]!, P[0]!)), c = mul(1 / 3, add(add(read(m, v), read(m, v + 1)),
        read(m, v + 2)));
      const r = len(P[0]!) * 2 ** -24, d1 = r + len(P[1]!) * 2 ** -24, d2 = r + len(P[2]!) * 2 ** -24;
      const l1 = len(sub(P[1]!, P[0]!)), l2 = len(sub(P[2]!, P[0]!));
      const bound = d1 * l2 + l1 * d2 + d1 * d2 + 8 * 2 ** -53 * l1 * l2 + 1e-9 * len(n);
      return { m, ratio: dot(n, onCylinder(c).normal!) / bound };
    };
    // (The ratio monotonic in the lift w over this range, the sliver still thin: bisected to k.)
    let lo = -2e-3, hi = 2e-3;
    const up = make(hi).ratio > make(lo).ratio;
    for (let i = 0; i < 60; i++) {
      const mid = (lo + hi) / 2;
      if ((make(mid).ratio < k) === up) lo = mid;
      else hi = mid;
    }
    const got = make(lo);
    near(got.ratio, k, 0.05, `ratio ${k}`);
    return o.judgeMesh(got.m, 0.1);
  };
  for (const k of [-1.6, -0.8, 0.8, 1.6]) {
    const j = far(k);
    assert.equal(j.skips.uncertain, Math.abs(k) < 1 ? 7 : 0, `uncertain at ${k}`);
    assert.equal(j.skips.thin, k > 1 ? 7 : 0, `exempt at ${k}`);
    if (k < -1) assert.ok(j.normalAngle[0]! > Math.PI / 2, `counted at ${k}`);
    else near(j.normalAngle[0]!, Math.PI / 24, 1e-3, `not counted at ${k}`);
  }
  // A triangle of no area (a corner given twice) skipped for the angle.
  const p: V = [R, 0, 2], q: V = [R * Math.cos(0.1), R * Math.sin(0.1), 2];
  const flat = o.judgeMesh(cylinderMesh(24, 3, { extra: { points: [p, p, q], tris: [[0, 1, 2]] } }).mesh, 0.1);
  assert.equal(flat.skips.degenerate, 1);
});

/**
 * The square [0, 4] x [0, 4] on the plane z = 0 (normal +z), face id 11: its edges' lines from corner i to i + 1
 * ((0, 0), (4, 0), (4, 4), (0, 4)), edge `tolerantEdge` (by default 0, along y = 0) of tolerance `edgeTol`, vertex 0
 * (the origin) of `vertexTol`, the others none (the part's).
 */
function planeSquare(edgeTol?: number, vertexTol?: number, tolerantEdge = 0): BrepData {
  const b = new BrepBuilder();
  const s = b.addSurface({ kind: 'plane', position: { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] } });
  const corners: V[] = [[0, 0, 0], [4, 0, 0], [4, 4, 0], [0, 4, 0]];
  const vs = corners.map((p, i) => b.addVertex({ point: p,
    ...(i === 0 && vertexTol ? { tolerance: vertexTol } : {}) }));
  const coedges = corners.map((p, i) => {
    const q = corners[(i + 1) % 4]!, d = sub(q, p);
    const line = b.addCurve({ kind: 'line', point: p, direction: mul(1 / 4, d), magnitude: 4 });
    return { edge: b.addEdge({ curve: line, start: vs[i]!, end: vs[(i + 1) % 4]!, sameSense: true, range: [0, 1],
      ...(i === tolerantEdge && edgeTol ? { tolerance: edgeTol } : {}) }), orientation: 'forward' as const };
  });
  b.addFace({ surface: s, sameSense: true, loops: [{ kind: 'edge', bound: 'outer', coedges }] });
  const d = b.finish();
  d.face.id[0] = 11;
  return d;
}
const onPlane = (x: V) => ({ distance: Math.abs(x[2]), normal: [0, 0, 1] as V });

/** planeSquare's face meshed on a grid of n x n cells, wound up, `move` displacing vertices (by (i, j)). */
function squareMesh(n: number, move: Map<string, V> = new Map()) {
  const points: V[] = [], tris: number[][] = [], interior = new Set<number>();
  const at = (i: number, j: number) => j * (n + 1) + i;
  for (let j = 0; j <= n; j++)
    for (let i = 0; i <= n; i++) {
      points.push(add([(4 * i) / n, (4 * j) / n, 0], move.get(`${i},${j}`) ?? [0, 0, 0]));
      if (i > 0 && i < n && j > 0 && j < n) interior.add(at(i, j));
    }
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) tris.push([at(i, j), at(i + 1, j), at(i + 1, j + 1)], [at(i, j), at(i + 1, j + 1),
      at(i, j + 1)]);
  return { mesh: meshOf(points, tris, 11), interior, at };
}

test('judgeMesh: the crit-angle rule\'s exclusions counted apart (angleExcluded): a turned triangle below the floor; '
  + 'a thin one with a fan\'s end off the surface by its height x tan(angle) or more, given the angle', () => {
  const d = seamCylinder().finish();
  using o = new Oracle(module, d.buffer);
  const on = (th: number, z: number, r = R): V => [r * Math.cos(th), r * Math.sin(th), z];
  // A triangle on the side, 0.004 along and 0.004 up (its longest side 0.0057, under the floor 0.01 at 0.1): wound
  // (along, up) it faces out (e_theta x e_z = e_r), the other way it's turned right over.
  const small = (turned: boolean) => ({ points: [on(1, 1), on(1 + 0.002, 1), on(1, 1.004)],
    tris: [turned ? [0, 2, 1] : [0, 1, 2]] });
  for (const turned of [false, true]) {
    const j = o.judgeMesh(cylinderMesh(24, 3, { extra: small(turned) }).mesh, 0.1);
    near(j.normalAngle[0]!, Math.PI / 24, 2e-6, `below the floor ${turned}`);
    assert.equal(j.angleExcluded[0], 1);
    // (At 1e-5 the floor is 1e-5: held to the angle, turned or not.)
    const k = o.judgeMesh(cylinderMesh(24, 3, { extra: small(turned) }).mesh, 1e-5);
    assert.equal(k.angleExcluded[0], 0);
    if (turned) assert.ok(k.normalAngle[0]! > 0.9 * Math.PI, `${k.normalAngle[0]}`);
  }
  // A sliver turned over (its corners 1 deg apart round the ring at z = 1, the middle one 0.0009 up, wound against
  // the surface), its first corner, a fan's end, moved out off the surface by `off`.
  const e = 0.5 * Math.PI / 180, angle = 0.26;
  const sliver = (off: number) => ({ points: [on(1, 1, R + off), on(1 + e, 1.0009), on(1 + 2 * e, 1)],
    tris: [[0, 1, 2]] });
  const heightOf = (p: V[]) => {
    const l = [len(sub(p[1]!, p[0]!)), len(sub(p[2]!, p[1]!)), len(sub(p[0]!, p[2]!))];
    const c = cross(sub(p[1]!, p[0]!), sub(p[2]!, p[0]!));
    return len(c) / Math.max(...l);
  };
  let loose = 0;
  for (const off of [1e-6, 5e-5, 2e-4, 1e-3]) {
    const s = sliver(off), h = heightOf(s.points);
    assert.ok(h < 0.01, `thin ${h}`);
    const isLoose = off >= h * Math.tan(angle);
    loose += isLoose ? 1 : 0;
    const c = cylinderMesh(24, 3, { extra: s }).mesh;
    const j = o.judgeMesh(c, 0.1, angle);
    assert.equal(j.angleExcluded[0], isLoose ? 1 : 0, `off ${off}, height ${h}`);
    if (isLoose) near(j.normalAngle[0]!, Math.PI / 24, 2e-6, `loose ${off}`);
    else assert.ok(j.normalAngle[0]! > Math.PI / 2, `turned ${off}: ${j.normalAngle[0]}`);
    // (Without the angle, or with 0, no corner is loose: the sliver counts.)
    for (const a of [undefined, 0]) {
      const k = o.judgeMesh(c, 0.1, a);
      assert.equal(k.angleExcluded[0], 0, `no angle ${a} at ${off}`);
      assert.ok(k.normalAngle[0]! > Math.PI / 2, `no angle ${a} at ${off}`);
    }
  }
  assert.ok(loose >= 1 && loose <= 3, `${loose}`);
});

test('judgeMesh: a corner within its edge\'s or vertex\'s tolerance of the surface taken at its foot for its facets; '
  + 'the part\'s tolerance elsewhere', () => {
  // A boundary vertex 0.3 above the plane tilts its facets (0.5 across) by about 31 deg.
  const up: V = [0, 0, 0.3];
  const cases: { what: string; edgeTol?: number; vertexTol?: number; at: string; by: V; allowed: boolean }[] = [
    { what: 'on edge 0 within its tolerance', edgeTol: 0.5, at: '4,0', by: up, allowed: true },
    { what: 'on edge 0 past its tolerance', edgeTol: 0.2, at: '4,0', by: up, allowed: false },
    { what: 'on edge 2, edge 0 tolerant', edgeTol: 0.5, at: '4,8', by: up, allowed: false },
    { what: 'at vertex 0 within its tolerance', vertexTol: 0.5, at: '0,0', by: up, allowed: true },
    { what: 'at vertex 2, vertex 0 tolerant', vertexTol: 0.5, at: '8,8', by: up, allowed: false },
    { what: 'inside, edge 0 tolerant', edgeTol: 0.5, at: '4,1', by: up, allowed: false },
    // (Inside the mesh, but moved to 0.3 from edge 0's line: an edge's tolerance is for the mesh's boundary.)
    { what: 'inside near edge 0', edgeTol: 0.5, at: '4,1', by: [0, -0.45, 0.3], allowed: false },
    { what: 'at vertex 0 past its tolerance', vertexTol: 0.2, at: '0,0', by: up, allowed: false },
    // (0.3 from the plane, within the edge's tolerance of it, but 0.67 from the edge's line: not on that edge.)
    { what: 'off edge 0 sideways', edgeTol: 0.5, at: '4,0', by: [0, -0.6, 0.3], allowed: false },
  ];
  for (const c of cases) {
    using o = new Oracle(module, planeSquare(c.edgeTol, c.vertexTol).buffer);
    const { mesh, interior, at } = squareMesh(8, new Map([[c.at, c.by]]));
    const [i, j] = c.at.split(',').map(Number) as [number, number], moved = at(i, j);
    const allow = (v: number) => v !== moved || interior.has(v) ? PART_TOL : c.allowed ? 0.5 : PART_TOL;
    const ref = reference(mesh, interior, onPlane, 1, floorOf(0.1), allow);
    const jm = o.judgeMesh(mesh, 0.1);
    near(jm.normalAngle[0]!, ref.angle, 1e-6, c.what);
    if (c.allowed) near(jm.normalAngle[0]!, 0, 1e-6, c.what);
    else assert.ok(jm.normalAngle[0]! > 0.4, `${c.what}: ${jm.normalAngle[0]}`);
    assert.equal(jm.allowed, c.allowed ? 1 : 0, c.what);
  }
  // A side's vertices inside its ends all 0.3 up, edge 2 tolerant: each allowed. The work: the four edges sampled;
  // the first corner tries edges 0 and 1 by their boxes, which don't reach it, then edge 2's box and its distance;
  // each later corner edge 2 first, the edge that held the last one, its box and its distance (one start: a line's
  // samples come nearer to its one foot from both sides); and the Newton steps that came nearer, one for each corner
  // (a line's first step is exact, a second can't come nearer) but those at a sample (the edge's 9, every 0.5 along
  // it, so i a multiple of 5: no step). A guard that took steps not coming nearer would take more.
  using o = new Oracle(module, planeSquare(0.5, undefined, 2).buffer);
  const n = 40, move = new Map<string, V>();
  for (let i = 1; i < n; i++) move.set(`${i},${n}`, up);
  const jm = o.judgeMesh(squareMesh(n, move).mesh, 0.1);
  assert.equal(jm.allowed, n - 1);
  near(jm.normalAngle[0]!, 0, 1e-6, 'side');
  const atSamples = Array.from({ length: n - 1 }, (_, k) => k + 1).filter((i) => i % 5 === 0).length;
  assert.equal(jm.allowanceWork, 4 + 4 + 2 * (n - 2) + (n - 1 - atSamples));
});

/**
 * A face on the plane z = 0 (normal +z), id 12, bounded by a cubic Bezier edge that loops (`POLES`, tolerance `tol`)
 * and the line back: the curve's speed and turn vary fast, so a corner's nearest sample can be far along it from its
 * foot.
 */
const POLES: V[] = [[-1, 0, 0], [3, 2, 0], [-3, 2, 0], [1, 0, 0]];
const bezier = (t: number): V => {
  const u = 1 - t, w = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
  return [0, 1, 2].map((c) => w.reduce((s, wi, i) => s + wi * POLES[i]![c]!, 0)) as V;
};
function loopFace(tol: number): BrepData {
  const b = new BrepBuilder();
  const position = { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] };
  const s = b.addSurface({ kind: 'plane', position });
  const v0 = b.addVertex({ point: POLES[0]! }), v1 = b.addVertex({ point: POLES[3]! });
  const curve = b.addCurve({ kind: 'bspline', degree: 3, knots: [0, 1], multiplicities: [4, 4], poles: POLES,
    closed: false, selfIntersect: true, form: 'unspecified' });
  const loop = b.addEdge({ curve, start: v0, end: v1, sameSense: true, range: [0, 1], tolerance: tol });
  const line = b.addEdge({ curve: b.addCurve({ kind: 'line', point: POLES[3]!, direction: [-1, 0, 0], magnitude: 2 }),
    start: v1, end: v0, sameSense: true, range: [0, 1] });
  b.addFace({ surface: s, sameSense: true, loops: [{ kind: 'edge', bound: 'outer', coedges: [
    { edge: loop, orientation: 'forward' }, { edge: line, orientation: 'forward' }] }] });
  const d = b.finish();
  d.face.id[0] = 12;
  return d;
}

test('judgeMesh: a corner allowed a curved edge\'s tolerance exactly where within it of the curve (its distance '
  + 'from 20,001 points along it), where Newton\'s steps from the nearest sample go astray', () => {
  const tol = 0.3;
  using o = new Oracle(module, loopFace(tol).buffer);
  const along: V[] = [];
  for (let i = 0; i <= 20000; i++) along.push(bezier(i / 20000));
  let seed = 12345, n = 0;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let i = 0; i < 600; i++) {
    // (A single triangle: the corner, and the line edge's two ends, on it.)
    const x: V = [-2.5 + 5 * rnd(), -0.5 + 2.5 * rnd(), 1e-4 + 0.5 * tol * rnd()];
    let d = Infinity;
    for (const p of along) d = Math.min(d, len(sub(p, x)));
    // (Within 2e-3 of the tolerance, where the points along it can't tell.)
    if (Math.abs(d - tol) < 2e-3) continue;
    const j = o.judgeMesh(meshOf([x, POLES[0]!, POLES[3]!], [[0, 1, 2]], 12, [0, 0, 0]), 0.1);
    assert.equal(j.allowed, d <= tol ? 1 : 0, `${x} at ${d}`);
    n += d <= tol ? 1 : 0;
  }
  assert.ok(n > 50, `${n}`);
});

/** spheres()'s hemisphere (centre (10, 0, 0), radius 1, z >= 0), its face given id 7. */
function hemisphere(): BrepData {
  const d = spheres().finish();
  d.face.id[0] = 6, d.face.id[1] = 7;
  return d;
}
const C: V = [10, 0, 0];
const onSphere = (x: V) => {
  const r = sub(x, C), l = len(r);
  // (The pole, (10, 0, 1): its normal undefined in the sphere's parameters.)
  return { distance: Math.abs(l - 1), normal: Math.hypot(r[0], r[1]) < 1e-6 ? null : mul(1 / l, r) };
};

test('judgeMesh: a hemisphere whose fan at its pole is coarse: the fan judged by distance alone, the rest as the '
  + 'reference judge has them', () => {
  using o = new Oracle(module, hemisphere().buffer);
  const n = 16, rows = [0, 10, 20, 30, 40, 50, 60].map((deg) => (deg * Math.PI) / 180);
  const points: V[] = [], tris: number[][] = [], interior = new Set<number>();
  for (let j = 0; j < rows.length; j++)
    for (let i = 0; i < n; i++) {
      const th = (2 * Math.PI * i) / n, la = rows[j]!;
      points.push(add(C, [Math.cos(la) * Math.cos(th), Math.cos(la) * Math.sin(th), Math.sin(la)]));
      if (j > 0) interior.add(j * n + i);
    }
  const pole = points.length;
  points.push(add(C, [0, 0, 1]));
  interior.add(pole);
  const at = (i: number, j: number) => j * n + (i % n);
  for (let j = 0; j + 1 < rows.length; j++)
    for (let i = 0; i < n; i++) tris.push([at(i, j), at(i + 1, j), at(i + 1, j + 1)], [at(i, j), at(i + 1, j + 1),
      at(i, j + 1)]);
  const fan = tris.length;
  for (let i = 0; i < n; i++) tris.push([at(i, rows.length - 1), at(i + 1, rows.length - 1), pole]);
  const mesh = meshOf(points, tris, 7, C);
  const j = o.judgeMesh(mesh, 0.05);
  const ref = reference(mesh, interior, onSphere, 1, floorOf(0.05));
  near(j.deviation[0]!, ref.deviation, 1e-6);
  near(j.normalAngle[0]!, ref.angle, 1e-6);
  assert.equal(j.skips.singular, n);
  // The fan's angles, were they counted: larger than the rest's.
  const fanOnly = { ...mesh, indices: mesh.indices.slice(3 * fan) };
  const withFan = reference(fanOnly, new Set(), (x) => ({ ...onSphere(x), normal: mul(1 / len(sub(x, C)),
    sub(x, C)) }), 1, 0);
  assert.ok(withFan.angle > j.normalAngle[0]! + 0.05, `${withFan.angle} ${j.normalAngle[0]}`);
});

/** cone()'s side (apex (0, 0, -1), 45 deg, up to the base circle at z = 0, its normal outward and down), id 5. */
function coneSide(): BrepData {
  const d = cone().finish();
  d.face.id[0] = 5;
  return d;
}
const onCone = (x: V) => {
  // (The nappe the face is on, h >= 0: a point's foot along the normal to the generator in its axial plane.)
  const rho = Math.hypot(x[0], x[1]), h = x[2] + 1;
  return { distance: Math.abs(rho - h) / Math.SQRT2,
    normal: rho < 1e-6 ? null : [x[0] / rho / Math.SQRT2, x[1] / rho / Math.SQRT2, -Math.SQRT1_2] as V };
};

test('judgeMesh: a cone meshed down to its apex, the apex reached from a neighbour\'s foot: the fan at the apex '
  + 'judged by distance alone (no foot taken across the apex onto the other nappe)', () => {
  using o = new Oracle(module, coneSide().buffer);
  const n = 12, rows = [0, 0.25, 0.5, 0.75];
  const points: V[] = [], tris: number[][] = [], interior = new Set<number>();
  for (let j = 0; j < rows.length; j++)
    for (let i = 0; i < n; i++) {
      const th = (2 * Math.PI * i) / n, r = 1 - rows[j]!;
      points.push([r * Math.cos(th), r * Math.sin(th), -rows[j]!]);
      if (j > 0) interior.add(j * n + i);
    }
  // (The apex vertex a float32 rounding past the apex, as a mesh's is: within the tolerance of the singular point.)
  const apex = points.length;
  points.push([0, 0, -1 - 2e-6]);
  interior.add(apex);
  const at = (i: number, j: number) => j * n + (i % n);
  // (Wound outward and down: down the rows, round counter-clockwise seen from above.)
  for (let j = 0; j + 1 < rows.length; j++)
    for (let i = 0; i < n; i++) tris.push([at(i, j), at(i + 1, j + 1), at(i + 1, j)], [at(i, j), at(i, j + 1),
      at(i + 1, j + 1)]);
  for (let i = 0; i < n; i++) tris.push([at(i, rows.length - 1), apex, at(i + 1, rows.length - 1)]);
  const mesh = meshOf(points, tris, 5, [0, 0, -0.5]);
  const ref = reference(mesh, interior, onCone, 1, floorOf(0.05));
  assert.ok(ref.angle < 0.6, `the reference's angle ${ref.angle}`);
  const j = o.judgeMesh(mesh, 0.05);
  near(j.deviation[0]!, ref.deviation, 1e-6);
  near(j.normalAngle[0]!, ref.angle, 1e-6);
  assert.equal(j.skips.singular, n);
});

/** cone()'s face with half-angle `a`: radius 1 at z = 0, the apex at z = -1 / tan a, its sense given; id 5. */
function coneOf(a: number, sameSense: boolean): BrepData {
  const b = new BrepBuilder();
  const position = { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] };
  const h = 1 / Math.tan(a), L = Math.hypot(1, h);
  const surface = b.addSurface({ kind: 'cone', position, radius: 1, semiAngle: a });
  const base = b.addCurve({ kind: 'circle', position, radius: 1 });
  const seam = b.addCurve({ kind: 'line', point: [0, 0, -h], direction: [1 / L, 0, h / L], magnitude: L });
  const pApex = b.addCurve({ kind: 'line', point: [0, -h], direction: [1, 0], magnitude: 1 });
  const vb = b.addVertex({ point: [1, 0, 0] }), va = b.addVertex({ point: [0, 0, -h] });
  const eBase = b.addEdge({ curve: base, start: vb, end: vb, sameSense: true });
  const eSeam = b.addEdge({ curve: seam, start: va, end: vb, sameSense: true });
  const eApex = b.addEdge({ start: va, end: va, sameSense: true, degenerate: true, tolerance: 1e-7 });
  const face = b.addFace({ surface, sameSense, loops: [{ kind: 'edge', bound: 'outer', sense: true, coedges: [
    { edge: eApex, orientation: 'forward', pcurve: pApex, range: [0, 2 * Math.PI] },
    { edge: eSeam, orientation: 'forward' }, { edge: eBase, orientation: 'reversed' },
    { edge: eSeam, orientation: 'reversed' }] }] });
  const shell = b.addShell({ kind: 'open', faces: [{ face, sense: true }] });
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: shell, sense: true }] }) });
  const d = b.finish();
  d.face.id[0] = 5;
  return d;
}

test('judgeMesh: samples on a cone\'s axis near its apex, as near the other nappe as the face\'s own: their feet on '
  + 'the face\'s side of the apex, the facet against the face\'s normal', () => {
  // A cap of two triangles across a ring (1 - z round the axis, z of the way to the apex), their shared side's middle
  // on the axis: its facet's normal along the axis, pi / 2 - a off the surface's normal on the face's nappe and
  // pi / 2 + a off the other's.
  for (const [a, z] of [[1.3, 0.9], [1.3, 0.97], [1.0297, 0.95]] as const)
    for (const sense of [true, false]) {
      using o = new Oracle(module, coneOf(a, sense).buffer);
      const h = 1 / Math.tan(a), r = 1 - z;
      const points: V[] = [0, 1, 2, 3].map((i) => [r * Math.cos((i * Math.PI) / 2), r * Math.sin((i * Math.PI) / 2),
        -z * h]);
      const tris = sense ? [[0, 2, 1], [0, 3, 2]] : [[0, 1, 2], [0, 2, 3]];
      const j = o.judgeMesh(meshOf(points, tris, 5), 0.1);
      near(j.normalAngle[0]!, Math.PI / 2 - a, 1e-6, `a ${a} z ${z} sense ${sense}`);
    }
});

test('judgeMesh: a symmetric triangle on a sphere, its corners 30 deg round an axis: its centroid the worst, 1 - '
  + 'cos 30 deg off (the middles less) and, wound inward, pi off (its facet\'s normal the axis); wound outward its '
  + 'corners\' 30 deg', () => {
  using o = new Oracle(module, hemisphere().buffer);
  const a = mul(1 / len([1, 0.2, 0.6]), [1, 0.2, 0.6]);
  const e1 = mul(1 / len(cross(a, [0, 0, 1])), cross(a, [0, 0, 1])), e2 = cross(a, e1), al = Math.PI / 6;
  const corners = [0, 1, 2].map((k) => {
    const ph = (2 * Math.PI * k) / 3;
    return add(C, add(mul(Math.cos(al), a), mul(Math.sin(al), add(mul(Math.cos(ph), e1), mul(Math.sin(ph), e2)))));
  });
  const out = dot(cross(sub(corners[1]!, corners[0]!), sub(corners[2]!, corners[0]!)), a) > 0;
  const tri = (outward: boolean) => meshOf(corners, [outward === out ? [0, 1, 2] : [0, 2, 1]], 7, C);
  const jo = o.judgeMesh(tri(true), 0.05), ji = o.judgeMesh(tri(false), 0.05);
  near(jo.deviation[0]!, 1 - Math.cos(al), 1e-6), near(ji.deviation[0]!, 1 - Math.cos(al), 1e-6);
  near(jo.normalAngle[0]!, al, 1e-6);
  near(ji.normalAngle[0]!, Math.PI, 1e-3);
});

test('judgeMesh: faces it can\'t judge NaN (no id, an id not in the model, no triangles); a face past the indices '
  + 'refused (faceRange)', () => {
  const d = seamCylinder().finish();
  using o = new Oracle(module, d.buffer);
  const { mesh } = cylinderMesh(12, 2);
  const faces = [{ entityId: null, start: 0, count: mesh.indices.length },
    { entityId: 12345, start: 0, count: mesh.indices.length }, { entityId: 9, start: 0, count: 0 },
    { entityId: 9, start: 0, count: mesh.indices.length }];
  const j = o.judgeMesh({ ...mesh, faces }, 0.1);
  assert.deepEqual([...j.entityId], [0, 12345, 9, 9]);
  assert.deepEqual([...j.deviation].map(Number.isNaN), [true, true, true, false]);
  assert.deepEqual([...j.normalAngle].map(Number.isNaN), [true, true, true, false]);
  // (The work summed over the faces: the one judged twice, the same.)
  const once = o.judgeMesh(mesh, 0.1), twice = o.judgeMesh({ ...mesh, faces: [faces[3]!, faces[3]!] }, 0.1);
  assert.deepEqual([j.samples, j.local, j.global, j.boundaryWork], [once.samples, once.local, once.global,
    once.boundaryWork]);
  assert.deepEqual([twice.samples, twice.boundaryWork], [2 * once.samples, 2 * once.boundaryWork]);
  // A face with no id isn't the model's face 0's.
  const zero = seamCylinder().finish();
  zero.face.id[0] = 0;
  using z = new Oracle(module, zero.buffer);
  assert.ok(Number.isNaN(z.judgeMesh({ ...mesh, faces: [faces[0]!] }, 0.1).deviation[0]));
  // A face's triangles from its own start: a triangle far off ahead of them not its.
  const far = Float32Array.from([...mesh.positions, 50, 50, 50]), nv = mesh.positions.length / 3;
  const ahead = { ...mesh, positions: far, indices: Uint32Array.from([0, 1, nv, ...mesh.indices]),
    faces: [{ entityId: 9, start: 3, count: mesh.indices.length }] };
  assert.equal(o.judgeMesh(ahead, 0.1).deviation[0], once.deviation[0]);
  assert.throws(() => o.judgeMesh({ ...mesh, faces: [{ entityId: 9, start: 3, count: mesh.indices.length }] }, 0.1),
    (e) => e instanceof OracleError && e.code === 'faceRange' && e.data.face === 0);
});
