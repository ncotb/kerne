import assert from 'node:assert/strict';
import test from 'node:test';
import { BrepBuilder, type BrepData, openAnalysis, rowCount, validateBrep } from '@ncotb/cad-brep';
import { Geometry, init } from '@ncotb/cad-geom';
import { healPart } from '../src/index.ts';
import { type BoundsOptions, boundsPasses, BOUNDS_PASSES, faceBounds, faceWinding, facesBeside, senseLoops }
  from '../src/fix/sense.ts';
import { type FaceMeasure, init as initOracle } from '@ncotb/cad-oracle';
import { cylinderSide, line2 } from './models.ts';
import { type Diagnostic, healFix } from '@ncotb/cad-scene';
import { freshIdsApart, healedAgain, rounded } from './util.ts';

const module = await init();
const on = { fixes: { loopSense: true } };

/**
 * Half the cylinder r 5 about z, z 0 to 10, the side y >= 0 (face 1, u 0 to pi): its loop the bottom arc A (5, 0, 0)
 * to B (-5, 0, 0) on the circle at z = 0 (edge 11), the line up to C (-5, 0, 10) (12), the top arc to D (5, 0, 10)
 * (13), the line down to A (14). `wrong`: the bottom arc's sense turned, so it runs through y < 0 (Checking_Fixture
 * #8400's). `topFree`: the top arc this face's alone too; else face 2, the half disk at z = 10 (its diameter 15),
 * shares it. `pcurve`: the bottom arc's use given the p-curve u = t, v = 0 (exact on the whole circle).
 */
function halfCylinder({ wrong = false, topFree = false, pcurve = false } = {}): BrepData {
  const b = new BrepBuilder({ uncertainty: 0.01 });
  const cyl = b.addSurface({ kind: 'cylinder', position: { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] },
    radius: 5 });
  const v = (p: number[], id: number) => b.addVertex({ point: p, id });
  const A = v([5, 0, 0], 101), B = v([-5, 0, 0], 102), C = v([-5, 0, 10], 103), D = v([5, 0, 10], 104);
  const circle = (z: number) => b.addCurve({ kind: 'circle', position: { origin: [0, 0, z], axis: [0, 0, 1],
    xDir: [1, 0, 0] }, radius: 5 });
  const line = (p: number[], d: number[]) => b.addCurve({ kind: 'line', point: p, direction: d, magnitude: 1 });
  const e11 = b.addEdge({ curve: circle(0), start: A, end: B, sameSense: !wrong, id: 11 });
  const e12 = b.addEdge({ curve: line([-5, 0, 0], [0, 0, 1]), start: B, end: C, sameSense: true, range: [0, 10],
    id: 12 });
  const e13 = b.addEdge({ curve: circle(10), start: C, end: D, sameSense: false, id: 13 });
  const e14 = b.addEdge({ curve: line([5, 0, 10], [0, 0, -1]), start: D, end: A, sameSense: true, range: [0, 10],
    id: 14 });
  const use = (edge: number, orientation: 'forward' | 'reversed' = 'forward') => ({ edge, orientation });
  const faces = [{ face: b.addFace({ surface: cyl, sameSense: true, id: 1, loops: [{ kind: 'edge', bound: 'outer',
    coedges: [{ ...use(e11), ...pcurve && { pcurve: b.addCurve({ kind: 'line', point: [0, 0], direction: [1, 0],
      magnitude: 1 }) } }, use(e12), use(e13), use(e14)] }] }), sense: true }];
  if (!topFree) {
    const plane = b.addSurface({ kind: 'plane', position: { origin: [0, 0, 10], axis: [0, 0, 1], xDir: [1, 0, 0] } });
    const e15 = b.addEdge({ curve: line([5, 0, 10], [-1, 0, 0]), start: D, end: C, sameSense: true, range: [0, 10],
      id: 15 });
    faces.push({ face: b.addFace({ surface: plane, sameSense: true, id: 2, loops: [{ kind: 'edge', bound: 'outer',
      coedges: [use(e13, 'reversed'), use(e15, 'reversed')] }] }), sense: true });
  }
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: b.addShell({ kind: 'open', faces }),
    sense: true }] }) });
  return b.finish();
}

/**
 * The sphere r 10 about the origin cut at latitude -0.2: face 1 the south cap, its loop the latitude circle (edge 21,
 * closed at V0 (10 cos 0.2, 0, -10 sin 0.2)) and the seam (edge 22, the meridian at u = 0 from the south pole up to
 * V0) used down and up; face 2 the rest, its loop the circle alone (W 1, the north pole on its side). `wrong`: the
 * cap's loop as ec_turbine-A #11034's, the circle running +u after the seam (W 2); else the circle -u then the seam
 * down and up. `free`: face 2 left out, so the circle is the cap's alone.
 */
