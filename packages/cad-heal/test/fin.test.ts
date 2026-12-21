import assert from 'node:assert/strict';
import test from 'node:test';
import { type BrepData, BrepBuilder, brepFromJson, brepToJson, LOOP_KIND, rowCount }
  from '@ncotb/cad-brep';
import { init } from '@ncotb/cad-geom';
import { hasCode, healFix } from '@ncotb/cad-scene';
import { healPart } from '../src/index.ts';
import { dropFins, finWork, offBox } from '../src/fix/fin.ts';
import { topoWork } from '../src/fix/coincident.ts';
import { assertRebuilt } from './models.ts';
import { fixErrors, healedAgain } from './util.ts';
import { type Fin, type V3, finned } from './fixtures.ts';

const module = await init();
const errors = (d: BrepData) => fixErrors(d).map((x) => x.code);

/** Each edge's uses in the model's shells, by id: those not once each way. */
function unpaired(d: BrepData): number[] {
  const w = new Map<number, [number, number]>();
  for (let f = 0; f < rowCount(d, 'face'); f++) {
    for (let l = d.face.firstLoop[f]!; l < d.face.firstLoop[f]! + d.face.loopCount[f]!; l++) {
      if (d.loop.kind[l] !== LOOP_KIND.edge) continue;
      for (let c = d.loop.first[l]!; c < d.loop.first[l]! + d.loop.count[l]!; c++) {
        const k = w.get(d.coedge.edge[c]!) ?? [0, 0];
        k[d.coedge.orientation[c] ? 1 : 0]++;
        w.set(d.coedge.edge[c]!, k);
      }
    }
  }
  return [...w].filter(([, [a, b]]) => a !== 1 || b !== 1).map(([e]) => d.edge.id[e]!);
}

test('the fixture: a closed shell, the fin\'s faces back to back', () => {
  for (const x of [{ th: 0.001 }, { th: 0.001, hole: true }, { th: 0.001, hole: true, flipped: true },
    { th: 0.001, bulge: 0.05 }, { th: 0.001, straight: true }]) {
    const d = finned(x);
    assert.deepEqual(unpaired(d), [], JSON.stringify(x));
    assert.deepEqual(errors(d), [], JSON.stringify(x));
  }
});

test('finDrop: a fin within the tolerance dropped, the shell closed along its root', () => {
  for (const th of [0, 0.001, 0.009]) {
    const r = dropFins(module, finned({ th }));
    assert.ok(r, `th ${th}`);
    assert.equal(r.left.length, 0);
    assert.equal(r.fins.length, 1);
    const f = r.fins[0]!;
    assert.deepEqual(f.faces, [51, 52]);
    assert.deepEqual(f.root.map((p) => [...p]).sort((a, b) => a[0]! - b[0]!), [[64, 66], [65, 67]]);
    assert.deepEqual(f.bands, []);
    assert.ok(Math.abs(f.width - th) < 1e-12 && Math.abs(f.moved - th) < 1e-12, `${f.width} ${f.moved}`);
    assert.equal(f.tolerance, 0.01);
    const m = r.model;
    assert.deepEqual([...m.face.id], [21, 22, 23, 24, 25, 26]);
    // The top's slot gone with the fin: its one loop left.
    assert.equal(m.face.loopCount[1], 1);
    assert.equal(rowCount(m, 'edge'), 12);
    assert.deepEqual([...m.vertex.id].sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8]);
    assert.deepEqual(unpaired(m), []);
    assert.deepEqual(errors(m), []);
    assert.deepEqual(Array.from(r.faceFrom), [0, 1, 2, 3, 4, 5]);
  }
});

