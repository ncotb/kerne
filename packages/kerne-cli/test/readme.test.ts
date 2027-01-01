// The README's usage blocks are the command's and each subcommand's --help, word for word, so they can't drift
// apart. The one value that depends on the host (convert's and serve's default workers, the cores less one) is
// written in the README as its rule.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { kerneCli } from '../src/cli.ts';
import { convert } from '../src/convert.ts';
import { pack, unpack } from '../src/pack.ts';
import { serve } from '../src/serve.ts';
import { step2json } from '../src/step2json.ts';

const readme = fs.readFileSync(new URL('../README.md', import.meta.url), 'utf8');

/** The first fenced block after the heading that starts with this text. */
function block(heading: string): string {
  const at = readme.indexOf(`\n## ${heading}`);
  assert.ok(at >= 0, heading);
  const open = readme.indexOf('\n```\n', at);
  return readme.slice(open + 5, readme.indexOf('\n```\n', open + 5) + 1);
}

async function help(tool: typeof kerneCli | typeof convert | typeof step2json | typeof serve | typeof pack):
  Promise<string> {
  const out = new PassThrough();
  let text = '';
  out.on('data', (d: Buffer) => { text += d.toString(); });
  const code = await tool(['--help'], { stdout: out, stderr: new PassThrough(), stdin: new PassThrough() } as never);
  assert.equal(code, 0);
  return text;
}

test('the README\'s kerne-cli usage is its --help', async () => {
  assert.equal(block('Commands'), await help(kerneCli));
});

test('the README\'s kerne-cli serve usage is its --help, the default workers as their rule', async () => {
  const workers = `(default ${Math.max(1, os.availableParallelism() - 1)})`;
  const text = await help(serve);
  assert.ok(text.includes(workers));
  assert.equal(block('`kerne-cli serve`'), text.replace(workers, '(default: cores - 1)'));
});

test('the README\'s kerne-cli step2json usage is its --help', async () => {
  assert.equal(block('`kerne-cli step2json`'), await help(step2json));
});

test('the README\'s kerne-cli pack and unpack usages are their --help', async () => {
  assert.equal(block('`kerne-cli pack`'), await help(pack));
  const at = readme.indexOf('\nUsage: kerne-cli unpack');
  assert.ok(at >= 0);
  assert.equal(readme.slice(at + 1, readme.indexOf('\n```\n', at) + 1), await help(unpack));
});

test('the README\'s kerne-cli convert usage is its --help, the default workers as their rule', async () => {
  const workers = `(default ${Math.max(1, os.availableParallelism() - 1)})`;
  const text = await help(convert);
  assert.ok(text.includes(workers));
  assert.equal(block('`kerne-cli convert`'), text.replace(workers, '(default: cores - 1)'));
});
