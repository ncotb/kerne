// Details found from anchors (detail-anchors.ts): the evidence a save writes of a part's held details, then those
// details found on the part now from that evidence alone. On the hand-built solids of detail-fixtures.ts, so each
// expectation is what the revision did, not what the matcher gave.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import './geom-module.ts';
import { anchoredMatchJob, DETAIL_TIERS, type DetailEvidence, detailEvidence, detailEvidenceJob,
  matchAnchoredDetails, ROUND_DIGITS, VS_CAP } from '../src/index.ts';
import { BrepBuilder } from '@ncotb/cad-brep';
import { box, edgeKey, edgesOf, faceId, faceKey, joined, model, type Poly, revolved, tiers, tris, type V3,
  vertexId, vertexKey } from './detail-fixtures.ts';

const rounded = (x: number) => Number(x.toPrecision(ROUND_DIGITS)) === x;
const points = (xs: readonly number[] | undefined): V3[] => Array.from({ length: (xs?.length ?? 0) / 3 },
  (_, k) => [xs![3 * k]!, xs![3 * k + 1]!, xs![3 * k + 2]!]);

/** Whether p lies strictly inside an axis-aligned rectangle face of a box: on its plane, inside its other two sides. */
function insideBoxFace(p: V3, lo: V3, hi: V3, axis: number, at: number): boolean {
  if (Math.abs(p[axis]! - at) > 1e-9) return false;
  return [0, 1, 2].every((k) => k === axis || (p[k]! > lo[k]! + 1e-9 && p[k]! < hi[k]! - 1e-9));
}

test('renumbered: faces unchanged by their surfaces\' hash, edges by their curves, vertices by position', async () => {
  const p = box([1, 2, 3]);
  const held = [...p.faces.map((_, j) => faceKey(0, j)), ...edgesOf(p).map((_, k) => edgeKey(0, k)),
    ...p.points.map((_, i) => vertexKey(0, i))];
  const ev = await detailEvidenceJob({ side: { model: model(p) }, held });
  assert.deepEqual(ev.missing, []);
  // Held first in their order; every edge's faces are held, so no support anchors.
  assert.deepEqual(ev.evidence.map((e) => e.detail), held);
  // Each face's evidence as the box says: a plane, four vertices and edges, its corners, points strictly inside it.
  const faces: [number, number][] = [[2, 0], [2, 3], [1, 0], [1, 2], [0, 0], [0, 1]];
  p.faces.forEach((loop, j) => {
    const e = ev.evidence[j]!, [axis, at] = faces[j]!;
    assert.equal(e.surf, 'plane');
    assert.equal(e.nv, 4);
    assert.equal(e.ne, 4);
    assert.deepEqual(new Set(points(e.vs).map((q) => q.join())), new Set(loop.map((v) => p.points[v]!.join())));
    assert.ok(points(e.in).length >= 3, `face ${j}: ${e.in}`);
    for (const q of points(e.in)) assert.ok(insideBoxFace(q, [0, 0, 0], [1, 2, 3], axis, at), `face ${j}: ${q}`);
    assert.ok(e.sh && /^[0-9a-f]{64}$/.test(e.sh));
  });
  const out = await anchoredMatchJob({ now: { model: model(p, 1000) }, evidence: ev.evidence, held });
  assert.deepEqual(out.moved, [...p.faces.map((_, j) => [faceKey(0, j), faceKey(1000, j)]),
    ...edgesOf(p).map((_, k) => [edgeKey(0, k), edgeKey(1000, k)]),
    ...p.points.map((_, i) => [vertexKey(0, i), vertexKey(1000, i)])]);
  assert.deepEqual(out.lost, []);
  assert.deepEqual(tiers(out), { unchanged: 6, curve: 12, position: 8 });
  assert.equal(out.unanchored, 0);
});

