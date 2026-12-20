// manufacturing_corpus's topology section (topologyCounts) on hand-worked triangles: closure by a mesh's classes and by
// position, and the edges paired by position that the classes keep apart, by where they lie. And its parts with a
// face without triangles (withoutTriangles): not meshed against withheld, the withheld by criterion, and those by
// crit-distance and crit-angle by their check's kind and ratio to the limit (withheldHow).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BrepData } from '../packages/cad-brep/src/index.ts';
import { CHECK, type CriterionFinding, type DiagnosticData, type FaceRecords }
  from '../packages/cad-scene/src/index.ts';
import { freshBackend, topologyCounts, withheldHow, withoutTriangles } from '../corpus_checks/manufacturing_corpus.ts';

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

// A model of these faces (only its face ids read), a mesh's triangles by face (face -> how many), a target.summary.
const faces = (ids: number[]) => ({ face: { id: Int32Array.from(ids) } }) as unknown as BrepData;
const tris = (m: Record<number, number>) =>
  new Map(Object.entries(m).map(([k, n]) => [Number(k), new Array<number>(n)]));
const said = (withheld: number[], errors: [string, number[]][]) => ({
  target: { name: 'manufacturing', minAngle: 0.1 }, withheld, warned: [], warnings: [],
  errors: errors.map(([criterion, f]) => ({ criterion, faces: f })) }) as DiagnosticData['target.summary'];

test('withoutTriangles: every face meshed, some withheld: tallied by criterion, only the faces withheld', () => {
  const B = freshBackend();
  withoutTriangles(B, 'a #1', faces([1, 2, 3, 4]), tris({ 1: 3, 2: 0, 3: 0, 4: 2 }),
    said([2, 3], [['crit-distance', [2, 3]], ['crit-triangles', [3]], ['crit-area', [4]]]));
  assert.deepEqual([B.withWithheld, B.withUnmeshed], [1, 0]);
  assert.deepEqual(B.withheldParts, { 'crit-distance': 1, 'crit-triangles': 1 });
  assert.deepEqual(B.withheldFaces, { 'crit-distance': 2, 'crit-triangles': 1 });
  assert.deepEqual(B.withheldWhere, { 'crit-distance': ['a #1 (2)'], 'crit-triangles': ['a #1 (1)'] });
  withoutTriangles(B, 'b #2', faces([1, 2]), undefined, said([1, 2], [['crit-manifold', [1, 2]]]));
  assert.deepEqual([B.withWithheld, B.withUnmeshed], [2, 0]);
  assert.deepEqual(B.withheldFaces, { 'crit-distance': 2, 'crit-triangles': 1, 'crit-manifold': 2 });
});

test('withoutTriangles: a face its backend didn\'t mesh, withheld or not: not meshed, no criterion tallied', () => {
  const B = freshBackend();
  // In crit-complete (no triangles), withheld as every face in error is.
  withoutTriangles(B, 'c #3', faces([1, 2]), tris({ 1: 3, 2: 0 }),
    said([2], [['crit-complete', [2]], ['crit-distance', [2]]]));
  // Not withheld at all (RAW: no summary).
  withoutTriangles(B, 'd #4', faces([1, 2]), tris({ 1: 3 }), undefined);
  // One face not meshed beside one withheld.
  withoutTriangles(B, 'e #5', faces([1, 2, 3]), tris({ 1: 3 }), said([2], [['crit-area', [2]]]));
  assert.deepEqual([B.withWithheld, B.withUnmeshed], [0, 3]);
  assert.deepEqual([B.withheldParts, B.withheldFaces, B.withheldWhere], [{}, {}, {}]);
});

// Records of faces 7, 8 and 9 (only the check columns read): 7 measured, 8 bounded for distance and sampled for
// angle, 9 sampled for distance and unmeasurable for angle.
const records = { entityId: Uint32Array.from([7, 8, 9]),
  deflectionCheck: Uint8Array.from([CHECK.measured, CHECK.bounded, CHECK.sampled]),
  surfaceAngleCheck: Uint8Array.from([CHECK.measured, CHECK.sampled, CHECK.unmeasurable]) } as unknown as FaceRecords;
const finding = (criterion: 'crit-distance' | 'crit-angle', ratio?: number): CriterionFinding =>
  ({ criterion, ...(ratio !== undefined ? { ratio } : {}) });

test('withheldHow: the check\'s kind from the face\'s row, the ratio\'s band, each criterion its own column', () => {
  assert.equal(withheldHow('crit-distance', finding('crit-distance', 2.5), records, 0), 'measured <=3x');
  assert.equal(withheldHow('crit-distance', finding('crit-distance', 3), records, 1), 'bounded <=3x');
  assert.equal(withheldHow('crit-angle', finding('crit-angle', 3.01), records, 1), 'sampled <=5x');
  assert.equal(withheldHow('crit-distance', finding('crit-distance', 10), records, 2), 'sampled <=10x');
  assert.equal(withheldHow('crit-angle', finding('crit-angle', 10.5), records, 0), 'measured >10x');
  assert.equal(withheldHow('crit-angle', finding('crit-angle', 5), records, 2), 'unmeasurable <=5x');
  assert.equal(withheldHow('crit-distance', undefined, records, undefined), 'no row no ratio');
  assert.equal(withheldHow('crit-angle', finding('crit-angle', 4), undefined, undefined), 'no records <=5x');
});

// (Face 6 meshed and in crit-angle's list but not withheld: left out.)
test('withoutTriangles: withheld faces by distance and angle tallied by check and ratio, each face by its own', () => {
  const B = freshBackend();
  const found = new Map([[7, [finding('crit-distance', 2.5), finding('crit-angle', 12)]],
    [8, [finding('crit-angle', 4)]], [9, [finding('crit-distance', 6)]]]);
  withoutTriangles(B, 'g #7', faces([6, 7, 8, 9]), tris({ 6: 2 }),
    said([7, 8, 9], [['crit-distance', [7, 9]], ['crit-angle', [6, 7, 8]], ['crit-area', [8]]]), found, records);
  assert.deepEqual(B.withheldHow, {
    'crit-distance': { 'measured <=3x': 1, 'sampled <=10x': 1 },
    'crit-angle': { 'measured >10x': 1, 'sampled <=5x': 1 } });
  assert.deepEqual(B.withheldFaces, { 'crit-distance': 2, 'crit-angle': 2, 'crit-area': 1 });
});
