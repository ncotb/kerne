// applyFailing (failing.ts): the parts failing an export's target, and each choice's doing with them.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyFailing, FAILING_PARTS, failingParts, notManifoldParts, type Scene } from '../src/index.ts';

/**
 * Six parts: 0 a B-rep part meshed whole; 1 one with no export mesh; 2 one with a face withheld; 3 one not a closed
 * manifold; 4 a mesh-only part (its file mesh in error, chooseFileMeshes' `failing`); 5 a mesh-only part in order.
 * Each B-rep part's source id 10 + its index, but 3's: none.
 */
function scene(): Scene {
  const mesh = (extra: object = {}) => ({ positions: new Float32Array(9), indices: new Uint32Array([0, 1, 2]),
    ...extra });
  const brep = {};
  const parts = [
    { brep, meshForExport: mesh() },
    { brep },
    { brep, meshForExport: mesh({ withheldFaces: [7] }) },
    { brep, meshForExport: mesh({ defectFaces: [3] }) },
    { meshesFromFile: [mesh()] },
    { meshesFromFile: [mesh()] },
  ].map((p, i) => ({ name: `p${i}`, properties: {}, origin: [0, 0, 0],
    sources: i === 3 ? [] : [{ format: 'step', id: 10 + i }], ...p }));
  return { parts } as unknown as Scene;
}

test('failingParts and notManifoldParts: none meshed, and under manufacturing and analysis a hole or not manifold',
  () => {
  const s = scene();
  assert.deepEqual(failingParts(s, 'rendering'), [1]);
  assert.deepEqual(failingParts(s, 'manufacturing'), [1, 2, 3]);
  assert.deepEqual(failingParts(s, 'analysis', [4]), [1, 2, 3, 4]);
  assert.deepEqual(notManifoldParts(s, [1, 2, 3], 'manufacturing'), [3]);
  assert.deepEqual(notManifoldParts(s, [1], 'rendering'), []);
  assert.deepEqual(FAILING_PARTS, ['leaveOut', 'refuse', 'write']);
});

test('applyFailing: leaveOut drops their export meshes, a warning; write keeps them, a warning; refuse, an error',
  () => {
  const left = scene(), l = applyFailing(left, 'manufacturing', 'leaveOut', [4]);
  assert.deepEqual([l.failing, l.notManifold, l.refused], [[1, 2, 3], [3], false]);
  assert.deepEqual(left.parts.map((p) => p.meshForExport !== undefined), [true, false, false, false, false, false]);
  assert.deepEqual([l.diagnostic?.severity, l.diagnostic?.code, l.diagnostic?.data], ['warning', 'target.partsFailing',
    { target: 'manufacturing', parts: [{ part: 1, id: 11 }, { part: 2, id: 12 }, { part: 3 }], written: true,
      meshes: false }]);
  // (The default.)
  assert.deepEqual(applyFailing(scene(), 'manufacturing').failing, [1, 2, 3]);
  const kept = scene(), w = applyFailing(kept, 'manufacturing', 'write', [4]);
  assert.deepEqual([w.failing, w.refused], [[1, 2, 3], false]);
  assert.deepEqual(kept.parts.map((p) => p.meshForExport !== undefined), [true, false, true, true, false, false]);
  assert.deepEqual([w.diagnostic?.severity, (w.diagnostic?.data as { meshes: boolean }).meshes], ['warning', true]);
  // Refused: the mesh-only part in error among them; nothing changed.
  const r = applyFailing(scene(), 'manufacturing', 'refuse', [4]);
  assert.deepEqual([r.failing, r.refused, r.diagnostic?.severity], [[1, 2, 3, 4], true, 'error']);
  assert.deepEqual((r.diagnostic?.data as { written: boolean; meshes: boolean }).written, false);
  // None failing: nothing said, nothing refused.
  const ok = scene();
  ok.parts = ok.parts.slice(0, 1);
  assert.deepEqual(applyFailing(ok, 'analysis', 'refuse'), { failing: [], notManifold: [], refused: false });
});
