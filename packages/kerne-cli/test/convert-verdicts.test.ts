// convert's verdicts on a real part with faces OCCT finds unsound (the user's lightarm, AP242, unhealed: healing mends
// those faces): their area can't be checked, an error under the target, so the fallback is asked and mends them;
// without one they're withheld, each with its own error, the parts written with holes (rendering). Needs the built
// OCCT and SMLib modules and the demo models (test_corpus/demos/pull.sh); skipped without them.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { occtBuilt, root, run, saidWith, smlibBuilt, tmp } from './convert-helpers.ts';

const lightarm = path.join(root, 'test_corpus/demos/lightarm.stpZ');
const skip = !occtBuilt || !smlibBuilt ? 'kerne-occt or kerne-smlib not built' : !fs.existsSync(lightarm)
  ? 'test_corpus/demos/lightarm.stpZ missing (test_corpus/demos/pull.sh)' : false;

test('a face OCCT finds unsound, with no oracle area: withheld without a fallback, its own error saying why and whose '
  + 'mesh; with SMLib, taken from it, no error', { skip }, async () => {
  const out = path.join(tmp, 'lightarm.glb');
  const alone = await run(['-v', '--no-heal', '-b', 'occt', '--fallback', 'none', lightarm, '-o', out]);
  assert.equal(alone.code, 0, alone.stderr);
  assert.ok(alone.summary!.parts.withheld.length > 0);
  assert.deepEqual(alone.summary!.parts.failing, []);
  // The faces in error by their unmeasured area alone, under the rendering target, on occt's mesh, no fallback's.
  const unsound = saidWith(alone, 'face.verdict').filter(({ severity, data: d }) => severity === 'error' && d.error
    && d.by === 'occt' && d.target.name === 'rendering' && d.fallback === undefined && d.findings.length === 1
    && d.findings[0]!.criterion === 'crit-area' && d.findings[0]!.unmeasured === true).map((d) => d.data.face);
  assert.ok(unsound.length > 0, alone.stderr);
  const withSmlib = await run(['-v', '--no-heal', '-b', 'occt', lightarm, '-o', out]);
  assert.equal(withSmlib.code, 0, withSmlib.stderr);
  // None in error; each taken from smlib: a warning on smlib's mesh, or among the faces the fallback meshed under
  // the target.
  const errors = new Set(withSmlib.summary!.diagnostics.list.filter((d) => d.severity === 'error').map((d) =>
    (d.data as { face?: unknown } | undefined)?.face));
  const warned = new Set(saidWith(withSmlib, 'face.verdict').filter((d) => d.severity === 'warning'
    && d.data.by === 'smlib' && d.data.target.name === 'rendering').map((d) => d.data.face));
  const byFallback = new Set(saidWith(withSmlib, 'fallback.faces').filter((d) => d.data.fallback === 'smlib'
    && d.data.target === 'rendering').flatMap((d) => d.data.faces));
  for (const id of unsound) {
    assert.ok(!errors.has(id), `#${id}`);
    assert.ok(warned.has(id) || byFallback.has(id), `#${id}`);
  }
});
