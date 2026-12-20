// orientShells: a solid's closed shell facing the wrong way turned in the model (by its exact signed volume and point
// classification), said, recorded in the analysis, and left turned when healed again; a face whose loops run against
// its sense flipped where its neighbours agree with the loops.
import assert from 'node:assert/strict';
import test from 'node:test';
import { type BrepData, BrepBuilder, openAnalysis, openBrep } from '@ncotb/cad-brep';
import { type FaceMeasure, init as initOracle, shellVolumes } from '@ncotb/cad-oracle';
import { box } from '../../cad-brep/test/models.ts';
import { healPart } from '../src/index.ts';
import { closedRound, confirmAgainst, faceSenses, facesOf, loopTurns, loopWinding, shellVerdicts, turnShells }
  from '../src/fix/shells.ts';
import { Geometry, init as initGeom } from '@ncotb/cad-geom';
import { type Diagnostic, hasCode, healFix } from '@ncotb/cad-scene';
import { dataOf, healedAgain } from './util.ts';
import { cylinderSide } from './models.ts';

const geom = await initGeom(), oracle = await initOracle();

/** A 4 mm box with a 1 mm void (shell rows 0 and 1), each used with the sense given (the void false: facing in). */
function model(outerSense = true, voidSense = false): BrepData {
  const b = new BrepBuilder();
  const outer = box(b, [4, 4, 4]), inner = box(b, [1, 1, 1], [1, 1, 1], 1000);
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'solid', members: [{ ref: outer, sense: outerSense },
    { ref: inner, sense: voidSense }], id: 500 }) });
  return b.finish();
}
const volumes = (d: BrepData) => shellVolumes(oracle, d).map((s) => Math.round(s.volume * 1e9) / 1e9);
const same = (x: BrepData, y: BrepData) => Buffer.from(x.buffer).equals(Buffer.from(y.buffer));

test('a solid as built facing out: nothing turned; its shells\' volumes and facing recorded', async () => {
  const d = model();
  assert.deepEqual(volumes(d), [64, -1]);
  const h = await healPart(d, {}, geom);
  assert.ok(!h.diagnostics.some((x) => healFix(x) === 'orientShells'), JSON.stringify(h.diagnostics));
  assert.deepEqual(volumes(h.model), [64, -1]);
  const a = openAnalysis(new Uint8Array(h.analysis!.buffer));
  assert.deepEqual([...a.shell.turned], [0, 0]);
  assert.deepEqual([...a.shell.facing], [1, 2]);
  // (Found by the volume and point classification both.)
  assert.deepEqual([...a.shell.facingFrom], [3, 3]);
  assert.ok(Math.abs(a.shell.volume[0]! - 64) < 1e-9 && a.shell.volume[1]! >= 0);
});

test('a void facing into the material, an outer shell facing in, both: turned, said, recorded', async () => {
  for (const [outerSense, voidSense, rows] of [[true, true, [1]], [false, false, [0]], [false, true, [0, 1]]] as
    const) {
    const d = model(outerSense, voidSense);
    const h = await healPart(d, {}, geom);
    assert.ok(h.changed);
    assert.deepEqual(volumes(h.model), [64, -1], `${outerSense} ${voidSense}`);
    const said = h.diagnostics.filter((x) => healFix(x) === 'orientShells');
    assert.equal(said.length, 1, JSON.stringify(h.diagnostics));
    assert.equal(said[0]!.severity, 'warning');
    assert.deepEqual(dataOf(said[0], 'heal.shellsTurned').shells.map((x) => [x.shell.row, x.by]),
      rows.map((r) => [r, 'both']));
    const a = openAnalysis(new Uint8Array(h.analysis!.buffer));
    assert.deepEqual([...a.shell.turned], [0, 1].map((s) => (rows as readonly number[]).includes(s) ? 1 : 0));
    // Healing again with the same options: the same model; with orientShells off: the healed model healed so, still
    // turned, the shells' facing carried forward and nothing said turned.
    const again = await healPart(h.model, {}, geom, undefined, h.analysis);
    assert.equal(again.model, h.model);
    const off = await healedAgain(geom, h, { fixes: { orientShells: false } }, `${outerSense} ${voidSense}`);
    assert.deepEqual(volumes(off.model), [64, -1]);
    const oa = openAnalysis(new Uint8Array(off.analysis!.buffer));
    assert.deepEqual([[...oa.shell.facing], [...oa.shell.facingFrom], [...oa.shell.turned]], [[1, 2], [3, 3], [0, 0]]);
    // With healing off: the healed model and its analysis as they are.
    const none = await healPart(h.model, { heal: false }, geom, undefined, h.analysis);
    assert.deepEqual([none.model, none.analysis, none.state], [h.model, h.analysis, 'kept']);
  }
});

test('a turned shell healed again with other options: its p-curves as the first healing made them, given now',
  async () => {
  // The void facing in, healed with p-curves made on its planes (healed on the turned shell's rows): healed again with
  // the defaults, every use's p-curve the model's own.
  const d = model(true, true);
  const h = await healPart(d, { fixes: { pcurveMissingOnPlane: true } }, geom);
  const a = openAnalysis(new Uint8Array(h.analysis!.buffer));
  assert.ok([...a.coedge.pcurveFrom].some((x) => x === 3), 'p-curves made');
  const again = await healedAgain(geom, h, {});
  const ga = openAnalysis(new Uint8Array(again.analysis!.buffer));
  assert.ok(again.model.coedge.pcurve.every((k) => k >= 0));
  assert.deepEqual([...ga.coedge.pcurveFrom], [...again.model.coedge.pcurve].map(() => 1));
  assert.deepEqual(volumes(again.model), [64, -1]);
});

