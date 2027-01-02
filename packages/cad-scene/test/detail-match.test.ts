// The details matcher below a part (detail-match.ts): on polyhedra built by hand, whose faces, edges and vertices are
// known by construction, so each expectation is what the revision did (a face moved, split, renumbered), not what
// the matcher gave.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import './geom-module.ts';
import { BrepBuilder, openBrep, surfaceEvaluator } from '@ncotb/cad-brep';
import { DETAIL_TIERS, type DetailMatchInput, type DetailMatchOutput, detailMatchJob, matchPartDetails, type Mesh }
  from '../src/index.ts';

type V3 = [number, number, number];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const unit = (a: V3): V3 => {
  const l = Math.hypot(a[0], a[1], a[2]);
  return [a[0] / l + 0, a[1] / l + 0, a[2] / l + 0];
};

/** A polyhedron: its points, and its faces as loops of point indices, counter-clockwise seen from outside. */
interface Poly { points: V3[]; faces: number[][] }

/** Ids by construction: vertex i `base + 1 + i`, edge k (as first met) `base + 200 + k`, face j `base + 500 + j`. */
const vertexId = (base: number, i: number) => base + 1 + i;
const faceId = (base: number, j: number) => base + 500 + j;

/** A poly's edges in the order first met, each as its two points' indices (smaller first). */
function edgesOf(p: Poly): [number, number][] {
  const out: [number, number][] = [], seen = new Set<string>();
  for (const f of p.faces) for (let k = 0; k < f.length; k++) {
    const a = f[k]!, c = f[(k + 1) % f.length]!, key = `${Math.min(a, c)},${Math.max(a, c)}`;
    if (!seen.has(key)) seen.add(key), out.push([Math.min(a, c), Math.max(a, c)]);
  }
  return out;
}

const cross = (a: V3, c: V3): V3 => [a[1] * c[2] - a[2] * c[1], a[2] * c[0] - a[0] * c[2], a[0] * c[1] - a[1] * c[0]];

/** How a test's model differs from a plain one. */
interface ModelOptions {
  /** False: the edges without ranges, as STEP's are (their parameters only from their vertices). */
  ranged?: boolean;
  /** The part's uncertainty (1e-6 by default). */
  uncertainty?: number;
  /** Faces turned over: the same plane, the other sense, the loop run the other way (inside still on its left). */
  flipped?: number[];
  /** Faces on a linear extrusion of a line in place of their plane (the same points, another kind of surface). */
  extruded?: number[];
  /**
   * Faces on a cylinder of radius 1e7 in place of their plane, touching it at the loop's centre with the same normal:
   * their points within a ten-millionth of it, well inside the tolerance (the same points, another kind).
   */
  bent?: number[];
  /** Faces' ids other than faceId's, by face. */
  ids?: Record<number, number>;
  /** Vertices' own tolerances, by point. */
  vertexTolerance?: Record<number, number>;
}

/** The poly as a solid of one closed shell of planes, its ids from `base` (vertexId, faceId, edges'). */
function model(p: Poly, base = 0, o: ModelOptions = {}): ArrayBuffer {
  const b = new BrepBuilder({ uncertainty: o.uncertainty ?? 1e-6 });
  const vs = p.points.map((point, i) => b.addVertex({ point, id: vertexId(base, i),
    ...(o.vertexTolerance?.[i] !== undefined ? { tolerance: o.vertexTolerance[i] } : {}) }));
  const edges = new Map<string, number>();
  edgesOf(p).forEach(([a, c], k) => {
    const d = sub(p.points[c]!, p.points[a]!);
    const line = b.addCurve({ kind: 'line', point: p.points[a]!, direction: unit(d),
      magnitude: Math.hypot(d[0], d[1], d[2]) });
    edges.set(`${a},${c}`, b.addEdge({ curve: line, start: vs[a]!, end: vs[c]!, sameSense: true,
      ...(o.ranged === false ? {} : { range: [0, 1] as [number, number] }), id: base + 200 + k }));
  });
  const faces = p.faces.map((loop, j) => {
    // Newell's normal: right for any planar loop, convex or not.
    const n: V3 = [0, 0, 0];
    for (let k = 0; k < loop.length; k++) {
      const a = p.points[loop[k]!]!, c = p.points[loop[(k + 1) % loop.length]!]!;
      n[0] += (a[1] - c[1]) * (a[2] + c[2]);
      n[1] += (a[2] - c[2]) * (a[0] + c[0]);
      n[2] += (a[0] - c[0]) * (a[1] + c[1]);
    }
    const p0 = p.points[loop[0]!]!, axis = unit(n), xDir = unit(sub(p.points[loop[1]!]!, p0));
    // An extrusion's normal is its curve's tangent crossed with its direction: xDir x (axis x xDir) = axis.
    const c: V3 = [0, 0, 0];
    for (const v of loop) for (let k = 0; k < 3; k++) c[k] = c[k]! + p.points[v]![k]! / loop.length;
    const plane = o.extruded?.includes(j)
      ? b.addSurface({ kind: 'extrusion', curve: b.addCurve({ kind: 'line', point: p0, direction: xDir, magnitude: 1 }),
        direction: cross(axis, xDir), magnitude: 1 })
      : o.bent?.includes(j)
      ? b.addSurface({ kind: 'cylinder', position: { origin: [c[0] - 1e7 * axis[0], c[1] - 1e7 * axis[1],
        c[2] - 1e7 * axis[2]], axis: xDir, xDir: axis }, radius: 1e7 })
      : b.addSurface({ kind: 'plane', position: { origin: p0, axis, xDir } });
    const run = o.flipped?.includes(j) ? [...loop].reverse() : loop;
    const coedges = run.map((a, k) => {
      const c = run[(k + 1) % run.length]!;
      return { edge: edges.get(`${Math.min(a, c)},${Math.max(a, c)}`)!, orientation: a < c ? 'forward' as const
        : 'reversed' as const };
    });
    return b.addFace({ surface: plane, sameSense: !o.flipped?.includes(j), loops: [{ kind: 'edge', bound: 'outer',
      sense: true, coedges }], id: o.ids?.[j] ?? faceId(base, j) });
  });
  const shell = b.addShell({ kind: 'closed', faces: faces.map((face) => ({ face, sense: true })) });
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'solid', members: [{ ref: shell, sense: true }] }) });
  return b.finish().buffer;
}

