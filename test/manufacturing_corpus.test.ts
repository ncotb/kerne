// manufacturing_corpus's topology section (topologyCounts) on hand-worked triangles: closure by a mesh's classes and by
// position, and the edges paired by position that the classes keep apart, by where they lie.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { topologyCounts } from '../corpus_checks/manufacturing_corpus.ts';

// A tetrahedron, outward: every edge once each way. Faces 10 apart share a model edge (and a face with itself, as
// faceNeighbours says).
const TETRA = [0, 2, 1, 0, 1, 3, 1, 2, 3, 0, 3, 2];
const near = (a: number | null, b: number | null) => a !== null && b !== null && (a === b || Math.abs(a - b) === 10);
const run = (topo: number[], pos: number[], faces: number[]) => topologyCounts(Uint32Array.from(topo),
  Uint32Array.from(pos), Uint32Array.from(faces, (_, t) => 3 * t), Float64Array.from(faces), near);
const none = { inFace: 0, sharedEdge: 0, noSharedEdge: 0 };

test('topologyCounts: a tetrahedron closed both ways; one triangle turned, closed neither way', () => {
  assert.deepEqual(run(TETRA, TETRA, [10, 10, 20, 20]),
    { closedByTopology: true, closedByPosition: true, unpaired: none });
  const flipped = [0, 1, 2, ...TETRA.slice(3)];
  assert.deepEqual(run(flipped, flipped, [10, 10, 20, 20]),
    { closedByTopology: false, closedByPosition: false, unpaired: none });
});

test('topologyCounts: point 3\'s copy in the third triangle its own class: two edges paired by position only', () => {
  // The third triangle (1, 2, 3) of face 20 has 3 as 7: its edge (2, 3) pairs the fourth's (same face) by position
  // only, its edge (3, 1) the second's (face 10, a neighbour of 20 by `near`).
  const topo = [...TETRA];
  topo[8] = 7;
  assert.deepEqual(run(topo, TETRA, [10, 10, 20, 20]),
    { closedByTopology: false, closedByPosition: true, unpaired: { inFace: 1, sharedEdge: 1, noSharedEdge: 0 } });
  // Faces 10 and 30 share no model edge.
  assert.deepEqual(run(topo, TETRA, [10, 10, 30, 30]).unpaired, { inFace: 1, sharedEdge: 0, noSharedEdge: 1 });
});

test('topologyCounts: two tetrahedra apart by their classes, sharing an edge\'s position: closed by topology only',
  () => {
  const second = TETRA.map((v) => v + 4), secondPos = TETRA.map((v) => [0, 1, 4, 5][v]!);
  const r = run([...TETRA, ...second], [...TETRA, ...secondPos], [10, 10, 10, 10, 50, 50, 50, 50]);
  assert.deepEqual(r, { closedByTopology: true, closedByPosition: false, unpaired: none });
});

test('topologyCounts: a triangle degenerate by its classes is left out; one degenerate by position only too', () => {
  // A fifth triangle (0, 0, 1): no edge of it counted, the tetrahedron still closed.
  assert.deepEqual(run([...TETRA, 0, 0, 1], [...TETRA, 0, 0, 1], [10, 10, 20, 20, 20]),
    { closedByTopology: true, closedByPosition: true, unpaired: none });
  // (0, 8, 1) with 8 at 0's position: degenerate by position only, open by topology (its edges used once).
  assert.deepEqual(run([...TETRA, 0, 8, 1], [...TETRA, 0, 0, 1], [10, 10, 20, 20, 20]),
    { closedByTopology: false, closedByPosition: true, unpaired: none });
});