test('what is read from the model as it is, what is computed rounded; the same model writes the same', async () => {
  const p = box([1 / 3, 2 / 7, 3 / 11], [0.1, 0.2, 0.3]);
  const held = [faceKey(0, 1), edgeKey(0, 0), vertexKey(0, 5)];
  const ev = await detailEvidence({ side: { model: model(p) }, held });
  const [face, edge, vertex] = ev.evidence as [DetailEvidence, DetailEvidence, DetailEvidence];
  for (const x of [...face.in!, ...face.nf!, face.sv!, ...edge.mid!]) assert.ok(rounded(x), `${x}`);
  // The vertices' points exactly, not rounded.
  assert.deepEqual(vertex.p, p.points[5]);
  const [a, c] = edgesOf(p)[0]!;
  assert.deepEqual(edge.ends, [...p.points[a]!, ...p.points[c]!]);
  assert.ok(points(face.vs).some((q) => q.join() === p.points[4]!.join()));
  assert.deepEqual((await detailEvidence({ side: { model: model(p) }, held })).evidence, ev.evidence);
});

test('a held edge\'s faces kept beside it (support): the edge found by them where its ends moved', async () => {
  const was = box([1, 1, 1]), now = box([1, 1, 2]);
  // Edge (0, 4): up the corner at the origin, between the -y face (2) and the -x face (4); its top end moves.
  const k = edgesOf(was).findIndex(([a, c]) => a === 0 && c === 4);
  const ev = await detailEvidence({ side: { model: model(was) }, held: [edgeKey(0, k)] });
  assert.deepEqual(ev.evidence.map((e) => e.detail), [edgeKey(0, k), faceKey(0, 2), faceKey(0, 4)]);
  assert.deepEqual(ev.evidence[0]!.fs, [faceKey(0, 2), faceKey(0, 4)]);
  const out = await matchAnchoredDetails({ now: { model: model(now, 1000) }, evidence: ev.evidence,
    held: [edgeKey(0, k)] });
  assert.deepEqual(out.moved, [[edgeKey(0, k), edgeKey(1000, k)]]);
  assert.deepEqual(tiers(out), { faces: 1 });
  // Without its faces' evidence the edge is lost: its curve's middle moved.
  const alone = await matchAnchoredDetails({ now: { model: model(now, 1000) }, evidence: ev.evidence.slice(0, 1),
    held: [edgeKey(0, k)] });
  assert.deepEqual(alone.lost, [{ detail: edgeKey(0, k), candidates: [] }]);
  assert.equal(alone.unanchored, 0);
});

test('the surfaces\' hash a fast path only: parameters changed below the tolerance found by overlap', async () => {
  const p = box([1, 1, 1]), held = p.faces.map((_, j) => faceKey(0, j));
  const ev = await detailEvidence({ side: { model: model(p) }, held });
  const shifted = await detailEvidence({ side: { model: model(p, 0, { originShift: 1e-9 }) }, held });
  // The premise: the same planes, other parameters, so other hashes.
  ev.evidence.forEach((e, j) => assert.notEqual(e.sh, shifted.evidence[j]!.sh));
  const out = await matchAnchoredDetails({ now: { model: model(p, 1000, { originShift: 1e-9 }) },
    evidence: ev.evidence, held });
  assert.deepEqual(out.moved, p.faces.map((_, j) => [faceKey(0, j), faceKey(1000, j)]));
  assert.deepEqual(tiers(out), { overlap: 6 });
  // A face turned over: not unchanged (it faces the other way), found by overlap.
  const flipped = await matchAnchoredDetails({ now: { model: model(p, 1000, { flipped: [1] }) },
    evidence: ev.evidence, held });
  assert.deepEqual(flipped.moved, out.moved);
  assert.deepEqual(tiers(flipped), { unchanged: 5, overlap: 1 });
});

test('computed values compared within their rounding: a part far from its origin found by overlap', async () => {
  // At 5000 mm a ninth digit is a hundred-thousandth of a millimetre, past the part's 1e-6 tolerance.
  const p = box([1, 1, 1], [5000.123456789, 4000.987654321, 3000.5]), held = p.faces.map((_, j) => faceKey(0, j));
  const ev = await detailEvidence({ side: { model: model(p) }, held });
  // The premise: the inside points are rounded to nine digits, there coarser than the tolerance.
  for (const e of ev.evidence) for (const x of e.in!) assert.ok(rounded(x) && Math.abs(x) >= 3000);
  const out = await matchAnchoredDetails({ now: { model: model(p, 1000, { originShift: 1e-9 }) },
    evidence: ev.evidence, held });
  assert.deepEqual(out.moved, p.faces.map((_, j) => [faceKey(0, j), faceKey(1000, j)]));
  assert.deepEqual(tiers(out), { overlap: 6 });
});

