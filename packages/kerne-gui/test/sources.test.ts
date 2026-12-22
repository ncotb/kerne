import assert from 'node:assert/strict';
import { test } from 'node:test';
import { modelInput, type Source } from '../src/sources.ts';
import { OpenError } from '../src/outcomes.ts';

const bytesOf = (t: string) => new TextEncoder().encode(t);
/** A local file's source: its bytes, and the files given with it by name. */
const local = (name: string, text: string, siblings: Record<string, string> = {}): Source => ({ name, size: 0,
  sha256: '', bytes: bytesOf(text).buffer as ArrayBuffer,
  siblings: new Map(Object.entries(siblings).map(([k, v]) => [k, new Blob([v])])) });

test('modelInput: the name without its extension; the files a model names beside it from those given with it '
  + '(a .gltf\'s buffer, an OBJ\'s MTL); a .gltf\'s missing buffer refused, an OBJ\'s missing MTL left to its '
  + 'importer', async () => {
  const obj = 'mtllib parts.mtl\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n';
  const given = await modelInput(local('bracket.obj', obj, { 'parts.mtl': 'newmtl a\nKd 1 0 0\n' }), 'obj');
  assert.equal(given.name, 'bracket');
  assert.deepEqual(Object.keys(given.resources ?? {}), ['parts.mtl']);
  assert.equal(new TextDecoder().decode(given.resources!['parts.mtl']), 'newmtl a\nKd 1 0 0\n');
  const without = await modelInput(local('bracket.obj', obj), 'obj');
  assert.equal(without.resources, undefined);
  const gltf = JSON.stringify({ asset: { version: '2.0' }, buffers: [{ uri: 'sub/m.bin', byteLength: 4 }] });
  const bin = await modelInput(local('m.gltf', gltf, { 'm.bin': 'abcd' }), 'gltf');
  assert.deepEqual(Object.keys(bin.resources ?? {}), ['sub/m.bin']);
  await assert.rejects(modelInput(local('m.gltf', gltf), 'gltf'), (e: unknown) => e instanceof OpenError
    && e.code === 'missingResource');
  // (A STL names nothing; its name is the part's.)
  const stl = await modelInput(local('plate.v2.stl', 'solid x\nendsolid x\n'), 'stl');
  assert.deepEqual([stl.name, stl.resources], ['plate.v2', undefined]);
});