function sphereCap({ wrong = false, free = false } = {}): BrepData {
  const b = new BrepBuilder({ uncertainty: 0.01 });
  const sphere = b.addSurface({ kind: 'sphere', position: { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] },
    radius: 10 });
  const c = Math.cos(0.2), s = Math.sin(0.2);
  const V0 = b.addVertex({ point: [10 * c, 0, -10 * s], id: 101 }), S = b.addVertex({ point: [0, 0, -10], id: 102 });
  const lat = b.addEdge({ curve: b.addCurve({ kind: 'circle', position: { origin: [0, 0, -10 * s], axis: [0, 0, 1],
    xDir: [1, 0, 0] }, radius: 10 * c }), start: V0, end: V0, sameSense: true, range: [0, 2 * Math.PI], id: 21 });
  // (The meridian in the plane y = 0: (10 cos t, 0, 10 sin t), its axis -y; from the pole, t = -pi/2, up to V0.)
  const seam = b.addEdge({ curve: b.addCurve({ kind: 'circle', position: { origin: [0, 0, 0], axis: [0, -1, 0],
    xDir: [1, 0, 0] }, radius: 10 }), start: S, end: V0, sameSense: true, range: [-Math.PI / 2, -0.2], id: 22 });
  const use = (edge: number, orientation: 'forward' | 'reversed' = 'forward') => ({ edge, orientation });
  const coedges = wrong ? [use(seam, 'reversed'), use(seam), use(lat)]
    : [use(lat, 'reversed'), use(seam, 'reversed'), use(seam)];
  const faces = [{ face: b.addFace({ surface: sphere, sameSense: true, id: 1, loops: [{ kind: 'edge', bound: 'outer',
    coedges }] }), sense: true }];
  if (!free) {
    faces.push({ face: b.addFace({ surface: sphere, sameSense: true, id: 2, loops: [{ kind: 'edge', bound: 'outer',
      coedges: [use(lat)] }] }), sense: true });
  }
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: b.addShell({ kind: 'open', faces }),
    sense: true }] }) });
  return b.finish();
}

/**
 * Half the cone about z with apex at the origin, semi-angle 45 deg, r 5 at z = 5 (its origin there): the face y >= 0,
 * its loop the line from the apex to (5, 0, 5), the arc over to (-5, 0, 5), the line back down to the apex.
 */
function halfCone(): BrepData {
  const b = new BrepBuilder({ uncertainty: 0.01 });
  const cone = b.addSurface({ kind: 'cone', position: { origin: [0, 0, 5], axis: [0, 0, 1], xDir: [1, 0, 0] },
    radius: 5, semiAngle: Math.PI / 4 });
  const O = b.addVertex({ point: [0, 0, 0], id: 101 }), A = b.addVertex({ point: [5, 0, 5], id: 102 });
  const B = b.addVertex({ point: [-5, 0, 5], id: 103 }), r2 = Math.SQRT1_2;
  const up = b.addEdge({ curve: b.addCurve({ kind: 'line', point: [0, 0, 0], direction: [r2, 0, r2], magnitude: 1 }),
    start: O, end: A, sameSense: true, range: [0, 5 * Math.SQRT2], id: 11 });
  const arc = b.addEdge({ curve: b.addCurve({ kind: 'circle', position: { origin: [0, 0, 5], axis: [0, 0, 1],
    xDir: [1, 0, 0] }, radius: 5 }), start: A, end: B, sameSense: true, id: 12 });
  const down = b.addEdge({ curve: b.addCurve({ kind: 'line', point: [-5, 0, 5], direction: [r2, 0, -r2],
    magnitude: 1 }), start: B, end: O, sameSense: true, range: [0, 5 * Math.SQRT2], id: 13 });
  const use = (edge: number) => ({ edge, orientation: 'forward' as const });
  b.addItem({ kind: 'face', ref: b.addFace({ surface: cone, sameSense: true, id: 1, loops: [{ kind: 'edge',
    bound: 'outer', coedges: [use(up), use(arc), use(down)] }] }), id: 1 });
  return b.finish();
}

/** Half the sphere r 10 bounded by the whole meridian in the plane x = 0 (one closed edge, through both poles). */
function hemisphere(): BrepData {
  const b = new BrepBuilder({ uncertainty: 0.01 });
  const sphere = b.addSurface({ kind: 'sphere', position: { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] },
    radius: 10 });
  const V = b.addVertex({ point: [0, 10, 0], id: 101 });
  const e = b.addEdge({ curve: b.addCurve({ kind: 'circle', position: { origin: [0, 0, 0], axis: [1, 0, 0],
    xDir: [0, 1, 0] }, radius: 10 }), start: V, end: V, sameSense: true, range: [0, 2 * Math.PI], id: 11 });
  b.addItem({ kind: 'face', ref: b.addFace({ surface: sphere, sameSense: true, id: 1, loops: [{ kind: 'edge',
    bound: 'outer', coedges: [{ edge: e, orientation: 'forward' }] }] }), id: 1 });
  return b.finish();
}

/** loopSense's diagnostics: each code with its data (to 3 significant digits). */
const said = (r: { diagnostics: Diagnostic[] }) => r.diagnostics.filter((x) => healFix(x) === 'loopSense')
  .map((x) => ({ code: x.code, ...rounded(x.data as object) }) as Record<string, unknown>);
