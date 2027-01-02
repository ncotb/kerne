// The details matcher below a part (detail-match.ts): on polyhedra built by hand (detail-fixtures.ts), whose faces,
// edges and vertices are known by construction, so each expectation is what the revision did (a face moved, split,
// renumbered), not what the matcher gave.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import './geom-module.ts';
import { BrepBuilder, openBrep, surfaceEvaluator } from '@ncotb/cad-brep';
import { DETAIL_TIERS, type DetailMatchInput, detailMatchJob, matchPartDetails, type Mesh } from '../src/index.ts';
import { box, edgeKey, edgesOf, faceId, faceKey, joined, mesh, model, type Poly, revolved, tiers, tris, type V3,
  vertexKey } from './detail-fixtures.ts';


test('renumbered: every face, edge and vertex found at its new id, faces unchanged, the rest by their faces',
  async () => {
  const p = box([1, 2, 3]);
  const held = [...p.faces.map((_, j) => faceKey(0, j)), ...edgesOf(p).map((_, k) => edgeKey(0, k)),
    ...p.points.map((_, i) => vertexKey(0, i))];
  const out = await matchPartDetails({ was: { model: model(p) }, now: { model: model(p, 1000) }, held });
  assert.deepEqual(out.moved, [...p.faces.map((_, j) => [faceKey(0, j), faceKey(1000, j)]),
    ...edgesOf(p).map((_, k) => [edgeKey(0, k), edgeKey(1000, k)]),
    ...p.points.map((_, i) => [vertexKey(0, i), vertexKey(1000, i)])]);
  assert.deepEqual(out.lost, []);
  assert.deepEqual(tiers(out), { unchanged: 6, faces: 20 });
  assert.equal(out.ended, false);
  assert.equal(out.overlapSkipped, 0);
  // Edges without ranges: their middles from their vertices, the same found.
  const bare = await matchPartDetails({ was: { model: model(p, 0, { ranged: false }) },
    now: { model: model(p, 1000, { ranged: false }) }, held });
  assert.deepEqual(bare.moved, out.moved);
  assert.deepEqual(tiers(bare), { unchanged: 6, faces: 20 });
});

test('the same ids: same; a piece\'s suffix kept; groups and detected not matched; an id no row has lost', async () => {
  const p = box([1, 1, 1]);
  const out = await detailMatchJob({ was: { model: model(p) }, now: { model: model(p, 1000) },
    held: [`${faceKey(0, 1)}:2`, 'faces', 'detected:3', 'faces/face#9999', 'edges/face#501'] });
  assert.deepEqual(out.moved, [[`${faceKey(0, 1)}:2`, `${faceKey(1000, 1)}:2`]]);
  assert.deepEqual(out.lost, [{ detail: 'faces/face#9999', candidates: [] }]);
  const same = await matchPartDetails({ was: { model: model(p) }, now: { model: model(p) },
    held: [faceKey(0, 0), vertexKey(0, 7)] });
  assert.deepEqual(same.same, [faceKey(0, 0), vertexKey(0, 7)]);
  assert.deepEqual(same.moved, []);
});