test('the analysis\'s coedge rows follow a turned shell\'s where the source gave some p-curves and not others',
  async () => {
  // The void facing in, its planes' p-curves made (pcurveMissingOnPlane, no turning), then every other use's dropped:
  // a source with p-curves given on some uses of the turned faces' loops and not on others.
  const made = (await healPart(model(true, true), { fixes: { pcurveMissingOnPlane: true, orientShells: false } },
    geom)).model;
  const src = openBrep(new Uint8Array(made.buffer.slice(0)));
  for (let c = 0; c < src.coedge.pcurve.length; c += 2) {
    src.coedge.pcurve[c] = -1, src.coedge.range[2 * c] = NaN, src.coedge.range[2 * c + 1] = NaN;
  }
  const h = await healPart(src, { fixes: { pcurveReplace: false } }, geom);
  const ha = openAnalysis(new Uint8Array(h.analysis!.buffer));
  assert.ok(ha.shell.turned[1] === 1);
  // Each healed row's provenance its own: given exactly where its p-curve is the given model's (healing made none
  // here), on the turned shell's rows as on the rest.
  for (let c = 0; c < h.model.coedge.pcurve.length; c++) {
    assert.equal(ha.coedge.pcurveFrom[c] === 1, h.model.coedge.pcurve[c]! >= 0, `row ${c}`);
  }
  for (const opts of [{}, { fixes: { orientShells: false } }, { fixes: { pcurveMissingOnPlane: true } }]) {
    const again = await healedAgain(geom, h, opts, JSON.stringify(opts));
    assert.deepEqual(volumes(again.model), [64, -1], JSON.stringify(opts));
  }
});

test('a face turned whole and a shell turned in one part: the analysis\'s rows follow both', async () => {
  // The void facing in, with p-curves on every other use (as above), and an outer face's loop reversed in place.
  const made = (await healPart(model(true, true), { fixes: { pcurveMissingOnPlane: true, orientShells: false } },
    geom)).model;
  const src = openBrep(new Uint8Array(made.buffer.slice(0)));
  for (let c = 0; c < src.coedge.pcurve.length; c += 2) {
    src.coedge.pcurve[c] = -1, src.coedge.range[2 * c] = NaN, src.coedge.range[2 * c + 1] = NaN;
  }
  const f = src.faceUse.face[src.shell.first[0]!]!, l = src.face.firstLoop[f]!, a = src.loop.first[l]!;
  const n = src.loop.count[l]!;
  for (const col of [src.coedge.edge, src.coedge.orientation, src.coedge.pcurve, src.coedge.id]) {
    col.set(Array.from(col.subarray(a, a + n)).reverse(), a);
  }
  const r = Array.from(src.coedge.range.subarray(2 * a, 2 * (a + n)));
  for (let i = 0; i < n; i++) src.coedge.range.set(r.slice(2 * (n - 1 - i), 2 * (n - i)), 2 * (a + i));
  for (let c = a; c < a + n; c++) src.coedge.orientation[c] = 1 - src.coedge.orientation[c]!;
  src.shell.kind[0] = 2;
  const h = await healPart(src, { fixes: { pcurveReplace: false } }, geom);
  const ha = openAnalysis(new Uint8Array(h.analysis!.buffer));
  assert.ok(ha.face.turned[f]! & 2 && ha.shell.turned[1] === 1, 'both turned');
  for (let c = 0; c < h.model.coedge.pcurve.length; c++) {
    assert.equal(ha.coedge.pcurveFrom[c] === 1, h.model.coedge.pcurve[c]! >= 0, `row ${c}`);
  }
  const off = await healedAgain(geom, h, { fixes: { orientShells: false } });
  assert.deepEqual(volumes(off.model), volumes(h.model), 'still turned');
});

