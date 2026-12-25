// corpus_checks/run_as.ts: RUN_AS read where asked, native or wasm or unset, anything else refused; the options it
// gives the backends with a native build (tess-kerne, kerne-smlib, kerne-occt) and none to another, the builds it
// gives a pool (cad-geom's and cad-oracle's), kerne-cli's arguments; the header's line naming the build each module
// runs as; a module that can't run as asked refused (RunAsError, saying which).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { parseRunAs } from '../corpus_checks/run_as.ts';

const MODULE = new URL('../corpus_checks/run_as.ts', import.meta.url).href;
const packages = path.join(import.meta.dirname, '../packages');
/** Whether each module's binding is built here. */
const built = Object.fromEntries(([['tess-kerne', 'tess_kerne'], ['kerne-smlib', 'kerne_smlib'],
  ['kerne-occt', 'kerne_occt'], ['cad-geom', 'cad_geom'], ['cad-oracle', 'cad_oracle']] as const).map(([p, f]) => [p,
  fs.existsSync(path.join(packages, p, 'dist', `${f}-${process.platform}-${process.arch}.node`))]));

/**
 * What run_as.ts gives in a process started with RUN_AS set to `value` (unset where undefined): the values, or the
 * RunAsError's fields where buildsLine refuses; the status alone where the process fails otherwise.
 */
function given(value: string | undefined): { status: number | null; out?: unknown[] } {
  const env = { ...process.env };
  if (value === undefined) delete env.RUN_AS;
  else env.RUN_AS = value;
  const script = `const m = await import(${JSON.stringify(MODULE)});
    let line;
    try {
      line = await m.buildsLine(['tess-kerne', 'kerne-smlib', 'kerne-occt']);
    } catch (e) {
      if (!(e instanceof m.RunAsError)) throw e;
      line = { refused: e.module, asked: e.asked, ranAs: e.ranAs };
    }
    console.log(JSON.stringify([m.runAsAsked() ?? null, m.kerneOptions(), m.backendOptions('tess-kerne'),
      m.backendOptions('kerne-smlib'), m.backendOptions('kerne-occt'), m.backendOptions('step-export'),
      m.poolBuilds(), m.runAsArgs(), line]));`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', env });
  return r.status === 0 ? { status: 0, out: JSON.parse(r.stdout) as unknown[] } : { status: r.status };
}

const word = (native: boolean) => (native ? 'native' : 'WebAssembly');

test('run_as: parseRunAs takes native, wasm and nothing, and refuses anything else', () => {
  assert.equal(parseRunAs(undefined), undefined);
  assert.equal(parseRunAs(''), undefined);
  assert.equal(parseRunAs('native'), 'native');
  assert.equal(parseRunAs('wasm'), 'wasm');
  for (const bad of ['Native', 'wasm ', 'auto', 'thread']) assert.throws(() => parseRunAs(bad), Error, bad);
});

test('run_as: from the environment, the backends\' options, a pool\'s builds and kerne-cli\'s arguments for the '
  + 'build, another package\'s none, and the header naming the build each module runs as; native where a binding '
  + 'isn\'t built refused, saying which', { timeout: 120_000 }, () => {
  assert.deepEqual(given(undefined).out, [null, {}, {}, {}, {}, {}, {}, [],
    `builds: tess-kerne ${word(built['tess-kerne']!)}, kerne-smlib ${word(built['kerne-smlib']!)}, `
    + `kerne-occt ${word(built['kerne-occt']!)}, cad-geom ${word(built['cad-geom']!)}, `
    + `cad-oracle ${word(built['cad-oracle']!)} (RUN_AS unset, each its default)`]);
  assert.deepEqual(given('').out, given(undefined).out);
  const wasm = { runAs: 'wasm' };
  assert.deepEqual(given('wasm').out, ['wasm', wasm, { options: wasm }, { options: wasm }, { options: wasm }, {},
    { builds: { geom: 'wasm', oracle: 'wasm' } }, ['--run-as', 'wasm'],
    'builds: tess-kerne WebAssembly, kerne-smlib WebAssembly, kerne-occt WebAssembly, cad-geom WebAssembly, '
    + 'cad-oracle WebAssembly (RUN_AS=wasm)']);
  const native = { runAs: 'native' };
  // (cad-geom and cad-oracle load first, then the backends in order: the first not built is the one refused.)
  const missing = (['cad-geom', 'cad-oracle', 'tess-kerne', 'kerne-smlib', 'kerne-occt'] as const)
    .find((p) => !built[p]);
  assert.deepEqual(given('native').out, ['native', native, { options: native }, { options: native },
    { options: native }, {},
    { builds: { geom: 'native', oracle: 'native' } }, ['--run-as', 'native'], missing
      ? { refused: missing, asked: 'native', ranAs: 'wasm' }
      : 'builds: tess-kerne native, kerne-smlib native, kerne-occt native, cad-geom native, cad-oracle native '
        + '(RUN_AS=native)']);
  // (A check stops at its start on a value it doesn't know.)
  assert.notEqual(given('bogus').status, 0);
});
