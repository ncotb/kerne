// The README's usage blocks are each tool's --help, word for word, so they can't drift apart. The one value that
// depends on the host (stepconv's default workers, the cores less one) is written in the README as its rule.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { step2json } from '../src/step2json.ts';
import { stepconv } from '../src/stepconv.ts';

const readme = fs.readFileSync(new URL('../README.md', import.meta.url), 'utf8');

/** The first fenced block after the heading that starts with this text. */
function block(heading: string): string {
  const at = readme.indexOf(`\n## ${heading}`);
  assert.ok(at >= 0, heading);
  const open = readme.indexOf('\n```\n', at);
  return readme.slice(open + 5, readme.indexOf('\n```\n', open + 5) + 1);
}

async function help(tool: typeof stepconv | typeof step2json): Promise<string> {
  const out = new PassThrough();
  let text = '';
  out.on('data', (d: Buffer) => { text += d.toString(); });
  const code = await tool(['--help'], { stdout: out, stderr: new PassThrough(), stdin: new PassThrough() } as never);
  assert.equal(code, 0);
  return text;
}

test('the README\'s step2json usage is its --help', async () => {
  assert.equal(block('`step2json`'), await help(step2json));
});

test('the README\'s stepconv usage is its --help, the default workers as their rule', async () => {
  const workers = `(default ${Math.max(1, os.availableParallelism() - 1)})`;
  const text = await help(stepconv);
  assert.ok(text.includes(workers));
  assert.equal(block('`stepconv`'), text.replace(workers, '(default: cores - 1)'));
});
