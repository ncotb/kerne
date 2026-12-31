// corpus_checks/judge_corpus.ts's guard on its meshing times (requests' summed wall can't pass workers x elapsed), how
// it tallies a part not meshed, and its request's deflection as the rendering target floors it.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PoolError, TessellationError } from '../packages/cad-scene/src/index.ts';
import { BrepBuilder } from '../packages/cad-brep/src/builder.ts';
import { box } from '../packages/cad-brep/test/models.ts';
import { requestFor, whyNotMeshed, withinCapacity } from '../corpus_checks/judge_corpus.ts';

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

/** A box of the given size as a solid's B-rep model. */
function boxModel(size: [number, number, number]) {
  const b = new BrepBuilder({ uncertainty: 1e-6 });
  const shell = box(b, size);
  const solid = b.addBody({ kind: 'solid', members: [{ ref: shell, sense: true }], id: 100 });
  b.addItem({ kind: 'body', ref: solid, id: 101 });
  return b.finish();
}

test('judge_corpus: a part past 10 m asked for at rendering\'s floored deflection, a small one at 0.1', () => {
  // Diagonals by hand: 20000 x (2, 3, 6) mm is 140000 mm, so the floor 1e-5 x that, 1.4 mm; 10 x (2, 3, 6) is 70 mm.
  const big = requestFor({ brep: { model: boxModel([40_000, 60_000, 120_000]) }, origin: [0, 0, 0] });
  assert.ok(Math.abs(big.lin - 1.4) <= 1e-9 * 1.4, `${big.lin}`);
  assert.equal(big.req.linearDeflection, big.lin);
  assert.equal(big.req.target?.name, 'rendering');
  assert.equal(big.req.records, true);
  const small = requestFor({ brep: { model: boxModel([20, 30, 60]) }, origin: [1, 2, 3] });
  assert.equal(small.lin, 0.1);
  assert.equal(small.req.linearDeflection, 0.1);
  assert.deepEqual(small.req.origin, [1, 2, 3]);
  // (As users' requests: rendering's 10 degree smallest angle and thin tilt 0, measures and edges.)
  assert.deepEqual([small.req.minAngle, small.req.thinTilt, small.req.measures, small.req.edges],
    [Math.PI / 18, 0, true, true]);
});