test('loops: a face wound against its neighbours turned whole, then its sense to its loops\'; a face disputed by a '
  + 'neighbour left', async () => {
  const { cube } = await import('../../cad-brep/test/models.ts');
  // The cube with face row 0's loop reversed in place (its uses' order and orientations), its sense as it was: every
  // edge it shares used the same way by a neighbour, and its loops against its sense.
  const reversed = () => {
    const d = openBrep(new Uint8Array(cube().finish().buffer.slice(0)));
    const l = d.face.firstLoop[0]!, a = d.loop.first[l]!, n = d.loop.count[l]!;
    for (const col of [d.coedge.edge, d.coedge.orientation, d.coedge.pcurve, d.coedge.id]) {
      col.set(Array.from(col.subarray(a, a + n)).reverse(), a);
    }
    for (let c = a; c < a + n; c++) d.coedge.orientation[c] = 1 - d.coedge.orientation[c]!;
    // (Its shell open by its topology now, as an import makes it.)
    d.shell.kind[0] = 2;
    return d;
  };
  const d = reversed();
  // The faces step alone: the face's neighbours dispute its loops, so it's left.
  assert.deepEqual(faceSenses(d, (f) => f === 0), { inClosed: [], inSheets: [], alone: [], disputed: [0],
    refused: [], unconfirmed: [] });
  // Healing: the face turned whole (the loops step), which leaves its loops against its sense, so then flipped
  // back (the faces step): the cube as it was, facing out; recorded as turned whole.
  const h = await healPart(d, {}, geom);
  assert.ok(h.diagnostics.some((x) => hasCode(x, 'heal.facesTurned') && x.data.faces === 1
    && x.data.shells.length === 1), JSON.stringify(h.diagnostics));
  assert.ok(same(h.model, cube().finish()), 'the cube as built');
  assert.deepEqual(volumes(h.model), [1]);
  const a = openAnalysis(new Uint8Array(h.analysis!.buffer));
  assert.deepEqual([...a.face.turned].slice(0, 2), [3, 0]);
  // Healing again with orientShells off: the cube as healed.
  const off = await healedAgain(geom, h, { fixes: { orientShells: false } });
  assert.ok(same(off.model, cube().finish()), 'still the cube as built');
});

test('turnShells: its own inverse; each turned face\'s sense flipped, its loops reversed and their uses flipped',
  () => {
  const d = model(true, true), t = turnShells(d, [1]);
  assert.ok(same(turnShells(t.model, [1]).model, d));
  assert.ok(!same(t.model, d));
  for (let c = 0; c < t.perm.length; c++) assert.equal(t.perm[t.perm[c]!], c);
  const f = d.faceUse.face[d.shell.first[1]!]!, l = d.face.firstLoop[f]!, a = d.loop.first[l]!, n = d.loop.count[l]!;
  assert.equal(t.model.face.sameSense[f], d.face.sameSense[f] ? 0 : 1);
  for (let i = 0; i < n; i++) {
    assert.equal(t.model.coedge.edge[a + i], d.coedge.edge[a + n - 1 - i]);
    assert.equal(t.model.coedge.orientation[a + i], 1 - d.coedge.orientation[a + n - 1 - i]!);
  }
  // The outer shell's faces untouched.
  const g = d.faceUse.face[d.shell.first[0]!]!;
  assert.equal(t.model.face.sameSense[g], d.face.sameSense[g]);
});

test('nesting: a lump inside a void faces out (two shells hold it), a void in; by depth, not by position', async () => {
  // A 6 mm box, a 4 mm void in it facing into the void, a 1 mm lump in the void: as built, nothing turned.
  const build = (lumpSense: boolean) => {
    const b = new BrepBuilder();
    const outer = box(b, [6, 6, 6]), hole = box(b, [4, 4, 4], [1, 1, 1], 1000), lump = box(b, [1, 1, 1], [2.5, 2.5,
      2.5], 2000);
    b.addItem({ kind: 'body', ref: b.addBody({ kind: 'solid', members: [{ ref: outer, sense: true },
      { ref: hole, sense: false }, { ref: lump, sense: lumpSense }] }) });
    return b.finish();
  };
  const right = build(true);
  assert.deepEqual(volumes(right), [216, -64, 1]);
  const h = await healPart(right, {}, geom);
  assert.deepEqual(volumes(h.model), [216, -64, 1]);
  assert.ok(!h.diagnostics.some((x) => healFix(x) === 'orientShells'), JSON.stringify(h.diagnostics));
  // The lump built facing in (as a void would): turned to face out.
  const wrong = build(false), w = await healPart(wrong, {}, geom);
  assert.deepEqual(volumes(wrong), [216, -64, -1]);
  assert.deepEqual(volumes(w.model), [216, -64, 1]);
});

