import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { BEGIN, codesOf, END, readmeWithTable } from '../gen/codes-table.ts';
import { DIAGNOSTIC_MESSAGES } from '../src/index.ts';

const README = new URL('../README.md', import.meta.url).pathname;

test('README.md\'s table of diagnostic codes is what gen/codes-table.ts writes', () => {
  const readme = readFileSync(README, 'utf8');
  assert.equal(readme, readmeWithTable(readme), 'stale: run node packages/cad-scene/gen/codes-table.ts');
});

test('the table lists every code once: those DIAGNOSTIC_MESSAGES has a builder for (a record of every code)', () => {
  const readme = readFileSync(README, 'utf8');
  const table = readme.slice(readme.indexOf(BEGIN), readme.indexOf(END));
  const listed = [...table.matchAll(/^\| `([^`]+)` \|/gm)].map((m) => m[1]!);
  assert.equal(new Set(listed).size, listed.length);
  assert.deepEqual([...listed].sort(), Object.keys(DIAGNOSTIC_MESSAGES).sort());
});

test('codesOf: comments, optional members, nested types and semicolons inside them', () => {
  const text = `export interface X {
  /** One,
   * two | three. */
  'a.b': { c: number; d?: { e: string }[] };
  // a line comment
  'a.c'?: [number, string];
  'a.d': Y; /* trailing */
}`;
  assert.deepEqual(codesOf(text, 'X'), [
    { code: 'a.b', type: '{ c: number; d?: { e: string }[] }', doc: 'One, two | three.' },
    { code: 'a.c', type: '[number, string]', doc: '' },
    { code: 'a.d', type: 'Y', doc: '' }]);
});
