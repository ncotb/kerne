// convert gives the judge of file meshes the angular deflection in effect where a mesh says none: a spy as this
// thread's mesh judge (set after oracleHere, which convert's own call then leaves as it is) sees the angle each mesh
// is judged at. Its own file, so no other test's judge is this thread's.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { meshJudge, setMeshJudge } from '@ncotb/cad-scene';
import { oracleHere } from '@ncotb/kerne-workers';
import { cube, kerneBuilt, NONE, run, tmp } from './convert-helpers.ts';

const skip = !kerneBuilt ? 'tess-kerne not built' : !fs.existsSync(cube) ? 'corpus not fetched' : false;

test('convert: a file mesh without deflections of its own judged at the angular deflection in effect', { skip },
  async () => {
  // The cube written with its mesh beside its B-rep, without --mesh-records: read back, a B-rep part whose file mesh
  // has neither records nor deflections, so it's judged against the model.
  const both = path.join(tmp, 'cube-meshes.stp');
  const w = await run([cube, '-o', both, '--step-meshes', '-j', '0']);
  assert.equal(w.code, 0, w.stderr);
  assert.equal(await oracleHere(), undefined);
  const real = meshJudge()!;
  const seen: (number | undefined)[] = [];
  setMeshJudge({ name: 'spy', judge: (m, r, d, angle) => { seen.push(angle); return real.judge(m, r, d, angle); } });
  for (const [args, degrees] of [[[], 15], [['--angular-deflection', '7'], 7]] as const) {
    seen.length = 0;
    const r = await run([both, '-o', path.join(tmp, 'angle.glb'), '-j', '0', ...NONE, ...args]);
    assert.equal(r.code, 0, r.stderr);
    assert.ok(seen.length > 0, `${args}`);
    for (const a of seen) assert.ok(Math.abs(a! - (degrees * Math.PI) / 180) < 1e-12, `${args}: ${a}`);
  }
});
