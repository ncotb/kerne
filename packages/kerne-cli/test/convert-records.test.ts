// convert with --workers 0 measures its results' triage records on this thread as a pool's workers do (cad-scene's
// FallbackTessellator and tessellateScene): crit-longest-edge needs the part's size, cad-geom's; recorded without
// it, the criterion goes unchecked here and the same file is judged differently by thread. And the meshes' thinning,
// by its flags, as their records say, the same in the pool and here. Needs SMLib built and the corpus.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { importModel } from '@ncotb/importers';
import { assembly, cube, kerneBuilt, run, saidWith, smlibBuilt, tmp } from './convert-helpers.ts';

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

test('convert: meshes thin by default, oct16 normals under every target and positions on a grid under rendering, '
  + 'their records saying so; --no-oct-normals and --no-quantize-positions keep floats (the latter no effect under '
  + 'manufacturing); thinned in the pool or here, the same meshes', async (t) => {
  if (skip || !fs.existsSync(cube)) return t.skip(skip || 'corpus not fetched');
  const back = async (name: string, ...args: string[]) => {
    const out = path.join(tmp, `thin-${name}.glb`);
    const r = await run([cube, '-o', out, '-q', '--gltf-compression', 'none', '--extras', '--mesh-records', ...args]);
    assert.equal(r.code, 0, r.stderr);
    const s = await importModel({ format: 'glb', bytes: new Uint8Array(fs.readFileSync(out)) });
    const params = s.parts.map((p) => p.meshesFromFile![0]!.tessParams!);
    assert.ok(params.length > 0 && params.every((p) => p !== undefined), name);
    // (The meshes: the GLB's BIN chunk, after its JSON chunk's 8-byte header and its length.)
    const bytes = fs.readFileSync(out), json = bytes.readUInt32LE(12);
    return { bytes, bin: bytes.subarray(20 + json),
      said: params.map((p) => [p.octNormals, p.positionStep !== undefined]) };
  };
  const both = await back('default');
  assert.deepEqual(both.said, both.said.map(() => [true, true]));
  // (Here, the versions' text lacks the area oracle, which runs only in the pool: the meshes compared.)
  const here = await back('here', '-j', '0');
  assert.deepEqual([here.bin, here.said], [both.bin, both.said]);
  const neither = await back('neither', '--no-oct-normals', '--no-quantize-positions');
  assert.deepEqual(neither.said, neither.said.map(() => [undefined, false]));
  const floats = await back('floats', '--no-quantize-positions');
  assert.deepEqual(floats.said, floats.said.map(() => [true, false]));
  const flat = await back('flat', '--no-oct-normals');
  assert.deepEqual(flat.said, flat.said.map(() => [undefined, true]));
  const made = await back('mfg', '--manufacturing');
  assert.deepEqual(made.said, made.said.map(() => [true, false]));
  assert.deepEqual((await back('mfg-floats', '--manufacturing', '--no-quantize-positions')).bytes, made.bytes);
});
