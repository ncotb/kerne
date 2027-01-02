// The mesh keep (mesh-keep.ts): what its parameters are made of, one set at a time, retain, the byte count.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Mesh } from '@ncotb/cad-scene';
import { keepParams, MeshKeep } from '../src/mesh-keep.ts';
import { defaultSettings } from '../src/settings.ts';
import { plate } from './fixtures.ts';

test('keepParams: healing, the cache, the workers and the import line\'s choices left out; meshing\'s own kept', () => {
  const s = defaultSettings('medium'), p = keepParams(s);
  // Left out: each changed alone gives the same parameters.
  for (const [k, v] of [['heal', !s.heal], ['healFixes', []], ['healFit', 123], ['cache', !s.cache],
    ['dropDegenerate', !s.dropDegenerate], ['repairNestedEdges', !s.repairNestedEdges], ['creaseAngle', 77],
    ['workers', 3], ['workers', 1]] as const) {
    assert.equal(keepParams({ ...s, [k]: v }), p, k);
  }
  // Kept: each changed alone gives others.
  const others = [['profile', 'fine'], ['target', 'analysis'], ['backend', 'smlib'], ['minAngle', 3],
    ['keepFailing', !s.keepFailing], ['octNormals', !s.octNormals], ['quantizePositions', !s.quantizePositions],
    ['timeout', 1]] as const;
  const seen = new Set([p]);
  for (const [k, v] of others) {
    const q = keepParams({ ...s, [k]: v } as never);
    assert.notEqual(q, p, k);
    seen.add(q);
  }
  assert.equal(seen.size, others.length + 1);
  // The keys' order in the settings doesn't matter.
  const reversed = Object.fromEntries(Object.entries(s).reverse());
  assert.equal(keepParams(reversed as never), p);
});

test('MeshKeep: one set of parameters at a time; set replaces; retain keeps the keys given; bytes summed', () => {
  const k = new MeshKeep();
  const m: Mesh = plate();
  // (The plate's arrays: 12 positions, 12 normals, 6 indices, 15 edge positions; 4 bytes each.)
  const mb = (12 + 12 + 6 + 15) * 4;
  k.set('a', 'P', { mesh: m });
  k.set('b', 'P', { foundEdges: new Float32Array(6) });
  assert.equal(k.get('a', 'P')!.mesh, m);
  assert.equal(k.get('a', 'Q'), undefined);
  assert.equal(k.size, 2);
  assert.equal(k.bytes, mb + 24);
  // Set again: replaced, its bytes with it.
  k.set('b', 'P', { foundEdges: new Float32Array(2) });
  assert.equal(k.bytes, mb + 8);
  assert.equal(k.get('b', 'P')!.foundEdges!.length, 2);
  // Retain: only the keys given stay.
  k.retain(['b', 'zz']);
  assert.deepEqual([k.size, k.bytes, k.get('a', 'P')], [1, 8, undefined]);
  // Another set: the old set's entries go.
  k.set('c', 'Q', { drawn: 1 });
  assert.deepEqual([k.size, k.bytes, k.get('b', 'P'), k.get('b', 'Q')], [1, 0, undefined, undefined]);
  assert.equal(k.get('c', 'Q')!.drawn, 1);
  k.clear();
  assert.deepEqual([k.size, k.bytes, k.get('c', 'Q')], [0, 0, undefined]);
});
