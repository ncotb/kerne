// convert with --workers 0 measures its results' triage records on this thread as a pool's workers do (cad-scene's
// FallbackTessellator and tessellateScene): crit-longest-edge needs the part's size, cad-geom's; recorded without
// it, the criterion goes unchecked here and the same file is judged differently by thread. Needs SMLib built and the
// corpus.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { assembly, kerneBuilt, run, saidWith, smlibBuilt, tmp } from './convert-helpers.ts';

const skip = !kerneBuilt || !smlibBuilt ? 'tess-kerne or kerne-smlib not built'
  : !fs.existsSync(assembly) ? 'corpus not fetched' : false;

test('convert: --workers 0 judges a foreign backend\'s faces as a pool does, crit-longest-edge by the part\'s size',
  { skip }, async () => {
    const runs = [];
    for (const workers of ['1', '0']) {
      const r = await run([assembly, '-o', path.join(tmp, `records-${workers}.glb`), '-b', 'smlib', '--fallback',
        'none', '--target', 'analysis', '-j', workers]);
      assert.equal(r.code, 0, r.stderr);
      runs.push({ summaries: saidWith(r, 'target.summary').map((d) => d.data), withheld: r.summary!.withheld,
        triangles: r.summary!.triangles });
    }
    const [pooled, here] = runs;
    // (The case at hand: SMLib's faces past the analysis target's longest edge, which only the part's size tells.)
    assert.ok(pooled!.summaries.some((s) => s.errors.some((e) => e.criterion === 'crit-longest-edge'
      && e.faces.length > 0)), JSON.stringify(pooled!.summaries));
    assert.deepEqual(here, pooled);
  });

// Triage in the pool's workers (-j 1) and on this thread (-j 0): tess-kerne counts crit-triangles' expected triangles
// for a backend that reports none (SMLib), and tess-kerne's own are taken as reported; never none.
for (const workers of ['1', '0']) {
  test(`convert -j ${workers}: triage counts by tess-kerne where the backend reported none, else takes its own`,
    { skip }, async () => {
      const froms = [];
      for (const backend of ['smlib', 'kerne']) {
        const r = await run([assembly, '-o', path.join(tmp, `from-${workers}-${backend}.glb`), '-b', backend,
          '--fallback', 'none', '-j', workers]);
        assert.equal(r.code, 0, r.stderr);
        froms.push(r.summary!.expectedFrom);
      }
      const parts = 5;  // (the assembly's B-rep parts, all meshed)
      assert.deepEqual(froms, [{ reported: 0, counted: parts, none: 0 }, { reported: parts, counted: 0, none: 0 }]);
    });
}
