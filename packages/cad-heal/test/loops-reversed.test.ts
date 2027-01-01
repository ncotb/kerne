// loopsReversed: a face's loop that alone uses its edges the same way as its neighbours do, beside a loop of the face
// that agrees with its neighbours, reversed (the face's sense kept) before orientShells' loops step would turn the
// neighbours and then flip the face: ec_exhaust-A #3141's flange, its outline running with its hole. Where the other
// use of such an edge is in a loop of that kind too, or the face has one loop, nothing is reversed here; nor where the
// two loops already wind opposite ways in (u, v), the neighbours then what's turned (a hole's rim sewn the other way).
import assert from 'node:assert/strict';
import test from 'node:test';
import { type BrepData, BrepBuilder, openAnalysis, openBrep, PROVENANCE } from '@ncotb/cad-brep';
import { init as initOracle, shellVolumes } from '@ncotb/cad-oracle';
import { hasCode } from '@ncotb/cad-scene';
import { healPart } from '../src/index.ts';
import { Geometry, init as initGeom } from '@ncotb/cad-geom';
import { loopReversals, loopSigns } from '../src/fix/shells.ts';
import { planarFaces, planted, plate, plates, reverseLoop, rimTurned, type V3 } from './fixtures.ts';

const geom = await initGeom(), oracle = await initOracle();

const same = (x: BrepData, y: BrepData) => Buffer.from(x.buffer).equals(Buffer.from(y.buffer));
const volumes = (d: BrepData) => shellVolumes(oracle, d).map((s) => Math.round(s.volume * 1e9) / 1e9);

test('the plate as built: no loop to reverse, healing leaves it, its volume 12 mm^3', async () => {
  const d = plates();
  assert.deepEqual(loopReversals(d).loops, []);
  assert.deepEqual(volumes(d), [12]);
  const h = await healPart(d, {}, geom);
  assert.ok(!h.diagnostics.some((x) => hasCode(x, 'heal.loopsReversed')));
  assert.ok(same(h.model, d), 'as built');
});

