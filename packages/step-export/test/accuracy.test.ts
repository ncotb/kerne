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
 * written face's and no longest edge). Face 21 measured (0.001 mm, 0.1 rad, edge 1.5); face 22 passed both, its
 * tolerance 0.07 mm (above the 0.05 mm limit), edge sqrt 2.
 */
function mesh(): Mesh {
  const r = emptyRecords([21, 22, 23], 2);
  r.deviationCheck.set([CHECK.measured, CHECK.passed, CHECK.measured]), r.deviation.set([1e-3, NaN, 9]);
  r.normalCheck.set([CHECK.measured, CHECK.passed, CHECK.measured]), r.normalAngle.set([0.1, NaN, 1.5]);
  r.tolerance.set([1e-6, 0.07, 1e-6]), r.longestEdge.set([1.5, Math.SQRT2, 0]);
  return { origin: [0, 0, 0], provenance: 'tessellated', tessParams: params, faceTriageRecords: r,
    withheldFaces: [23], positions: new Float32Array(12), indices: new Uint32Array([0, 1, 2, 0, 1, 3]),
    faces: [{ source: 22, start: 3, count: 3 }, { source: 23, start: 6, count: 0 },
      { source: 21, start: 0, count: 3 }] };
}
const rec = (m: Mesh) => m.faceTriageRecords!;

test('the worst over the faces written: a measured value, or a passed face\'s limit; withheld faces not counted',
  () => {
  assert.deepEqual(measuredAccuracy(mesh()), { chordal: 0.07, angular: 20 * DEG, maximumEdge: 1.5 });
  // A passed face's limit the deflection where its tolerance is below it, or not a number.
  for (const tol of [0.01, NaN]) {
    const m = mesh();
    rec(m).tolerance[1] = tol;
    assert.equal(measuredAccuracy(m).chordal, 0.05, `${tol}`);
  }
  // Measured values above the limits: the values.
  const m = mesh();
  rec(m).deviation[0] = 0.3, rec(m).normalAngle[0] = 0.5, rec(m).longestEdge[1] = 2;
  assert.deepEqual(measuredAccuracy(m), { chordal: 0.3, angular: 0.5, maximumEdge: 2 });
});

test('a value not proven on one face written: that parameter not stated, the others still', () => {
  for (const code of [CHECK.sampled, CHECK.lowerBound, CHECK.failedUnmeasured, CHECK.unchecked, CHECK.noJudge]) {
    const m = mesh();
    rec(m).deviationCheck[0] = code;
    assert.deepEqual(measuredAccuracy(m), { angular: 20 * DEG, maximumEdge: 1.5 }, `deviation ${code}`);
    const n = mesh();
    rec(n).normalCheck[1] = code, rec(n).normalAngle[1] = 0.01;
    assert.deepEqual(measuredAccuracy(n), { chordal: 0.07, maximumEdge: 1.5 }, `angle ${code}`);
  }
  // Measured with no value, or one not finite.
  for (const x of [NaN, Infinity]) {
    const m = mesh();
    rec(m).deviation[0] = x;
    assert.equal(measuredAccuracy(m).chordal, undefined, `${x}`);
  }
  // No longest edge on a face written.
  const e = mesh();
  rec(e).longestEdge[0] = 0;
  assert.deepEqual(measuredAccuracy(e), { chordal: 0.07, angular: 20 * DEG });
  // Passed with no limit to pass: no tessParams. Measured values still stand.
  const p = mesh();
  delete p.tessParams;
  assert.deepEqual(measuredAccuracy(p), { maximumEdge: 1.5 });
  rec(p).deviationCheck[1] = CHECK.measured, rec(p).deviation[1] = 0.02;
  assert.deepEqual(measuredAccuracy(p), { chordal: 0.02, maximumEdge: 1.5 });
});

test('zero not stated: the measures are positive', () => {
  const m = mesh();
  rec(m).deviationCheck[1] = CHECK.measured, rec(m).normalCheck[1] = CHECK.measured;
  rec(m).deviation.set([0, 0]), rec(m).normalAngle.set([0, 0]);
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