test('faces: a face whose loops run against its sense flipped where its neighbours agree; alone, left with a note',
  async () => {
  const { cube } = await import('../../cad-brep/test/models.ts');
  // The cube with face row 0's sense flipped (its loops as they were, agreeing with its neighbours').
  const d = cube().finish();
  d.face.sameSense[0] = d.face.sameSense[0] ? 0 : 1;
  const h = await healPart(d, {}, geom);
  const said = h.diagnostics.filter((x) => x.code === 'heal.sensesFlipped');
  assert.equal(said.length, 1, JSON.stringify(h.diagnostics));
  const flipped = dataOf(said[0], 'heal.sensesFlipped');
  assert.deepEqual([flipped.faces.length, flipped.inClosed, flipped.inSheets], [1, 1, 0]);
  assert.equal(h.model.face.sameSense[0], cube().finish().face.sameSense[0]);
  assert.deepEqual(volumes(h.model), [1]);
  const a = openAnalysis(new Uint8Array(h.analysis!.buffer));
  // The shells step measured the flipped face again (the faces step's measure, taken before the flip, is flagged):
  // the volume known, the facing found by it and point classification both.
  assert.ok(Math.abs(a.shell.volume[0]! - 1) < 1e-9, `${a.shell.volume[0]}`);
  assert.deepEqual([...a.shell.facingFrom], [3]);
  assert.deepEqual([...a.face.turned], [1, 0, 0, 0, 0, 0]);
  // Healing again with orientShells off: the face stays flipped.
  const off = await healedAgain(geom, h, { fixes: { orientShells: false } });
  assert.equal(off.model.face.sameSense[0], cube().finish().face.sameSense[0]);
  // One face on its own (a sheet of one unit square, counter-clockwise about +z), its sense against its loop (its
  // plane's normal +z, the face's sense false): no neighbour to tell, so left, noted.
  const b = new BrepBuilder();
  const surface = b.addSurface({ kind: 'plane', position: { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] } });
  const P = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]], V = P.map((point) => b.addVertex({ point }));
  const edges = P.map((p, i) => {
    const q = P[(i + 1) % 4]!;
    const curve = b.addCurve({ kind: 'line', point: p, direction: q.map((x, k) => x - p[k]!), magnitude: 1 });
    return b.addEdge({ curve, start: V[i]!, end: V[(i + 1) % 4]!, sameSense: true });
  });
  const face = b.addFace({ surface, sameSense: false, loops: [{ kind: 'edge', bound: 'outer', sense: true,
    coedges: edges.map((edge) => ({ edge, orientation: 'forward' as const })) }], id: 77 });
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: b.addShell({ kind: 'open',
    faces: [{ face, sense: true }] }), sense: true }] }) });
  const lone = await healPart(b.finish(), {}, geom);
  assert.ok(!lone.diagnostics.some((x) => x.code === 'heal.sensesFlipped'), JSON.stringify(lone.diagnostics));
  assert.ok(lone.diagnostics.some((x) => x.severity === 'info' && hasCode(x, 'heal.sensesLeft')
    && x.data.why === 'alone' && x.data.faces.map((f) => f.id).join() === '77'),
    JSON.stringify(lone.diagnostics));
});

test('a void the volume alone says faces the wrong way: turned, with a warning that the volume decided alone', () => {
  // The void facing into the material (volume +1, inside the outer shell): with point classification unable to tell,
  // turned by the volume, said; with it answering as the volume does, turned by both.
  const d = model(true, true);
  const unsure = { side: () => ({ side: 'unknown' as const, why: 'noClearOffset' as const }) };
  const alone = shellVerdicts(d, oracle, unsure as never);
  assert.deepEqual(alone.verdicts.map((v) => [v.wrong, v.by]), [[false, 'volume'], [true, 'volume']]);
  assert.ok(alone.diagnostics.some((x) => x.severity === 'warning' && hasCode(x, 'heal.shellOrientedBy')
    && x.data.shell.row === 1 && x.data.shell.id === d.shell.id[1] && x.data.by === 'volume'
    && x.data.why === 'noClearOffset'),
  JSON.stringify(alone.diagnostics));
  const sure = { side: () => ({ side: 'outside' as const }) };
  const turned = shellVerdicts(d, oracle, sure as never);
  assert.deepEqual(turned.verdicts.map((v) => [v.wrong, v.by]), [[false, 'both'], [true, 'both']]);
  // The outer shell built facing in: by the volume alone, turned likewise.
  const outer = shellVerdicts(model(false, false), oracle, unsure as never);
  assert.deepEqual(outer.verdicts.map((v) => [v.wrong, v.by]), [[true, 'volume'], [false, 'volume']]);
});

