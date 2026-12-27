import assert from 'node:assert/strict';
import { test } from 'node:test';
import { thinMesh, type Mesh } from '@ncotb/cad-scene';
import { BLOB_MAGIC, BlobError, decodeBlob, decodeMesh, encodeBlob, encodeMesh } from '../src/blobs.ts';
import { MESH_ARRAYS } from '../src/mesh-lending.ts';
import { plate, wire } from './fixtures.ts';

/** A mesh of `n` triangles in a strip, its normals up, two faces, with records and per-face data. */
function strip(n: number): Mesh {
  const positions = new Float32Array((n + 2) * 3), normals = new Float32Array((n + 2) * 3);
  for (let i = 0; i < n + 2; i++) {
    positions.set([Math.floor(i / 2) * 1.5, i % 2, Math.sin(i) * 0.01], i * 3);
    normals.set([0, 0, 1], i * 3);
  }
  const indices = new Uint32Array(n * 3);
  for (let t = 0; t < n; t++) indices.set(t % 2 ? [t, t + 2, t + 1] : [t, t + 1, t + 2], t * 3);
  const half = Math.floor(n / 2) * 3;
  return { origin: [10, 20, 30], positions, normals, indices,
    faces: [{ source: 3, start: 0, count: half }, { source: 4, start: half, count: n * 3 - half }],
    provenance: 'tessellated', withheldFaces: [9],
    faceTriageRecords: { entityId: Uint32Array.of(3, 4), partSize: NaN } as unknown as Mesh['faceTriageRecords'] };
}

/** Each typed array of a mesh compared byte for byte, and the rest as values. */
function sameMesh(a: Mesh, b: Mesh, what: string): void {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) {
    const x = (a as unknown as Record<string, unknown>)[k], y = (b as unknown as Record<string, unknown>)[k];
    if (ArrayBuffer.isView(x)) {
      assert.ok(ArrayBuffer.isView(y), `${what}: ${k} an array`);
      assert.equal(y.constructor, x.constructor, `${what}: ${k}'s type`);
      assert.deepEqual(new Uint8Array(y.buffer, y.byteOffset, y.byteLength),
        new Uint8Array(x.buffer, x.byteOffset, x.byteLength), `${what}: ${k}'s bytes`);
    } else {
      assert.deepEqual(y, x, `${what}: ${k}`);
    }
  }
}

test('encodeMesh and decodeMesh: plain and thin meshes back as they were, arrays byte for byte', () => {
  const plain = strip(40);
  const thin = thinMesh(strip(40), { octNormals: true, quantizeWithin: 0.1 });
  // (The thin one holds what a plain one doesn't: oct16 normals, positions on a grid, 16-bit indices.)
  assert.ok(thin.octNormals && thin.quantizedPositions && thin.indices instanceof Uint16Array);
  for (const [what, m] of [['plain', plain], ['thin', thin], ['plate', plate()], ['wire', wire()]] as const) {
    const back = decodeMesh(encodeMesh(m));
    sameMesh(m, back, what);
  }
  // A NaN, inside a nested object, kept; a per-face array nested in records kept as an array.
  const back = decodeMesh(encodeMesh(plain));
  assert.ok(Number.isNaN((back.faceTriageRecords as unknown as { partSize: number }).partSize));
  assert.ok(back.faceTriageRecords!.entityId instanceof Uint32Array);
});

test('encodeBlob: the same value the same bytes, whatever order its keys were set in; padding zero', () => {
  const a = { b: Float32Array.of(1, 2, 3), a: 1, c: { y: 2, x: 'z' } };
  const b = { c: { x: 'z', y: 2 }, a: 1, b: Float32Array.of(1, 2, 3) };
  assert.deepEqual(encodeBlob(a), encodeBlob(b));
  assert.deepEqual(encodeMesh(strip(7)), encodeMesh(strip(7)));
  const bytes = encodeBlob({ u: Uint8Array.of(1, 2, 3), v: Int16Array.of(-1) });
  assert.equal(new TextDecoder().decode(bytes.subarray(0, 4)), BLOB_MAGIC);
  const n = new DataView(bytes.buffer).getUint32(4, true);
  const start = (8 + n + 7) & ~7;
  // The header's padding, the first array's three bytes and its five of padding, the second's two and its six.
  assert.deepEqual([...bytes.subarray(8 + n, start)], new Array(start - 8 - n).fill(0));
  assert.deepEqual([...bytes.subarray(start, start + 8)], [1, 2, 3, 0, 0, 0, 0, 0]);
  assert.deepEqual([...bytes.subarray(start + 8)], [255, 255, 0, 0, 0, 0, 0, 0]);
  assert.equal(bytes.length, start + 16);
});

