// OCCT against cad-scene's Tessellator conformance checks for a mesh's classes and for shells touching at a point
// (cad-scene's test/conformance.ts).
// Needs the built module (./build.sh); skipped without it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { MESH_PROFILES, TARGETS, topologyProblems } from '@ncotb/cad-scene';
import { cube } from '../../cad-brep/test/models.ts';
import { conformance, touchingConformance } from '../../cad-scene/test/conformance.ts';
import { OcctTessellator } from '../src/index.ts';

const skip = fs.existsSync(path.join(import.meta.dirname, '../dist/kerne_occt.wasm')) ? false
  : 'kerne-occt not built (./build.sh)';

test('OCCT conforms', { skip }, async () => {
  const t = new OcctTessellator();
  await t.init();
  try {
    assert.deepEqual(await conformance(t), []);
    assert.deepEqual(await touchingConformance(t), []);
  } finally { t.dispose(); }
});

test('OCCT\'s classes are by topology, from its edges', { skip }, async (t) => {
  const o = new OcctTessellator();
  await o.init();
  try {
    if (!(o as unknown as { m: { _occt_split_of?: unknown } }).m._occt_split_of) {
      return t.skip('kerne-occt built before its classes by topology (./build.sh)');
    }
    const r = await o.tessellate({ ...MESH_PROFILES.coarse, target: TARGETS.rendering, format: 'cad-brep',
      data: new Uint8Array(cube().finish().buffer) });
    assert.equal(r.splitOfBy, 'topology');
    assert.deepEqual(topologyProblems(r).problems, []);
    // Each of the unit cube's 8 corners: its three faces' copies, one class.
    const at = new Map<string, Set<number>>();
    for (let v = 0; v < r.positions.length / 3; v++) {
      const p = Array.from(r.positions.subarray(3 * v, 3 * v + 3));
      if (p.every((x) => x === 0 || x === 1)) {
        const k = p.join(), c = at.get(k) ?? new Set();
        at.set(k, c.add(r.splitOf?.[v] ?? v));
      }
    }
    assert.deepEqual([at.size, [...at.values()].every((c) => c.size === 1)], [8, true]);
  } finally { o.dispose(); }
});
