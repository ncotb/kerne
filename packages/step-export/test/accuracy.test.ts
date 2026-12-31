// measuredAccuracy (accuracy.ts): what a mesh's records prove of the faces it writes, each parameter stated only
// where every face written proves it. Expectations by hand from the fixture's values.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CHECK, type Mesh, type TessellationParameters } from '@ncotb/cad-scene';
import { emptyRecords } from '../../cad-scene/src/records.ts';
import { measuredAccuracy } from '../src/accuracy.ts';

const params: TessellationParameters = { primaryBackend: 'kerne', primaryBackendVersion: '1', target: 'rendering',
  deflectionLimitMillimeters: 0.05, surfaceAngleLimitDegrees: 20, edgeAngleLimitDegrees: 10,
  minTriCornerLimitDegrees: 0, keepFailingFaces: false };
const DEG = Math.PI / 180;

/**
 * Faces 21 and 22 written (a triangle each), 23 withheld (no triangles, in the records with a worse value than any
 * written face's and no longest edge). Face 21 measured (0.001 mm, 6 degrees, edge 1.5); face 22 bounded (0.07 mm,
 * 20 degrees), edge sqrt 2. Their edges (row: id, faces): 0: 5, 21 and 22, measured 0.002; 1: 6, 21, bounded 0.03;
 * 2: 7, 22 and 23, measured 0.01; 3: 8, 23 alone, measured 9.
 */
function mesh(): Mesh {
  const r = emptyRecords([21, 22, 23], 2);
  r.edges = { entityId: Uint32Array.of(5, 6, 7, 8), segments: Uint32Array.of(1, 1, 1, 1),
    tolerance: Float64Array.of(1e-5, 1e-5, 1e-5, 1e-5),
    maxEdgeDeflectionMillimeters: Float64Array.of(0.002, 0.03, 0.01, 9),
    edgeDeflectionCheck: Uint8Array.of(CHECK.measured, CHECK.bounded, CHECK.measured, CHECK.measured),
    faceStart: Uint32Array.of(0, 2, 3, 5, 6), faceIds: Uint32Array.of(21, 22, 21, 22, 23, 23) };
  r.deflectionCheck.set([CHECK.measured, CHECK.bounded, CHECK.measured]);
  r.maxSurfaceDeflectionMillimeters.set([1e-3, 0.07, 9]);
  r.surfaceAngleCheck.set([CHECK.measured, CHECK.bounded, CHECK.measured]);
  r.maxSurfaceAngleDeviationDegrees.set([6, 20, 80]), r.longestEdge.set([1.5, Math.SQRT2, 0]);
  return { origin: [0, 0, 0], provenance: 'tessellated', tessParams: params, faceTriageRecords: r,
    withheldFaces: [23], positions: new Float32Array(12), indices: new Uint32Array([0, 1, 2, 0, 1, 3]),
    faces: [{ source: 22, start: 3, count: 3 }, { source: 23, start: 6, count: 0 },
      { source: 21, start: 0, count: 3 }] };
}
const rec = (m: Mesh) => m.faceTriageRecords!;

test('the worst over the faces written, measured or bounded, angles in radians; withheld faces not counted', () => {
  assert.deepEqual(measuredAccuracy(mesh()), { chordal: 0.07, angular: 20 * DEG, maximumEdge: 1.5 });
  // The worst the other face's.
  const m = mesh();
  rec(m).maxSurfaceDeflectionMillimeters[0] = 0.3, rec(m).maxSurfaceAngleDeviationDegrees[0] = 30;
  rec(m).longestEdge[1] = 2;
  assert.deepEqual(measuredAccuracy(m), { chordal: 0.3, angular: 30 * DEG, maximumEdge: 2 });
});

test('a quantized mesh: the grid\'s error added to the chordal deviation, measured before the grid', () => {
  const m = mesh();
  m.tessParams = { ...params, positionStep: 0.02 };
  const error = Math.sqrt(3) / 2 * 0.02;
  assert.deepEqual(measuredAccuracy(m), { chordal: 0.07 + error, angular: 20 * DEG, maximumEdge: 1.5 });
  // The faces' and edges' distances 0: the grid's error alone.
  rec(m).maxSurfaceDeflectionMillimeters.fill(0), rec(m).edges!.maxEdgeDeflectionMillimeters.fill(0);
  assert.deepEqual(measuredAccuracy(m), { chordal: error, angular: 20 * DEG, maximumEdge: 1.5 });
  // Not proven: still not stated.
  rec(m).deflectionCheck[0] = CHECK.sampled;
  assert.deepEqual(measuredAccuracy(m), { angular: 20 * DEG, maximumEdge: 1.5 });
});

