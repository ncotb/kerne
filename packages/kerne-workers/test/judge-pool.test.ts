// poolJudge: a file's mesh judged in a pool's workers (cad-scene's judgeMeshJob), whose threads have the mesh judge,
// gives what judgeMeshHere gives on a thread set up as they are (oracleHere): crit-distance and crit-angle measured.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CHECK, judgeMeshHere, type JudgeMeshRequest, poolJudge } from '@ncotb/cad-scene';
import { cube } from '../../cad-brep/test/models.ts';
import { quads } from '../../cad-scene/test/meshes.ts';
import { KernePool, oracleHere, PoolError } from '../src/node.ts';

const module = new URL('../../cad-scene/src/index.ts', import.meta.url).href;

test('poolJudge in a pool\'s workers equals judgeMeshHere here: every face judged, the part\'s size by cad-geom; a '
  + 'job the workers haven\'t rejects', async () => {
  assert.equal(await oracleHere(), undefined);
  const model = cube().finish();
  const r = quads(model);
  const req: JudgeMeshRequest = { model: new Uint8Array(model.buffer), deflection: 0.01,
    mesh: { origin: r.origin, positions: r.positions, indices: r.indices, splitOfBy: r.splitOfBy,
      faces: r.faces.map((f) => ({ source: f.entityId, start: f.start, count: f.count })) } };
  const here = judgeMeshHere(model, req);
  // (Plane quads on their planes: distance and angle judged by samples, each 0.)
  assert.deepEqual([...here.records.deflectionCheck], [...here.records.entityId].map(() => CHECK.sampled));
  assert.deepEqual([...here.records.surfaceAngleCheck], [...here.records.entityId].map(() => CHECK.sampled));
  assert.deepEqual([...here.records.maxSurfaceDeflectionMillimeters], [...here.records.entityId].map(() => 0));
  const pool = new KernePool({ workers: 1 });
  await pool.init();
  try {
    const there = await poolJudge(pool, module)(req);
    assert.deepEqual(there, here);
    await assert.rejects(poolJudge({ run: (job, input) => pool.run({ ...job, export: 'noSuchJob' }, input) },
      module)(req), (e: unknown) => e instanceof PoolError && e.code === 'jobFailed');
  } finally {
    pool.dispose();
  }
});