/**
 * The poly's mesh as a backend's would be: each face a fan about its loop's centre, each fan triangle cut in four
 * twice (so a face's samples spread over it), its range's source the face's id.
 */
function mesh(p: Poly, base = 0): Mesh {
  const pos: number[] = [], idx: number[] = [], faces: Mesh['faces'] = [];
  const put = (q: V3) => (pos.push(q[0], q[1], q[2]), pos.length / 3 - 1);
  const mid = (a: V3, c: V3): V3 => [(a[0] + c[0]) / 2, (a[1] + c[1]) / 2, (a[2] + c[2]) / 2];
  const cut = (a: V3, c: V3, d: V3, depth: number) => {
    if (!depth) { idx.push(put(a), put(c), put(d)); return; }
    const ac = mid(a, c), cd = mid(c, d), da = mid(d, a);
    cut(a, ac, da, depth - 1), cut(ac, c, cd, depth - 1), cut(da, cd, d, depth - 1), cut(ac, cd, da, depth - 1);
  };
  p.faces.forEach((loop, j) => {
    const start = idx.length, c: V3 = [0, 0, 0];
    for (const v of loop) for (let k = 0; k < 3; k++) c[k] = c[k]! + p.points[v]![k]! / loop.length;
    for (let k = 0; k < loop.length; k++) cut(c, p.points[loop[k]!]!, p.points[loop[(k + 1) % loop.length]!]!, 2);
    faces.push({ source: faceId(base, j), start, count: idx.length - start });
  });
  return { positions: Float32Array.from(pos), indices: Uint32Array.from(idx), faces, origin: [0, 0, 0] } as never;
}

/** A box from the origin to `s`: corner k at bit 0 x, bit 1 y, bit 2 z; faces -z, +z, -y, +y, -x, +x. */
function box(s: V3, at: V3 = [0, 0, 0]): Poly {
  const points = Array.from({ length: 8 }, (_, k): V3 => [at[0] + (k & 1 ? s[0] : 0), at[1] + (k & 2 ? s[1] : 0),
    at[2] + (k & 4 ? s[2] : 0)]);
  return { points, faces: [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]] };
}

/** Several polys as one (their faces in one shell: the matcher reads topology, not shells). */
function joined(ps: Poly[]): Poly {
  const points: V3[] = [], faces: number[][] = [];
  for (const p of ps) {
    const o = points.length;
    for (const q of p.points) points.push(q);
    for (const f of p.faces) faces.push(f.map((v) => v + o));
  }
  return { points, faces };
}

const faceKey = (base: number, j: number) => `faces/face#${faceId(base, j)}`;
const vertexKey = (base: number, i: number) => `vertices/vertex#${vertexId(base, i)}`;
const edgeKey = (base: number, k: number) => `edges/edge#${base + 200 + k}`;
const tiers = (out: DetailMatchOutput) => Object.fromEntries(DETAIL_TIERS.flatMap((t, k) => (out.byTier[k] ? [[t,
  out.byTier[k]]] : [])));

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

/** A mesh of one triangle per face id, each where `at` puts it. */
function tris(ids: number[], at: (k: number) => number): Mesh {
  const pos: number[] = [];
  ids.forEach((_, k) => pos.push(at(k), 0, 0, at(k) + 1, 0, 0, at(k), 1, 0));
  return { positions: Float32Array.from(pos), indices: Uint32Array.from(ids.flatMap((_, k) => [3 * k, 3 * k + 1,
    3 * k + 2])), faces: ids.map((source, k) => ({ source, start: 3 * k, count: 3 })), origin: [0, 0, 0] } as never;
}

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

