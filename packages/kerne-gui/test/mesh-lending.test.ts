import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Mesh } from '@ncotb/cad-scene';
import { arrayBuffers, isLentMesh, lendMesh, LentMeshError, meshByKey, meshKeys, restoreMesh }
  from '../src/mesh-lending.ts';

/** A mesh of two triangles over four points, with normals sharing the positions' buffer, and wire points. */
function mesh(): Mesh {
  const both = new Float32Array(24);
  return { origin: [0, 0, 0], positions: both.subarray(0, 12), normals: both.subarray(12, 24),
    indices: new Uint32Array([0, 1, 2, 0, 2, 3]), points: new Float32Array([1, 2, 3]),
    faces: [{ source: 7, start: 0, count: 6 }], faceTriageRecords: undefined, provenance: 'file' };
}

test('lendMesh: the arrays out, stand-ins that keep the lengths and throw on any other use; restoreMesh puts back',
  () => {
    const m = mesh(), positions = m.positions!, indices = m.indices;
    const arrays = lendMesh(m);
    assert.equal(arrays.positions, positions);
    assert.equal(arrays.indices, indices);
    assert.equal(arrays.edgePositions, undefined);
    assert.ok(isLentMesh(m));
    // What a choice reads: the counts.
    assert.equal(m.indices.length, 6);
    assert.equal(m.positions!.length, 12);
    assert.equal(m.positions!.byteLength, 48);
    assert.equal(m.edgePositions, undefined);
    // The metadata stays.
    assert.equal(m.faces[0]!.source, 7);
    assert.throws(() => m.positions![0], (e: unknown) => e instanceof LentMeshError && e.code === 'lent'
      && e.key === '0');
    assert.throws(() => m.indices.subarray(0, 3), (e: unknown) => e instanceof LentMeshError && e.code === 'lent');
    assert.throws(() => lendMesh(m), (e: unknown) => e instanceof LentMeshError && e.code === 'alreadyLent');
    // The buffers once each: the positions' and normals' shared.
    assert.deepEqual(arrayBuffers([arrays]), [positions.buffer, indices.buffer, arrays.points!.buffer]);
    restoreMesh(m, arrays);
    assert.ok(!isLentMesh(m));
    assert.equal(m.positions, positions);
    assert.equal(m.indices[5], 3);
    assert.throws(() => restoreMesh(m, arrays), (e: unknown) => e instanceof LentMeshError && e.code === 'notLent');
  });

test('restoreMesh: an array that didn\'t come back is dropped, not left a stand-in', () => {
  const m = mesh();
  const arrays = lendMesh(m);
  restoreMesh(m, { positions: arrays.positions!, indices: arrays.indices! });
  assert.equal(m.points, undefined);
  assert.equal(m.normals, undefined);
  assert.equal(m.indices.length, 6);
  assert.equal(m.positions![0], 0);
});

test('meshKeys: the file\'s meshes by index, then each tessellated mesh once, by its first slot; meshByKey back',
  () => {
    const [f0, f1, t, e] = [mesh(), mesh(), mesh(), mesh()];
    const part = { meshesFromFile: [f0, f1], meshForRendering: f1, meshForManufacturing: t, meshForAnalysis: t,
      meshForExport: e };
    const keys = meshKeys(part);
    assert.deepEqual(keys.map(([k]) => k), ['f0', 'f1', 'meshForManufacturing', 'meshForExport']);
    assert.deepEqual(keys.map(([, m]) => m), [f0, f1, t, e]);
    for (const [k, m] of keys) assert.equal(meshByKey(part, k), m);
    assert.equal(meshByKey(part, 'f2'), undefined);
    assert.equal(meshByKey({}, 'meshForRendering'), undefined);
    assert.deepEqual(meshKeys({}), []);
  });