test('finDrop: a fin across the top, the top\'s two faces meeting along its root, the root\'s tolerances grown', () => {
  for (const th of [0.001, 0.009]) {
    const d = finned({ th, wide: true });
    assert.deepEqual(unpaired(d), []);
    const r = dropFins(module, d);
    assert.equal(r?.fins.length, 1);
    const m = r!.model;
    assert.deepEqual([...m.face.id], [21, 22, 27, 23, 24, 25, 26]);
    assert.deepEqual(unpaired(m), []);
    assert.deepEqual(errors(m), []);
    // The kept root edges (#64, #65) now the two top faces', their tolerance grown to cover the merged ones by
    // healing's margin; M's (#35) to reach M'.
    const tolOf = (table: 'edge' | 'vertex', id: number) => m[table].tolerance[[...m[table].id].indexOf(id)]!;
    for (const e of [64, 65]) assert.ok(tolOf('edge', e) >= 1.1 * th - 1e-15, `edge ${e} ${tolOf('edge', e)}`);
    assert.ok(tolOf('vertex', 35) >= th - 1e-15, `vertex ${tolOf('vertex', 35)}`);
    assert.ok(!m.vertex.id.includes(36) && !m.edge.id.includes(66) && !m.edge.id.includes(67));
  }
});

test('finDrop: a hole through the fin, its wall removed as a band, whichever way the circles run', () => {
  for (const flipped of [false, true]) {
    const r = dropFins(module, finned({ th: 0.002, hole: true, flipped }));
    assert.ok(r);
    assert.equal(r.fins.length, 1);
    const f = r.fins[0]!;
    assert.deepEqual(f.root.map((p) => [...p]).sort((a, b) => a[0]! - b[0]!), [[64, 66], [65, 67], [71, 72]]);
    assert.deepEqual(f.bands, [53]);
    assert.deepEqual([...r.model.face.id], [21, 22, 23, 24, 25, 26]);
    assert.deepEqual(unpaired(r.model), []);
    assert.deepEqual(errors(r.model), []);
  }
});

test('finDrop: fins left, and why; faces not a fin untouched', () => {
  const left = (x: Fin) => {
    const r = dropFins(module, finned(x));
    assert.ok(r, JSON.stringify(x));
    assert.equal(r.fins.length, 0, JSON.stringify(x));
    assert.equal(rowCount(r.model, 'face'), 8 + (x.hole || x.plug ? 1 : 0), JSON.stringify(x));
    return r.left.map((l) => [l.faces, l.why]);
  };
  // M' past the tolerance from M; B's root one line where A's is two; an arc bowing past the tolerance; a face named.
  assert.deepEqual(left({ th: 0.001, mx: 0.52 }), [[[51, 52], { kind: 'rootUnpaired', edge: 66 }]]);
  assert.deepEqual(left({ th: 0.001, straight: true }), [[[51, 52], { kind: 'rootUnpaired', edge: 66 }]]);
  const arc = left({ th: 0.001, bulge: 0.05 });
  assert.equal(arc.length, 1);
  const w = arc[0]![1] as { kind: string; edges: number[]; apart: number };
  assert.equal(w.kind, 'rootApart');
  assert.deepEqual(w.edges, [64, 66]);
  assert.ok(w.apart > 0.01 && w.apart <= 0.05 + 1e-9, `${w.apart}`);
  assert.deepEqual(left({ th: 0.001, name: 52 }), [[[51, 52], { kind: 'named', face: 52 }]]);
  // M' moved 0.009 onto M, its spur 0.02 long (past a quarter of it); at 0.001, not past, and dropped.
  const far = left({ th: 0.009, spur: true });
  assert.equal(far.length, 1);
  const f = far[0]![1] as { kind: string; edge: number; length: number; moved: number };
  assert.deepEqual([f.kind, f.edge], ['edgeMovedFar', 68]);
  assert.ok(Math.abs(f.length - 0.02) < 1e-9 && Math.abs(f.moved - 0.009) < 1e-12, `${f.length} ${f.moved}`);
  assert.equal(dropFins(module, finned({ th: 0.001, spur: true }))?.fins.length, 1);
  // A's hole plugged, B without one: A's circle has no pair.
  assert.deepEqual(left({ th: 0.001, plug: true }), [[[51, 52], { kind: 'rootUnpaired', edge: 71 }]]);
  // The fin's faces a shell of their own: dropping them would empty it.
  assert.deepEqual(left({ th: 0.001, own: true }), [[[51, 52], { kind: 'shellEmptied' }]]);
  // Faces apart by more than the tolerance, or whose vertices lie on each other's surface but whose insides don't (B
  // bumped out past it), or a rim edge a third face uses: no fin, nothing said.
  assert.equal(dropFins(module, finned({ th: 0.03 })), undefined);
  assert.equal(dropFins(module, finned({ th: 0.001, bump: 0.05 })), undefined);
  assert.equal(dropFins(module, finned({ th: 0.001, cap: true })), undefined);
  assert.equal(dropFins(module, finned({ th: 0.001, sameWay: true })), undefined);
  // (Flat, the patch is a fin.)
  assert.equal(dropFins(module, finned({ th: 0.001, bump: 0 }))?.fins.length, 1);
});