const face1 = { id: 1, row: 0 };
const winding = (d: BrepData, id: number) => {
  using g = new Geometry(module, new Uint8Array(d.buffer));
  return faceWinding(g, d, [...d.face.id].indexOf(id))!.w;
};

test('the windings: 0 for a half cylinder, -1 with its bottom arc the other way; 1 for a cap round its pole, 2 for '
  + 'ec_turbine-A\'s', () => {
  assert.ok(Math.abs(winding(halfCylinder(), 1)) < 1e-9);
  assert.ok(Math.abs(Math.abs(winding(halfCylinder({ wrong: true }), 1)) - 1) < 1e-9);
  assert.ok(Math.abs(winding(sphereCap(), 1)) < 1e-9, 'a cap with its seam: along the pole');
  assert.ok(Math.abs(winding(sphereCap(), 2) - 1) < 1e-9, 'the rest: once round, its pole on its side');
  assert.ok(Math.abs(winding(sphereCap({ wrong: true }), 1) - 2) < 1e-9);
  // (A half cone: once round, the step along its apex counted as it is, half a period; rounded it would cancel.)
  assert.ok(Math.abs(winding(halfCone(), 1) - 1) < 1e-9, 'a half cone: along its apex');
  assert.equal(senseLoops(module, halfCone()), undefined);
  using g = new Geometry(module, new Uint8Array(hemisphere().buffer));
  assert.equal(faceWinding(g, hemisphere(), 0), undefined, 'a meridian through the poles: not told');
});

test('a free arc the wrong way round: taken the other way, its sense turned', async () => {
  const d = halfCylinder({ wrong: true });
  const r = await healPart(d, on, module);
  assert.deepEqual(said(r), [{ code: 'heal.loopWound', face: 1, winding: -1, edge: 11 }]);
  const e = [...r.model.edge.id].indexOf(11);
  assert.equal(r.model.edge.sameSense[e], 1);
  assert.ok(Math.abs(winding(r.model, 1)) < 1e-9);
  assert.deepEqual(validateBrep(r.model).filter((x) => x.severity === 'error'), []);
  // With a p-curve on its use, mended as well.
  const p = await healPart(halfCylinder({ wrong: true, pcurve: true }), on, module);
  assert.deepEqual([said(p)[0]!.code, said(p)[0]!.edge], ['heal.loopWound', 11]);
  assert.ok(Math.abs(winding(p.model, 1)) < 1e-9);
  // On by default; and healed again with it off, still mended.
  assert.deepEqual(said(await healPart(d, {}, module)), said(r));
  const again = await healedAgain(module, r, { fixes: { loopSense: false } });
  assert.equal(again.model.edge.sameSense[[...again.model.edge.id].indexOf(11)], 1);
  assert.ok(Math.abs(winding(again.model, 1)) < 1e-9);
});

test('a cap\'s loop running the wrong way round its pole: no edge to take the other way; its loop reversed, as no '
  + 'neighbour can say (the rest of the sphere winds)', async () => {
  const r = await healPart(sphereCap({ wrong: true }), on, module);
  assert.deepEqual(said(r), [{ code: 'heal.faceLeft', fix: 'loopSense', face: 1, why: { kind: 'noEdgeAlone' } },
    { code: 'heal.loopsSettled', turned: [], reversed: [face1], alone: [face1] }]);
  // As the cap built right: the circle backwards, then the seam down and up (rows rotated: the loop's start moves).
  const uses = (d: BrepData) => {
    const f = [...d.face.id].indexOf(1), l = d.face.firstLoop[f]!;
    return Array.from({ length: d.loop.count[l]! }, (_, k) => d.loop.first[l]! + k)
      .map((c) => `${d.edge.id[d.coedge.edge[c]!]}${d.coedge.orientation[c] ? '-' : '+'}`);
  };
  assert.deepEqual(uses(r.model), ['21-', '22-', '22+']);
  assert.deepEqual(uses(sphereCap()), ['21-', '22-', '22+']);
  assert.equal(r.analysis!.face.turned[[...r.model.face.id].indexOf(1)], 4);
  // Its circle the cap's alone: a closed edge has no other arc, so still left.
  assert.deepEqual(senseLoops(module, sphereCap({ wrong: true, free: true }))!.refused.map((x) => x.face), [1]);
});

test('left: faces that bound a region, and a face two changes would each mend', async () => {
  for (const d of [halfCylinder(), sphereCap(), halfCylinder({ topFree: true })]) {
    assert.equal(senseLoops(module, d), undefined);
  }
  // A whole cylinder's side whose bottom p-curve runs in another parameter than its circle (u = 2 pi s, s in
  // [0, 1]): its (u, v) off its edge, not told (pcurveReparam's to mend), though read so it would wind 2 pi times.
  const side = cylinderSide({ bottom: { pcurve: line2([0, 0], [1, 0], 2 * Math.PI), range: [0, 1] } }).finish();
  using g = new Geometry(module, new Uint8Array(side.buffer));
  assert.equal(faceWinding(g, side, 0), undefined);
  assert.equal(senseLoops(module, side), undefined);
  // Both arcs free: taking either the other way round mends it (the other half of the cylinder, or this one).
  const r = senseLoops(module, halfCylinder({ wrong: true, topFree: true }))!;
  assert.deepEqual(r.sensed, []);
  assert.deepEqual(r.refused, [{ face: 1, why: { kind: 'edgesEach', edges: 2 } }]);
  assert.equal(rowCount(r.model, 'edge'), 4);
  assert.deepEqual(said(await healPart(halfCylinder({ wrong: true, topFree: true }), on, module)),
    [{ code: 'heal.faceLeft', fix: 'loopSense', face: 1, why: { kind: 'edgesEach', edges: 2 } }]);
});

