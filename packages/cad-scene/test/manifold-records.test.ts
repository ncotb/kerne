// crit-manifold's counts in the records (overusedEdges, misorientedEdges, nonManifoldVertices, pinchedVertices) and
// manifoldProblems' vertices, on meshes made by hand: two tetrahedra sharing a vertex (in one face, in two faces, with
// the vertex one class or a class per fan), a disc round a vertex shared by two faces' wedges, bow ties, three
// triangles on one edge, a Moebius strip, a cube with one triangle turned. Expectations counted from the meshes'
// construction.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import './host-modules.ts';
import { classify, faceRecords, type FaceRecords, manifoldProblems, mergedIndices, recordSewn, TARGETS,
  topologyProblems, type TessellationResult } from '../src/index.ts';
import { BrepBuilder } from '@ncotb/cad-brep';

const req = { linearDeflection: 0.01 };
type Face = { entityId: number; tris: number[] };

/** A result of `positions` and faces' triangles, its classes by topology (`splitOf` where given). */
function result(positions: number[], faces: Face[], splitOf?: number[]): TessellationResult {
  const indices: number[] = [], ranges = [];
  for (const f of faces) {
    ranges.push({ entityId: f.entityId, start: indices.length, count: f.tris.length });
    for (const v of f.tris) indices.push(v);
  }
  return { origin: [0, 0, 0], positions: Float32Array.from(positions), indices: Uint32Array.from(indices),
    faces: ranges, splitOfBy: 'topology', ...(splitOf ? { splitOf: Uint32Array.from(splitOf) } : {}),
    diagnostics: [] };
}

const counts = (rec: FaceRecords, k: number) => [rec.overusedEdges[k], rec.misorientedEdges[k],
  rec.nonManifoldVertices[k], rec.pinchedVertices[k]];

// A tetrahedron's corners (0, 0, 0), (s, 0, 0), (0, s, 0), (0, 0, s), from vertex `at`, faces wound outward.
const tetraPoints = (s: number) => [0, 0, 0, s, 0, 0, 0, s, 0, 0, 0, s];
const tetraTris = (o: number, at = o) => [at, o + 2, o + 1, at, o + 1, o + 3, at, o + 3, o + 2, o + 1, o + 2, o + 3];

// Two tetrahedra meeting only at the origin: the second mirrored through it (s = -1, so wound the other way round to
// face out), its corner at the origin vertex 0 (shared) or its own vertex 4 (a split of 0, or its own class).
const both = [...tetraPoints(1), ...tetraPoints(-1)];
const mirrored = (at: number) => tetraTris(4, at).map((v, k) => (k % 3 === 1 ? tetraTris(4, at)[k + 1]!
  : k % 3 === 2 ? tetraTris(4, at)[k - 1]! : v));

test('records: two tetrahedra sharing a vertex, as two faces, pinched there; in one face, a vertex of two fans', () => {
  const two = faceRecords(req, result(both, [{ entityId: 1, tris: tetraTris(0) }, { entityId: 2, tris: mirrored(0) }]),
    undefined);
  assert.deepEqual([counts(two, 0), counts(two, 1)], [[0, 0, 0, 1], [0, 0, 0, 1]]);
  const one = faceRecords(req, result(both, [{ entityId: 1, tris: [...tetraTris(0), ...mirrored(0)] }]), undefined);
  assert.deepEqual(counts(one, 0), [0, 0, 1, 0]);
  // (The vertex duplicated, the copy a split of it: the same.)
  const split = [0, 1, 2, 3, 0, 5, 6, 7];
  const twoSplit = faceRecords(req, result(both, [{ entityId: 1, tris: tetraTris(0) },
    { entityId: 2, tris: mirrored(4) }], split), undefined);
  assert.deepEqual([counts(twoSplit, 0), counts(twoSplit, 1)], [[0, 0, 0, 1], [0, 0, 0, 1]]);
  // A class per fan (each tetrahedron's corner its own): no vertex problem.
  const apart = faceRecords(req, result(both, [{ entityId: 1, tris: tetraTris(0) },
    { entityId: 2, tris: mirrored(4) }]), undefined);
  assert.deepEqual([counts(apart, 0), counts(apart, 1)], [[0, 0, 0, 0], [0, 0, 0, 0]]);
  // Classes unknown: by position and fan, so the two corners at the origin stay apart.
  const unknown = { ...result(both, [{ entityId: 1, tris: tetraTris(0) }, { entityId: 2, tris: mirrored(4) }]) };
  delete (unknown as { splitOfBy?: unknown }).splitOfBy;
  const u = faceRecords(req, unknown, undefined);
  assert.deepEqual([counts(u, 0), counts(u, 1)], [[0, 0, 0, 0], [0, 0, 0, 0]]);
});