/**
 * A solid of revolution about +z as STEP writes one, with ids from `base` as model()'s: no edge has a range, each
 * circle is closed on its one vertex (at +x), a periodic face's seam an edge. 'can': a cylinder of radius 1 from z 0
 * to 1 with its two discs; 'frustum': a cone from radius 1 at z 0 to 2 at z 1 with its discs; 'dome': the upper
 * half of a sphere of radius 1 on its disc; 'shifted': the can with its vertices and seam at -x, and the side's own
 * p-curves, u running from pi to 3 pi (a period over from [0, 2 pi) where its closed form puts some of its points).
 * Faces: the bottom disc, the top disc (not the dome's), the curved face.
 */
function revolved(kind: 'can' | 'frustum' | 'dome' | 'shifted', base = 0): ArrayBuffer {
  const b = new BrepBuilder({ uncertainty: 1e-6 });
  const z: V3 = [0, 0, 1], x: V3 = [1, 0, 0], r1 = kind === 'frustum' ? 2 : 1, sx = kind === 'shifted' ? -1 : 1;
  const at = (o: V3) => ({ origin: o, axis: z, xDir: x });
  const v0 = b.addVertex({ point: [sx, 0, 0], id: vertexId(base, 0) });
  const bottom = b.addEdge({ curve: b.addCurve({ kind: 'circle', position: at([0, 0, 0]), radius: 1 }), start: v0,
    end: v0, sameSense: true, id: base + 200 });
  const faces: number[] = [];
  const face = (surface: number, sameSense: boolean, coedges: [number, 'forward' | 'reversed'][], j: number) =>
    faces.push(b.addFace({ surface, sameSense, loops: [{ kind: 'edge', bound: 'outer', sense: true,
      coedges: coedges.map(([edge, orientation]) => ({ edge, orientation })) }], id: faceId(base, j) }));
  // The bottom disc faces -z: its loop runs clockwise seen from +z.
  face(b.addSurface({ kind: 'plane', position: at([0, 0, 0]) }), false, [[bottom, 'reversed']], 0);
  if (kind === 'dome') {
    // The sphere's normal points out; the face above the equator, on the loop's left as u grows.
    face(b.addSurface({ kind: 'sphere', position: at([0, 0, 0]), radius: 1 }), true, [[bottom, 'forward']], 2);
  } else {
    const v1 = b.addVertex({ point: [sx * r1, 0, 1], id: vertexId(base, 1) });
    const top = b.addEdge({ curve: b.addCurve({ kind: 'circle', position: at([0, 0, 1]), radius: r1 }), start: v1,
      end: v1, sameSense: true, id: base + 201 });
    const d = sub([sx * r1, 0, 1], [sx, 0, 0]), len = Math.hypot(d[0], d[1], d[2]);
    const seam = b.addEdge({ curve: b.addCurve({ kind: 'line', point: [sx, 0, 0], direction: unit(d), magnitude: len }),
      start: v0, end: v1, sameSense: true, id: base + 202 });
    face(b.addSurface({ kind: 'plane', position: at([0, 0, 1]) }), true, [[top, 'forward']], 1);
    // Round the side with its normal out: along the bottom (u growing), up the seam, back along the top, down.
    const side = kind === 'can' ? b.addSurface({ kind: 'cylinder', position: at([0, 0, 0]), radius: 1 })
      : b.addSurface({ kind: 'cone', position: at([0, 0, 0]), radius: 1, semiAngle: Math.PI / 4 });
    if (kind !== 'shifted') {
      face(side, true, [[bottom, 'forward'], [seam, 'forward'], [top, 'reversed'], [seam, 'reversed']], 2);
    } else {
      // A circle's parameter is its angle, the cylinder's u too: the circles' p-curves are u = t at v 0 and 1, over
      // [pi, 3 pi]; the seam's, v = s at u 3 pi (going up) and pi (coming down).
      const line = (point: [number, number], direction: [number, number]) => b.addCurve({ kind: 'line', point,
        direction, magnitude: 1 });
      const use = (edge: number, orientation: 'forward' | 'reversed', pcurve: number, range: [number, number]) =>
        ({ edge, orientation, pcurve, range });
      faces.push(b.addFace({ surface: side, sameSense: true, loops: [{ kind: 'edge', bound: 'outer', sense: true,
        coedges: [use(bottom, 'forward', line([0, 0], [1, 0]), [Math.PI, 3 * Math.PI]),
          use(seam, 'forward', line([3 * Math.PI, 0], [0, 1]), [0, 1]),
          use(top, 'reversed', line([0, 1], [1, 0]), [Math.PI, 3 * Math.PI]),
          use(seam, 'reversed', line([Math.PI, 0], [0, 1]), [0, 1])] }], id: faceId(base, 2) }));
    }
  }
  const shell = b.addShell({ kind: 'closed', faces: faces.map((f) => ({ face: f, sense: true })) });
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'solid', members: [{ ref: shell, sense: true }] }) });
  return b.finish().buffer;
}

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