test('loopWinding: the loops\' 3D winding about the face\'s normal, either sense, on planes and periodic faces; '
  + 'the faces step flips only what it confirms', async () => {
  const { cube } = await import('../../cad-brep/test/models.ts');
  const { seamCylinder } = await import('../../cad-brep/test/models.ts');
  const windings = (d: BrepData) => {
    using g = new Geometry(geom, new Uint8Array(d.buffer));
    return Array.from({ length: d.face.id.length }, (_, f) => loopWinding(g, d, f));
  };
  const flipped = (d: BrepData, faces: number[]) => {
    const m = openBrep(new Uint8Array(d.buffer.slice(0)));
    for (const f of faces) m.face.sameSense[f] = m.face.sameSense[f] ? 0 : 1;
    return m;
  };
  // The cube: every face with its sense; each one's sense flipped (its loops then against it), -1.
  const c = cube().finish();
  assert.deepEqual(windings(c), [1, 1, 1, 1, 1, 1]);
  assert.deepEqual(windings(flipped(c, [0, 1, 2, 3, 4, 5])), [-1, -1, -1, -1, -1, -1]);
  // A square with a round hole (the point not in the hole, where the loops wind 0), and a quarter of a cylinder
  // across its seam (the parity's period folded): told either sense.
  const ring = holed();
  assert.deepEqual([windings(ring), windings(flipped(ring, [0]))], [[1], [-1]]);
  const quarter = seamQuarter();
  assert.deepEqual([windings(quarter), windings(flipped(quarter, [0]))], [[1], [-1]]);
  // The same quarter, its top's p-curve given a period below the others' (the pieces jump a period): folded, told.
  const jump = seamQuarter(true);
  assert.deepEqual([windings(jump), windings(flipped(jump, [0]))], [[1], [-1]]);
  // A cone's part, apex to base, past half way round, its loop closed along the apex's pole line (its travel round
  // past half a period): told.
  const half = halfCone();
  assert.deepEqual([windings(half), windings(flipped(half, [0]))], [[1], [-1]]);
  // A cylinder's side, a band round it: seen edge-on from any point of it, so not told, either sense.
  const y = seamCylinder().finish();
  assert.deepEqual([windings(y), windings(flipped(y, [0]))], [[undefined], [undefined]]);
  // A cylinder face whose one loop runs round it once (along the bottom half way, up, along the top's other half,
  // down: Checking_Fixture_Clamping #5594's #8400): it bounds no face, so not told, either sense.
  const r = roundOnce();
  assert.deepEqual([windings(r), windings(flipped(r, [0]))], [[undefined], [undefined]]);
  // A torus band from its outer equator up to its top circle, round the axis: closed both ways, a band and its
  // complement are both bands, so not told, either sense.
  const t = torusBand();
  assert.deepEqual([windings(t), windings(flipped(t, [0]))], [[undefined], [undefined]]);
  // A ball less the cap beyond a flat (its sphere face's one loop a hole, running against the face's sense rightly):
  // not told; its flat (a plane) told.
  const { ballWithFlat } = await import('../../tess-kerne/native/test/models.ts');
  assert.deepEqual(windings(ballWithFlat().finish()), [undefined, 1]);
  // The faces step: a face the flag says is against its sense, its neighbours agreeing, isn't flipped where the
  // winding refuses or can't tell.
  const all = () => true;
  assert.deepEqual(faceSenses(c, (f) => f === 0, () => false), { inClosed: [], inSheets: [], alone: [], disputed: [],
    refused: [0], unconfirmed: [] });
  assert.deepEqual(faceSenses(c, (f) => f === 0, () => undefined), { inClosed: [], inSheets: [], alone: [],
    disputed: [], refused: [], unconfirmed: [0] });
  assert.deepEqual(faceSenses(c, (f) => f === 0, all).inClosed, [0]);
  // Healing a cylinder's side beside its bottom disk, the side's sense flipped: the flag says its loops run against
  // it; the side is seen edge-on, so its winding can't tell, but the disk shares its circle the other way and its own
  // loop runs with its sense: the faces step flips it, loopSense on or off.
  const { cylinderSide } = await import('./models.ts');
  const side = openBrep(new Uint8Array(cylinderSide({}, 1e-6, 0, undefined, 2, undefined, true).finish().buffer
    .slice(0)));
  side.face.sameSense[0] = 0;
  const face9 = [{ id: 9, row: 0 }];
  const flippedSaid = ['warning', 'heal.sensesFlipped', { faces: face9, inClosed: 0, inSheets: 1 }];
  const said = (r: { diagnostics: Diagnostic[] }) => r.diagnostics.map((x) => [x.severity, x.code, x.data]);
  for (const opts of [{}, { fixes: { loopSense: false } }]) {
    const hs = await healPart(side, opts, geom);
    assert.deepEqual(said(hs), [flippedSaid], JSON.stringify(opts));
    assert.equal(hs.model.face.sameSense[0], 1);
    assert.equal(hs.analysis!.face.turned[0], 1);
  }
  // Healing a cube whose face the flag would wrongly call against its sense: nothing flipped (the winding refuses).
  const h = await healPart(c, {}, geom);
  assert.ok(!h.diagnostics.some((x) => x.code === 'heal.sensesFlipped'), JSON.stringify(h.diagnostics));
});

/** A torus band (major radius 5, minor 1, about z) from its outer equator (v = 0) to its top circle (v = pi / 2). */
function torusBand(lid = false, wall = false): BrepData {
  const b = new BrepBuilder();
  const axis = { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] };
  const bottom = b.addCurve({ kind: 'circle', position: axis, radius: 6 });
  const top = b.addCurve({ kind: 'circle', position: { ...axis, origin: [0, 0, 1] }, radius: 5 });
  const seam = b.addCurve({ kind: 'circle', position: { origin: [5, 0, 0], axis: [0, -1, 0], xDir: [1, 0, 0] },
    radius: 1 });
  const v0 = b.addVertex({ point: [6, 0, 0] }), v1 = b.addVertex({ point: [5, 0, 1] });
  const eBottom = b.addEdge({ curve: bottom, start: v0, end: v0, sameSense: true, range: [0, 2 * Math.PI] });
  const eTop = b.addEdge({ curve: top, start: v1, end: v1, sameSense: true, range: [0, 2 * Math.PI] });
  const eSeam = b.addEdge({ curve: seam, start: v0, end: v1, sameSense: true, range: [0, Math.PI / 2] });
  const torus = b.addSurface({ kind: 'torus', position: axis, majorRadius: 5, minorRadius: 1 } as never);
  const face = b.addFace({ surface: torus, sameSense: true, loops: [{ kind: 'edge', bound: 'outer', sense: true,
    coedges: [{ edge: eBottom, orientation: 'forward' }, { edge: eSeam, orientation: 'forward' },
      { edge: eTop, orientation: 'reversed' }, { edge: eSeam, orientation: 'reversed' }] }], id: 9 });
  const faces = [{ face, sense: true }];
  if (lid) {
    faces.push({ face: b.addFace({ surface: b.addSurface({ kind: 'plane', position: { ...axis, origin: [0, 0, 1] } }),
      sameSense: true, loops: [{ kind: 'edge', bound: 'outer', coedges: [{ edge: eTop, orientation: 'forward' }] }],
      id: 10 }), sense: true });
  }
  if (wall) {
    const v2 = b.addVertex({ point: [6, 0, -5] });
    const eLow = b.addEdge({ curve: b.addCurve({ kind: 'circle', position: { ...axis, origin: [0, 0, -5] },
      radius: 6 }), start: v2, end: v2, sameSense: true, range: [0, 2 * Math.PI] });
    const eUp = b.addEdge({ curve: b.addCurve({ kind: 'line', point: [6, 0, -5], direction: [0, 0, 1],
      magnitude: 1 }), start: v2, end: v0, sameSense: true, range: [0, 5] });
    faces.push({ face: b.addFace({ surface: b.addSurface({ kind: 'cylinder', position: axis, radius: 6 }),
      sameSense: true, loops: [{ kind: 'edge', bound: 'outer', coedges: [{ edge: eLow, orientation: 'forward' },
        { edge: eUp, orientation: 'forward' }, { edge: eBottom, orientation: 'reversed' },
        { edge: eUp, orientation: 'reversed' }] }], id: 11 }), sense: true });
  }
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: b.addShell({ kind: 'open', faces }),
    sense: true }] }) });
  return b.finish();
}

