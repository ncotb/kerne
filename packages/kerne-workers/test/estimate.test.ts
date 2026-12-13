// The worker's estimator for a backend that takes one (TessellatorInfo.takesEstimator): kerne-smlib in a pool
// gets tess-kerne's expected triangles and part size, so its memory budget applies; its figures checked against
// tess-kerne on this thread. Needs both modules built; skipped without them.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { TARGETS, hasCode, type TessellationRequest } from '@ncotb/cad-scene';
import { KerneTessellator } from '@ncotb/tess-kerne';
import { MODELS } from '../../cad-brep/test/models.ts';
import { BYTES_PER_TRIANGLE } from '../../kerne-smlib/src/index.ts';
import { KernePool, PooledTessellator } from '../src/node.ts';

const root = path.resolve(import.meta.dirname, '../../..');
const skip = !fs.existsSync(path.join(root, 'packages/kerne-smlib/dist/kerne_smlib.wasm'))
  ? 'kerne-smlib not built' : !fs.existsSync(path.join(root, 'packages/tess-kerne/dist/tess_kerne.wasm'))
    ? 'tess-kerne not built' : false;

test('kerne-smlib in a pool: the worker\'s tess-kerne estimates its parts, so its memory budget applies', { skip },
  async () => {
    const cyl = MODELS.seamCylinder().finish();
    const req = (memoryBudget: number): TessellationRequest => ({ target: TARGETS.rendering, format: 'cad-brep',
      data: new Uint8Array(cyl.buffer), linearDeflection: 0.001, angularDeflection: 0.5, memoryBudget });
    // tess-kerne's own figures for the part, on this thread.
    const k = new KerneTessellator();
    await k.init();
    let tris = 0;
    for (const n of k.expectedCounts(req(0)).values()) tris += n;
    const bytes = tris * BYTES_PER_TRIANGLE, size = k.partSize(req(0).data);
    k.dispose();
    const pool = new PooledTessellator(new KernePool({ backend: { module: new URL('../../kerne-smlib/src/index.ts',
      import.meta.url).href, export: 'SmlibTessellator' }, workers: 1 }));
    await pool.init();
    try {
      assert.equal(pool.info.takesEstimator, true);
      assert.ok(!pool.info.version.includes('unbudgeted'), pool.info.version);
      const within = await pool.tessellate(req(bytes * 2));
      assert.ok(within.indices.length > 0);
      assert.ok(!within.diagnostics.some((d) => hasCode(d, 'smlib.memoryCoarsened')
        || hasCode(d, 'smlib.memoryRefused')));
      const half = await pool.tessellate(req(bytes / 2));
      const c = half.diagnostics.find((d) => hasCode(d, 'smlib.memoryCoarsened'));
      assert.ok(c && hasCode(c, 'smlib.memoryCoarsened'), JSON.stringify(half.diagnostics));
      assert.equal(c.data.from, 0.001);
      assert.ok(c.data.to > 0.001 && c.data.estimate <= bytes / 2);
      const refused = await pool.tessellate(req(1));
      const r = refused.diagnostics.find((d) => hasCode(d, 'smlib.memoryRefused'));
      assert.ok(r && hasCode(r, 'smlib.memoryRefused'), JSON.stringify(refused.diagnostics));
      assert.equal(r.data.linearDeflection, 0.01 * size);
      assert.equal(refused.indices.length, 0);
    } finally {
      await pool.dispose();
    }
  });
