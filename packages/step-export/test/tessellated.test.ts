import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Lod, Mesh, Part } from '@ncotb/cad-scene';
import { stepIds } from '../src/geometry.ts';
import { stepMesh } from '../src/tessellated.ts';

/** `n` triangles apart, each its own face, with a shared edge drawn along its first side. */
function strip(n: number): { part: Part; lod: Lod } {
  const positions: number[] = [], edgePositions: number[] = [];
  const faces: Mesh['faces'] = [], edges: NonNullable<Mesh['edges']> = [];
  for (let i = 0; i < n; i++) {
    positions.push(2 * i, 0, 0, 2 * i + 1, 0, 0, 2 * i, 1, 0);
    faces.push({ source: 100 + i, start: 3 * i, count: 3 });
    edges.push({ source: 1000 + i, start: 2 * i, count: 2, kind: 'free' });
    edgePositions.push(2 * i, 0, 0, 2 * i + 1, 0, 0);
  }
  const mesh: Mesh = { origin: [0, 0, 0], positions: Float32Array.from(positions),
    indices: Uint32Array.from({ length: 3 * n }, (_, k) => k), faces, edgePositions: Float32Array.from(edgePositions),
    edges };
  const lod: Lod = { from: 'source', mesh };
  return { part: { name: 'p', sources: [], properties: {}, origin: [0, 0, 0], lods: [lod] }, lod };
}

test('stepMesh: an edge\'s faces found among its first point\'s, not among all the faces (its work grows with the '
  + 'edges, not with edges times faces)', () => {
  const work = (n: number) => {
    const { part, lod } = strip(n), w = { visited: 0 };
    const m = stepMesh(part, lod, { ids: stepIds(0), work: w });
    // Each edge on its face's points: on the face's coordinates, none of its own.
    const typed = (t: string) => m.instances.filter((x) => 'type' in x && x.type === t);
    assert.deepEqual([typed('TESSELLATED_EDGE').length, typed('COORDINATES_LIST').length], [n, n]);
    return w.visited;
  };
  const w1 = work(50), w4 = work(200);
  assert.ok(w1 >= 50 && w4 <= 4 * w1, `${w1} ${w4}`);
});