test('a face moved: its sides by overlap, it by its neighbours; without the earlier mesh only the unmoved bottom',
  async () => {
    const was = box([1, 1, 1]), now = box([1, 1, 2]);
    const held = was.faces.map((_, j) => faceKey(0, j));
    const input: DetailMatchInput = { was: { model: model(was), mesh: mesh(was) }, now: { model: model(now, 1000) },
      held };
    const out = await matchPartDetails(input);
    assert.deepEqual(out.moved, was.faces.map((_, j) => [faceKey(0, j), faceKey(1000, j)]));
    assert.deepEqual(tiers(out), { unchanged: 1, overlap: 4, neighbours: 1 });
    // The top's vertices moved, its edges found by the faces on each side.
    const top = [4, 5, 6, 7], edges = edgesOf(was);
    const topEdges = edges.flatMap(([a, c], k) => (top.includes(a) || top.includes(c) ? [k] : []));
    const e = await matchPartDetails({ ...input, held: [...topEdges.map((k) => edgeKey(0, k)),
      ...top.map((i) => vertexKey(0, i))] });
    assert.deepEqual(e.moved, [...topEdges.map((k) => [edgeKey(0, k), edgeKey(1000, k)]),
      ...top.map((i) => [vertexKey(0, i), vertexKey(1000, i)])]);
    const bare = await matchPartDetails({ ...input, was: { model: model(was) } });
    assert.deepEqual(bare.moved, [[faceKey(0, 0), faceKey(1000, 0)]]);
    // A face with one matched neighbour isn't tried by its neighbours: no candidates.
    assert.deepEqual(bare.lost, held.slice(1).map((detail) => ({ detail, candidates: [] })));
    assert.equal(bare.overlapSkipped, 5);
  });

test('a face split: the earlier face lost, each piece a candidate; the faces around it found', async () => {
  // A 2 x 1 x 1 box whose -y face is cut at x = 1 into two (points 8 and 9 on its bottom and top edges).
  const was = box([2, 1, 1]);
  const now: Poly = { points: [...was.points, [1, 0, 0], [1, 0, 1]], faces: [[0, 2, 3, 1], [4, 5, 7, 6],
    [0, 8, 9, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5], [8, 1, 5, 9]] };
  // (The bottom and top faces gain a vertex each: [0, 2, 3, 1] and [4, 5, 7, 6] read as loops over 8 and 9 too.)
  now.faces[0] = [0, 2, 3, 1, 8];
  now.faces[1] = [4, 9, 5, 7, 6];
  const held = was.faces.map((_, j) => faceKey(0, j));
  const out = await matchPartDetails({ was: { model: model(was), mesh: mesh(was) }, now: { model: model(now, 1000) },
    held });
  assert.deepEqual(out.lost, [{ detail: faceKey(0, 2), candidates: [faceKey(1000, 2), faceKey(1000, 6)] }]);
  assert.deepEqual(out.moved, [0, 1, 3, 4, 5].map((j) => [faceKey(0, j), faceKey(1000, j)]));
});

test('persistent ids first: faces found by them whatever their geometry; one two faces share matches neither',
  async () => {
    const was = box([1, 1, 1]), now = box([3, 1, 1], [5, 0, 0]);
    const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
    const held = was.faces.map((_, j) => faceKey(0, j));
    const out = await matchPartDetails({ was: { model: model(was), facePersistentIds: ids },
      now: { model: model(now, 1000), facePersistentIds: [...ids].reverse() }, held });
    assert.deepEqual(out.moved, was.faces.map((_, j) => [faceKey(0, j), faceKey(1000, 5 - j)]));
    assert.deepEqual(tiers(out), { persistent: 6 });
    const twice = await matchPartDetails({ was: { model: model(was), facePersistentIds: ids },
      now: { model: model(now, 1000), facePersistentIds: ['a', 'a', 'c', 'd', 'e', 'f'] }, held: [faceKey(0, 0)] });
    assert.deepEqual(twice.lost, [{ detail: faceKey(0, 0), candidates: [faceKey(1000, 0), faceKey(1000, 1)] }]);
  });

test('unchanged: a short edge, its ends closer than the tolerance, matched one to one; a face turned over not',
  async () => {
    // A box whose -z and -y faces run through point 8, a thousandth from corner 0, the tolerance a hundredth.
    const p = box([1, 1, 1]);
    p.points.push([1e-3, 0, 0]);
    p.faces[0] = [0, 2, 3, 1, 8];
    p.faces[2] = [0, 8, 1, 5, 4];
    const held = p.faces.map((_, j) => faceKey(0, j));
    const out = await matchPartDetails({ was: { model: model(p, 0, { uncertainty: 1e-2 }) },
      now: { model: model(p, 1000, { uncertainty: 1e-2 }) }, held });
    assert.deepEqual(out.moved, p.faces.map((_, j) => [faceKey(0, j), faceKey(1000, j)]));
    assert.deepEqual(tiers(out), { unchanged: 6 });
    // The -z face turned over: not unchanged, found by its neighbours.
    const q = box([1, 1, 1]);
    const over = await matchPartDetails({ was: { model: model(q) }, now: { model: model(q, 1000, { flipped: [0] }) },
      held });
    assert.deepEqual(over.moved, q.faces.map((_, j) => [faceKey(0, j), faceKey(1000, j)]));
    assert.deepEqual(tiers(over), { unchanged: 5, neighbours: 1 });
  });