test('confirmAgainst: the winding where it tells; else, off surfaces closing round, more neighbours whose loops run '
  + 'with their senses than against', () => {
  const measure = (flags: string[], value = 10, error = 0) => () =>
    ({ area: { status: 'ok', value, error }, flags }) as unknown as FaceMeasure;
  const clean = measure([]), no = () => false;
  const open = (d: BrepData) => new Geometry(geom, new Uint8Array(d.buffer));
  // A cylinder's side (row 0, seen edge-on: its winding can't tell) beside its bottom disk (row 1, a plane, told).
  const side = () => openBrep(new Uint8Array(cylinderSide({}, 1e-6, 0, undefined, 2, undefined, true).finish().buffer
    .slice(0)));
  const s = side(), gs = open(s);
  assert.deepEqual([loopWinding(gs, s, 0), loopWinding(gs, s, 1), closedRound(gs, s, 0)], [undefined, 1, false]);
  assert.equal(confirmAgainst(gs, s, 0, [1], no, clean), true);
  assert.equal(confirmAgainst(gs, s, 0, [], no, clean), undefined, 'no neighbour');
  // The disk's sense flipped: its loop against it. Not flipped by this step (not flagged): against, so left; flagged
  // (this step flips it): with.
  const f = side();
  f.face.sameSense[1] = 0;
  const gf = open(f);
  assert.equal(loopWinding(gf, f, 1), -1);
  assert.equal(confirmAgainst(gf, f, 0, [1], no, clean), undefined);
  assert.equal(confirmAgainst(gf, f, 0, [1], (n) => n === 1, clean), true);
  // A face's own winding decides where it tells: the disk confirmed against its sense whatever its neighbours say.
  assert.equal(confirmAgainst(gf, f, 1, [0], no, clean), true);
  assert.equal(confirmAgainst(gs, s, 1, [0], no, clean), false);
  // A neighbour that can't tell either (the side, seen edge-on) reads the oracle's measure: clean, with; flagged,
  // against; its area within 4 x its error, or another flag, nothing. One each way ties: left.
  const twice = (m: () => FaceMeasure) => confirmAgainst(gs, s, 0, [0, 1], no, m);
  assert.equal(twice(clean), true, 'the side as its own neighbour, clean: with');
  assert.equal(twice(measure(['orientation'])), undefined, 'one with, one against: a tie');
  assert.equal(twice(measure(['orientation'], 10, 3)), true, 'its area unsure: no word');
  assert.equal(twice(measure(['orientation', 'winds'])), true, 'another flag: no word');
  // A torus band under a flat lid: the lid's loop with its sense, its edge used once each way, but the band's
  // surface closes round what its loops leave out, so the oracle's flag can't be confirmed by neighbours: left.
  const t = torusBand(true), gt = open(t);
  assert.deepEqual([loopWinding(gt, t, 0), loopWinding(gt, t, 1), closedRound(gt, t, 0)], [undefined, 1, true]);
  assert.equal(confirmAgainst(gt, t, 0, [1], no, clean), undefined);
  // As a neighbour, it says nothing either, whatever its measure: a cylinder band below it (seen edge-on, its winding
  // not told) with only the torus beside it is left.
  const w = torusBand(false, true), gw = open(w);
  assert.deepEqual([loopWinding(gw, w, 1), closedRound(gw, w, 1)], [undefined, false]);
  assert.equal(confirmAgainst(gw, w, 1, [0], no, clean), undefined);
  gw.dispose();
  for (const x of [gs, gf, gt]) x.dispose();
});

