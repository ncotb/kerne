// kerne-smlib in a pool: a request's expected counts (expectedTriangles, as FallbackTessellator passes tess-kerne's)
// reach the worker, so its memory budget applies; a request without them has none. Needs both modules built;
// skipped without them.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { TARGETS, hasCode, type TessellationRequest, type TessellationResult } from '@ncotb/cad-scene';
import { SURFACE_KIND } from '@ncotb/cad-brep';
import { MODELS } from '../../cad-brep/test/models.ts';
import { BYTES_PER_TRIANGLE, KIND_RATIO } from '../../kerne-smlib/src/index.ts';
import { KernePool, PooledTessellator } from '../src/node.ts';

const root = path.resolve(import.meta.dirname, '../../..');
const skip = !fs.existsSync(path.join(root, 'packages/kerne-smlib/dist/kerne_smlib.wasm')) ? 'kerne-smlib not built'
  : false;

test('kerne-smlib in a pool: the request\'s expected counts reach the worker, so its memory budget applies', { skip },
  async () => {
    const cyl = MODELS.seamCylinder().finish();
    const ids = Array.from(cyl.face.id), n = 1e5, size = 50;
    const bytes = ids.length * n * KIND_RATIO[SURFACE_KIND.cylinder]! * BYTES_PER_TRIANGLE;
    const req = (memoryBudget: number, counted = true): TessellationRequest => ({ target: TARGETS.rendering,
      format: 'cad-brep',
      data: new Uint8Array(cyl.buffer), linearDeflection: 0.001, angularDeflection: 0.5, memoryBudget,
      ...(counted ? { expectedTriangles: { entityId: new Uint32Array(ids), expected: new Float64Array(ids.map(() => n)),
        partSize: size } } : {}) });
    const pool = new PooledTessellator(new KernePool({ backend: { module: new URL('../../kerne-smlib/src/index.ts',
      import.meta.url).href, export: 'SmlibTessellator' }, workers: 1 }));
    await pool.init();
    const said = (r: TessellationResult) => r.diagnostics.filter((d) =>
      hasCode(d, 'smlib.memoryCoarsened') || hasCode(d, 'smlib.memoryRefused'));
    try {
      const within = await pool.tessellate(req(bytes * 2));
      assert.ok(within.indices.length > 0);
      assert.deepEqual(said(within), []);
      const half = await pool.tessellate(req(bytes / 2));
      const c = half.diagnostics.find((d) => hasCode(d, 'smlib.memoryCoarsened'));
      assert.ok(c && hasCode(c, 'smlib.memoryCoarsened'), JSON.stringify(half.diagnostics));
      assert.equal(c.data.from, 0.001);
      assert.ok(Math.abs(c.data.to - 0.001 * 2 * 1.05) <= 1e-15, String(c.data.to));
      const refused = await pool.tessellate(req(1));
      const r = refused.diagnostics.find((d) => hasCode(d, 'smlib.memoryRefused'));
      assert.ok(r && hasCode(r, 'smlib.memoryRefused'), JSON.stringify(refused.diagnostics));
      assert.equal(r.data.linearDeflection, 0.01 * size);
      assert.equal(refused.indices.length, 0);
      // Without counts: as asked, whatever the budget.
      const uncounted = await pool.tessellate(req(1, false));
      assert.ok(uncounted.indices.length > 0);
      assert.deepEqual(said(uncounted), []);
    } finally {
      await pool.dispose();
    }
  });
