import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BrepBuilder, brepSourceOf, rowCount } from '../src/index.ts';

test('brepSourceOf: a copy\'s fresh id to its source\'s, any other id to itself, whatever the table\'s order', () => {
  const b = new BrepBuilder();
  b.addVertex({ point: [0, 0, 0], id: 7 });
  // (Out of order, so a lookup that only scans forward or takes the first row misses.)
  for (const [id, source] of [[40, 7], [12, 9], [30, 12], [25, 3]] as const) b.addCopy({ id, source, path: [] });
  const d = b.finish();
  assert.equal(rowCount(d, 'copy'), 4);
  const src = brepSourceOf(d);
  assert.deepEqual([40, 12, 30, 25].map(src), [7, 9, 12, 3]);
  // Ids not copies: themselves, those between and beyond the table's too.
  assert.deepEqual([7, 9, 0, 1, 26, 41, 2 ** 32 - 1].map(src), [7, 9, 0, 1, 26, 41, 2 ** 32 - 1]);
  // A model without copies: every id itself.
  const none = new BrepBuilder();
  none.addVertex({ point: [0, 0, 0], id: 7 });
  assert.equal(brepSourceOf(none.finish())(7), 7);
});
