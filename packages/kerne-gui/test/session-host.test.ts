import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SessionEvent, Shared } from '@ncotb/kerne-session';
import { LocalSession } from '../src/session-host.ts';

/** The stacks' kinds alone. */
const kinds = (k: { undo: unknown; redo: unknown }) => ({ undo: k.undo, redo: k.redo });

test('the page\'s session: a model opened with its file\'s overrides, nothing to undo; changes told, undone', () => {
  const s = new LocalSession<{ name: string }>();
  const fileA = { name: 'a' }, fileB = { name: 'b' };
  const told: SessionEvent[] = [];
  s.onEvent = (ev) => told.push(ev);
  const types = () => told.map((e) => e.type), last = () => told[told.length - 1];
  // Nothing open: refused, nothing told.
  assert.equal(s.send({ type: 'appearance', changes: [['a', { hidden: true }]] }), false);
  assert.equal(s.send({ type: 'undo' }), false);
  assert.equal(told.length, 0);
  s.opened(fileA, [['a/hidden', { hidden: true }]]);
  assert.deepEqual([...s.shared.overrides], [['a/hidden', { hidden: true }]]);
  assert.deepEqual(kinds(s.shared.stacks), { undo: null, redo: null });
  assert.equal(s.shared.work, undefined);
  told.length = 0;
  // A change and the selection it clears: one event, told before send returns; undone, both back.
  assert.equal(s.send({ type: 'select', mode: 'set', paths: ['a/b'] }), true);
  assert.equal(s.send({ type: 'appearance', changes: [['a/hidden', null], ['a/b', { hidden: true }]],
    selection: [] }), true);
  assert.deepEqual(types(), ['selection', 'appearance']);
  assert.deepEqual([[...s.shared.overrides], [...s.shared.selection]], [[['a/b', { hidden: true }]], []]);
  assert.equal(s.send({ type: 'undo' }), true);
  const back = last() as Extract<SessionEvent, { type: 'appearance' }>;
  assert.equal(back.type, 'appearance');
  assert.deepEqual([back.changes, back.selection], [[['a/hidden', { hidden: true }], ['a/b', null]], ['a/b']]);
  assert.deepEqual(kinds(s.shared.stacks), { undo: null, redo: 'appearance' });
  assert.equal(s.send({ type: 'redo' }), true);
  assert.equal(s.send({ type: 'select', mode: 'set', paths: ['a/c'] }), true);
  // The next model: its own overrides alone; the open is a step to undo, and nothing is left to make again.
  s.opened(fileB, [['b/own', { hidden: true }]]);
  assert.deepEqual([[...s.shared.overrides], [...s.shared.selection], kinds(s.shared.stacks)],
    [[['b/own', { hidden: true }]], [], { undo: 'open', redo: null }]);
  assert.equal(s.send({ type: 'redo' }), false);
  assert.equal(s.shared.work, undefined);
  // Undone: the page asked to open the first source again, the session's overrides and selection as they were
  // then; the model's own overrides, told as it shows, don't replace them.
  told.length = 0;
  assert.equal(s.send({ type: 'undo' }), true);
  const again = told.find((e) => e.type === 'opened') as Extract<SessionEvent, { type: 'opened' }>;
  assert.equal(again.undone, 'undo');
  assert.equal(s.sourceOf(again.source), fileA);
  assert.equal((s.shared as Shared).work?.kind, 'open');
  s.reopened([['a/hidden', { hidden: true }]]);
  assert.equal(s.shared.work, undefined);
  assert.deepEqual([[...s.shared.overrides], [...s.shared.selection], kinds(s.shared.stacks)],
    [[['a/b', { hidden: true }]], ['a/c'], { undo: 'appearance', redo: 'open' }]);
  // Made again: the second source, with its own overrides as it first opened.
  told.length = 0;
  assert.equal(s.send({ type: 'redo' }), true);
  const forth = told.find((e) => e.type === 'opened') as Extract<SessionEvent, { type: 'opened' }>;
  assert.equal(s.sourceOf(forth.source), fileB);
  assert.equal(forth.restore, undefined);
  s.reopened([['b/own', { hidden: true }]]);
  assert.deepEqual([[...s.shared.overrides], [...s.shared.selection]], [[['b/own', { hidden: true }]], []]);
  // An undo's open that gives no model: its work failed; the model still shown told as opened, the same source
  // under the same number, and the step there to try again.
  assert.equal(s.send({ type: 'undo' }), true);
  s.failed();
  assert.equal(s.shared.work, undefined);
  s.opened(fileB, [['b/own', { hidden: true }]]);
  assert.deepEqual(s.shared.source, forth.source);
  assert.deepEqual(kinds(s.shared.stacks), { undo: 'open', redo: null });
  // The first open is never undone: back at the first model, past its changes, nothing more.
  s.send({ type: 'undo' });
  s.reopened([]);
  assert.equal(s.send({ type: 'undo' }), true);
  assert.equal(s.send({ type: 'undo' }), false);
  assert.deepEqual(s.shared.source, again.source);
});

test('the page\'s session: a source is kept only while an undo or a redo can still open it', () => {
  const s = new LocalSession<{ name: string }>();
  const a = { name: 'a' }, b = { name: 'b' }, c = { name: 'c' };
  s.opened(a, []);
  const first = s.shared.source!;
  s.opened(b, []);
  const second = s.shared.source!;
  assert.deepEqual([s.sourceOf(first), s.sourceOf(second)], [a, b]);
  // Back at a, then another opened: b can't be reached any more, a (the undo's) and c can.
  s.send({ type: 'undo' });
  s.reopened([]);
  s.opened(c, []);
  assert.deepEqual([s.sourceOf(first), s.sourceOf(second), s.sourceOf(s.shared.source!)], [a, undefined, c]);
});