test('encodeBlob: numbers JSON lacks, Maps, Sets, undefined, nested arrays; decoded views or copies', () => {
  const value = { n: [NaN, Infinity, -Infinity, -0, 0, 1.5], m: new Map<number, unknown>([[3, { area: 2 }],
    [1, Float64Array.of(0.1)]]), s: new Set(['a', 'b']), gone: undefined, list: [undefined, 1],
  deep: [{ a: Int8Array.of(-1, 1) }] };
  const back = decodeBlob(encodeBlob(value)) as typeof value;
  assert.ok(Number.isNaN(back.n[0]));
  assert.deepEqual(back.n.slice(1).map((x) => Object.is(x, -0) ? '-0' : x), [Infinity, -Infinity, '-0', 0, 1.5]);
  assert.deepEqual([...back.m.keys()], [3, 1]);
  assert.deepEqual(back.m.get(3), { area: 2 });
  assert.deepEqual(back.m.get(1), Float64Array.of(0.1));
  assert.deepEqual(back.s, new Set(['a', 'b']));
  assert.equal(Object.hasOwn(back, 'gone'), false);
  assert.deepEqual(back.list, [null, 1]);
  assert.deepEqual(back.deep[0]!.a, Int8Array.of(-1, 1));
  // Aligned in the blob's buffer: views on it. At an odd offset: copies, the same values.
  const bytes = encodeBlob({ f: Float64Array.of(1, 2) });
  const viewed = decodeBlob(bytes) as { f: Float64Array };
  assert.equal(viewed.f.buffer, bytes.buffer);
  const shifted = new Uint8Array(bytes.length + 1);
  shifted.set(bytes, 1);
  const copied = decodeBlob(shifted.subarray(1)) as { f: Float64Array };
  assert.notEqual(copied.f.buffer, shifted.buffer);
  assert.deepEqual(copied.f, Float64Array.of(1, 2));
});

test('encodeBlob and decodeBlob: refusals by code', () => {
  const code = (c: string) => (e: unknown) => e instanceof BlobError && e.code === c;
  assert.throws(() => encodeBlob({ $map: 1 }), code('reservedKey'));
  assert.throws(() => encodeBlob({ a: [{ $array: 0 }] }), code('reservedKey'));
  assert.throws(() => encodeBlob({ a: new BigInt64Array(1) }), code('arrayType'));
  assert.throws(() => decodeBlob(new TextEncoder().encode('KMB2xxxx')), code('magic'));
  assert.throws(() => decodeBlob(Uint8Array.of(75, 77)), code('magic'));
  const good = encodeBlob({ a: Float32Array.of(1, 2, 3, 4) });
  assert.throws(() => decodeBlob(good.subarray(0, 12)), code('truncated'));
  assert.throws(() => decodeBlob(good.subarray(0, good.length - 1)), code('truncated'));
  const bad = new Uint8Array(16);
  bad.set(new TextEncoder().encode(BLOB_MAGIC));
  new DataView(bad.buffer).setUint32(4, 4, true);
  bad.set(new TextEncoder().encode('{{{{'), 8);
  assert.throws(() => decodeBlob(bad), code('header'));
});

test('MESH_ARRAYS: every one a mesh can hold goes in a blob as an array', () => {
  const m = strip(4) as unknown as Record<string, unknown>;
  const lengths: Record<string, number> = {};
  for (const k of MESH_ARRAYS) {
    m[k] ??= k === 'quantizedPositions' || k === 'octNormals' ? new Uint16Array(3) : new Float32Array(3);
    lengths[k] = (m[k] as Float32Array).length;
  }
  if (!(m.octNormals instanceof Int8Array)) m.octNormals = new Int8Array(6);
  const bytes = encodeBlob(m);
  const n = new DataView(bytes.buffer).getUint32(4, true);
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(8, 8 + n))) as { arrays: { key: string }[] };
  for (const k of MESH_ARRAYS) assert.ok(header.arrays.some((a) => a.key === k), k);
});