/** A cylinder (radius 2 about z) face of one loop that runs round it once: z = 0 from 0 to pi, up, z = 5 on to 2 pi. */
function roundOnce(): BrepData {
  const b = new BrepBuilder();
  const axis = { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] };
  const bottom = b.addCurve({ kind: 'circle', position: axis, radius: 2 });
  const top = b.addCurve({ kind: 'circle', position: { ...axis, origin: [0, 0, 5] }, radius: 2 });
  const at0 = b.addCurve({ kind: 'line', point: [2, 0, 0], direction: [0, 0, 1], magnitude: 1 });
  const atPi = b.addCurve({ kind: 'line', point: [-2, 0, 0], direction: [0, 0, 1], magnitude: 1 });
  const [b0, bPi, t0, tPi] = [[2, 0, 0], [-2, 0, 0], [2, 0, 5], [-2, 0, 5]].map((point) => b.addVertex({ point }));
  const eBottom = b.addEdge({ curve: bottom, start: b0!, end: bPi!, sameSense: true, range: [0, Math.PI] });
  const eUp = b.addEdge({ curve: atPi, start: bPi!, end: tPi!, sameSense: true, range: [0, 5] });
  const eTop = b.addEdge({ curve: top, start: tPi!, end: t0!, sameSense: true, range: [Math.PI, 2 * Math.PI] });
  const eDown = b.addEdge({ curve: at0, start: b0!, end: t0!, sameSense: true, range: [0, 5] });
  const cylinder = b.addSurface({ kind: 'cylinder', position: axis, radius: 2 });
  const face = b.addFace({ surface: cylinder, sameSense: true, loops: [{ kind: 'edge', bound: 'outer', sense: true,
    coedges: [{ edge: eBottom, orientation: 'forward' }, { edge: eUp, orientation: 'forward' },
      { edge: eTop, orientation: 'forward' }, { edge: eDown, orientation: 'reversed' }] }], id: 9 });
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: b.addShell({ kind: 'open',
    faces: [{ face, sense: true }] }), sense: true }] }) });
  return b.finish();
}

/** The square [-2, 2]^2 in z = 0 (normal +z), a hole of radius 1 at its centre. */
function holed(): BrepData {
  const b = new BrepBuilder();
  const axis = { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] };
  const P = [[-2, -2, 0], [2, -2, 0], [2, 2, 0], [-2, 2, 0]], V = P.map((point) => b.addVertex({ point }));
  const sides = P.map((p, i) => {
    const q = P[(i + 1) % 4]!;
    const curve = b.addCurve({ kind: 'line', point: p, direction: q.map((x, k) => (x - p[k]!) / 4), magnitude: 1 });
    return b.addEdge({ curve, start: V[i]!, end: V[(i + 1) % 4]!, sameSense: true, range: [0, 4] });
  });
  const v = b.addVertex({ point: [1, 0, 0] });
  const hole = b.addEdge({ curve: b.addCurve({ kind: 'circle', position: axis, radius: 1 }), start: v, end: v,
    sameSense: true, range: [0, 2 * Math.PI] });
  const face = b.addFace({ surface: b.addSurface({ kind: 'plane', position: axis }), sameSense: true, loops: [
    { kind: 'edge', bound: 'outer', sense: true,
      coedges: sides.map((edge) => ({ edge, orientation: 'forward' as const })) },
    { kind: 'edge', bound: 'inner', sense: true, coedges: [{ edge: hole, orientation: 'reversed' }] }] });
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: b.addShell({ kind: 'open',
    faces: [{ face, sense: true }] }), sense: true }] }) });
  return b.finish();
}

/**
 * A quarter of a cylinder (radius 2 about z, z from 0 to 5) from -pi / 4 to pi / 4, across its seam at u = 0; `jump`
 * gives p-curves, the bottom's and the sides' at u from 7 pi / 4 to 9 pi / 4, the top's a period below.
 */
function seamQuarter(jump = false): BrepData {
  const b = new BrepBuilder();
  const axis = { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] };
  const c = Math.SQRT2;
  const bottom = b.addCurve({ kind: 'circle', position: axis, radius: 2 });
  const top = b.addCurve({ kind: 'circle', position: { ...axis, origin: [0, 0, 5] }, radius: 2 });
  const [b0, b1, t0, t1] = [[c, -c, 0], [c, c, 0], [c, -c, 5], [c, c, 5]].map((point) => b.addVertex({ point }));
  const line = (p: number[]) => b.addCurve({ kind: 'line', point: p, direction: [0, 0, 1], magnitude: 1 });
  const eBottom = b.addEdge({ curve: bottom, start: b0!, end: b1!, sameSense: true,
    range: [7 * Math.PI / 4, 9 * Math.PI / 4] });
  const eTop = b.addEdge({ curve: top, start: t0!, end: t1!, sameSense: true,
    range: [7 * Math.PI / 4, 9 * Math.PI / 4] });
  const eRight = b.addEdge({ curve: line([c, c, 0]), start: b1!, end: t1!, sameSense: true, range: [0, 5] });
  const eLeft = b.addEdge({ curve: line([c, -c, 0]), start: b0!, end: t0!, sameSense: true, range: [0, 5] });
  const l2 = (point: number[], direction: number[]) => jump ? b.addCurve({ kind: 'line', point, direction,
    magnitude: 1 }) : undefined;
  const P = Math.PI;
  const face = b.addFace({ surface: b.addSurface({ kind: 'cylinder', position: axis, radius: 2 }), sameSense: true,
    loops: [{ kind: 'edge', bound: 'outer', sense: true, coedges: [
      { edge: eBottom, orientation: 'forward', pcurve: l2([0, 0], [1, 0]) },
      { edge: eRight, orientation: 'forward', pcurve: l2([9 * P / 4, 0], [0, 1]) },
      { edge: eTop, orientation: 'reversed', pcurve: l2([-2 * P, 5], [1, 0]) },
      { edge: eLeft, orientation: 'reversed', pcurve: l2([7 * P / 4, 0], [0, 1]) }] }] });
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: b.addShell({ kind: 'open',
    faces: [{ face, sense: true }] }), sense: true }] }) });
  return b.finish();
}

