// Detected edges chained into polylines (edge-chains.ts). Expectations by hand.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chainEdges, type EdgeSegments } from '../src/index.ts';

type P = [number, number, number];
/** Segments from point pairs: `sharp` of them sharp first (cosines given), then boundaries. */
const segs = (pairs: [P, P][], sharp = pairs.length, cosines: number[] = Array(sharp).fill(0)): EdgeSegments => ({
  positions: Float32Array.from(pairs.flat(2)), sharp, cosines: Float32Array.from(cosines) });
/** Each polyline's points, as strings, with its kind. */
const lines = (c: ReturnType<typeof chainEdges>) => c.edges.map((e) => [e.kind,
  ...Array.from({ length: e.count }, (_, k) => Array.from(c.edgePositions.subarray(3 * (e.start + k),
    3 * (e.start + k) + 3)).join(' '))]);
const A: P = [0, 0, 0], B: P = [1, 0, 0], C: P = [2, 0, 0], D: P = [3, 0, 0], E: P = [2, 1, 0];

test('a path ends where one or three segments meet; segments given either way round', () => {
  // A-B, C-B (reversed), C-D, E-C (reversed): A, D and E end it, C branches.
  const c = chainEdges(segs([[A, B], [C, B], [C, D], [E, C]]), 1000);
  assert.deepEqual(lines(c), [['shared', '0 0 0', '1 0 0', '2 0 0'], ['shared', '2 0 0', '3 0 0'],
    ['shared', '2 0 0', '2 1 0']]);
  assert.equal(c.edgePositions.length, 3 * 7);
  assert.deepEqual(c.edges.map((e) => [e.source, e.start, e.count]), [[null, 0, 3], [null, 3, 2], [null, 5, 2]]);
});

test('a path is one polyline from its end, though a point inside it was met first', () => {
  // Points met B, C, A: B is shared by two, so the path starts at C.
  assert.deepEqual(lines(chainEdges(segs([[B, C], [A, B]]), 1000)), [['shared', '2 0 0', '1 0 0', '0 0 0']]);
});

test('a loop: one closed polyline, back at its first point', () => {
  const c = chainEdges(segs([[A, B], [E, B], [E, [0, 1, 0]], [A, [0, 1, 0]]]), 1000);
  assert.deepEqual(lines(c), [['shared', '0 0 0', '1 0 0', '2 1 0', '0 1 0', '0 0 0']]);
});

test('points on one grid point are one; off it, two', () => {
  const near: P = [1.0002, 0, 0], far: P = [1.002, 0, 0];
  // (Each polyline point a segment's own: the second segment's start, near, not written.)
  assert.deepEqual(lines(chainEdges(segs([[A, B], [near, C]]), 1000)), [['shared', '0 0 0', '1 0 0', '2 0 0']]);
  assert.equal(chainEdges(segs([[A, B], [far, C]]), 1000).edges.length, 2);
});

test('sharp edges and boundaries chain apart, a sharp one with its largest dihedral', () => {
  // A-B-C sharp (cosines 0 and 0.5: 90 and 60 degrees), C-D and D-E boundaries.
  const c = chainEdges(segs([[A, B], [B, C], [C, D], [D, E]], 2, [0, 0.5]), 1000);
  assert.deepEqual(lines(c), [['shared', '0 0 0', '1 0 0', '2 0 0'], ['free', '2 0 0', '3 0 0', '2 1 0']]);
  assert.ok(Math.abs(c.edges[0]!.dihedral! - Math.PI / 2) < 1e-6);
  assert.equal(c.edges[1]!.dihedral, undefined);
  assert.deepEqual(chainEdges(segs([]), 1000), { edgePositions: new Float32Array(0), edges: [], work: 0 });
});

test('its work grows linearly with the segments', () => {
  // A comb: a long path with a tooth at every other point (each a branch, its own polyline).
  const comb = (n: number) => {
    const pairs: [P, P][] = [];
    for (let i = 0; i < n; i++) {
      pairs.push([[i, 0, 0], [i + 1, 0, 0]]);
      if (i % 2) pairs.push([[i, 0, 0], [i, 1, 0]]);
    }
    return chainEdges(segs(pairs), 1000);
  };
  const small = comb(4000), large = comb(32000);
  // n teeth at n/2 points, n/2 + 1 path pieces.
  assert.equal(small.edges.length, 2000 + 2001);
  const r = large.work / small.work;
  assert.ok(r > 8 * 0.9 && r < 8 * 1.1, `${small.work} then ${large.work}`);
});