test('each pair held to its own rows\' tolerances: one loose vertex elsewhere loosens no other face', async () => {
  // Two boxes 0.005 apart along x, a third far off with one vertex of tolerance 0.01 (the part's search radius).
  const p = joined([box([1, 1, 1]), box([1, 1, 1], [0.005, 0, 0]), box([1, 1, 1], [10, 0, 0])]);
  const held = p.faces.map((_, j) => faceKey(0, j)), vertexTolerance = { 16: 0.01 };
  const out = await matchPartDetails({ was: { model: model(p, 0, { vertexTolerance }) },
    now: { model: model(p, 1000, { vertexTolerance }) }, held });
  assert.deepEqual(out.moved, p.faces.map((_, j) => [faceKey(0, j), faceKey(1000, j)]));
  assert.deepEqual(tiers(out), { unchanged: 18 });
});

test('an id two faces share names neither: lost', async () => {
  const p = box([1, 1, 1]);
  const out = await matchPartDetails({ was: { model: model(p, 0, { ids: { 1: faceId(0, 0) } }) },
    now: { model: model(p, 1000) }, held: [faceKey(0, 0)] });
  assert.deepEqual(out.lost, [{ detail: faceKey(0, 0), candidates: [] }]);
  assert.deepEqual(out.moved, []);
});

/** Triangle `k` of face `source`'s range in a mesh of mesh()'s (its own three vertices) moved to `to`. */
function moveTriangle(m: Mesh, source: number, k: number, to: V3[]): void {
  const x = m as unknown as { positions: Float32Array; indices: Uint32Array; faces: { source: number;
    start: number }[] };
  const r = x.faces.find((f) => f.source === source)!;
  for (let q = 0; q < 3; q++) {
    const v = x.indices[r.start + 3 * k + q]!;
    for (let c = 0; c < 3; c++) x.positions[3 * v + c] = to[q]![c]!;
  }
}

test('overlap: samples only strictly inside their face; faces merged each lost, the merged face their candidate',
  async () => {
    // Two boxes, the tops moved; a triangle of the first's -y face (one sampled: the fifth of 64, by a stride of 8)
    // put on the second's -y face, in the same plane: outside its own face, so not a sample.
    const was = joined([box([1, 1, 1]), box([1, 1, 1], [3, 0, 0])]);
    const now = joined([box([1, 1, 2]), box([1, 1, 2], [3, 0, 0])]);
    const m = mesh(was);
    moveTriangle(m, faceId(0, 2), 4, [[3.4, 0, 0.4], [3.6, 0, 0.4], [3.5, 0, 0.6]]);
    const held = was.faces.map((_, j) => faceKey(0, j));
    const out = await matchPartDetails({ was: { model: model(was), mesh: m }, now: { model: model(now, 1000) },
      held });
    assert.deepEqual(out.moved, was.faces.map((_, j) => [faceKey(0, j), faceKey(1000, j)]));
    assert.deepEqual(tiers(out), { unchanged: 2, overlap: 8, neighbours: 2 });
    // The split's revision the other way: the -y face's two pieces (faces 2 and 6) one face now.
    const split: Poly = { points: [...box([2, 1, 1]).points, [1, 0, 0], [1, 0, 1]], faces: [[0, 2, 3, 1, 8],
      [4, 9, 5, 7, 6], [0, 8, 9, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5], [8, 1, 5, 9]] };
    const merged = box([2, 1, 1]);
    const both = await matchPartDetails({ was: { model: model(split), mesh: mesh(split) },
      now: { model: model(merged, 1000) }, held: split.faces.map((_, j) => faceKey(0, j)) });
    assert.deepEqual(both.moved, [0, 1, 3, 4, 5].map((j) => [faceKey(0, j), faceKey(1000, j)]));
    assert.deepEqual(both.lost, [2, 6].map((j) => ({ detail: faceKey(0, j), candidates: [faceKey(1000, 2)] })));
  });

