// OCCT in the pool against OCCT on this thread. Needs the built module (packages/kerne-occt/build.sh) and the corpus
// (test_corpus/third_party/pull.sh); skipped without them.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { AREA_ORACLE_ID } from '@ncotb/cad-oracle';
import { type Mesh, tessellateScene } from '@ncotb/cad-scene';
import { StepTessellator } from '@ncotb/step-export';
import { importStep } from '@ncotb/step-import';
import { OcctTessellator } from '@ncotb/kerne-occt';
import { KernePool, PooledTessellator } from '../src/node.ts';
import { oracleHere } from '../src/node.ts';

// (cad-oracle as this thread's mesh judge, as each worker has it: results are recorded or tidied here too.)
await oracleHere();

const root = path.resolve(import.meta.dirname, '../../..');
const file = path.join(root, 'test_corpus/third_party/gkv311-opencascade-dataset/step/as1-oc-214-mat.stp');
const built = fs.existsSync(path.join(root, 'packages/kerne-occt/dist/kerne_occt.wasm'));
const skip = !built ? 'kerne-occt not built (run packages/kerne-occt/build.sh)' : !fs.existsSync(
  file) ? 'corpus not fetched' : false;

test('an assembly tessellated by OCCT in two workers, a fresh one per part, equals OCCT on this thread', { skip },
  async () => {
  const { scene } = await importStep(fs.readFileSync(file));
  const opts = { target: 'rendering' as const, linearDeflection: 0.5, angularDeflection: 0.5, edges: true };
  const direct = new OcctTessellator();
  await direct.init();
  const expected = await tessellateScene(scene, new StepTessellator(direct), opts);
  direct.dispose();
  const pool = new PooledTessellator(new KernePool(
    { backend: { module: import.meta.resolve('@ncotb/kerne-occt'), export: 'OcctTessellator' }, workers: 2,
    maxPartsPerWorker: 1 }));
  await pool.init();
  try {
    // (Its version names the workers' area oracle, cad-oracle's, whose areas its results with measures carry.)
    // (And its builds, the workers' cad-geom and cad-oracle with OCCT's own, the build each ran as, as here.)
    const { builds, ...info } = pool.info, { builds: own, ...directInfo } = direct.info;
    assert.deepEqual(info, { ...directInfo, version: `${direct.info.version}, area oracle ${AREA_ORACLE_ID}` });
    assert.deepEqual(Object.keys(own ?? {}), ['occt']);
    assert.deepEqual(Object.keys(builds ?? {}).sort(), ['cad-geom', 'cad-oracle', 'occt']);
    assert.equal(builds?.occt, own?.occt);
    for (const b of Object.values(builds ?? {})) assert.ok(b === 'native' || b === 'wasm', b);
    const done: number[] = [];
    const got = await tessellateScene(scene, new StepTessellator(pool), { ...opts, concurrency: 2,
      onPart: (i) => done.push(i) });
    assert.ok(expected.meshes.size >= 5, `${expected.meshes.size} meshes`);
    assert.deepEqual([...got.meshes.keys()], [...expected.meshes.keys()]);
    // (The meshes the same; what made them differs only in the version, which names the workers' oracle, and their
    // records, measured in a worker with the part's size, on this thread without.)
    const bare = (m: Map<number, Mesh>) => new Map([...m].map(([k, x]) => {
      const { tessParams: _p, faceTriageRecords: _r, ...rest } = x;
      return [k, rest];
    }));
    assert.deepEqual(bare(got.meshes), bare(expected.meshes));
    for (const [k, m] of got.meshes) {
      assert.deepEqual(m.tessParams, { ...expected.meshes.get(k)!.tessParams,
        primaryBackendVersion: pool.info.version });
    }
    assert.deepEqual(got.diagnostics, expected.diagnostics);
    assert.deepEqual(done.sort((a, b) => a - b), [...expected.meshes.keys()].sort((a, b) => a - b));
  } finally {
    pool.dispose();
  }
});
