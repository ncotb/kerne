// kerne_models' merge of its files' results (corpus_checks/kerne_models.ts, run by the runner's children): the slowest
// parts over all files as one process over the files in order lists them.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { slowest } from '../corpus_checks/kerne_models.ts';

test('kerne_models: the slowest 15 by CPU, else wall, ties to the earlier, the same merged file by file', () => {
  const part = (cpu: number, wall: number, what: string) => ({ cpu, wall, what });
  // (Two files: 10 parts then 10; ties at 5.5 s across them; one without CPU, by its wall.)
  const a = Array.from({ length: 10 }, (_, k) => part(k === 3 ? NaN : 1000 * (k % 6) + 500, 9000, `a${k}`));
  const b = Array.from({ length: 10 }, (_, k) => part(1000 * (k % 7) + 500, 100, `b${k}`));
  const once = slowest(a.concat(b));
  assert.deepEqual(once.slice(0, 4).map((x) => x.what), ['a3', 'b6', 'a5', 'b5']);
  assert.equal(once.length, 15);
  assert.deepEqual(slowest(slowest(a).concat(slowest(b))), once);
});
