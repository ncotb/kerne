// corpus_checks/judge_corpus.ts's guard on its meshing times: requests' summed wall can't pass workers x elapsed.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { withinCapacity } from '../corpus_checks/judge_corpus.ts';

test('judge_corpus: summed meshing wall within workers x the file\'s time; queueing counted passes it', () => {
  // 3 workers, 10 s: up to 30 s of requests' wall time.
  assert.equal(withinCapacity(30_000, 3, 10_000), true);
  assert.equal(withinCapacity(29_999, 3, 10_000), true);
  assert.equal(withinCapacity(30_001, 3, 10_000), false);
  // 6 parts of 4 s each submitted at once on 2 workers: 12 s elapsed, 24 s of meshing; timed from submission the
  // queued ones count their wait too (4 + 4 + 8 + 8 + 12 + 12 = 48 s).
  assert.equal(withinCapacity(24_000, 2, 12_000), true);
  assert.equal(withinCapacity(48_000, 2, 12_000), false);
  assert.equal(withinCapacity(1, 1, 0), false);
});
