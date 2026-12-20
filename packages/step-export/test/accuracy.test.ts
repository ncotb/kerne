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
 * 20 degrees), edge sqrt 2.
 */
function mesh(): Mesh {
  const r = emptyRecords([21, 22, 23], 2);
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