test('a top outline run with its hole: that loop alone reversed, the face\'s sense kept; no face turned or flipped, '
  + 'the plate as built, said and recorded (bit 16)', async () => {
  const d = planted(), top = Array.from(d.face.id).indexOf(200);
  const r = loopReversals(d);
  assert.deepEqual(r.faces, [top]);
  assert.deepEqual(r.loops, [d.face.firstLoop[top]]);
  const h = await healPart(d, {}, geom);
  const said = h.diagnostics.find((x) => hasCode(x, 'heal.loopsReversed'));
  assert.ok(said && hasCode(said, 'heal.loopsReversed'));
  assert.deepEqual(said.data, { faces: [{ id: 200, row: top }], loops: [{ id: 301, row: d.face.firstLoop[top] }] });
  for (const code of ['heal.facesTurned', 'heal.sensesFlipped', 'heal.shellsTurned', 'heal.shellDisagrees'] as const) {
    assert.ok(!h.diagnostics.some((x) => hasCode(x, code)), code);
  }
  assert.ok(same(h.model, plates()), 'the plate as built');
  assert.deepEqual(volumes(h.model), [12]);
  const a = openAnalysis(new Uint8Array(h.analysis!.buffer));
  assert.deepEqual([...a.face.turned], [16, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
});

test('loopsReversed off: both outlines run with their holes (as ec_exhaust-A\'s two flanges), orientShells\' loops '
  + 'step turns the four outer sides whole; one alone, no turning fits and the shell is left as built. On, both loops '
  + 'reversed and the plate as built', async () => {
  const off = await healPart(planted(1, true), { fixes: { loopsReversed: false } }, geom);
  assert.ok(!off.diagnostics.some((x) => hasCode(x, 'heal.loopsReversed')));
  const turned = off.diagnostics.find((x) => hasCode(x, 'heal.facesTurned'));
  assert.ok(turned && hasCode(turned, 'heal.facesTurned') && turned.data.faces === 4, JSON.stringify(off.diagnostics));
  assert.ok(!same(off.model, plates()));
  // (One outline: the cycle top, outer sides, bottom, hole walls has one edge pair used the same way, an odd count.)
  const one = await healPart(planted(), { fixes: { loopsReversed: false } }, geom);
  const left = one.diagnostics.find((x) => hasCode(x, 'heal.edgeTwiceLeft'));
  assert.ok(left && hasCode(left, 'heal.edgeTwiceLeft') && left.data.why === 'noTurning');
  assert.ok(!one.diagnostics.some((x) => hasCode(x, 'heal.facesTurned')));
  const d = planted(1, true), r = loopReversals(d);
  const top = Array.from(d.face.id).indexOf(200), bottom = Array.from(d.face.id).indexOf(201);
  assert.deepEqual(r.faces, [top, bottom].sort((x, y) => x - y));
  assert.deepEqual(r.loops, [d.face.firstLoop[top]!, d.face.firstLoop[bottom]!].sort((x, y) => x - y));
  const on = await healPart(d, {}, geom);
  assert.ok(!on.diagnostics.some((x) => hasCode(x, 'heal.facesTurned')));
  assert.ok(same(on.model, plates()), 'the plate as built');
});

test('the guard: a hole run with the loop of the one face beside it (that face\'s only loop): neither told, nothing '
  + 'reversed; a face of one loop never reversed', () => {
  // (An open shell of the plate's top and a lid in its hole, the lid's loop run the hole's way: every hole edge used
  // twice the same way, by two full loops; the top's outline clean.)
  const b = new BrepBuilder({ uncertainty: 1e-6 });
  const sq = (h: number): V3[] => [[-h, -h, 1], [h, -h, 1], [h, h, 1], [-h, h, 1]];
  const fs = planarFaces(b, [...sq(2), ...sq(1)], [[[0, 1, 2, 3], [4, 7, 6, 5]], [[4, 7, 6, 5]]]);
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: b.addShell({ kind: 'open',
    faces: fs.map((face) => ({ face, sense: true })) }), sense: true }] }) });
  const d = b.finish();
  assert.deepEqual(loopReversals(d), { loops: [], faces: [], picks: [], visited: loopReversals(d).visited });
  // (The lid run the other way: every use once each way, nothing to reverse either.)
  const ok = openBrep(new Uint8Array(d.buffer.slice(0)));
  reverseLoop(ok, ok.face.firstLoop[1]!);
  assert.deepEqual(loopReversals(ok).loops, []);
});

test('whole faces are loopTurns\': a face with both its loops run the other way, or a side (one loop) run the other '
  + 'way, reversed by no loop here', async () => {
  const both = openBrep(new Uint8Array(plates().buffer.slice(0)));
  const top = Array.from(both.face.id).indexOf(200);
  reverseLoop(both, both.face.firstLoop[top]!);
  reverseLoop(both, both.face.firstLoop[top]! + 1);
  assert.deepEqual(loopReversals(both).loops, []);
  const side = openBrep(new Uint8Array(plates().buffer.slice(0)));
  reverseLoop(side, side.face.firstLoop[Array.from(side.face.id).indexOf(202)]!);
  assert.deepEqual(loopReversals(side).loops, []);
  // (Healed, the side is turned whole and flipped back as orientShells does: the plate as built, no loop reversed.)
  side.shell.kind[0] = 2;
  const h = await healPart(side, {}, geom);
  assert.ok(!h.diagnostics.some((x) => hasCode(x, 'heal.loopsReversed')));
  assert.ok(same(h.model, plates()), 'the plate as built');
});

/** A plate (`more` as plate's) with its top outline run with its hole, its shells open. */
function plantedWith(more: Parameters<typeof plate>[3]): BrepData {
  const b = new BrepBuilder({ uncertainty: 1e-6 });
  plate(b, 0, 0, more);
  const d = openBrep(new Uint8Array(b.finish().buffer.slice(0)));
  reverseLoop(d, d.face.firstLoop[Array.from(d.face.id).indexOf(200)]!);
  for (let s = 0; s < d.shell.kind.length; s++) d.shell.kind[s] = 2;
  return d;
}