/**
 * A can: the cylinder r 2 about z from z = 0 to 5 (face 1: the bottom circle (edge 11) forward, the seam (13) up at
 * u = 2 pi, the top circle (12) back, the seam down at u = 0), the top disk (face 2, the plane z = 5 facing +z, the top
 * circle forward) and the bottom disk (face 3, the plane z = 0 facing -z, the bottom circle back), a solid's closed
 * shell, every face's loops with its sense. `side`: the side's sense flipped ('sense'), its loop reversed ('loops'),
 * both; `bottom`: the bottom disk turned whole (sense and loop: its own loop with its sense, the shell's edge used
 * twice the same way); `alone`: the side alone in a sheet. `dome`: the top a hemisphere (face 2, the sphere r 2 about
 * (0, 0, 5): the top circle forward, then the meridian in y = 0 (edge 14) up to the pole and back down, as
 * ec_turbine-A #11034's cap), its loop reversed where `dome` is 'loops'. `twice`: in place of the disks one face (3,
 * the plane z = 0) meeting the side at both circles, a loop each, both used back (the bottom circle as the bottom disk
 * uses it, the top against the top disk's use): a neighbour sharing two edges, one each way where the side's loop is
 * reversed. `disks`: both disks' senses flipped (their loops against them); 'spline' too, each disk on a flat bilinear
 * B-spline patch (4 x 4 about the axis, its normal as the plane's). `split`: the side two bands (face 1 below, face 4
 * above, each with its own seam), parted by the circle z = 2.5 (edge 15), `side` applied to both.
 */