test('the same kind of surface only: a face on another kind now is lost, by overlap and by neighbours', async () => {
  // The top moved; the -y face's plane now an extrusion through the same points.
  const was = box([1, 1, 1]), now = box([1, 1, 2]);
  const held = was.faces.map((_, j) => faceKey(0, j));
  const out = await matchPartDetails({ was: { model: model(was), mesh: mesh(was) },
    now: { model: model(now, 1000, { extruded: [2] }) }, held });
  assert.deepEqual(out.moved, [0, 1, 3, 4, 5].map((j) => [faceKey(0, j), faceKey(1000, j)]));
  assert.deepEqual(out.lost, [{ detail: faceKey(0, 2), candidates: [] }]);
  assert.deepEqual(tiers(out), { unchanged: 1, overlap: 3, neighbours: 1 });
  // A cylinder through the same points: the same.
  const bent = await matchPartDetails({ was: { model: model(was), mesh: mesh(was) },
    now: { model: model(now, 1000, { bent: [2] }) }, held });
  assert.deepEqual(bent.lost, [{ detail: faceKey(0, 2), candidates: [] }]);
  assert.deepEqual(tiers(bent), { unchanged: 1, overlap: 3, neighbours: 1 });
});

test('point items renumbered: each found by its position, the work about linear in their count', async () => {
  const run = async (n: number) => {
    const part = (base: number) => {
      const b = new BrepBuilder({ uncertainty: 1e-6 });
      for (let k = 0; k < n; k++) b.addItem({ kind: 'point', point: [k, 0, 0], id: base + 1 + k });
      return b.finish().buffer;
    };
    const held = Array.from({ length: n }, (_, k) => `vertices/point#${1 + k}`);
    const out = await matchPartDetails({ was: { model: part(0) }, now: { model: part(1e6) }, held });
    assert.deepEqual(out.moved, held.map((h, k) => [h, `vertices/point#${1e6 + 1 + k}`]));
    assert.equal(out.ended, false);
    return out.work;
  };
  const small = await run(256), large = await run(1024);
  assert.ok(large / small < 4 * 1.5, `${small} -> ${large}`);
});

test('mesh-only parts: kept ids by id; else by content, unique both ways, a shared content\'s faces candidates',
  async () => {
    const was = [tris([5, 6, 7], (k) => 10 * k)];
    const kept = await matchPartDetails({ was: { fileMeshes: was, idsKept: true },
      now: { fileMeshes: [tris([6, 7], (k) => 100 * k)], idsKept: true }, held: ['faces/face#5', 'faces/face#6'] });
    assert.deepEqual(kept.same, ['faces/face#6']);
    assert.deepEqual(kept.lost, [{ detail: 'faces/face#5', candidates: [] }]);
    assert.deepEqual(tiers(kept), { kept: 1 });
    // Renumbered in another order: the triangle at 10 is 20's now; at 20 two faces (9 and 3) have it.
    const now = [tris([8, 9, 3], (k) => [0, 20, 20][k]!)];
    const content = await matchPartDetails({ was: { fileMeshes: was }, now: { fileMeshes: now },
      held: ['faces/face#5', 'faces/face#6', 'faces/face#7'] });
    assert.deepEqual(content.moved, [['faces/face#5', 'faces/face#8']]);
    assert.deepEqual(content.lost, [{ detail: 'faces/face#6', candidates: [] },
      { detail: 'faces/face#7', candidates: ['faces/face#3', 'faces/face#9'] }]);
    assert.deepEqual(tiers(content), { content: 1 });
    // One side kept and one not: by content.
    const half = await matchPartDetails({ was: { fileMeshes: was, idsKept: true }, now: { fileMeshes: now },
      held: ['faces/face#5'] });
    assert.deepEqual(half.moved, [['faces/face#5', 'faces/face#8']]);
    // A content two earlier faces share, one now face has: not unique both ways, so a candidate only.
    const twice = await matchPartDetails({ was: { fileMeshes: [tris([5, 6], () => 0)] },
      now: { fileMeshes: [tris([8], () => 0)] }, held: ['faces/face#5'] });
    assert.deepEqual(twice.lost, [{ detail: 'faces/face#5', candidates: ['faces/face#8'] }]);
  });