test('a face moved or split: its sides by overlap; the split face lost, each piece a candidate', async () => {
  const was = box([2, 1, 1]), held = was.faces.map((_, j) => faceKey(0, j));
  const ev = await detailEvidence({ side: { model: model(was) }, held });
  const taller = await matchAnchoredDetails({ now: { model: model(box([2, 1, 2]), 1000) }, evidence: ev.evidence,
    held });
  // The bottom unchanged, the sides overlapping what they were; the top moved off its plane, lost (no neighbours).
  assert.deepEqual(taller.moved, [0, 2, 3, 4, 5].map((j) => [faceKey(0, j), faceKey(1000, j)]));
  assert.deepEqual(taller.lost, [{ detail: faceKey(0, 1), candidates: [] }]);
  assert.deepEqual(tiers(taller), { unchanged: 1, overlap: 4 });
  // The -y face cut at x = 1 into two (as detail-match.test.ts's split).
  const now: Poly = { points: [...was.points, [1, 0, 0], [1, 0, 1]], faces: [[0, 2, 3, 1, 8], [4, 9, 5, 7, 6],
    [0, 8, 9, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5], [8, 1, 5, 9]] };
  const split = await matchAnchoredDetails({ now: { model: model(now, 1000) }, evidence: ev.evidence, held });
  assert.deepEqual(split.lost, [{ detail: faceKey(0, 2), candidates: [faceKey(1000, 2), faceKey(1000, 6)] }]);
  assert.deepEqual(split.moved, [0, 1, 3, 4, 5].map((j) => [faceKey(0, j), faceKey(1000, j)]));
});

test('vs: the first VS_CAP vertices in the model\'s order, with the full counts; a 20-gon\'s prism renumbered',
  async () => {
    const n = 20, ring = (z: number) => Array.from({ length: n }, (_, k): V3 => [Math.cos((2 * Math.PI * k) / n),
      Math.sin((2 * Math.PI * k) / n), z]);
    const p: Poly = { points: [...ring(0), ...ring(1)], faces: [Array.from({ length: n }, (_, k) => n - 1 - k),
      Array.from({ length: n }, (_, k) => n + k),
      ...Array.from({ length: n }, (_, k) => [k, (k + 1) % n, n + ((k + 1) % n), n + k])] };
    const ev = await detailEvidence({ side: { model: model(p) }, held: [faceKey(0, 1)] });
    const top = ev.evidence[0]!;
    assert.equal(top.nv, n);
    assert.equal(top.ne, n);
    // The top's loop n .. 2n - 1: each edge (k, k + 1) from its lower point, so its vertices come in that order.
    assert.deepEqual(points(top.vs), p.points.slice(n, n + VS_CAP));
    const out = await matchAnchoredDetails({ now: { model: model(p, 1000) }, evidence: ev.evidence,
      held: [faceKey(0, 1)] });
    assert.deepEqual(out.moved, [[faceKey(0, 1), faceKey(1000, 1)]]);
    assert.deepEqual(tiers(out), { unchanged: 1 });
  });

test('curved faces unchanged by their hash: a cylinder (its p-curves a period over), a cone, a sphere', async () => {
  for (const kind of ['can', 'frustum', 'dome', 'shifted'] as const) {
    const j = kind === 'dome' ? [0, 2] : [0, 1, 2], e = kind === 'dome' ? [0] : [0, 1, 2];
    const held = [...j.map((f) => faceKey(0, f)), ...e.map((k) => edgeKey(0, k))];
    const ev = await detailEvidence({ side: { model: revolved(kind) }, held });
    assert.deepEqual(ev.missing, [], kind);
    for (const f of ev.evidence.slice(0, j.length)) assert.ok((f.in?.length ?? 0) >= 3, `${kind} ${f.detail}`);
    const out = await matchAnchoredDetails({ now: { model: revolved(kind, 1000) }, evidence: ev.evidence, held });
    assert.deepEqual(out.moved, [...j.map((f) => [faceKey(0, f), faceKey(1000, f)]),
      ...e.map((k) => [edgeKey(0, k), edgeKey(1000, k)])], kind);
    assert.equal(out.byTier[DETAIL_TIERS.indexOf('unchanged')], j.length, kind);
  }
});

