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

/** A promise and its two ends. */
function held<T>() {
  let resolve!: (v: T) => void, reject!: (e: Error) => void;
  const promise = new Promise<T>((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
}

const turn = () => new Promise((resolve) => setImmediate(resolve));

test('the page\'s session: meshing again, a detection run and an export are its work, under its rules', async () => {
  const s = new LocalSession<{ name: string }>();
  const told: SessionEvent[] = [];
  s.onEvent = (ev) => told.push(ev);
  const ends = () => told.flatMap((e) => (e.type === 'ended' ? [[e.work, e.outcome]] : []));
  const code = (r: unknown) => (r as { code?: string }).code;
  // Nothing open: refused, the work not run.
  let ran = 0;
  assert.equal(code(s.work({ type: 'mesh' }, async () => { ran++; })), 'session.nothingOpen');
  assert.equal(ran, 0);
  s.opened({ name: 'a' }, []);
  told.length = 0;
  // Meshing again: begun before the page's doing starts, under way until it settles, then done.
  const mesh = held<string>();
  let begun: unknown;
  const meshed = s.work({ type: 'mesh' }, () => { begun = s.shared.work?.kind; return mesh.promise; });
  assert.ok(meshed instanceof Promise);
  assert.equal(begun, 'mesh');
  assert.deepEqual(told.map((e) => e.type), ['began']);
  const work = s.shared.work!.id;
  // (A detection run and an export wait for it: refused, by the session's rule.)
  assert.equal(code(s.work({ type: 'detect', request: { on: 'all' } }, async () => { ran++; })), 'session.busy');
  assert.equal(code(s.work({ type: 'export', request: {} }, async () => { ran++; })), 'session.busy');
  assert.equal(ran, 0);
  mesh.resolve('m');
  assert.equal(await meshed, 'm');
  assert.deepEqual([s.shared.work, ends()], [undefined, [[work, 'done']]]);
  // A detection run that meshing again takes the place of: cancelled then, and nothing more said of it when the
  // page's run settles.
  told.length = 0;
  const first = held<number>(), again = held<void>();
  let stops = 0, other = 0;
  void s.work({ type: 'detect', request: { on: 'all' } }, () => first.promise, (n) => (n ? 'done' : 'cancelled'),
    () => { stops++; });
  const detect = s.shared.work!.id;
  assert.equal(stops, 0);
  // (The page is told to stop its doing before the next work's begins.)
  let stopsAtRun = -1;
  const second = s.work({ type: 'mesh' }, () => { stopsAtRun = stops; return again.promise; }, undefined,
    () => { other++; });
  assert.ok(second instanceof Promise);
  assert.deepEqual([stops, stopsAtRun, other], [1, 1, 0]);
  assert.deepEqual(ends(), [[detect, 'cancelled']]);
  first.resolve(3);
  await turn();
  assert.deepEqual(ends(), [[detect, 'cancelled']]);
  assert.equal(s.shared.work?.kind, 'mesh');
  // The page's doing failed: the work failed, the page's own caller told too.
  again.reject(new Error('no'));
  await assert.rejects(second as Promise<void>, { message: 'no' });
  assert.deepEqual(ends().at(-1), [detect + 1, 'failed']);
  // How a run ended is the page's to say: one stopped is cancelled.
  const run = s.work({ type: 'detect', request: { on: 'all' } }, async () => 0, (n) => (n ? 'done' : 'cancelled'),
    () => { stops++; });
  await run;
  await turn();
  assert.deepEqual(ends().at(-1), [detect + 2, 'cancelled']);
  // A run a `cancel` stops; one that ended by itself isn't stopped by what comes after.
  const long = held<number>();
  void s.work({ type: 'detect', request: { on: 'all' } }, () => long.promise, undefined, () => { stops++; });
  assert.equal(s.send({ type: 'cancel' }), true);
  assert.equal(stops, 2);
  long.resolve(1);
  await turn();
  const quick = s.work({ type: 'detect', request: { on: 'all' } }, async () => 1, undefined, () => { stops++; });
  await quick;
  await turn();
  void s.work({ type: 'mesh' }, async () => {});
  await turn();
  assert.deepEqual([stops, other], [2, 0]);
  // An export: nothing takes its place (meshing again refused); a model the page opens all the same ends it.
  const file = held<void>();
  void s.work({ type: 'export', request: {} }, () => file.promise);
  const exporting = s.shared.work!.id;
  assert.equal(code(s.work({ type: 'mesh' }, async () => { ran++; })), 'session.busy');
  assert.equal(ran, 0);
  s.opened({ name: 'b' }, []);
  assert.deepEqual(ends().filter(([w]) => w === exporting), [[exporting, 'cancelled']]);
  assert.equal(s.shared.work, undefined);
  assert.deepEqual(s.shared.source, { load: 2 });
  file.resolve();
  await turn();
  assert.equal(ends().filter(([w]) => w === exporting).length, 1);
});
