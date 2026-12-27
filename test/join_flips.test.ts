// join_flips' merge of its files' results (corpus_checks/join_flips.ts, run by the runner's children): the merged
// tallies equal what one process over the files in order counts, the tables' keys in the order they first came.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type FlipsResult, freshFlips, mergeFlips, runsOf } from '../corpus_checks/join_flips.ts';

/** A file's result for two runs, its counts and keys given (written out, not computed by the code under test). */
const file = (n: number, keys: string[], listed: string[], failed: [string, number][] = []): FlipsResult => {
  const r = freshFlips(2);
  r.runs[1]!.holes = n;
  r.runs[1]!.parts = 10 * n;
  for (const k of keys) r.runs[1]!.zip.set(k, (r.runs[1]!.zip.get(k) ?? 0) + 1);
  for (const l of listed) {
    r.runs[1]!.listed.push(l);
    r.differing.push(`d ${l}`);
  }
  r.compared = n;
  r.miscounted = n;
  r.failedTidies = new Map(failed);
  return r;
};

test('join_flips: files merged in order count as one process would, keys in the order they first came', () => {
  const all = freshFlips(2);
  mergeFlips(all, file(1, ['b', 'a'], ['x'], [['noMeshJudge', 2]]));
  mergeFlips(all, file(2, ['c', 'a', 'a'], ['y', 'z'], [['other', 1], ['noMeshJudge', 1]]));
  const T = all.runs[1]!;
  assert.deepEqual([T.holes, T.parts, all.runs[0]!.holes, all.compared, all.miscounted], [3, 30, 0, 3, 3]);
  // (b and c tie at 1: b came first, so a stable sort by count lists it first, as before.)
  assert.deepEqual([...T.zip], [['b', 1], ['a', 3], ['c', 1]]);
  assert.deepEqual(T.listed, ['x', 'y', 'z']);
  assert.deepEqual(all.differing, ['d x', 'd y', 'd z']);
  assert.deepEqual([...all.failedTidies], [['noMeshJudge', 3], ['other', 1]]);
});

test('join_flips: the runs a command line names, refused when unknown', () => {
  assert.deepEqual(runsOf('fine:rendering,medium:analysis'), [['fine', 'rendering'], ['medium', 'analysis']]);
  assert.throws(() => runsOf('fine:viewing'));
  assert.throws(() => runsOf('huge:rendering'));
});