function can({ side = 'none', bottom = false, alone = false, dome = 'none', twice = false, disks = false,
  split = false }: {
  side?: 'none' | 'sense' | 'loops' | 'both'; bottom?: boolean; alone?: boolean; dome?: 'none' | 'built' | 'loops';
  twice?: boolean; disks?: boolean | 'spline'; split?: boolean } = {}): BrepData {
  const b = new BrepBuilder({ uncertainty: 1e-6 });
  const axis = (z: number) => ({ origin: [0, 0, z], axis: [0, 0, 1], xDir: [1, 0, 0] });
  const v0 = b.addVertex({ point: [2, 0, 0], id: 101 }), v1 = b.addVertex({ point: [2, 0, 5], id: 102 });
  const circle = (z: number) => b.addCurve({ kind: 'circle', position: axis(z), radius: 2 });
  const e11 = b.addEdge({ curve: circle(0), start: v0, end: v0, sameSense: true, range: [0, 2 * Math.PI], id: 11 });
  const e12 = b.addEdge({ curve: circle(5), start: v1, end: v1, sameSense: true, range: [0, 2 * Math.PI], id: 12 });
  const e13 = b.addEdge({ curve: b.addCurve({ kind: 'line', point: [2, 0, 0], direction: [0, 0, 1], magnitude: 1 }),
    start: v0, end: v1, sameSense: true, range: [0, 5], id: 13 });
  const use = (edge: number, o: 'forward' | 'reversed') => ({ edge, orientation: o });
  // (The patch's u along x, v along y; at z = 0 facing -z, v along -y.)
  const flat = (z: number, up: boolean) => disks === 'spline' ? b.addSurface({ kind: 'bspline', uDegree: 1, vDegree: 1,
    uKnots: [-2, 2], vKnots: [-2, 2], uMultiplicities: [2, 2], vMultiplicities: [2, 2], uClosed: false,
    vClosed: false, selfIntersect: false, form: 'unspecified',
    poles: [-2, 2].map((x) => [-2, 2].map((y) => [x, up ? y : -y, z])) })
    : b.addSurface({ kind: 'plane',
      position: up ? axis(z) : { origin: [0, 0, z], axis: [0, 0, -1], xDir: [1, 0, 0] } });
  const flip = (o: 'forward' | 'reversed') => o === 'forward' ? 'reversed' as const : 'forward' as const;
  const band = (lo: number, up: number, seam: number, id: number) => {
    let uses = [use(lo, 'forward'), use(seam, 'forward'), use(up, 'reversed'), use(seam, 'reversed')];
    if (side === 'loops' || side === 'both') uses = uses.reverse().map((u) => use(u.edge, flip(u.orientation)));
    return { face: b.addFace({ surface: b.addSurface({ kind: 'cylinder', position: axis(0), radius: 2 }),
      sameSense: side !== 'sense' && side !== 'both', id, loops: [{ kind: 'edge', bound: 'outer', coedges: uses }] }),
    sense: true };
  };
  const faces = [];
  if (split) {
    const vm = b.addVertex({ point: [2, 0, 2.5], id: 104 });
    const e15 = b.addEdge({ curve: circle(2.5), start: vm, end: vm, sameSense: true, range: [0, 2 * Math.PI], id: 15 });
    const seam = (s: number, e: number, z: number, id: number) => b.addEdge({ curve: b.addCurve({ kind: 'line',
      point: [2, 0, z], direction: [0, 0, 1], magnitude: 1 }), start: s, end: e, sameSense: true, range: [0, 2.5],
    id });
    faces.push(band(e11, e15, seam(v0, vm, 0, 16), 1), band(e15, e12, seam(vm, v1, 2.5, 17), 4));
  } else faces.push(band(e11, e12, e13, 1));
  if (twice) {
    faces.push({ face: b.addFace({ surface: b.addSurface({ kind: 'plane', position: axis(0) }), sameSense: true,
      id: 3, loops: [{ kind: 'edge', bound: 'outer', coedges: [use(e11, 'reversed')] },
        { kind: 'edge', bound: 'inner', coedges: [use(e12, 'reversed')] }] }), sense: true });
  } else if (!alone && dome !== 'none') {
    const pole = b.addVertex({ point: [0, 0, 7], id: 103 });
    const meridian = b.addEdge({ curve: b.addCurve({ kind: 'circle', position: { origin: [0, 0, 5], axis: [0, -1, 0],
      xDir: [1, 0, 0] }, radius: 2 }), start: v1, end: pole, sameSense: true, range: [0, Math.PI / 2], id: 14 });
    let cap = [use(e12, 'forward'), use(meridian, 'forward'), use(meridian, 'reversed')];
    if (dome === 'loops') cap = cap.reverse().map((u) => use(u.edge, flip(u.orientation)));
    faces.push({ face: b.addFace({ surface: b.addSurface({ kind: 'sphere', position: axis(5), radius: 2 }),
      sameSense: true, id: 2, loops: [{ kind: 'edge', bound: 'outer', coedges: cap }] }), sense: true });
  } else if (!alone) {
    faces.push({ face: b.addFace({ surface: flat(5, true), sameSense: !disks, id: 2,
      loops: [{ kind: 'edge', bound: 'outer', coedges: [use(e12, 'forward')] }] }), sense: true });
  }
  if (!alone && !twice) {
    faces.push({ face: b.addFace({ surface: flat(0, false), sameSense: !bottom !== !!disks,
      id: 3,
      loops: [{ kind: 'edge', bound: 'outer', coedges: [use(e11, bottom ? 'forward' : 'reversed')] }] }),
      sense: true });
  }
  const shell = b.addShell({ kind: alone ? 'open' : 'closed', faces });
  b.addItem({ kind: 'body', ref: b.addBody({ kind: alone ? 'sheet' : 'solid',
    members: [{ ref: shell, sense: true }] }) });
  return b.finish();
}

/**
 * A tower: `n` cylinder bands r 2 about z, band k (face id 100 + k) from z = k to k + 1 with its own seam, each loop
 * reversed (against its sense), closed by a disk below (face 1, facing -z) and above (face 2, facing +z), their loops
 * with their senses: a solid's closed shell. Only the bands beside a disk have a neighbour that counts; the next ones
 * in count once those are settled, so faceBounds settles the bands from both ends inwards, two a pass.
 */
function tower(n: number): BrepData {
  const b = new BrepBuilder({ uncertainty: 1e-6 });
  const axis = (z: number) => ({ origin: [0, 0, z], axis: [0, 0, 1], xDir: [1, 0, 0] });
  const use = (edge: number, o: 'forward' | 'reversed') => ({ edge, orientation: o });
  const vs: number[] = [], circles: number[] = [];
  for (let z = 0; z <= n; z++) {
    vs.push(b.addVertex({ point: [2, 0, z], id: 1000 + z }));
    circles.push(b.addEdge({ curve: b.addCurve({ kind: 'circle', position: axis(z), radius: 2 }), start: vs[z]!,
      end: vs[z]!, sameSense: true, range: [0, 2 * Math.PI], id: 2000 + z }));
  }
  const faces = [];
  for (let k = 0; k < n; k++) {
    const seam = b.addEdge({ curve: b.addCurve({ kind: 'line', point: [2, 0, k], direction: [0, 0, 1], magnitude: 1 }),
      start: vs[k]!, end: vs[k + 1]!, sameSense: true, range: [0, 1], id: 3000 + k });
    // (As built: the lower circle forward, the seam up, the upper circle back, the seam down; here reversed.)
    const uses = [use(seam, 'forward'), use(circles[k + 1]!, 'forward'), use(seam, 'reversed'),
      use(circles[k]!, 'reversed')];
    faces.push({ face: b.addFace({ surface: b.addSurface({ kind: 'cylinder', position: axis(0), radius: 2 }),
      sameSense: true, id: 100 + k, loops: [{ kind: 'edge', bound: 'outer', coedges: uses }] }), sense: true });
  }
  faces.push({ face: b.addFace({ surface: b.addSurface({ kind: 'plane',
    position: { origin: [0, 0, 0], axis: [0, 0, -1], xDir: [1, 0, 0] } }), sameSense: true, id: 1,
  loops: [{ kind: 'edge', bound: 'outer', coedges: [use(circles[0]!, 'reversed')] }] }), sense: true });
  faces.push({ face: b.addFace({ surface: b.addSurface({ kind: 'plane', position: axis(n) }), sameSense: true, id: 2,
    loops: [{ kind: 'edge', bound: 'outer', coedges: [use(circles[n]!, 'forward')] }] }), sense: true });
  const shell = b.addShell({ kind: 'closed', faces });
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'solid', members: [{ ref: shell, sense: true }] }) });
  return b.finish();
}