test('records: a vertex counted once per face, however many of its triangles meet it; and each face its own', () => {
  // Three faces: the first tetrahedron split into two faces (its three triangles at the origin and the far one), the
  // second whole. The origin is pinched for the two faces meeting it, not for the far triangle's face.
  const r = result(both, [{ entityId: 1, tris: tetraTris(0).slice(0, 9) }, { entityId: 2, tris: tetraTris(0).slice(9) },
    { entityId: 3, tris: mirrored(0) }]);
  const rec = faceRecords(req, r, undefined);
  assert.deepEqual([0, 1, 2].map((k) => counts(rec, k)), [[0, 0, 0, 1], [0, 0, 0, 0], [0, 0, 0, 1]]);
  // A face holding both of the origin's fans counts it within the face, not again across faces.
  const mixed = faceRecords(req, result(both, [{ entityId: 1, tris: [...tetraTris(0).slice(0, 9), ...mirrored(0)] },
    { entityId: 2, tris: tetraTris(0).slice(9) }]), undefined);
  assert.deepEqual([counts(mixed, 0), counts(mixed, 1)], [[0, 0, 1, 0], [0, 0, 0, 0]]);
});

test('records: a face wrapping round a vertex, its gaps filled by its neighbour, is manifold there', () => {
  // A disc round vertex 0, its four wedges taken in turn by two faces: each face's own wedges two fans at 0, the
  // whole mesh one closed fan.
  const disc = [0, 0, 0, 1, 0, 0, 0, 1, 0, -1, 0, 0, 0, -1, 0];
  const a = [0, 1, 2, 0, 3, 4], b = [0, 2, 3, 0, 4, 1];
  const filled = faceRecords(req, result(disc, [{ entityId: 1, tris: a }, { entityId: 2, tris: b }]), undefined);
  assert.deepEqual([counts(filled, 0), counts(filled, 1)], [[0, 0, 0, 0], [0, 0, 0, 0]]);
  // The same face alone, nothing filling its gaps: a vertex of two fans in the mesh as in the face, counted.
  const alone = faceRecords(req, result(disc, [{ entityId: 1, tris: a }]), undefined);
  assert.deepEqual(counts(alone, 0), [0, 0, 1, 0]);
  // A neighbour filling one gap only: one open fan, manifold (a boundary vertex).
  const half = faceRecords(req, result(disc, [{ entityId: 1, tris: a }, { entityId: 2, tris: b.slice(0, 3) }]),
    undefined);
  assert.deepEqual([counts(half, 0), counts(half, 1)], [[0, 0, 0, 0], [0, 0, 0, 0]]);
  // A true pinch beside a neighbour: the two tetrahedra in one face, a third face's triangle at the origin's far
  // side; the whole mesh still two fans there, so counted within the face.
  const pinch = faceRecords(req, result(both, [{ entityId: 1, tris: [...tetraTris(0).slice(3), ...mirrored(0)] },
    { entityId: 2, tris: tetraTris(0).slice(0, 3) }]), undefined);
  assert.deepEqual([counts(pinch, 0), counts(pinch, 1)], [[0, 0, 1, 0], [0, 0, 0, 1]]);
});

test('records: a bow tie in one face is a vertex of two fans; three triangles on an edge are one fan, overused', () => {
  const bow = faceRecords(req, result([0, 0, 0, 1, 0, 0, 1, 1, 0, -1, 0, 0, -1, -1, 0],
    [{ entityId: 1, tris: [0, 1, 2, 0, 3, 4] }]), undefined);
  assert.deepEqual(counts(bow, 0), [0, 0, 1, 0]);
  // Two bow ties apart in one face: each centre counted.
  const two = faceRecords(req, result([0, 0, 0, 1, 0, 0, 1, 1, 0, -1, 0, 0, -1, -1, 0,
    10, 0, 0, 11, 0, 0, 11, 1, 0, 9, 0, 0, 9, -1, 0], [{ entityId: 1, tris: [0, 1, 2, 0, 3, 4, 5, 6, 7, 5, 8, 9] }]),
    undefined);
  assert.deepEqual(counts(two, 0), [0, 0, 2, 0]);
  const book = faceRecords(req, result([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 1],
    [{ entityId: 1, tris: [0, 1, 2, 1, 0, 3, 0, 1, 4] }]), undefined);
  assert.deepEqual(counts(book, 0), [1, 0, 0, 0]);
});

