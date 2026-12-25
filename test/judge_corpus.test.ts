// corpus_checks/judge_corpus.ts's guard on its meshing times (requests' summed wall can't pass workers x elapsed), and
// how it tallies a part not meshed.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PoolError, TessellationError } from '../packages/cad-scene/src/index.ts';
import { whyNotMeshed, withinCapacity } from '../corpus_checks/judge_corpus.ts';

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

test('judge_corpus: a part not meshed tallied by its error\'s code, of either class', () => {
  assert.equal(whyNotMeshed(new TessellationError('x', 'cpuTimeout')), 'cpuTimeout');
  assert.equal(whyNotMeshed(new TessellationError('x', 'timeout')), 'timeout');
  assert.equal(whyNotMeshed(new TessellationError('x', 'trap')), 'trap');
  assert.equal(whyNotMeshed(new PoolError('x', 'workerLost')), 'workerLost');
  assert.equal(whyNotMeshed(new Error('x')), 'error');
  assert.equal(whyNotMeshed({ triangles: 0 }), 'failed');
});