const om = await initOracle();
/** faceBounds' sets as face ids. */
const bounds = (d: BrepData) => {
  const r = faceBounds(module, om, d);
  const ids = (xs: number[] | undefined) => (xs ?? []).map((f) => d.face.id[f]!);
  return { turned: ids(r?.turned), reversed: ids(r?.reversed), alone: ids(r?.alone), left: ids(r?.left) };
};
const none = { turned: [], reversed: [], alone: [], left: [] };

test('faceBounds: a face whose loop runs against its sense turned where its neighbours agree with the loop, its loop '
  + 'reversed where they agree with the sense or none can say, left where they disagree', async () => {
  // As built, nothing; the side's sense flipped: turned back; its loop reversed: reversed back.
  assert.deepEqual(bounds(can()), none);
  assert.deepEqual(bounds(can({ side: 'sense' })), { ...none, turned: [1] });
  assert.deepEqual(bounds(can({ side: 'loops' })), { ...none, reversed: [1] });
  // Both: its loop with its sense (each the other way), so nothing to settle here (the shells step's).
  assert.deepEqual(bounds(can({ side: 'both' })), none);
  // Alone in a sheet: no neighbour, so its loop reversed and the source's sense kept.
  assert.deepEqual(bounds(can({ side: 'sense', alone: true })), { ...none, reversed: [1], alone: [1] });
  // The bottom disk turned whole (its loop with its own sense, but the shared circle used as the side uses it): the
  // top disk says turn the side, the bottom its loop: left.
  assert.deepEqual(bounds(can({ side: 'sense', bottom: true })), { ...none, left: [1] });
  // A neighbour whose own loop runs against its sense doesn't count: the bottom disk's sense alone flipped.
  // Healed: as built, the analysis's bits saying which, and the source given back by healing again from it. The side's
  // sense flipped is turned back by orientShells' faces step already (its winding can't tell, seen edge-on, but the
  // disks confirm), so loopSense says nothing; its loop reversed, loopSense reverses it back.
  for (const [side, bit] of [['sense', 1], ['loops', 4]] as const) {
    const r = await healPart(can({ side }), on, module);
    const f = [...r.model.face.id].indexOf(1);
    assert.equal(r.model.face.sameSense[f], 1);
    assert.equal(r.analysis!.face.turned[f], bit);
    assert.deepEqual(said(r).filter((x) => x.code === 'heal.loopsSettled'), side === 'sense' ? []
      : [{ code: 'heal.loopsSettled', turned: [], reversed: [face1], alone: [] }], side);
    assert.deepEqual(r.diagnostics.filter((x) => x.code === 'heal.sensesFlipped').map((x) => x.data), side === 'sense'
      ? [{ faces: [face1], inClosed: 1, inSheets: 0 }] : [], side);
    assert.deepEqual(validateBrep(r.model).filter((x) => x.severity === 'error'), []);
    // The shell's volume as built (pi 2^2 5): the turned side's measures not the ones made before it turned.
    const v = openAnalysis(new Uint8Array(r.analysis!.buffer)).shell.volume[0]!;
    assert.ok(Math.abs(v - 20 * Math.PI) < 1e-6, `${side}: ${v}`);
  }
  // The measures given (as orientShells' faces step made them) are the ones read: the disks flagged, so they don't
  // count. The side's edges already run the other way from the disks', so the topology says its loop agrees with
  // them: left, not reversed (reversal, as for a face alone, only where the topology gives no evidence).
  const flagged = { area: { status: 'ok', value: 10, error: 0 }, flags: ['orientation'] } as unknown as FaceMeasure;
  const given = faceBounds(module, om, can({ side: 'sense' }), { measure: () => flagged })!;
  assert.deepEqual([given.turned, given.reversed, given.alone, given.left], [[], [], [], [0]]);
  // Mixed evidence is none: the side and the dome both reversed, every face flagged. The side uses its edge with the
  // bottom disk the same way and the circle with the dome the other way: reversed as alone; the dome's one shared
  // edge runs the other way from the side's: left.
  const mixed = can({ side: 'loops', dome: 'loops' });
  const m = faceBounds(module, om, mixed, { measure: () => flagged })!;
  const ids = (xs: number[]) => xs.map((f) => mixed.face.id[f]!);
  assert.deepEqual([ids(m.turned), ids(m.reversed), ids(m.alone), ids(m.left)], [[], [1], [1], [2]]);
  // So within one neighbour: the side's loop reversed, the one face beside it meeting it at both circles, the bottom
  // used the same way as the side uses it, the top the other way. None counts (flagged): reversed as alone.
  const one = can({ side: 'loops', twice: true });
  const o = faceBounds(module, om, one, { measure: () => flagged })!;
  const oids = (xs: number[]) => xs.map((f) => one.face.id[f]!);
  assert.deepEqual([oids(o.turned), oids(o.reversed), oids(o.alone), oids(o.left)], [[], [1], [1], []]);
  // Gated: only the faces the gate passes are read (it's told which clash).
  const clashes: number[] = [];
  assert.equal(faceBounds(module, om, can({ side: 'sense' }), { gate: (f, c) => (c && clashes.push(f), false) }),
    undefined);
  assert.deepEqual(clashes, []);
  assert.deepEqual(faceBounds(module, om, can({ side: 'loops' }), { gate: (f, c) => c })!.reversed, [0]);
  // A dome on the can, built right: nothing. The side's loop and the dome's both reversed (the circle between them
  // still used once each way): one pass reverses the side (the bottom disk counts) and leaves the dome (no neighbour
  // counts, but the circle runs the other way from the side's: its loop agrees with it); healing's first pass sees
  // only the side (its edge with the disk clashes), then again the dome, whose circle now clashes with the side's
  // (which then counts): both reversed, the bits 4.
  assert.deepEqual(bounds(can({ dome: 'built' })), none);
  assert.deepEqual(bounds(can({ side: 'loops', dome: 'loops' })), { ...none, reversed: [1], left: [2] });
  const both = await healPart(can({ side: 'loops', dome: 'loops' }), on, module);
  assert.deepEqual(said(both).filter((x) => x.code === 'heal.loopsSettled')
    .flatMap((x) => (x.reversed as { id: number }[]).map((f) => f.id)), [1, 2]);
  assert.deepEqual([1, 2].map((id) => both.analysis!.face.turned[[...both.model.face.id].indexOf(id)]), [4, 4]);
  assert.deepEqual(bounds(both.model), none);
  // Without orientShells, every face is read, again while it acts: the dome settled in the same healing (one pass
  // would leave it to a second one), and healing the result again gives it back.
  const shellsOff = { fixes: { orientShells: false } };
  const free = await healPart(can({ side: 'loops', dome: 'loops' }), shellsOff, module);
  assert.deepEqual(said(free).filter((x) => x.code === 'heal.loopsSettled')
    .flatMap((x) => (x.reversed as { id: number }[]).map((f) => f.id)), [1, 2]);
  assert.deepEqual([1, 2].map((id) => free.analysis!.face.turned[[...free.model.face.id].indexOf(id)]), [4, 4]);
  assert.deepEqual(bounds(free.model), none);
  await healedAgain(module, free, shellsOff, 'shellsOff');
  const twice = await healPart(free.model, shellsOff, module);
  assert.deepEqual(freshIdsApart({ model: twice.model }, { model: free.model }, can().part.nextId[0]!).problems, []);
  // Healed again with other options: the faces as settled, nothing more to reverse (their bits not carried: shell
  // faces, which no reader takes as settled).
  for (const opts of [{ fixes: { loopSense: false } }, { fixes: { orientShells: false } }]) {
    const again = await healedAgain(module, both, opts, JSON.stringify(opts));
    assert.deepEqual(bounds(again.model), none, JSON.stringify(opts));
    assert.deepEqual([1, 2].map((id) => again.analysis!.face.turned[[...again.model.face.id].indexOf(id)]), [0, 0],
      JSON.stringify(opts));
  }
  // Off with loopSense, the side's sense flipped back by orientShells' faces step all the same (the disks confirm);
  // off with orientShells, by loopSense, which reads every face (no edge clashes: the side's loop runs as the disks'
  // do); off with both, left.
  for (const [fixes, sense] of [[{ loopSense: false }, 1], [{ orientShells: false }, 1],
    [{ loopSense: false, orientShells: false }, 0]] as const) {
    const off = await healPart(can({ side: 'sense' }), { fixes }, module);
    assert.equal(off.model.face.sameSense[[...off.model.face.id].indexOf(1)], sense, JSON.stringify(fixes));
  }
});

