// convert with --workers 0 records and tidies on this thread: it must judge there as a pool's workers do (cad-oracle
// as the thread's mesh judge, kerne-workers' oracleHere), or the faces tess-kerne doesn't report are judged in one
// and not the other, and the two write different files. This file sets no judge of its own, so the run's is
// convert's. Needs the built backends; skipped without them.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { BrepBuilder } from '../../cad-brep/src/builder.ts';
import { meshJudge, type Scene } from '@ncotb/cad-scene';
import { exportStep } from '@ncotb/step-export';
import { kerneBuilt, run, saidWith, smlibBuilt, tmp } from './convert-helpers.ts';

const skip = !kerneBuilt || !smlibBuilt ? 'tess-kerne or kerne-smlib not built' : false;

/**
 * A 10 mm square sheet on z = 0 whose corner (10, 10) stands 4 mm above its plane, its sides lines to it and no
 * p-curves: whichever backend meshes it, its mesh follows the corner off the surface, past the rendering target's
 * distance. tess-kerne reports its own distance (an error), the fallback (SMLib) meshes it again, and only the mesh
 * judge measures SMLib's mesh (an error too), so the judge decides that the face is withheld. As a one-part STEP
 * file, converted without healing: healing would grow the corner's edges' tolerances to cover the raise, and
 * crit-distance's limit takes in its edges' tolerances, so neither mesh would be in error.
 */
function raisedCorner(): Uint8Array {
  const b = new BrepBuilder();
  const c = [[0, 0, 0], [10, 0, 0], [10, 10, 4], [0, 10, 0]];
  const vs = c.map((point) => b.addVertex({ point }));
  const edges = c.map((p, j) => {
    const q = c[(j + 1) % 4]!;
    return b.addEdge({ curve: b.addCurve({ kind: 'line', point: p, direction: [q[0]! - p[0]!, q[1]! - p[1]!,
      q[2]! - p[2]!], magnitude: 1 }), start: vs[j]!, end: vs[(j + 1) % 4]!, sameSense: true, range: [0, 1] });
  });
  const face = b.addFace({ surface: b.addSurface({ kind: 'plane', position: { origin: [0, 0, 0], axis: [0, 0, 1],
    xDir: [1, 0, 0] } }), sameSense: true, loops: [{ kind: 'edge', bound: 'outer', sense: true,
    coedges: edges.map((edge) => ({ edge, orientation: 'forward' as const })) }] });
  const shell = b.addShell({ kind: 'open', faces: [{ face, sense: true }] });
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: shell, sense: true }] }) });
  const identity = () => Float64Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  const scene = { unit: 'millimetre', layers: [], overrides: [], properties: {}, diagnostics: [], materials: [],
    parts: [{ name: 'raised', sources: [{ format: 'step', id: 300 }], properties: {}, origin: [0, 0, 0],
      brep: { model: b.finish() } }],
    components: [{ name: 'top', sources: [], properties: {}, parts: [{ part: 0, transform: identity() }],
      children: [] }],
    roots: [{ component: 0, transform: identity(), sources: [], properties: {} }] } as unknown as Scene;
  return Buffer.concat([...exportStep(scene).chunks]);
}

test('convert: --workers 0 judges as a worker pool does: the same file and summary where the mesh judge decides '
  + 'what\'s withheld', { skip }, async () => {
  // (Nothing here set a judge: the run's on this thread is convert's own.)
  assert.equal(meshJudge(), undefined);
  const input = path.join(tmp, 'raised-corner.stp');
  fs.writeFileSync(input, raisedCorner());
  // (The WebAssembly build: its analysis read the same in a worker and here, whatever the bytes' alignment. Here
  // first: a pooled run sets this thread's judge too (convert's oracleHere), which a later run here would inherit.)
  const runs = [];
  for (const workers of ['0', '2']) {
    const out = path.join(tmp, `judge-${workers}.glb`);
    const r = await run([input, '-o', out, '-j', workers, '--run-as', 'wasm', '--no-heal']);
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(saidWith(r, 'pool.oracleFailed'), [], `workers ${workers}`);
    // (The case at hand: tess-kerne's mesh in error by its own distance, SMLib's tried and in error by the judge's.)
    const judged = saidWith(r, 'face.verdict').filter(({ data: d }) => d.error && d.by === 'tess-kerne'
      && d.fallback?.by === 'smlib' && d.fallback.criteria.includes('crit-distance'));
    assert.equal(judged.length, 1, `workers ${workers}: ${r.stderr}`);
    runs.push({ bytes: new Uint8Array(fs.readFileSync(out)), triangles: r.summary!.triangles,
      withheld: r.summary!.withheld });
  }
  const [here, pooled] = runs;
  assert.deepEqual(pooled!.withheld, { faces: 1, byCriterion: { 'crit-distance': 1 } });
  assert.deepEqual([here!.triangles, here!.withheld], [pooled!.triangles, pooled!.withheld]);
  assert.deepEqual(here!.bytes, pooled!.bytes);
});
