// The part store (part-store.ts): equal geometry stored once, wall times never in an entry or a key. Expectations by
// hand.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Mesh, Part } from '@ncotb/cad-scene';
import { entryBytes, geometryKey, geometryOf, PartStore } from '../src/index.ts';

const triangle = (z = 0): Mesh => ({ origin: [0, 0, 0], positions: Float32Array.of(0, 0, z, 1, 0, z, 0, 1, z),
  normals: Float32Array.of(0, 0, 1, 0, 0, 1, 0, 0, 1), indices: Uint32Array.of(0, 1, 2),
  faces: [{ source: 1, start: 0, count: 3 }], provenance: 'file' });
const part = (name: string, z = 0, extra: Partial<Part> = {}): Part => {
  const m = triangle(z);
  return { name, sources: [], properties: {}, origin: [0, 0, 0], meshesFromFile: [m], meshForExport: m, ...extra };
};
// A stand-in model: its buffer's bytes are what an entry holds.
const brep = (b: number, healMs?: number) => ({ model: Uint8Array.of(b, 2, 3),
  ...(healMs !== undefined ? { healMs } : {}) }) as unknown as Part['brep'];

test('equal geometry stored once; each part keeps its own name and fields, its meshes the stored ones', async () => {
  const store = new PartStore();
  const a = part('a'), b = part('b', 0, { material: 3 });
  const pa = await store.put(a), pb = await store.put(b);
  assert.equal(pa.key, pb.key);
  assert.equal(store.size, 1);
  assert.equal(store.bytes, entryBytes(geometryOf(a)).length);
  assert.equal(pb.part.name, 'b');
  assert.equal(pb.part.material, 3);
  // b's slot held its own file mesh: it holds the stored one, a's.
  assert.equal(pb.part.meshesFromFile![0], a.meshesFromFile![0]);
  assert.equal(pb.part.meshForExport, a.meshesFromFile![0]);
  assert.deepEqual([...store.keys()], [pa.key]);
  assert.equal(store.get(pa.key)!.meshesFromFile![0], a.meshesFromFile![0]);
  assert.equal(pa.key, await geometryKey(geometryOf(b)));
  // Another mesh, origin or closedness: another entry.
  for (const p of [part('c', 1), part('d', 0, { origin: [1, 0, 0] }), part('e', 0, { closed: true })]) {
    assert.notEqual((await store.put(p)).key, pa.key, p.name);
  }
  assert.equal(store.size, 4);
});

test('wall times: never in an entry or a key, and dropped from the part', async () => {
  const store = new PartStore();
  const a = await store.put(part('a', 0, { brep: brep(1, 12.5), work: { heal: 3 } as unknown as Part['work'] }));
  const b = await store.put(part('a', 0, { brep: brep(1) }));
  assert.equal(a.key, b.key);
  assert.equal(store.size, 1);
  assert.equal(a.part.work, undefined);
  assert.equal(a.part.brep!.healMs, undefined);
  assert.ok(!('healMs' in store.get(a.key)!.brep!));
  // Another model: another entry.
  assert.notEqual((await store.put(part('a', 0, { brep: brep(9) }))).key, a.key);
});

test('a slot not holding a file mesh is left as it is', async () => {
  const own = triangle(5);
  const p = await new PartStore().put(part('a', 0, { meshForRendering: own }));
  assert.equal(p.part.meshForRendering, own);
});