test('the face bounds read again only beside the faces the last pass settled, and stop at BOUNDS_PASSES, said',
  async () => {
  // Built as it should be (every loop with its sense), nothing; one pass settles the bands beside the disks.
  const ids = (d: BrepData, xs: number[]) => xs.map((f) => d.face.id[f]!).sort((x, y) => x - y);
  const t4 = tower(4), r = faceBounds(module, om, t4)!;
  assert.deepEqual([ids(t4, r.reversed), ids(t4, r.left)], [[100, 103], [101, 102]]);
  assert.deepEqual(ids(t4, [...facesBeside(t4, r.reversed)].flatMap((x, f) => x ? [f] : [])), [1, 2, 101, 102]);
  // The passes: the first reads every face, each later one only the four bands beside the two the last settled (the
  // others' neighbours unchanged), so the faces read grow with the bands, not bands x passes.
  let cur = tower(2 * BOUNDS_PASSES), reads = 0;
  const counted = (o?: BoundsOptions) => {
    const r = faceBounds(module, om, cur, { gate: (f, c) => (o?.gate ? o.gate(f, c) : true) && ++reads > 0 });
    if (!r || (!r.turned.length && !r.reversed.length)) return undefined;
    cur = r.model;
    return r;
  };
  const next = boundsPasses(counted, () => cur);
  assert.equal(reads, 2 * BOUNDS_PASSES + 2 + 4 * (BOUNDS_PASSES - 1));
  assert.deepEqual(ids(cur, [...next!].flatMap((x, f) => x ? [f] : [])), [100 + BOUNDS_PASSES - 2,
    100 + BOUNDS_PASSES + 1]);
  assert.deepEqual(faceBounds(module, om, cur), undefined);
  // Gated first as with orientShells (an edge a neighbour uses the same way): the disks and the bands beside them,
  // then the one band each pass brings to clash (beside a settled one; the settled bands clash no more).
  cur = tower(2 * BOUNDS_PASSES), reads = 0;
  boundsPasses(counted, () => cur, (_, clash) => clash);
  assert.equal(reads, 4 + 2 * (BOUNDS_PASSES - 1));
  // Healed, with and without orientShells: 2 n bands settle in n passes, said once a pass, each band reversed back;
  // past BOUNDS_PASSES passes, stopped and said: the bands beside the two the last pass settled, two of them left
  // (for healing the result; orientShells' own steps then take them up, as they take a source's).
  for (const opts of [on, { fixes: { orientShells: false } }]) {
    for (const n of [2 * BOUNDS_PASSES, 2 * BOUNDS_PASSES + 2]) {
      const h = await healPart(tower(n), opts, module), what = `${JSON.stringify(opts)} ${n}`;
      const settled = said(h).filter((x) => x.code === 'heal.loopsSettled');
      const back = settled.slice(0, BOUNDS_PASSES).flatMap((x) => (x.reversed as { id: number }[]).map((f) => f.id))
        .sort((x, y) => x - y);
      const capped = h.diagnostics.filter((x) => x.code === 'heal.boundsCapped')
        .map((x) => x.data as { passes: number; faces: { id: number }[] });
      const bands = (k: number) => Array.from({ length: k }, (_, i) => 100 + i);
      const last = [100 + BOUNDS_PASSES - 1, 100 + n - BOUNDS_PASSES];
      assert.deepEqual(back, bands(n).filter((x) => x < 100 + BOUNDS_PASSES || x >= 100 + n - BOUNDS_PASSES), what);
      assert.deepEqual(capped.map((x) => [x.passes, x.faces.map((f) => f.id)]), [[BOUNDS_PASSES,
        [last[0]! - 1, last[0]! + 1, last[1]! - 1, last[1]! + 1].filter((x, k, a) => a.indexOf(x) === k
          && !last.includes(x)).sort((x, y) => x - y)]], what);
      if (opts === on) continue;
      assert.equal(settled.length, BOUNDS_PASSES, what);
    }
  }
});

