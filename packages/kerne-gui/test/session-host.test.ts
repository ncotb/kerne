import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SessionEvent } from '@ncotb/kerne-session';
import { LocalSession } from '../src/session-host.ts';

test('the page\'s session: a model opened with its file\'s overrides, nothing to undo; changes told, undone', () => {
  const s = new LocalSession();
  const told: SessionEvent[] = [];
  s.onEvent = (ev) => told.push(ev);
  const types = () => told.map((e) => e.type), last = () => told[told.length - 1];
  // Nothing open: refused, nothing told.
  assert.equal(s.send({ type: 'appearance', changes: [['a', { hidden: true }]] }), false);
  assert.equal(s.send({ type: 'undo' }), false);
  assert.equal(told.length, 0);
  s.opened([['a/hidden', { hidden: true }]]);
  assert.deepEqual([...s.shared.overrides], [['a/hidden', { hidden: true }]]);
  assert.deepEqual({ ...s.shared.stacks }, { undo: null, redo: null });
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
  assert.deepEqual({ ...s.shared.stacks }, { undo: null, redo: 'appearance' });
  // The next model: its own overrides alone, nothing to undo or make again.
  s.opened([]);
  assert.deepEqual([[...s.shared.overrides], [...s.shared.selection], { ...s.shared.stacks }],
    [[], [], { undo: null, redo: null }]);
  assert.equal(s.send({ type: 'redo' }), false);
});
