// corpus_checks/run_as.ts: RUN_AS read where asked, native or wasm or unset, anything else refused; the
// options and arguments it gives tess-kerne alone; the header's line saying the build that meshes.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { parseRunAs } from '../corpus_checks/run_as.ts';

const MODULE = new URL('../corpus_checks/run_as.ts', import.meta.url).href;
const BINDING = path.join(import.meta.dirname, '../packages/tess-kerne/dist',
  `tess_kerne-${process.platform}-${process.arch}.node`);

/** What run_as.ts gives in a process started with RUN_AS set to `value` (unset where undefined). */
function given(value: string | undefined): { status: number | null; out?: unknown[] } {
  const env = { ...process.env };
  if (value === undefined) delete env.RUN_AS;
  else env.RUN_AS = value;
  const script = `const m = await import(${JSON.stringify(MODULE)});
    console.log(JSON.stringify([m.runAsAsked() ?? null, m.kerneOptions(), m.backendOptions('tess-kerne'),
      m.backendOptions('kerne-smlib'), m.runAsArgs(), m.runAsLine()]));`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', env });
  return r.status === 0 ? { status: 0, out: JSON.parse(r.stdout) as unknown[] } : { status: r.status };
}

test('run_as: parseRunAs takes native, wasm and nothing, and refuses anything else', () => {
  assert.equal(parseRunAs(undefined), undefined);
  assert.equal(parseRunAs(''), undefined);
  assert.equal(parseRunAs('native'), 'native');
  assert.equal(parseRunAs('wasm'), 'wasm');
  for (const bad of ['Native', 'wasm ', 'auto', 'thread']) assert.throws(() => parseRunAs(bad), Error, bad);
});

test('run_as: from the environment, tess-kerne\'s options and kerne-cli\'s arguments for the build, another '
  + 'backend\'s none, and the header naming the build that meshes', { timeout: 60_000 }, () => {
  const built = fs.existsSync(BINDING);
  assert.deepEqual(given(undefined).out, [null, {}, {}, {}, [],
    `tess-kerne: ${built ? 'native' : 'WebAssembly'} (RUN_AS unset, its default)`]);
  assert.deepEqual(given('').out, given(undefined).out);
  assert.deepEqual(given('wasm').out, ['wasm', { runAs: 'wasm' }, { options: { runAs: 'wasm' } }, {},
    ['--run-as', 'wasm'], 'tess-kerne: WebAssembly (RUN_AS=wasm)']);
  assert.deepEqual(given('native').out, ['native', { runAs: 'native' }, { options: { runAs: 'native' } }, {},
    ['--run-as', 'native'], `tess-kerne: ${built ? 'native' : 'WebAssembly'} (RUN_AS=native)`]);
  // (A check stops at its start on a value it doesn't know.)
  assert.notEqual(given('bogus').status, 0);
});
