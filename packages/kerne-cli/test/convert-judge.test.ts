// convert with --workers 0 records and tidies on this thread: it must judge there as a pool's workers do (cad-oracle
// as the thread's mesh judge, kerne-workers' oracleHere), or the faces tess-kerne doesn't report are judged in one
// and not the other, and the two write different files. This file sets no judge of its own, so the run's is
// convert's. Needs the built backends and the corpus; skipped without them.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { meshJudge } from '@ncotb/cad-scene';
import { kerneBuilt, root, run, saidWith, smlibBuilt, tmp } from './convert-helpers.ts';

// A part whose faces tess-kerne meshes off their surfaces past the limit, some taken by the fallback (SMLib): faces
// tess-kerne doesn't report, which only the mesh judge classes, deciding what's withheld. Its lines off their planes
// left so (healing's lineOnVertices and curveFromFaces off: each would rebuild them), as their grown tolerances have
// the mesher follow them.
const offSurface = path.join(root, 'test_corpus/third_party/gkv311-opencascade-dataset/step/'
  + 'bug25415_part_of_hdrv8w64p254_4x2_1016x502h838p.stp');
const skip = !kerneBuilt || !smlibBuilt ? 'tess-kerne or kerne-smlib not built'
  : !fs.existsSync(offSurface) ? 'corpus not fetched' : false;

test('convert: --workers 0 judges as a worker pool does: the same file and summary where the mesh judge decides '
  + 'what\'s withheld', { skip, todo: 'tess-kerne measures its mesh, not the model\'s edges off the surface, so '
    + 'this file doesn\'t take the fallback: a fake backend whose face lies off its surface to replace it' },
async () => {
  // (Nothing here set a judge: the run's on this thread is convert's own.)
  assert.equal(meshJudge(), undefined);
  // (The WebAssembly build: its analysis read the same in a worker and here, whatever the bytes' alignment.)
  const runs = [];
  for (const workers of ['2', '0']) {
    const out = path.join(tmp, `judge-${workers}.glb`);
    const r = await run([offSurface, '-o', out, '-j', workers, '--run-as', 'wasm', '--heal-off',
      'lineOnVertices,curveFromFaces']);
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(saidWith(r, 'pool.oracleFailed'), [], `workers ${workers}`);
    runs.push({ bytes: new Uint8Array(fs.readFileSync(out)), triangles: r.summary!.triangles,
      withheld: r.summary!.withheld, fallback: saidWith(r, 'fallback.faces').length });
  }
  const [pooled, here] = runs;
  // (The case at hand: the fallback took faces, and the target withheld some.)
  assert.ok(pooled!.fallback > 0 && (pooled!.withheld?.faces ?? 0) > 0, JSON.stringify(pooled!.withheld));
  assert.deepEqual([here!.triangles, here!.withheld], [pooled!.triangles, pooled!.withheld]);
  assert.deepEqual(here!.bytes, pooled!.bytes);
});