test('a face two shells use is never reversed; a loop full in one shell is not full in another', () => {
  const top = (d: BrepData) => d.face.firstLoop[Array.from(d.face.id).indexOf(200)]!;
  assert.deepEqual(loopReversals(plantedWith({})).loops, [top(plantedWith({}))]);
  assert.deepEqual(loopReversals(plantedWith({ shells: [[0]] })).loops, [], 'the top in a sheet of its own too');
  // (A second open shell after the plate's: the side 202 (face 2) and a face on its loop run its way, with a hole.
  // There the side's loop is full, so the face's loop is not told; in the plate's shell the side's loop isn't full.)
  const hole: V3[] = [[-0.5, -2, 0.25], [0.5, -2, 0.25], [0.5, -2, 0.75], [-0.5, -2, 0.75]];
  const d = plantedWith({ points: hole, faces: [[[0, 1, 5, 4], [16, 19, 18, 17]]], shells: [[2, 10]] });
  assert.deepEqual(loopReversals(d).loops, [top(d)]);
});

test('a loop whose edges its own face uses again the same way is no neighbour\'s: nothing reversed', () => {
  // (Loop 0 a triangle, loop 1 a figure of eight through the triangle then another, loop 2 a lone hole: every edge
  // of loop 0 used twice the same way, both uses on the one face.)
  const b = new BrepBuilder({ uncertainty: 1e-6 });
  const pts: V3[] = [[0, 0, 0], [4, 0, 0], [0, 4, 0], [-4, 0, 0], [0, -4, 0], [5, 5, 0], [6, 5, 0], [6, 6, 0]];
  const fs = planarFaces(b, pts, [[[0, 1, 2], [0, 1, 2, 0, 3, 4], [5, 7, 6]]]);
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: b.addShell({ kind: 'open',
    faces: fs.map((face) => ({ face, sense: true })) }), sense: true }] }) });
  assert.deepEqual(loopReversals(b.finish()).loops, []);
});

test('loopsReversed\'s and loopTurns\' reorderings composed: each coedge\'s record is its own use\'s', async () => {
  // (Plate 1's top outline planted, its first use given a p-curve; plate 2's side 1202 run the other way, turned
  // whole. The one p-curve's record must be on the row the healed model has it on.)
  const b = new BrepBuilder({ uncertainty: 1e-6 });
  plate(b, 0, 0, { pcurve: true });
  plate(b, 10, 1000);
  const d = openBrep(new Uint8Array(b.finish().buffer.slice(0)));
  const row = (id: number) => Array.from(d.face.id).indexOf(id);
  reverseLoop(d, d.face.firstLoop[row(200)]!);
  reverseLoop(d, d.face.firstLoop[row(1202)]!);
  for (let s = 0; s < d.shell.kind.length; s++) d.shell.kind[s] = 2;
  const h = await healPart(d, {}, geom);
  assert.ok(h.diagnostics.some((x) => hasCode(x, 'heal.loopsReversed')));
  assert.ok(h.diagnostics.some((x) => hasCode(x, 'heal.facesTurned')));
  const a = openAnalysis(new Uint8Array(h.analysis!.buffer));
  const has = Array.from(h.model.coedge.pcurve, (p) => p >= 0);
  assert.equal(has.filter(Boolean).length, 1);
  assert.deepEqual(Array.from(a.coedge.pcurveFrom, (x) => x !== PROVENANCE.none), has);
});

test('loopReversals\' work grows linearly with the plates: coedges visited per plate the same for 1, 4 and 16', () => {
  const per = [1, 4, 16].map((n) => loopReversals(planted(n)).visited / n);
  assert.ok(per[0]! > 0);
  assert.deepEqual(per, [per[0], per[0], per[0]]);
  assert.equal(loopReversals(planted(16)).loops.length, 16);
});

/** Face `id`'s loops in `d` as (edge id, orientation) per use, in order: what it is, whatever its rows. */
const loopsOf = (d: BrepData, id: number) => {
  const f = Array.from(d.face.id).indexOf(id), out: number[][][] = [];
  for (let l = d.face.firstLoop[f]!; l < d.face.firstLoop[f]! + d.face.loopCount[f]!; l++) {
    const uses: number[][] = [];
    for (let c = d.loop.first[l]!; c < d.loop.first[l]! + d.loop.count[l]!; c++) {
      uses.push([d.edge.id[d.coedge.edge[c]!]!, d.coedge.orientation[c]!]);
    }
    out.push(uses);
  }
  return out;
};