test('persistent ids first, unique both ways', async () => {
  const was = box([1, 1, 1]), now = box([3, 1, 1], [5, 0, 0]), ids = ['a', 'b', 'c', 'd', 'e', 'f'];
  const held = was.faces.map((_, j) => faceKey(0, j));
  const ev = await detailEvidence({ side: { model: model(was), facePersistentIds: ids }, held });
  assert.deepEqual(ev.evidence.map((e) => e.pid), ids);
  const out = await matchAnchoredDetails({ now: { model: model(now, 1000), facePersistentIds: [...ids].reverse() },
    evidence: ev.evidence, held });
  assert.deepEqual(out.moved, was.faces.map((_, j) => [faceKey(0, j), faceKey(1000, 5 - j)]));
  assert.deepEqual(tiers(out), { persistent: 6 });
  const twice = await matchAnchoredDetails({ now: { model: model(now, 1000),
    facePersistentIds: ['a', 'a', 'c', 'd', 'e', 'f'] }, evidence: ev.evidence.slice(0, 1), held: [faceKey(0, 0)] });
  assert.deepEqual(twice.lost, [{ detail: faceKey(0, 0), candidates: [faceKey(1000, 0), faceKey(1000, 1)] }]);
});

test('unanchored: a held detail no evidence keeps lost with no candidates and counted; one no row has missing',
  async () => {
    const p = box([1, 1, 1]);
    const ev = await detailEvidence({ side: { model: model(p) }, held: [faceKey(0, 0), 'faces/face#9999', 'faces',
      'detected:2'] });
    assert.deepEqual(ev.missing, ['faces/face#9999']);
    assert.deepEqual(ev.evidence.map((e) => e.detail), [faceKey(0, 0)]);
    const out = await matchAnchoredDetails({ now: { model: model(p, 1000) }, evidence: ev.evidence,
      held: [faceKey(0, 0), faceKey(0, 1), 'faces'] });
    assert.deepEqual(out.moved, [[faceKey(0, 0), faceKey(1000, 0)]]);
    assert.deepEqual(out.lost, [{ detail: faceKey(0, 1), candidates: [] }]);
    assert.equal(out.unanchored, 1);
    // The same ids now: same.
    const same = await matchAnchoredDetails({ now: { model: model(p) }, evidence: ev.evidence, held: [faceKey(0, 0)] });
    assert.deepEqual(same.same, [faceKey(0, 0)]);
  });

test('mesh-only parts: kept ids by id; else by content, unique both ways', async () => {
  const was = [tris([5, 6, 7], (k) => 10 * k)], now = [tris([8, 9, 3], (k) => 10 * k)];
  const held = ['faces/face#5', 'faces/face#6'];
  const kept = await detailEvidence({ side: { fileMeshes: was, idsKept: true }, held });
  assert.ok(kept.evidence.every((e) => e.kept === true && /^[0-9a-f]{64}$/.test(e.ch!)));
  const byId = await matchAnchoredDetails({ now: { fileMeshes: [tris([5, 7], (k) => 10 * k)], idsKept: true },
    evidence: kept.evidence, held });
  assert.deepEqual(byId.same, ['faces/face#5']);
  assert.deepEqual(byId.lost, [{ detail: 'faces/face#6', candidates: [] }]);
  const ev = await detailEvidence({ side: { fileMeshes: was }, held });
  const out = await matchAnchoredDetails({ now: { fileMeshes: now }, evidence: ev.evidence, held });
  assert.deepEqual(out.moved, [['faces/face#5', 'faces/face#8'], ['faces/face#6', 'faces/face#9']]);
  assert.deepEqual(tiers(out), { content: 2 });
  // A content two faces now share: candidates only.
  const twice = await matchAnchoredDetails({ now: { fileMeshes: [tris([8, 9], () => 0)] }, evidence: ev.evidence,
    held: ['faces/face#5'] });
  assert.deepEqual(twice.lost, [{ detail: 'faces/face#5', candidates: ['faces/face#8', 'faces/face#9'] }]);
});