test('records: a Moebius strip, its closing edge twice one way, its vertices one fan each', () => {
  const n = 8, p: number[] = [], tris: number[] = [];
  for (let i = 0; i < n; i++) {
    const t = 2 * Math.PI * i / n, h = t / 2;
    for (const s of [1, -1]) {
      const w = 0.3 * s;
      p.push((2 + w * Math.cos(h)) * Math.cos(t), (2 + w * Math.cos(h)) * Math.sin(t), w * Math.sin(h));
    }
  }
  // Vertex 2i on one side, 2i + 1 the other; past the last, the sides swap.
  const top = (i: number) => (i < n ? 2 * i : 1), bottom = (i: number) => (i < n ? 2 * i + 1 : 0);
  for (let i = 0; i < n; i++) tris.push(top(i), bottom(i), bottom(i + 1), top(i), bottom(i + 1), top(i + 1));
  const rec = faceRecords(req, result(p, [{ entityId: 1, tris }]), undefined);
  assert.deepEqual(counts(rec, 0), [0, 1, 0, 0]);
});

test('records: a cube with one triangle turned, its three edges twice one way, no vertex problem', () => {
  const p: number[] = [];
  for (let v = 0; v < 8; v++) p.push(v & 1, (v >> 1) & 1, (v >> 2) & 1);
  const quads = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
  const tris = quads.flatMap(([a, b, c, d]) => [a!, b!, c!, a!, c!, d!]);
  const sound = faceRecords(req, result(p, [{ entityId: 1, tris }]), undefined);
  assert.deepEqual(counts(sound, 0), [0, 0, 0, 0]);
  [tris[1], tris[2]] = [tris[2]!, tris[1]!];
  const turned = faceRecords(req, result(p, [{ entityId: 1, tris }]), undefined);
  assert.deepEqual(counts(turned, 0), [0, 3, 0, 0]);
});

test('recordSewn: the vertices measured again on the joined result', () => {
  const pinched = result(both, [{ entityId: 1, tris: tetraTris(0) }, { entityId: 2, tris: mirrored(0) }]);
  const apart = result(both, [{ entityId: 1, tris: tetraTris(0) }, { entityId: 2, tris: mirrored(4) }]);
  const model = new BrepBuilder().finish();
  const rec = faceRecords(req, apart, undefined);
  const s = recordSewn(rec, model, [], false, pinched);
  assert.deepEqual([counts(s, 0), counts(s, 1), [...s.unsewnEdges]], [[0, 0, 0, 1], [0, 0, 0, 1], [-1, -1]]);
  assert.deepEqual([...recordSewn(faceRecords(req, pinched, undefined), model, [], false, apart).pinchedVertices],
    [0, 0]);
});

test('crit-manifold: a pinched face an error under manufacturing and analysis, not under rendering', () => {
  // (Joined with nothing open, so the sewing part of crit-manifold passes.)
  const rec = { ...faceRecords(req, result(both, [{ entityId: 1, tris: tetraTris(0) },
    { entityId: 2, tris: mirrored(0) }]), undefined), unsewnEdges: new Int32Array(2) };
  const ctx = { linearDeflection: 0.01, angularDeflection: 0.5 };
  assert.deepEqual((['rendering', 'manufacturing', 'analysis'] as const)
    .map((t) => classify(rec, 0, TARGETS[t], ctx).criteria['crit-manifold'].class), ['pass', 'error', 'error']);
});

test('manifoldProblems: a vertex of two fans, by the classes it\'s given', () => {
  const pinched = result(both, [{ entityId: 1, tris: [...tetraTris(0), ...mirrored(0)] }]);
  assert.deepEqual(manifoldProblems(pinched.positions, mergedIndices(pinched)),
    [{ kind: 'nonManifoldVertices', vertices: 1 }]);
  const apart = result(both, [{ entityId: 1, tris: [...tetraTris(0), ...mirrored(4)] }]);
  assert.deepEqual(manifoldProblems(apart.positions, mergedIndices(apart)), []);
  assert.deepEqual(topologyProblems(pinched), { by: 'topology', problems: [{ kind: 'nonManifoldVertices',
    vertices: 1 }] });
  // Unknown classes: by position and fan, the origin's corners two classes.
  const { splitOfBy: _, ...unknown } = apart;
  assert.deepEqual(topologyProblems(unknown), { by: 'position', problems: [] });
});