/** heal.loopsHeld's data, each loop's areas checked against `want` (by face id: the loop's and its partner's). */
function heldOf(diagnostics: readonly Parameters<typeof hasCode>[0][], want: Record<number, [number, number]>) {
  const said = diagnostics.find((x) => hasCode(x, 'heal.loopsHeld'));
  assert.ok(said && hasCode(said, 'heal.loopsHeld'), 'held said');
  assert.deepEqual(said.data.loops.map((x) => x.face.id).sort(), Object.keys(want).map(Number).sort());
  for (const x of said.data.loops) {
    const [a, b] = want[x.face.id]!;
    assert.equal(x.why, 'opposite');
    assert.ok(Math.abs(x.area - a) < 1e-9 && Math.abs(x.partnerArea - b) < 1e-9, JSON.stringify(x));
    assert.ok(x.bound > 0 && x.bound < 1e-9, `bound ${x.bound}`);
  }
  return said.data.loops;
}

// (The plate's top in (u, v): its plane's origin the outer top corner (-2, -2, 1), u along +x, v along +y, so its
// outline winds +16 and its hole -4; the bottom's plane from its outline run about -z, the same magnitudes.)
test('a hole whose rim is sewn the other way (its four walls turned whole): topology picks the top\'s and the '
  + 'bottom\'s holes, but each winds opposite its outline already: held, said with both areas; loopTurns turns the '
  + 'walls back and the plate is as built', async () => {
  const d = rimTurned(), row = (id: number) => Array.from(d.face.id).indexOf(id);
  const picked = loopReversals(d);
  assert.deepEqual(picked.faces, [row(200), row(201)].sort((x, y) => x - y));
  assert.deepEqual(picked.loops, [d.face.firstLoop[row(200)]! + 1, d.face.firstLoop[row(201)]! + 1]
    .sort((x, y) => x - y));
  {
    using g = new Geometry(geom, new Uint8Array(d.buffer));
    const r = loopSigns(g, d, picked);
    assert.deepEqual([r.loops, r.faces], [[], []]);
    assert.deepEqual(r.held.map((x) => [x.face, x.loop, x.partner, x.why]),
      [200, 201].map((id) => [row(id), d.face.firstLoop[row(id)]! + 1, d.face.firstLoop[row(id)]!, 'opposite'])
        .sort((x, y) => (x[0] as number) - (y[0] as number)));
  }
  const h = await healPart(d, {}, geom);
  assert.ok(!h.diagnostics.some((x) => hasCode(x, 'heal.loopsReversed')));
  const held = heldOf(h.diagnostics, { 200: [-4, 16], 201: [-4, 16] });
  assert.deepEqual(held.map((x) => [x.loop.id, x.partner.id]).sort(), [[302, 301], [304, 303]]);
  const turned = h.diagnostics.find((x) => hasCode(x, 'heal.facesTurned'));
  assert.ok(turned && hasCode(turned, 'heal.facesTurned') && turned.data.faces === 4);
  assert.ok(same(h.model, plates()), 'the plate as built');
  assert.deepEqual(volumes(h.model), [12]);
});

test('the rim sewn the other way where loopTurns turns nothing (a wall in a second shell too, as trj6_k1-td-214 and '
  + 'wgehaeuse_surface #38359 leave it): the holes held all the same, the top\'s loops as given', async () => {
  const d = rimTurned(false, { shells: [[6]] });
  assert.equal(loopReversals(d).faces.length, 2);
  const h = await healPart(d, {}, geom);
  assert.ok(!h.diagnostics.some((x) => hasCode(x, 'heal.loopsReversed')));
  assert.ok(!h.diagnostics.some((x) => hasCode(x, 'heal.facesTurned')), 'loopTurns turns nothing');
  heldOf(h.diagnostics, { 200: [-4, 16], 201: [-4, 16] });
  assert.deepEqual(loopsOf(h.model, 200), loopsOf(d, 200));
});