test('work grows linearly with the part: four times the boxes, about four times the work', async () => {
  const counts: number[] = [];
  const run = async (n: number) => {
    // Each box's top moved: the overlap tier at work on every side, the -y faces all on one plane (the grid's work).
    const p = joined(Array.from({ length: n }, (_, k) => box([1, 1, 1], [3 * k, 0, 0])));
    const q = joined(Array.from({ length: n }, (_, k) => box([1, 1, 2], [3 * k, 0, 0])));
    const held = p.faces.map((_, j) => faceKey(0, j));
    const ev = await detailEvidence({ side: { model: model(p) }, held });
    const out = await matchAnchoredDetails({ now: { model: model(q, 100000) }, evidence: ev.evidence, held });
    const tops = new Set(Array.from({ length: n }, (_, k) => faceKey(0, 6 * k + 1)));
    assert.deepEqual(out.moved, held.filter((h) => !tops.has(h)).map((h) => [h, faceKey(100000,
      Number(h.slice('faces/face#'.length)) - 500)]));
    assert.deepEqual(tiers(out), { unchanged: n, overlap: 4 * n });
    counts.push(ev.work, out.work);
    return ev.work + out.work;
  };
  const small = await run(16), large = await run(64);
  assert.ok(large / small < 4 * 1.5, `${counts}`);
});

/**
 * `n` domes along x, 3 apart, as revolved('dome') each (a disc and a half sphere on one circle, no p-curves), ids from
 * `base` (dome k's faces 2k and 2k + 1); `shift` moves each sphere's centre up that far (the same surface within the
 * tolerance, other parameters).
 */
function domes(n: number, base = 0, shift = 0): ArrayBuffer {
  const b = new BrepBuilder({ uncertainty: 1e-6 }), faces: number[] = [];
  for (let k = 0; k < n; k++) {
    const c: V3 = [3 * k, 0, 0], at = (o: V3) => ({ origin: o, axis: [0, 0, 1] as V3, xDir: [1, 0, 0] as V3 });
    const v = b.addVertex({ point: [c[0] + 1, 0, 0], id: vertexId(base, k) });
    const e = b.addEdge({ curve: b.addCurve({ kind: 'circle', position: at(c), radius: 1 }), start: v, end: v,
      sameSense: true, id: base + 200 + k });
    const face = (surface: number, sameSense: boolean, orientation: 'forward' | 'reversed', j: number) =>
      faces.push(b.addFace({ surface, sameSense, loops: [{ kind: 'edge', bound: 'outer', sense: true,
        coedges: [{ edge: e, orientation }] }], id: faceId(base, j) }));
    face(b.addSurface({ kind: 'plane', position: at(c) }), false, 'reversed', 2 * k);
    face(b.addSurface({ kind: 'sphere', position: at([c[0], 0, shift]), radius: 1 }), true, 'forward', 2 * k + 1);
  }
  const shell = b.addShell({ kind: 'closed', faces: faces.map((f) => ({ face: f, sense: true })) });
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'solid', members: [{ ref: shell, sense: true }] }) });
  return b.finish().buffer;
}

test('overlap on spheres without p-curves: found by their surfaces\' boxes, the work linear in their count',
  async () => {
    const run = async (n: number) => {
      const held = Array.from({ length: 2 * n }, (_, j) => faceKey(0, j));
      const ev = await detailEvidence({ side: { model: domes(n) }, held });
      const out = await matchAnchoredDetails({ now: { model: domes(n, 1000, 1e-9) }, evidence: ev.evidence, held });
      assert.deepEqual(out.moved, held.map((h, j) => [h, faceKey(1000, j)]));
      // The discs unchanged; the spheres' hash other, found by their inside points.
      assert.deepEqual(tiers(out), { unchanged: n, overlap: n });
      return out.work;
    };
    const small = await run(8), large = await run(32);
    assert.ok(large / small < 4 * 1.5, `${small} -> ${large}`);
  });

