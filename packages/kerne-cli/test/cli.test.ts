// kerne-cli's dispatch: the subcommand its first argument, the rest that subcommand's; --help and the usage errors.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { kerneCli } from '../src/cli.ts';
import { convert } from '../src/convert.ts';
import type { ConvertRefusal } from '../src/refusals.ts';
import { step2json } from '../src/step2json.ts';

/** A stream that keeps what's written to it. */
function sink() {
  const stream = new PassThrough();
  let text = '';
  stream.on('data', (d: Buffer) => { text += d.toString(); });
  return { stream, text: () => text };
}

type Run = (argv: string[], io: never, opts?: never) => Promise<number>;

/** A run's exit code and both streams' text. */
async function run(f: Run, argv: string[], opts?: object) {
  const out = sink(), err = sink();
  const code = await f(argv, { stdout: out.stream, stderr: err.stream, stdin: new PassThrough() } as never,
    opts as never);
  return { code, stdout: out.text(), stderr: err.text() };
}

test('kerne-cli: --help and -h print the usage on standard output, exit 0', async () => {
  const help = await run(kerneCli as Run, ['--help']);
  assert.deepEqual([help.code, help.stderr], [0, '']);
  assert.ok(help.stdout.length > 0);
  assert.deepEqual(await run(kerneCli as Run, ['-h']), help);
});

test('kerne-cli: no subcommand, or one it doesn\'t know, is a usage error: exit 1, the usage on standard error',
  async () => {
    const help = (await run(kerneCli as Run, ['--help'])).stdout;
    assert.deepEqual(await run(kerneCli as Run, []), { code: 1, stdout: '', stderr: help });
    for (const argv of [['stepconv', 'a.stp'], ['Convert'], ['toString'], ['--verbose', 'convert']]) {
      const r = await run(kerneCli as Run, argv);
      assert.deepEqual([r.code, r.stdout], [1, ''], argv.join(' '));
      assert.ok(r.stderr.endsWith(help), argv.join(' '));
      assert.notEqual(r.stderr, help, argv.join(' '));
    }
  });

test('kerne-cli: each subcommand given the arguments after it, and its exit code returned', async () => {
  for (const [name, f] of [['convert', convert], ['step2json', step2json]] as const) {
    const help = await run(f as Run, ['--help']);
    assert.equal(help.code, 0);
    assert.deepEqual(await run(kerneCli as Run, [name, '--help']), help, name);
    assert.deepEqual(await run(kerneCli as Run, [name, '-h']), help, name);
    // No input file: the subcommand's usage error, as it says it alone.
    assert.deepEqual(await run(kerneCli as Run, [name]), await run(f as Run, []), name);
    assert.equal((await run(kerneCli as Run, [name])).code, 1, name);
  }
});

test('kerne-cli: every argument after the subcommand reaches it as given', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'kerne-cli-')), 't.stp');
  fs.writeFileSync(file, "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\n"
    + "FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));\nENDSEC;\nDATA;\n#1=APPLICATION_CONTEXT('');\nENDSEC;\nEND-ISO-10303-21;\n");
  const quiet = await run(step2json as Run, ['-q', file]);
  // -q changes what step2json says, so a run that dropped or moved it would differ.
  assert.notDeepEqual(quiet, await run(step2json as Run, [file]));
  for (const argv of [['-q', file], [file], ['-m', 'semantic', '--pretty', file], [file, '--frob']]) {
    assert.deepEqual(await run(kerneCli as Run, ['step2json', ...argv]), await run(step2json as Run, argv),
      argv.join(' '));
  }
});

test('kerne-cli: its options reach convert (onRefused told the refusal)', async () => {
  const refused: ConvertRefusal[] = [];
  const r = await run(kerneCli as Run, ['convert', 'a.stp'], { onRefused: (x: ConvertRefusal) => refused.push(x) });
  assert.equal(r.code, 1);
  assert.deepEqual(refused.map((x) => x.code), ['noOutput']);
});