/** A cone (apex (0, 0, -1), base the unit circle in z = 0) from u = 0 to 1.1 pi: two generators and the base. */
function halfCone(): BrepData {
  const b = new BrepBuilder(), a = 1.1 * Math.PI;
  const axis = { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] };
  const apex = b.addVertex({ point: [0, 0, -1] }), v0 = b.addVertex({ point: [1, 0, 0] });
  const vPi = b.addVertex({ point: [Math.cos(a), Math.sin(a), 0] });
  const generator = (u: number, end: number) => b.addEdge({ curve: b.addCurve({ kind: 'line', point: [0, 0, -1],
    direction: [Math.cos(u) * Math.SQRT1_2, Math.sin(u) * Math.SQRT1_2, Math.SQRT1_2], magnitude: 1 }), start: apex,
    end, sameSense: true, range: [0, Math.SQRT2] });
  const g0 = generator(0, v0), gPi = generator(a, vPi);
  const base = b.addEdge({ curve: b.addCurve({ kind: 'circle', position: axis, radius: 1 }), start: v0, end: vPi,
    sameSense: true, range: [0, a] });
  const face = b.addFace({ surface: b.addSurface({ kind: 'cone', position: axis, radius: 1, semiAngle: Math.PI / 4 }),
    sameSense: true, loops: [{ kind: 'edge', bound: 'outer', sense: true, coedges: [
      { edge: gPi, orientation: 'forward' }, { edge: base, orientation: 'reversed' },
      { edge: g0, orientation: 'reversed' }] }] });
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: b.addShell({ kind: 'open',
    faces: [{ face, sense: true }] }), sense: true }] }) });
  return b.finish();
}

test('a void point classification alone says faces the wrong way, its volume untrusted: said with the volume\'s why',
  () => {
  // The void facing into the material (volume +1), one of its faces (row 6) measured with an error as large as its
  // area: its volume not known, so classification (every face outside) decides alone.
  const untrusted = (f: number) => (f === 6 ? { area: { value: 1, error: 1, status: 'ok' as const }, perimeter: {
    value: 4, error: 0, status: 'ok' as const }, method: 'closedForm' as const, flags: [], offSurface: 0, boundary: 0 }
    : undefined);
  const d = model(true, true), r = shellVerdicts(d, oracle, { side: () => ({ side: 'outside' }) } as never, untrusted);
  assert.deepEqual(r.verdicts.map((v) => [v.wrong, v.by]), [[false, 'both'], [true, 'side']]);
  assert.deepEqual(r.diagnostics.filter((x) => hasCode(x, 'heal.shellOrientedBy')).map((x) => x.data),
    [{ shell: { id: d.shell.id[1], row: 1 }, by: 'side', why: { kind: 'areaUntrusted', face: 6 } }]);
});

test('a shell\'s volume and point classification disagreeing: left, said with the side the classification gave', () => {
  // Classification saying every shell faces out: the outer agrees, the void as built (its volume -1, facing into
  // the material, as a void's should) doesn't. Saying every shell faces in: neither agrees, the void facing out (+1).
  for (const [voidSense, side, wrong, said] of [[false, 'outside', [false, undefined], [1]],
    [true, 'inside', [undefined, undefined], [0, 1]]] as const) {
    const r = shellVerdicts(model(true, voidSense), oracle, { side: () => ({ side }) } as never);
    assert.deepEqual(r.verdicts.map((v) => v.wrong), wrong, side);
    assert.deepEqual(r.diagnostics.filter((x) => hasCode(x, 'heal.shellDisagrees')).map((x) => dataOf(x,
      'heal.shellDisagrees')).map((x) => [x.shell.row, x.side]), said.map((row) => [row, side]), side);
  }
});

test('loopTurns: a shell no turning of its faces fixes, and one whose face to turn another shell holds, left',
  async () => {
  const { cube, withVoid } = await import('../../cad-brep/test/models.ts');
  // One use of one edge turned: across it the faces must differ, across every other agree, which no turning gives.
  const c = cube().finish();
  c.coedge.orientation[0] = c.coedge.orientation[0] ? 0 : 1;
  assert.deepEqual(loopTurns(c).left, [{ shell: 0, why: 'noTurning' }]);
  // The void's shell holding the outer's faces, one of them turned whole: turning it would turn the other shell's.
  const v = withVoid().finish(), outer = facesOf(v, 0);
  for (let k = 0; k < 6; k++) v.faceUse.face[6 + k] = outer[k]!;
  const f = outer[0]!, l = v.face.firstLoop[f]!;
  for (let j = v.loop.first[l]!; j < v.loop.first[l]! + v.loop.count[l]!; j++) {
    v.coedge.orientation[j] = v.coedge.orientation[j] ? 0 : 1;
  }
  assert.deepEqual(loopTurns(v).left, [{ shell: 0, why: 'sharedFace' }, { shell: 1, why: 'sharedFace' }]);
});
