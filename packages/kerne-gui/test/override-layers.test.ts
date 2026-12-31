import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AppearanceOverride } from '../src/model.ts';
import { merged, OwnLayer, ownFor } from '../src/override-layers.ts';

test('override layers: what a node shows is the shared override with the page\'s own over it, slot by slot', () => {
  assert.equal(merged(undefined, undefined), null);
  assert.deepEqual(merged({ hidden: true }, undefined), { hidden: true });
  assert.deepEqual(merged(null, { reveal: true }), { reveal: true });
  // Each slot from the page's own where it sets it, else the shared one's; opacity as one slot.
  assert.deepEqual(merged({ hidden: true, transparent: true, alpha: 0.5, triangleEdges: true },
    { hidden: false, transparent: false }), { hidden: false, transparent: false, triangleEdges: true });
  assert.deepEqual(merged({ transparent: true, alpha: 0.5 }, { alpha: 0.2 }), { alpha: 0.2 });
  assert.deepEqual(merged({ reveal: false }, { hidden: true }), { hidden: true, reveal: false });
});

test('override layers: what the page\'s own must hold to show what\'s wanted over the shared override', () => {
  // The same as the shared one: nothing of its own.
  assert.equal(ownFor({ hidden: true }, { hidden: true }), null);
  assert.equal(ownFor(null, null), null);
  // Only the slots that differ.
  assert.deepEqual(ownFor({ hidden: true, transparent: true, alpha: 0.3 }, { hidden: true }),
    { transparent: true, alpha: 0.3 });
  assert.deepEqual(ownFor({ transparent: true, alpha: 0.3 }, { transparent: true, alpha: 0.5 }),
    { transparent: true, alpha: 0.3 });
  // What the shared one sets and isn't wanted: set the other way, where there is one.
  assert.deepEqual(ownFor(null, { hidden: true, transparent: true, alpha: 0.5, reveal: true, triangleEdges: true }),
    { hidden: false, transparent: false, reveal: false });
  // And every case shows what was wanted, or the shared slot where it can't be unset.
  const cases: [AppearanceOverride | null, AppearanceOverride | null][] = [
    [{ hidden: false }, { hidden: true }], [{ triangleEdges: false, reveal: true }, { triangleEdges: true }],
    [{ alpha: 0.4 }, { transparent: true, alpha: 0.5 }], [{ hidden: true }, null], [null, { triangleEdges: true }]];
  const shows = cases.map(([wanted, shared]) => merged(shared, ownFor(wanted, shared)));
  assert.deepEqual(shows, [{ hidden: false }, { triangleEdges: false, reveal: true }, { alpha: 0.4 },
    { hidden: true }, { triangleEdges: true }]);
});

test('override layers: the page\'s own changes drawn over the session\'s, undone and made again', () => {
  const shared = new Map<string, AppearanceOverride>([['a', { hidden: true }],
    ['b', { transparent: true, alpha: 0.5 }]]);
  const own = new OwnLayer((p) => shared.get(p));
  assert.equal(own.takes('undo', 0), false);
  assert.equal(own.step('undo', 1), undefined);
  // a shown here though hidden for all, c hidden here; the selection it cleared kept.
  const drawn = own.change([['a', null], ['c', { hidden: true }]], 5, ['c']);
  assert.deepEqual(drawn, [['a', { hidden: false }], ['c', { hidden: true }]]);
  assert.deepEqual(own.entries(), [['a', { hidden: false }], ['c', { hidden: true }]]);
  // What changes nothing of the page's own: nothing drawn, no step.
  assert.deepEqual(own.change([['c', { hidden: true }], ['b', { transparent: true, alpha: 0.5 }]], 6), []);
  assert.equal(own.top('undo'), 5);
  // The session changes b and c: each as it now shows, the page's own still over them.
  shared.set('b', { transparent: true, alpha: 0.9 });
  shared.set('c', { hidden: false, reveal: true });
  assert.deepEqual(own.sharedChanged(['b', 'c']), [['b', { transparent: true, alpha: 0.9 }],
    ['c', { hidden: true, reveal: true }]]);
  // A second change, then both undone, the newest first; the selection back with the one that cleared it.
  own.change([['b', { transparent: true, alpha: 0.1 }]], 8);
  assert.deepEqual(own.get('b'), { transparent: true, alpha: 0.1 });
  assert.deepEqual(own.step('undo', 9), { shown: [['b', { transparent: true, alpha: 0.9 }]] });
  assert.deepEqual(own.step('undo', 10),
    { shown: [['a', { hidden: true }], ['c', { hidden: false, reveal: true }]], selection: ['c'] });
  assert.deepEqual(own.entries(), []);
  assert.equal(own.step('undo', 11), undefined);
  // Made again in the order they were made, each stamped with when it was undone; no selection brought back.
  assert.deepEqual([own.top('undo'), own.top('redo')], [-1, 10]);
  assert.deepEqual(own.step('redo', 12),
    { shown: [['a', { hidden: false }], ['c', { hidden: true, reveal: true }]] });
  assert.deepEqual([own.top('undo'), own.top('redo')], [12, 9]);
  // A new change: nothing left to make again.
  own.change([['d', { reveal: true }]], 13);
  assert.equal(own.top('redo'), -1);
  own.clear();
  assert.deepEqual([own.entries(), own.top('undo'), own.shown('a')], [[], -1, { hidden: true }]);
});

test('override layers: an undo is the page\'s own where its last change is no older than the session\'s', () => {
  const own = new OwnLayer(() => undefined);
  own.change([['a', { hidden: true }]], 7);
  // The session's last change at event 5, 7 (the page's followed it) and 8; none.
  assert.deepEqual([5, 7, 8, 0].map((at) => own.takes('undo', at)), [true, true, false, true]);
  assert.equal(own.takes('redo', 0), false);
  own.step('undo', 9);
  assert.deepEqual([own.takes('redo', 8), own.takes('redo', 10), own.takes('undo', 0)], [true, false, false]);
});

test('override layers: the page\'s own override of a node let go shows the shared one, outside its history', () => {
  const shared = new Map<string, AppearanceOverride>([['a', { hidden: true }]]);
  const own = new OwnLayer((p) => shared.get(p));
  own.change([['a', { hidden: false }], ['b', { hidden: true }]], 1);
  assert.deepEqual(own.drop(['a']), [['a', { hidden: true }]]);
  assert.deepEqual(own.entries(), [['b', { hidden: true }]]);
  // (Still one step to undo, which puts back what the page had before it: nothing of its own.)
  assert.equal(own.top('undo'), 1);
  assert.deepEqual(own.step('undo', 2)?.shown, [['a', { hidden: true }], ['b', null]]);
  assert.equal(own.top('undo'), -1);
});