test('unchanged needs the counts: a vertex added past the listed ones leaves the face to overlap', async () => {
  const n = 20, ring = (z: number) => Array.from({ length: n }, (_, k): V3 => [Math.cos((2 * Math.PI * k) / n),
    Math.sin((2 * Math.PI * k) / n), z]);
  const p: Poly = { points: [...ring(0), ...ring(1)], faces: [Array.from({ length: n }, (_, k) => n - 1 - k),
    Array.from({ length: n }, (_, k) => n + k),
    ...Array.from({ length: n }, (_, k) => [k, (k + 1) % n, n + ((k + 1) % n), n + k])] };
  const ev = await detailEvidence({ side: { model: model(p) }, held: [faceKey(0, 1)] });
  // The top's edge (n + 18, n + 19) cut at its middle: its first VS_CAP vertices, plane and inside the same.
  const mid: V3 = [0, 1, 2].map((i) => (p.points[n + 18]![i]! + p.points[n + 19]![i]!) / 2) as V3;
  const top = [...Array.from({ length: 19 }, (_, k) => n + k), 2 * n, n + 19];
  const cut: Poly = { points: [...p.points, mid], faces: p.faces.map((f, j) => (j === 1 ? top
    : j === 2 + 18 ? [18, 19, n + 19, 2 * n, n + 18] : f)) };
  const out = await matchAnchoredDetails({ now: { model: model(cut, 1000) }, evidence: ev.evidence,
    held: [faceKey(0, 1)] });
  assert.deepEqual(out.moved, [[faceKey(0, 1), faceKey(1000, 1)]]);
  assert.deepEqual(tiers(out), { overlap: 1 });
});

test('overlap: two faces merged into one hold it both, so neither takes it', async () => {
  const was = box([2, 1, 1]);
  const split: Poly = { points: [...was.points, [1, 0, 0], [1, 0, 1]], faces: [[0, 2, 3, 1, 8], [4, 9, 5, 7, 6],
    [0, 8, 9, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5], [8, 1, 5, 9]] };
  const held = [faceKey(0, 2), faceKey(0, 6)];
  const ev = await detailEvidence({ side: { model: model(split) }, held });
  const out = await matchAnchoredDetails({ now: { model: model(was, 1000) }, evidence: ev.evidence, held });
  assert.deepEqual(out.moved, []);
  assert.deepEqual(out.lost, held.map((detail) => ({ detail, candidates: [faceKey(1000, 2)] })));
});

test('overlap keeps to the surface\'s kind: a plane become a cylinder over the same points and scalar is lost',
  async () => {
    // The top at z = 1e4 (its plane's offset), a cylinder of radius 1e4 touching it at its centre: the unit face's
    // points within 1.25e-5 of it, inside the part's 1e-4. (An extrusion's scalar is a plane's through the origin,
    // but the overlap tier finds no (u, v) on an extrusion: cad-scene's README.)
    const p = box([1, 1, 1], [0, 0, 1e4 - 1]), held = [faceKey(0, 1)], o = { uncertainty: 1e-4 };
    assert.equal(p.points[4]![2], 1e4);
    const ev = await detailEvidence({ side: { model: model(p, 0, o) }, held });
    assert.equal(ev.evidence[0]!.sv, 1e4);
    const same = await matchAnchoredDetails({ now: { model: model(p, 1000, { ...o, originShift: 1e-9 }) },
      evidence: ev.evidence, held });
    assert.deepEqual(tiers(same), { overlap: 1 });
    const out = await matchAnchoredDetails({ now: { model: model(p, 1000, { ...o, bent: [1], bentRadius: 1e4 }) },
      evidence: ev.evidence, held });
    assert.deepEqual(out.lost, [{ detail: faceKey(0, 1), candidates: [] }]);
  });

test('an edge on another kind of curve over the same points: not by its curve, by its two faces', async () => {
  const p = box([1, 1, 1]), edges = edgesOf(p), k = edges.findIndex(([a, c]) => a === 4 && c === 5);
  const held = [edgeKey(0, k)];
  const ev = await detailEvidence({ side: { model: model(p) }, held });
  const same = await matchAnchoredDetails({ now: { model: model(p, 1000) }, evidence: ev.evidence, held });
  assert.deepEqual(same.moved, [[edgeKey(0, k), edgeKey(1000, k)]]);
  assert.equal(same.byTier[DETAIL_TIERS.indexOf('curve')], 1);
  // Edge (4, 5) along x on the top: bowed up, out of both its faces' planes by at most 1.25e-8.
  const out = await matchAnchoredDetails({ now: { model: model(p, 1000, { arced: [k], arcToward: [0, 0, 1] }) },
    evidence: ev.evidence, held });
  assert.deepEqual(out.moved, [[edgeKey(0, k), edgeKey(1000, k)]]);
  assert.equal(out.byTier[DETAIL_TIERS.indexOf('curve')], 0);
  assert.equal(out.byTier[DETAIL_TIERS.indexOf('faces')], 1);
});