test('unchanged on curved faces: a cylinder (its p-curves also a period over), a cone, a sphere, renumbered',
  async () => {
    // The premise of 'shifted': a point of its side at the angle 0 has u = 0 by the closed form, outside the side's
    // p-curves' [pi, 3 pi]: found inside only as the face API classifies, against its pieces a period over too.
    const side = surfaceEvaluator(openBrep(revolved('shifted')), 2)!;
    const uv = side.params!([1, 0, 0.5])!;
    assert.ok(Math.abs(uv[0]) < 1e-12 && Math.abs(uv[1] - 0.5) < 1e-12, `${uv}`);
    assert.ok(uv[0] < Math.PI && uv[0] + 2 * Math.PI >= Math.PI && uv[0] + 2 * Math.PI <= 3 * Math.PI);
    for (const kind of ['can', 'frustum', 'dome', 'shifted'] as const) {
      const j = kind === 'dome' ? [0, 2] : [0, 1, 2], e = kind === 'dome' ? [0] : [0, 1, 2];
      const held = [...j.map((f) => faceKey(0, f)), ...e.map((k) => edgeKey(0, k))];
      const out = await matchPartDetails({ was: { model: revolved(kind) }, now: { model: revolved(kind, 1000) },
        held });
      assert.deepEqual(out.moved, [...j.map((f) => [faceKey(0, f), faceKey(1000, f)]),
        ...e.map((k) => [edgeKey(0, k), edgeKey(1000, k)])], kind);
      assert.equal(out.byTier[DETAIL_TIERS.indexOf('unchanged')], j.length, kind);
    }
  });

test('a B-rep part against a mesh-only one: every held detail lost', async () => {
  const out = await matchPartDetails({ was: { model: model(box([1, 1, 1])) }, now: { fileMeshes: [] },
    held: [faceKey(0, 0)] });
  assert.deepEqual(out.lost, [{ detail: faceKey(0, 0), candidates: [] }]);
});

test('work grows linearly with the part: four times the boxes, about four times the work', async () => {
  const run = async (n: number) => {
    // Each box's top moved: the overlap tier's grid and the neighbour tier at work, the -y faces all on one plane.
    const p = joined(Array.from({ length: n }, (_, k) => box([1, 1, 1], [3 * k, 0, 0])));
    const q = joined(Array.from({ length: n }, (_, k) => box([1, 1, 2], [3 * k, 0, 0])));
    const heldFaces = p.faces.map((_, j) => faceKey(0, j));
    const out = await matchPartDetails({ was: { model: model(p), mesh: mesh(p) }, now: { model: model(q, 100000) },
      held: heldFaces });
    assert.deepEqual(out.moved, p.faces.map((_, j) => [faceKey(0, j), faceKey(100000, j)]));
    assert.deepEqual(tiers(out), { unchanged: n, overlap: 4 * n, neighbours: n });
    return out.work;
  };
  const small = await run(16), large = await run(64);
  assert.ok(large / small < 4 * 1.5, `${small} -> ${large}`);
});