test('the rim sewn the other way with the top\'s sense wrong too (the k1 model\'s #2758): held, the walls turned back '
  + 'and the top\'s sense flipped to its loops: the plate as built', async () => {
  const h = await healPart(rimTurned(true), {}, geom);
  assert.ok(!h.diagnostics.some((x) => hasCode(x, 'heal.loopsReversed')));
  heldOf(h.diagnostics, { 200: [-4, 16], 201: [-4, 16] });
  const flipped = h.diagnostics.find((x) => hasCode(x, 'heal.sensesFlipped'));
  assert.ok(flipped && hasCode(flipped, 'heal.sensesFlipped') && flipped.data.faces.some((f) => f.id === 200));
  assert.ok(same(h.model, plates()), 'the plate as built');
});

test('the outline run with its hole (ec_exhaust-A\'s flange): the two wind the same way, -16 and -4, so the outline '
  + 'is reversed; an area within its rounding bound is held, not judged', () => {
  const d = planted(), top = Array.from(d.face.id).indexOf(200);
  {
    using g = new Geometry(geom, new Uint8Array(d.buffer));
    const r = loopSigns(g, d, loopReversals(d));
    assert.deepEqual([r.loops, r.faces, r.held], [[d.face.firstLoop[top]], [top], []]);
  }
  // (A square with a hole of three points on one line, its area rounding's alone: asked of as if topology had picked
  // the hole, it's held within its bound.)
  const b = new BrepBuilder({ uncertainty: 1e-6 });
  const pts: V3[] = [[0, 0, 0], [4, 0, 0], [4, 4, 0], [0, 4, 0], [0.1, 0.3, 0], [0.2, 0.6, 0], [0.3, 0.9, 0]];
  const fs = planarFaces(b, pts, [[[0, 1, 2, 3], [4, 5, 6]]]);
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: b.addShell({ kind: 'open',
    faces: fs.map((face) => ({ face, sense: true })) }), sense: true }] }) });
  const flat = b.finish();
  using g = new Geometry(geom, new Uint8Array(flat.buffer));
  const r = loopSigns(g, flat, { loops: [1], faces: [0], picks: [{ face: 0, full: [1], clean: [0] }], visited: 0 });
  assert.deepEqual([r.loops, r.faces], [[], []]);
  assert.equal(r.held.length, 1);
  assert.equal(r.held[0]!.why, 'withinBound');
  assert.ok(Math.abs(r.held[0]!.area) <= r.held[0]!.bound && Math.abs(r.held[0]!.partnerArea - 16) < 1e-9,
    JSON.stringify(r.held[0]));
  // (Judged against every clean loop: a hole asked of beside another hole winding its way and the outline winding
  // the other, the other hole listed first, is held against the outline.)
  const b2 = new BrepBuilder({ uncertainty: 1e-6 });
  const pts2: V3[] = [[0, 0, 0], [4, 0, 0], [4, 4, 0], [0, 4, 0], [1, 1, 0], [2, 1, 0], [2, 2, 0], [1, 2, 0],
    [3, 3, 0], [3.5, 3, 0], [3.5, 3.5, 0], [3, 3.5, 0]];
  const fs2 = planarFaces(b2, pts2, [[[0, 1, 2, 3], [4, 7, 6, 5], [8, 11, 10, 9]]]);
  b2.addItem({ kind: 'body', ref: b2.addBody({ kind: 'sheet', members: [{ ref: b2.addShell({ kind: 'open',
    faces: fs2.map((face) => ({ face, sense: true })) }), sense: true }] }) });
  const two = b2.finish();
  using g2 = new Geometry(geom, new Uint8Array(two.buffer));
  const r2 = loopSigns(g2, two, { loops: [1], faces: [0], picks: [{ face: 0, full: [1], clean: [2, 0] }], visited: 0 });
  assert.deepEqual([r2.loops, r2.held.map((x) => [x.loop, x.partner, x.why])], [[], [[1, 0, 'opposite']]]);
});