test('finDrop in healPart: on by default, said by its code, its switch, healed again', async () => {
  const d = finned({ th: 0.001, hole: true });
  const h = await healPart(d, {}, module);
  assert.deepEqual([...h.model.face.id], [21, 22, 23, 24, 25, 26]);
  assert.deepEqual(errors(h.model), []);
  const said = h.diagnostics.filter((x) => hasCode(x, 'heal.finDropped'));
  assert.equal(said.length, 1);
  assert.equal(healFix(said[0]!), 'finDrop');
  assert.deepEqual(hasCode(said[0]!, 'heal.finDropped') && said[0]!.data.faces, [51, 52]);
  assert.deepEqual(hasCode(said[0]!, 'heal.finDropped') && said[0]!.data.bands, [53]);
  // (Rebuilt as healed: the curve rows the fins' faces alone used dropped, as rule 13 leaves them out.)
  assertRebuilt(h.model, 'finDrop');
  assert.ok(h.model.curve.kind.length < d.curve.kind.length);
  const off = await healPart(d, { fixes: { finDrop: false } }, module);
  assert.deepEqual([...off.model.face.id].sort((a, b) => a - b), [21, 22, 23, 24, 25, 26, 51, 52, 53]);
  assert.equal(off.diagnostics.filter((x) => hasCode(x, 'heal.finDropped') || hasCode(x, 'heal.finLeft')).length, 0);
  const again = await healPart(h.model, {}, module, undefined, h.analysis);
  assert.equal(again.changed, false);
  assert.deepEqual(new Uint8Array(again.model.buffer), new Uint8Array(h.model.buffer));
  // With the fix off: the healed model as it is, the fin still dropped (reload to start again).
  const back = await healedAgain(module, h, { fixes: { finDrop: false } });
  assert.deepEqual([...back.model.face.id], [21, 22, 23, 24, 25, 26]);
  const left = await healPart(finned({ th: 0.001, mx: 0.52 }), {}, module);
  const l = left.diagnostics.filter((x) => hasCode(x, 'heal.finLeft'));
  assert.equal(l.length, 1);
  assert.equal(healFix(l[0]!), 'finDrop');
});

/** k copies of a model as one, each its own shells and bodies (rows offset, ids as they were, no items). */
function repeated(d: BrepData, k: number): BrepData {
  const j = brepToJson(d), b = new BrepBuilder(j.uncertainty === undefined ? {} : { uncertainty: j.uncertainty });
  for (let i = 0; i < k; i++) {
    const [oc, os, ov, oe, of, osh] = [j.curves.length, j.surfaces.length, j.vertices.length, j.edges.length,
      j.faces.length, j.shells.length].map((n) => i * n) as [number, number, number, number, number, number];
    for (const c of j.curves) b.addCurve(c);
    for (const x of j.surfaces) b.addSurface(x);
    for (const v of j.vertices) b.addVertex(v);
    for (const e of j.edges) {
      const at = (v: number | undefined) => v === undefined || v < 0 ? v : v + ov;
      b.addEdge({ ...e, curve: e.curve! + oc, start: at(e.start), end: at(e.end) });
    }
    for (const f of j.faces) {
      b.addFace({ ...f, surface: f.surface + os, loops: f.loops.map((l) => {
        assert.equal(l.kind, 'edge');
        return { ...l, coedges: l.coedges!.map((c) => ({ ...c, edge: c.edge + oe })) };
      }) });
    }
    for (const x of j.shells) b.addShell({ ...x, faces: x.faces.map((f) => ({ ...f, face: f.face + of })) });
    for (const x of j.bodies) b.addBody({ ...x, members: x.members.map((m) => ({ ...m, ref: m.ref + osh })) });
  }
  return b.finish();
}

