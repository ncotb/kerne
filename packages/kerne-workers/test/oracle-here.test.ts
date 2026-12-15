// oracleHere on a thread that has loaded nothing yet (this file's own process): what it leaves loaded, the modules
// a worker's records need (serve.ts runs the same on each worker).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { geomModule } from '@ncotb/cad-geom';
import { oracleHere } from '../src/node.ts';

test('oracleHere loads cad-geom beside the mesh judge, which crit-area\'s bulge searches with', async () => {
  assert.throws(() => geomModule(), { code: 'notReady' });
  assert.equal(await oracleHere(), undefined);
  assert.ok(geomModule());
  // Once a thread: the same promise again.
  assert.equal(oracleHere(), oracleHere());
});
