// oracleHere where cad-oracle fails to load (this file's own process, cad-oracle's init replaced by one that rejects,
// oracle-fails.ts): the thread gets no area oracle and no mesh judge, on purpose, rather than none set.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

const stub = new URL('./oracle-fails.ts', import.meta.url).href;
registerHooks({
  resolve: (specifier, context, next) => (specifier === '@ncotb/cad-oracle' && context.parentURL !== stub
    ? { url: stub, shortCircuit: true } : next(specifier, context)),
});

test('oracleHere where cad-oracle fails: NO_AREA_ORACLE and NO_MESH_JUDGE set, the error\'s words returned',
  async () => {
  const { areaOracle, meshJudge, NO_AREA_ORACLE, NO_MESH_JUDGE } = await import('@ncotb/cad-scene');
  const { oracleHere } = await import('../src/node.ts');
  assert.throws(() => areaOracle(), { name: 'AreaOracleError', code: 'noAreaOracle' });
  assert.equal(typeof await oracleHere(), 'string');
  assert.equal(areaOracle(), NO_AREA_ORACLE);
  assert.equal(meshJudge(), NO_MESH_JUDGE);
});