/**
 * A prism over a regular n-gon (radius 1, height 1), closed: its bottom one face of n edges with n neighbours, every
 * edge a candidate pair's, none a fin.
 */
function prism(n: number): BrepData {
  const b = new BrepBuilder({ uncertainty: 0.01 });
  const at = (k: number, z: number): V3 => [Math.cos(2 * Math.PI * k / n), Math.sin(2 * Math.PI * k / n), z];
  const bot = Array.from({ length: n }, (_, k) => b.addVertex({ point: at(k, 0), id: 1 + k }));
  const top = Array.from({ length: n }, (_, k) => b.addVertex({ point: at(k, 1), id: 1 + n + k }));
  // (One count for every table's ids, as a part's ids are: the vertices', then the edges', then the faces'.)
  let id = 1 + 2 * n;
  const line = (p: V3, q: V3, s: number, t: number) => {
    const dv: V3 = [q[0] - p[0], q[1] - p[1], q[2] - p[2]], m = Math.hypot(dv[0], dv[1], dv[2]);
    return b.addEdge({ curve: b.addCurve({ kind: 'line', point: p, direction: dv.map((c) => c / m) as V3,
      magnitude: m }), start: s, end: t, sameSense: true, range: [0, 1], id: id++ });
  };
  const ring0 = bot.map((v, k) => line(at(k, 0), at(k + 1, 0), v, bot[(k + 1) % n]!));
  const ring1 = top.map((v, k) => line(at(k, 1), at(k + 1, 1), v, top[(k + 1) % n]!));
  const up = bot.map((v, k) => line(at(k, 0), at(k, 1), v, top[k]!));
  const fw = (edge: number) => ({ edge, orientation: 'forward' as const });
  const rv = (edge: number) => ({ edge, orientation: 'reversed' as const });
  const plane = (origin: V3, axis: V3, xDir: V3) => b.addSurface({ kind: 'plane', position: { origin, axis, xDir } });
  const loop = (coedges: { edge: number; orientation: 'forward' | 'reversed' }[]) =>
    [{ kind: 'edge' as const, bound: 'outer' as const, sense: true, coedges }];
  const faces = [
    b.addFace({ surface: plane([0, 0, 0], [0, 0, -1], [1, 0, 0]), sameSense: true, id: id++,
      loops: loop([...ring0].reverse().map(rv)) }),
    b.addFace({ surface: plane([0, 0, 1], [0, 0, 1], [1, 0, 0]), sameSense: true, id: id++,
      loops: loop(ring1.map(fw)) }),
    ...ring0.map((e, k) => {
      const p = at(k, 0), q = at(k + 1, 0), m = 2 * Math.PI * (k + 0.5) / n, cx = q[0] - p[0], cy = q[1] - p[1];
      return b.addFace({ surface: plane(p, [Math.cos(m), Math.sin(m), 0], [cx / Math.hypot(cx, cy),
        cy / Math.hypot(cx, cy), 0]), sameSense: true, id: id++,
      loops: loop([fw(e), fw(up[(k + 1) % n]!), rv(ring1[k]!), rv(up[k]!)]) });
    })];
  const shell = b.addShell({ kind: 'closed', faces: faces.map((face) => ({ face, sense: true })) });
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'solid', members: [{ ref: shell, sense: true }] }) });
  return b.finish();
}

const work = (d: BrepData) => {
  for (const k of Object.keys(finWork) as (keyof typeof finWork)[]) finWork[k] = 0;
  topoWork.loopVisits = 0;
  const r = dropFins(module, d);
  // (Topo's own loop walks counted with the edits'.)
  return { ...finWork, loopVisits: finWork.loopVisits + topoWork.loopVisits, fins: r?.fins.length ?? 0 };
};