test('a value not proven on one face written: that parameter not stated, the others still', () => {
  for (const code of [CHECK.sampled, CHECK.unmeasured, CHECK.unmeasurable, CHECK.notApplicable]) {
    const m = mesh();
    rec(m).deflectionCheck[0] = code;
    assert.deepEqual(measuredAccuracy(m), { angular: 20 * DEG, maximumEdge: 1.5 }, `deflection ${code}`);
    const n = mesh();
    rec(n).surfaceAngleCheck[1] = code, rec(n).maxSurfaceAngleDeviationDegrees[1] = 1;
    assert.deepEqual(measuredAccuracy(n), { chordal: 0.07, maximumEdge: 1.5 }, `angle ${code}`);
  }
  // Measured or bounded with no value, or one not finite.
  for (const x of [NaN, Infinity]) {
    for (const k of [0, 1]) {
      const m = mesh();
      rec(m).maxSurfaceDeflectionMillimeters[k] = x, rec(m).maxSurfaceAngleDeviationDegrees[k] = x;
      assert.deepEqual(measuredAccuracy(m), { maximumEdge: 1.5 }, `${x} ${k}`);
    }
  }
  // No longest edge on a face written.
  const e = mesh();
  rec(e).longestEdge[0] = 0;
  assert.deepEqual(measuredAccuracy(e), { chordal: 0.07, angular: 20 * DEG });
});

test('zero not stated: the measures are positive', () => {
  const m = mesh();
  rec(m).maxSurfaceDeflectionMillimeters.set([0, 0]), rec(m).maxSurfaceAngleDeviationDegrees.set([0, 0]);
  // (The faces' own 0, their edges' the chordal.)
  assert.deepEqual(measuredAccuracy(m), { chordal: 0.03, maximumEdge: 1.5 });
  rec(m).edges!.maxEdgeDeflectionMillimeters.fill(0);
  assert.deepEqual(measuredAccuracy(m), { maximumEdge: 1.5 });
});

test('nothing stated where a written triangle has no record: no records, a face without one, triangles in no face',
  () => {
  const none = mesh();
  delete none.faceTriageRecords;
  assert.deepEqual(measuredAccuracy(none), {});
  const unrecorded = mesh();
  unrecorded.faces[0] = { source: 24, start: 3, count: 3 };
  assert.deepEqual(measuredAccuracy(unrecorded), {});
  const unnamed = mesh();
  unnamed.faces[0] = { source: null, start: 3, count: 3 };
  assert.deepEqual(measuredAccuracy(unnamed), {});
  // A gap before a face, and triangles past the last.
  const gap = mesh();
  gap.indices = new Uint32Array([0, 1, 2, 0, 1, 2, 0, 1, 3]), gap.faces[0] = { source: 22, start: 6, count: 3 };
  assert.deepEqual(measuredAccuracy(gap), {});
  const tail = mesh();
  tail.indices = new Uint32Array([0, 1, 2, 0, 1, 3, 0, 2, 3]);
  assert.deepEqual(measuredAccuracy(tail), {});
  // No triangles at all: nothing written to state anything of.
  const empty = mesh();
  empty.indices = new Uint32Array(), empty.faces = [];
  assert.deepEqual(measuredAccuracy(empty), {});
});

test('the chordal deviation with the faces\' edges: the worst of a face\'s own and its edges\', each proven; an edge '
  + 'only a withheld face uses not counted', () => {
  // An edge of 21 past every face's own distance: the chordal its value.
  const m = mesh();
  rec(m).edges!.maxEdgeDeflectionMillimeters[1] = 0.2;
  assert.deepEqual(measuredAccuracy(m), { chordal: 0.2, angular: 20 * DEG, maximumEdge: 1.5 });
  // Of 22 alone too (an edge 23 shares).
  const n = mesh();
  rec(n).edges!.maxEdgeDeflectionMillimeters[2] = 0.5;
  assert.equal(measuredAccuracy(n).chordal, 0.5);
  // An edge not proven (sampled, unmeasured, unmeasurable, not applicable: no 3D curve), or proven with no finite
  // value: no chordal; but one only the withheld face uses, whatever it is, changes nothing.
  for (const code of [CHECK.sampled, CHECK.unmeasured, CHECK.unmeasurable, CHECK.notApplicable]) {
    const x = mesh();
    rec(x).edges!.edgeDeflectionCheck[1] = code;
    assert.deepEqual(measuredAccuracy(x), { angular: 20 * DEG, maximumEdge: 1.5 }, `edge ${code}`);
    const y = mesh();
    rec(y).edges!.edgeDeflectionCheck[3] = code;
    assert.deepEqual(measuredAccuracy(y), { chordal: 0.07, angular: 20 * DEG, maximumEdge: 1.5 }, `withheld ${code}`);
  }
  const inf = mesh();
  rec(inf).edges!.maxEdgeDeflectionMillimeters[0] = Infinity;
  assert.equal(measuredAccuracy(inf).chordal, undefined);
  // No edge records (STEP's text form doesn't carry them): no chordal. A face without edges: its own alone.
  const bare = mesh();
  delete rec(bare).edges;
  assert.deepEqual(measuredAccuracy(bare), { angular: 20 * DEG, maximumEdge: 1.5 });
  const lone = mesh();
  rec(lone).edges = { ...rec(lone).edges!, faceStart: Uint32Array.of(0, 0, 0, 0, 0), faceIds: new Uint32Array(0) };
  rec(lone).maxSurfaceDeflectionMillimeters[1] = 0.04;
  assert.equal(measuredAccuracy(lone).chordal, 0.04);
});