test('the late face bounds count the faces orientShells\' faces step flipped by its own measures of them: a can whose '
  + 'every sense runs against its loops settled in one healing', async () => {
  // The side two bands, every face's sense flipped. The disks' windings tell: the faces step flips them. Each band's
  // can't (seen edge-on), and its neighbours tie (the disk with, the other band against), so it's left there; the
  // face bounds turn each (its seam side against its sense), the disk counting by the faces step's measure of it.
  // Its circle is bare on its B-spline patch (no p-curve made), and judging's oracle, which doesn't project bare uses,
  // would give it no area measured again: the disk wouldn't count, and the bands would be left until healing the
  // result settles them.
  const opts = { fixes: { pcurveMissingOnFreeForm: false } };
  const d = can({ side: 'sense', disks: 'spline', split: true });
  assert.deepEqual(validateBrep(d).filter((x) => x.severity === 'error'), []);
  const r = await healPart(d, opts, module);
  assert.deepEqual([1, 4, 2, 3].map((id) => r.model.face.sameSense[[...r.model.face.id].indexOf(id)]), [1, 1, 1, 1]);
  const row = (id: number) => ({ id, row: [...r.model.face.id].indexOf(id) });
  assert.deepEqual(r.diagnostics.filter((x) => x.code === 'heal.sensesFlipped').map((x) => x.data),
    [{ faces: [row(2), row(3)], inClosed: 2, inSheets: 0 }]);
  assert.deepEqual(r.diagnostics.filter((x) => x.code === 'heal.loopsSettled').map((x) => x.data),
    [{ turned: [row(1), row(4)], reversed: [], alone: [] }]);
  const again = await healPart(r.model, opts, module);
  assert.ok(Buffer.from(again.model.buffer).equals(Buffer.from(r.model.buffer)), 'healed again: the same');
});