test('finDrop\'s work grows with the model, not with a face\'s neighbours times its size: one face of n edges and n '
  + 'neighbours, n doubled', () => {
  const [w1, w2] = [prism(64), prism(128)].map((d) => {
    assert.deepEqual(errors(d), []);
    assert.deepEqual(unpaired(d), []);
    return work(d);
  });
  assert.equal(w1!.fins + w2!.fins, 0);
  // (Each face sampled at most once; at most three points projected for a pair (a vertex each way, then a sample)
  // where none passes; 3n pairs: the bottom's, the top's, the sides'.)
  assert.ok(w2!.sampled <= 128 + 2 && w2!.projected <= 3 * 3 * 128, JSON.stringify(w2));
  for (const k of ['setVisits', 'projected', 'sampled', 'loopVisits'] as const) {
    assert.ok(w2![k] <= 2.2 * w1![k] + 4, `${k}: ${w1![k]} at 64, ${w2![k]} at 128`);
  }
});

test('finDrop samples no face where a vertex of one face, not the other\'s, lies off the other\'s surface: an '
  + 'octagonal prism', () => {
  // (Each pair's unshared vertices are well beyond the tolerance from the other face's plane, so the cheap vertex
  // tests reject every pair before any face is sampled.)
  const w = work(prism(8));
  assert.deepEqual([w.fins, w.sampled], [0, 0], JSON.stringify(w));
  assert.ok(w.projected <= 2 * 3 * 8, JSON.stringify(w));
});

test('offBox: a point farther than the tolerance from the box along any axis, either side; within it, not', () => {
  const box = [0, 1, 10, 12, -5, -4], tol = 0.1, mid = [0.5, 11, -4.5];
  assert.equal(offBox(box, mid, 0, tol), false);
  for (let j = 0; j < 3; j++) {
    for (const [side, sign] of [[0, -1], [1, 1]] as const) {
      const edge = box[2 * j + side]!;
      const at = (d: number) => mid.map((x, i) => (i === j ? edge + sign * d : x));
      assert.equal(offBox(box, at(0.05), 0, tol), false, `axis ${j} side ${side} within`);
      assert.equal(offBox(box, at(0.15), 0, tol), true, `axis ${j} side ${side} beyond`);
    }
  }
  // (The point read from `at` in a longer array.)
  assert.equal(offBox(box, [9, 9, 9, ...mid], 3, tol), false);
  assert.equal(offBox(box, [...mid, 9, 9, 9], 3, tol), true);
});

test('finDrop rejects a vertex off a surface\'s box without projecting it; one within the tolerance of the box is '
  + 'projected (and found on the surface)', () => {
  // B a B-spline (its box x 0.25..0.75, y 0.505..0.507, z 1..1.5): the cube's faces' vertices lie far off it, so
  // their pairs with B are rejected by the box; A's root vertex M, 0.005 short of the box (within the tolerance),
  // is projected, and the fin dropped.
  const w = work(finned({ th: 0.005, bump: 0.002 }));
  assert.equal(w.fins, 1);
  assert.ok(w.boxed >= 1, JSON.stringify(w));
  // The same with B a plane (its box unbounded): nothing rejected by a box, every vertex projected.
  const plane = work(finned({ th: 0.005 }));
  assert.deepEqual([plane.fins, plane.boxed], [1, 0]);
  assert.equal(w.projected + w.boxed, plane.projected);
});

test('finDrop\'s edits visit the loops a fin touches: k fins in one model, k doubled', () => {
  const one = finned({ th: 0.005 });
  const [w1, w2] = [8, 16].map((k) => work(repeated(one, k)));
  assert.deepEqual([w1!.fins, w2!.fins], [8, 16]);
  assert.ok(w2!.loopVisits <= 2.2 * w1!.loopVisits, `loops visited: ${w1!.loopVisits} for 8, ${w2!.loopVisits} for 16`);
  assert.ok(w2!.setVisits <= 2.2 * w1!.setVisits, `edge sets: ${w1!.setVisits} for 8, ${w2!.setVisits} for 16`);
});
