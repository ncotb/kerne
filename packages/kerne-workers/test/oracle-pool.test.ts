// The pool's area oracle: a worker measures with cad-oracle (B-spline faces too), loaded on the first request asking
// for measures, and names it in the backend's version; this thread sets none.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { init as initGeom } from '@ncotb/cad-geom';
import { healPart } from '@ncotb/cad-heal';
import { AREA_ORACLE_ID } from '@ncotb/cad-oracle';
import { TARGETS, oracleMeasures } from '@ncotb/cad-scene';
import { bsplineCylinder, line2 } from '../../cad-heal/test/models.ts';
import { KernePool, PooledTessellator } from '../src/node.ts';

test('a worker\'s results with measures carry cad-oracle\'s areas, its version naming it', async () => {
  // A B-spline cylinder of radius 2 and height 5, its face #9, its circles given p-curves by healing (judging doesn't
  // project). This thread has no area oracle, so the areas can only be the worker's.
  const model = (await healPart(bsplineCylinder(line2([1, 0], [0, 1])).finish(), { fixes: {
    pcurveMissingOnFreeForm: true } }, await initGeom())).model;
  assert.throws(() => oracleMeasures(model), { name: 'AreaOracleError', code: 'noAreaOracle' });
  const pool = new PooledTessellator(new KernePool({
    backend: { module: new URL('./oracle-backend.ts', import.meta.url).href,
      export: 'OracleTessellator' }, workers: 1 }));
  await pool.init();
  try {
    assert.equal(pool.info.version, `1, area oracle ${AREA_ORACLE_ID}`);
    const req = { format: 'cad-brep' as const, target: TARGETS.rendering, data: new Uint8Array(model.buffer),
      linearDeflection: 0.1,
      angularDeflection: 0.5 };
    assert.equal((await pool.tessellate(req)).oracle, undefined);
    const r = await pool.tessellate({ ...req, measures: true });
    assert.equal(r.oracle?.length, 1);
    const [o] = r.oracle!;
    assert.equal(o!.entityId, 9);
    assert.ok(Math.abs(o!.area - 20 * Math.PI) <= 1e-6 * 20 * Math.PI, `${o!.area}`);
    assert.ok(o!.error! >= 0 && o!.error! <= 1e-3 * o!.area, `${o!.error}`);
    assert.ok(!r.diagnostics.length, JSON.stringify(r.diagnostics));
  } finally {
    pool.dispose();
  }
});
