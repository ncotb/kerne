// The session with an optree: its edits, what runs, undo and redo, new, load and save, the overrides that go with
// operations deleted, the overrides as records; trees' texts written by hand; and, over scripted sessions, that a
// client joining at any point holds what one that saw every event holds.
import assert from 'node:assert/strict';
import test from 'node:test';
import { printOptree, parseOptree } from '@ncotb/kerne-optree';
import { digest, isRefusal, isRefused, overridesOf, parseCommand, recordsOf, Replica, sceneDigest, Session,
  type Accepted, type Command, type Override, type SessionEvent, type Shared, type TreeEdit }
  from '../src/index.ts';

/** A session with one client and a replica that takes every event; refusals thrown by `send`. */
function one(options = {}) {
  const session = new Session({ digestEvery: 1, ...options });
  const joined = session.join({ client: 'a', user: 'ann' });
  assert.ok(!isRefusal(joined));
  const replica = new Replica();
  replica.join(joined.joiner);
  const take = (events: SessionEvent[]) => { for (const e of events) assert.equal(replica.apply(e), 'ok'); };
  const send = (cmd: Command): Accepted => {
    const r = session.command('a', cmd);
    if (isRefused(r)) throw new Error(r.code);
    take(r.events);
    return r;
  };
  const edit = (...edits: TreeEdit[]) => send({ type: 'edit', edits });
  const refused = (cmd: Command) => {
    const r = session.command('a', cmd);
    assert.ok(isRefused(r), 'not refused');
    return r;
  };
  /** The work under way ended. */
  const end = (outcome: 'done' | 'failed' = 'done') => take(session.end(session.shared.work!.id, outcome));
  const say = (event: Parameters<Session['report']>[1]) => take(session.report(session.shared.work!.id, event));
  return { session, replica, send, edit, refused, end, say, s: session.shared };
}

const text = (s: Shared) => printOptree(s.optree);
const types = (r: Accepted) => r.events.map((e) => e.type);
const starts = (r: Accepted) => r.effects.map((e) => ('start' in e ? `start ${e.kind}` : `stop ${e.stop}`));

test('insert: fresh ids, names between the nodes kept, above the bar by default; the tree runs', () => {
  const { edit, s, replica } = one();
  const r = edit({ op: 'insert', text: 'import x7 "b.step" size=3 sha256=ab\nrename x9 x7.4 "arm"\n' });
  assert.deepEqual(types(r), ['edited', 'began']);
  assert.deepEqual(r.effects, [{ start: s.work!.id, kind: 'run', by: { client: 'a', user: 'ann' } }]);
  assert.equal(text(s), 'kerne 1 next=3\nimport a1 "b.step" size=3 sha256=ab\nrename a2 a1.4 "arm"\n');
  // A bar, then an insert with no place: above it. One with a place: there.
  edit({ op: 'bar', at: { index: 1 } });
  edit({ op: 'insert', text: 'remove q a1.5' });
  edit({ op: 'insert', text: 'group g "G"\n  remove q a1.6\nend', at: { index: 4 } });
  assert.equal(text(s), 'kerne 1 next=6\nimport a1 "b.step" size=3 sha256=ab\nremove a3 a1.5\nrollback\n'
    + 'rename a2 a1.4 "arm"\ngroup g4 "G"\n  remove a5 a1.6\nend\n');
  assert.equal(text(replica.shared), text(s));
  assert.equal(s.unsaved, true);
  // The bar inside a group: above it there.
  edit({ op: 'bar', at: { parent: 'g4', index: 1 } });
  edit({ op: 'insert', text: 'remove q a1.8' });
  assert.equal(text(s), 'kerne 1 next=7\nimport a1 "b.step" size=3 sha256=ab\nremove a3 a1.5\n'
    + 'rename a2 a1.4 "arm"\ngroup g4 "G"\n  remove a5 a1.6\n  remove a6 a1.8\n  rollback\nend\n');
});

test('edits are all made or none; refusals say which and why', () => {
  const { edit, refused, s, session } = one();
  edit({ op: 'insert', text: 'import a "b.step" size=3 sha256=ab' });
  const before = text(s), seq = session.seq;
  const r = refused({ type: 'edit', edits: [{ op: 'insert', text: 'rename a a1.1 "x"' },
    { op: 'remove', ids: ['zz'] }] });
  assert.ok(isRefusal(r, 'session.edit'));
  assert.equal(r.data.index, 1);
  assert.equal(r.data.why, 'optree');
  assert.equal((r.data.problem as { code: string }).code, 'optree.unknownNode');
  assert.equal(text(s), before);
  assert.equal(session.seq, seq);
  const why = (e: TreeEdit) => {
    const x = refused({ type: 'edit', edits: [e] });
    assert.ok(isRefusal(x, 'session.edit'));
    return x.data.why;
  };
  assert.equal(why({ op: 'insert', text: 'rollback' }), 'notNodes');
  assert.equal(why({ op: 'insert', text: 'group g "G"\n  rollback\nend' }), 'notNodes');
  const second = refused({ type: 'edit', edits: [{ op: 'bar' }, { op: 'insert', text: '' }] });
  assert.ok(isRefusal(second, 'session.edit'));
  assert.deepEqual(second.data, { index: 1, why: 'empty' });
  assert.equal(why({ op: 'insert', text: 'appearance a1.1 hidden' }), 'notNodes');
  assert.equal(why({ op: 'insert', text: '# nothing\n' }), 'empty');
  assert.equal(why({ op: 'insert', text: 'rename a "unterminated' }), 'optree');
  assert.equal(why({ op: 'change', text: '' }), 'notOperation');
  assert.equal(why({ op: 'change', text: 'group g1 "G"\nend' }), 'notOperation');
  assert.equal(why({ op: 'change', text: 'rename a1 a1.1 "x"\nrename a1 a1.1 "y"' }), 'optree');
  assert.equal(why({ op: 'change', text: 'rename a1 a1.1 "x"\nrename a2 a1.1 "y"' }), 'notOperation');
  // An operation may not go above what it names.
  const order = refused({ type: 'edit', edits: [{ op: 'insert', text: 'rename a a1.1 "x"', at: { index: 0 } }] });
  assert.ok(isRefusal(order, 'session.edit'));
  assert.equal((order.data.problem as { code: string }).code, 'optree.needs');
});

test('what changes nothing sends nothing; what leaves the run as it is starts no run', () => {
  const { edit, send, s, end } = one();
  edit({ op: 'insert', text: 'import a "b.step" size=3 sha256=ab\nrename b a.2 "x"\nrename c a.3 "y"' });
  end();
  assert.deepEqual(edit({ op: 'suppress', ids: ['a2'], suppressed: false }).events, []);
  assert.deepEqual(edit({ op: 'bar' }).events, []);
  // A group, its name, its end: the same operations run.
  for (const e of [{ op: 'group', ids: ['a2', 'a3'], name: 'G' }, { op: 'rename', id: 'g4', name: 'H' },
    { op: 'ungroup', id: 'g4' }, { op: 'bar', at: { index: 3 } }] as TreeEdit[]) {
    const r = edit(e);
    assert.deepEqual(types(r), ['edited'], e.op);
    assert.deepEqual(r.effects, []);
  }
  assert.equal(text(s), 'kerne 1 next=5\nimport a1 "b.step" size=3 sha256=ab\nrename a2 a1.2 "x"\n'
    + 'rename a3 a1.3 "y"\nrollback\n');
  // Suppressed, moved under the bar, changed: another run, and one under way stopped for it.
  const r1 = edit({ op: 'suppress', ids: ['a3'], suppressed: true });
  assert.deepEqual(starts(r1), ['start run']);
  const first = s.work!.id;
  const r2 = edit({ op: 'bar', at: { index: 1 } });
  assert.deepEqual(types(r2), ['ended', 'edited', 'began']);
  assert.deepEqual(starts(r2), [`stop ${first}`, 'start run']);
  const r3 = edit({ op: 'change', text: 'import a1 "b.step" size=4 sha256=cd' });
  assert.deepEqual(starts(r3), [`stop ${first + 1}`, 'start run']);
  // Undo of one that started no run starts none; of one that did, one.
  end();
  edit({ op: 'group', ids: ['a2'], name: 'K' });
  assert.deepEqual(send({ type: 'undo' }).effects, []);
  assert.deepEqual(starts(send({ type: 'undo' })), ['start run']);
  assert.equal(text(s), 'kerne 1 next=5\nimport a1 "b.step" size=3 sha256=ab\nrollback\nrename a2 a1.2 "x"\n'
    + '-rename a3 a1.3 "y"\n');
});

test('undo and redo of edits, whoever made them; overrides go with the operations deleted and come back', () => {
  const { edit, send, s, replica, session, refused } = one();
  edit({ op: 'insert', text: 'import a "b.step" size=3 sha256=ab\ninstantiate b a.2\ninstantiate c a.2' });
  const three = text(s);
  send({ type: 'appearance', changes: [['a1.5', { hidden: true }], ['a2.1/a1.7', { alpha: 0.5 }],
    ['a3.1/a1.7/faces/face#2', { hidden: true }], ['a1.9/a2.1', { reveal: true }],
    ['a1.9/x/a2.1', { hidden: true }]] });
  send({ type: 'select', mode: 'set', paths: ['a2.1', 'a1.5', 'a3.1/a1.7'] });
  assert.deepEqual(session.shared.stacks.undo, 'appearance');
  edit({ op: 'remove', ids: ['a2'] });
  assert.equal(text(s), 'kerne 1 next=4\nimport a1 "b.step" size=3 sha256=ab\ninstantiate a3 a1.2\n');
  // (Only a key's leading stable names name what operations made: `a2.1` after `x` is a detail's text.)
  assert.deepEqual([...s.overrides.keys()], ['a1.5', 'a3.1/a1.7/faces/face#2', 'a1.9/x/a2.1']);
  assert.deepEqual([...s.selection], ['a1.5', 'a3.1/a1.7']);
  assert.equal(s.stacks.undo, 'tree');
  const back = send({ type: 'undo' });
  assert.deepEqual(types(back), ['ended', 'tree', 'began']);
  assert.equal(back.events[1]!.undone, 'undo');
  assert.equal(text(s), three);
  assert.deepEqual(Object.fromEntries(s.overrides), { 'a1.5': { hidden: true }, 'a2.1/a1.7': { alpha: 0.5 },
    'a3.1/a1.7/faces/face#2': { hidden: true }, 'a1.9/a2.1': { reveal: true }, 'a1.9/x/a2.1': { hidden: true } });
  // (The selection is not undone.)
  assert.deepEqual([...s.selection], ['a1.5', 'a3.1/a1.7']);
  assert.deepEqual({ undo: s.stacks.undo, redo: s.stacks.redo }, { undo: 'appearance', redo: 'tree' });
  send({ type: 'redo' });
  assert.deepEqual([...s.overrides.keys()], ['a1.5', 'a3.1/a1.7/faces/face#2', 'a1.9/x/a2.1']);
  assert.equal(text(replica.shared), text(s));
  assert.deepEqual([...replica.shared.overrides], [...s.overrides]);
  // The trees the session can still come to: what a host keeps sources for.
  const all = new Set(session.trees().map((t) => printOptree(t)));
  assert.ok(all.has(three) && all.has(text(s)) && all.has('kerne 1 next=1\n'));
  send({ type: 'undo' });
  send({ type: 'undo' });
  send({ type: 'undo' });
  assert.equal(text(s), 'kerne 1 next=1\n');
  assert.ok(isRefusal(refused({ type: 'undo' }), 'session.nothingToUndo'));
});

test('refer: operations, overrides and selection pointed at another name; undone and redone whole', () => {
  const { edit, send, refused, end, s, replica } = one();
  edit({ op: 'insert', text: 'import a "b.step" size=3 sha256=ab\nrename b a.4 "arm"\nmove c (a.4 a.40) a.4' });
  end();
  const red: Override = { color: '#f00' }, hid: Override = { hidden: true, alpha: 0.5 };
  send({ type: 'appearance', changes: [['a1.4', red], ['a1.3/a1.4/faces/face#2', hid], ['a1.9', { alpha: 1 }],
    ['a1.40', { hidden: true }], ['a1.44', red]] });
  send({ type: 'select', mode: 'set', paths: ['a1.3/a1.4', 'a1.44'] });
  const before = text(s), had = [...s.overrides];
  // a1.4 becomes a1.9: every whole name in the operations (not a1.40), every name of a key (not a1.44 or a1.40).
  // The override already at a1.9 stays, and takes the colour it lacks.
  const r = edit({ op: 'refer', from: 'a1.4', to: 'a1.9' });
  assert.deepEqual(types(r), ['edited', 'began']);
  assert.equal(text(s), 'kerne 1 next=4\nimport a1 "b.step" size=3 sha256=ab\nrename a2 a1.9 "arm"\n'
    + 'move a3 (a1.9 a1.40) a1.9\n');
  const want = new Map<string, Override>([['a1.9', { color: '#f00', alpha: 1 }],
    ['a1.3/a1.9/faces/face#2', hid], ['a1.40', { hidden: true }], ['a1.44', red]]);
  assert.deepEqual(new Map(s.overrides), want);
  assert.deepEqual([...s.selection].sort(), ['a1.3/a1.9', 'a1.44']);
  assert.deepEqual(new Map(replica.shared.overrides), want);
  assert.deepEqual([...replica.shared.selection].sort(), ['a1.3/a1.9', 'a1.44']);
  assert.equal(digest(replica.shared), digest(s));
  // Undone: the tree and every override as they were (the selection is not undone). Redone: as the edit left them.
  end();
  send({ type: 'undo' });
  assert.equal(text(s), before);
  assert.deepEqual(new Map(s.overrides), new Map(had));
  assert.deepEqual(new Map(replica.shared.overrides), new Map(had));
  end();
  send({ type: 'redo' });
  assert.deepEqual(new Map(s.overrides), want);
  assert.deepEqual(new Map(replica.shared.overrides), want);
  assert.equal(digest(replica.shared), digest(s));
  end();
  // Not names, or the order broken: refused with the optree's problem.
  const why = (e: TreeEdit) => {
    const x = refused({ type: 'edit', edits: [e] });
    assert.ok(isRefusal(x, 'session.edit'));
    return [x.data.why, (x.data.problem as { code?: string } | undefined)?.code];
  };
  assert.deepEqual(why({ op: 'refer', from: 'a1', to: 'a1.2' }), ['optree', 'optree.notName']);
  assert.deepEqual(why({ op: 'refer', from: 'a1.9', to: 'a3.1' }), ['optree', 'optree.needs']);
});

test('refer with no operation naming it still rewrites keys; keys moving into each other; nothing to do', () => {
  const { edit, send, end, session, s } = one();
  edit({ op: 'insert', text: 'import a "b.step" size=3 sha256=ab' });
  end();
  send({ type: 'appearance', changes: [['a1.5', { color: '#00f' }], ['a1.6', { alpha: 0.2 }],
    ['a1.7', { alpha: 0.9, hidden: true }], ['a1.2/', { alpha: 0.1 }]] });
  const seq = session.seq;
  // Nothing names a1.8 anywhere: nothing is sent, and a key of any form that nothing rewrites stays as written.
  assert.deepEqual(edit({ op: 'refer', from: 'a1.8', to: 'a1.2' }).events, []);
  assert.equal(session.seq, seq);
  send({ type: 'appearance', changes: [['a1.2/', null]] });
  // The tree does not change and the run is the same: the event, and no work.
  const r = edit({ op: 'refer', from: 'a1.5', to: 'a1.8' });
  assert.deepEqual(types(r), ['edited']);
  assert.deepEqual(r.effects, []);
  assert.deepEqual([...s.overrides.keys()].sort(), ['a1.6', 'a1.7', 'a1.8']);
  // Two keys moving onto one that is moving away: the first by key first, the one leaving not counted as there.
  edit({ op: 'refer', from: 'a1.6', to: 'a1.1' }, { op: 'refer', from: 'a1.7', to: 'a1.1' },
    { op: 'refer', from: 'a1.8', to: 'a1.6' });
  assert.deepEqual(new Map(s.overrides), new Map<string, Override>([['a1.1', { alpha: 0.2, hidden: true }],
    ['a1.6', { color: '#00f' }]]));
  // Only the selection names it: still an edit.
  send({ type: 'select', mode: 'set', paths: ['a1.30'] });
  assert.deepEqual(types(edit({ op: 'refer', from: 'a1.30', to: 'a1.31' })), ['edited']);
  assert.deepEqual([...s.selection], ['a1.31']);
});

test('detail: a part\'s detail pointed at another, in keys ending in the part; overrides of operations deleted', () => {
  const { edit, send, refused, end, s } = one();
  edit({ op: 'insert', text: 'import a "b.step" size=3 sha256=ab\nimport b "c.step" size=3 sha256=cd' });
  end();
  const o: Override = { color: '#0f0' };
  send({ type: 'appearance', changes: [['a1.3/a1.4/faces/face#12', o], ['a1.4/faces/face#12', o],
    ['a1.4/a1.5/faces/face#12', o], ['a1.4/faces/face#120', o], ['a1.4/faces/face#12/x', o], ['a1.4', o]] });
  send({ type: 'select', mode: 'set', paths: ['a1.4/faces/face#12', 'a1.4'] });
  edit({ op: 'detail', part: 'a1.4', from: 'faces/face#12', to: 'faces/face#340' });
  assert.deepEqual([...s.overrides.keys()].sort(), ['a1.3/a1.4/faces/face#340', 'a1.4', 'a1.4/a1.5/faces/face#12',
    'a1.4/faces/face#12/x', 'a1.4/faces/face#120', 'a1.4/faces/face#340']);
  assert.deepEqual([...s.selection].sort(), ['a1.4', 'a1.4/faces/face#340']);
  const why = (e: TreeEdit) => {
    const x = refused({ type: 'edit', edits: [e] });
    assert.ok(isRefusal(x, 'session.edit'));
    return x.data.why;
  };
  assert.equal(why({ op: 'detail', part: 'a1', from: 'faces/face#1', to: 'faces/face#2' }), 'notDetail');
  assert.equal(why({ op: 'detail', part: 'a1.4', from: '', to: 'faces/face#2' }), 'notDetail');
  assert.equal(why({ op: 'detail', part: 'a1.4', from: 'faces/face#1', to: 'a1.5/faces' }), 'notDetail');
  assert.equal(why({ op: 'detail', part: 'a1.4', from: 'faces/face#1', to: '' }), 'notDetail');
  // A key pointed at an operation that the same edits delete goes with it, and undo brings the first key back.
  send({ type: 'appearance', changes: [['a1.8', { hidden: true }]] });
  const had = new Map(s.overrides);
  edit({ op: 'refer', from: 'a1.8', to: 'a2.8' }, { op: 'remove', ids: ['a2'] });
  assert.equal(s.overrides.has('a2.8'), false);
  assert.equal(s.overrides.has('a1.8'), false);
  end();
  send({ type: 'undo' });
  assert.deepEqual(new Map(s.overrides), had);
  end();
  send({ type: 'redo' });
  assert.equal(s.overrides.has('a2.8'), false);
  assert.equal(s.overrides.has('a1.8'), false);
  assert.equal(s.overrides.size, had.size - 1);
});

test('a run\'s rewrites: keys below a part rewritten at once, kept with the edit that ran, undone and redone', () => {
  const { edit, send, end, say, s, replica, session } = one();
  edit({ op: 'insert', text: 'import a "b.step" size=3 sha256=ab' });
  end();
  const o = (n: number): Override => ({ alpha: n });
  send({ type: 'appearance', changes: [['a1.4/faces/face#12', o(12)], ['a1.4/faces/face#13', o(13)],
    ['a1.3/a1.4/faces/face#13', o(313)], ['a1.5/faces/face#12', o(512)], ['a1.4/faces/face#20', o(20)],
    ['a1.4', o(4)]] });
  send({ type: 'select', mode: 'set', paths: ['a1.4/faces/face#12', 'a1.5/faces/face#12'] });
  const had = new Map(s.overrides);
  // The import's source replaced: its run says which details are which now. 12 becomes 13 and 13 becomes 20 at
  // once (13's override does not follow 12's to 20); 20's own stays and takes nothing (it has the slot).
  edit({ op: 'change', text: 'import a1 "b.step" size=4 sha256=cd' });
  const rewrites = [['a1.4', 'faces/face#12', 'faces/face#13'], ['a1.4', 'faces/face#13', 'faces/face#20']];
  const work = s.work!.id;
  const said = session.report(work, { type: 'ran', outcomes: 'h1', rewrites });
  assert.deepEqual((said[0] as { event: { rewrites?: unknown } }).event.rewrites, rewrites);
  for (const e of said) assert.equal(replica.apply(e), 'ok');
  const want = new Map<string, Override>([['a1.4/faces/face#13', o(12)], ['a1.4/faces/face#20', o(20)],
    ['a1.3/a1.4/faces/face#20', o(313)], ['a1.5/faces/face#12', o(512)], ['a1.4', o(4)]]);
  assert.deepEqual(new Map(s.overrides), want);
  assert.deepEqual([...s.selection].sort(), ['a1.4/faces/face#13', 'a1.5/faces/face#12']);
  assert.deepEqual(new Map(replica.shared.overrides), want);
  assert.equal(s.unsaved, true);
  // What is kept of `ran` for one joining has no rewrites: its overrides have them already.
  assert.deepEqual(s.ran, { type: 'ran', outcomes: 'h1' });
  assert.equal(digest(replica.shared), digest(s));
  const joined = session.join({ client: 'b', user: 'bo' });
  assert.ok(!isRefusal(joined));
  for (const e of joined.events) assert.equal(replica.apply(e), 'ok');
  const late = new Replica();
  late.join(joined.joiner);
  assert.deepEqual(new Map(late.shared.overrides), want);
  assert.equal(digest(late.shared), digest(s));
  end();
  // Undone: the overrides as before the edit. The run an undo starts may say rewrites: they are left out.
  send({ type: 'undo' });
  assert.deepEqual(new Map(s.overrides), had);
  const again = session.report(s.work!.id, { type: 'ran', outcomes: 'h2',
    rewrites: [['a1.4', 'faces/face#12', 'faces/face#99']] });
  assert.equal('rewrites' in (again[0] as { event: object }).event, false);
  for (const e of again) assert.equal(replica.apply(e), 'ok');
  assert.deepEqual(new Map(s.overrides), had);
  end();
  // Redone: as the edit and its run left them, whatever its run says now.
  send({ type: 'redo' });
  assert.deepEqual(new Map(s.overrides), want);
  assert.deepEqual(new Map(replica.shared.overrides), want);
  say({ type: 'ran', outcomes: 'h3', rewrites });
  assert.deepEqual(new Map(s.overrides), want);
  end();
  // Rewrites that are not triples of strings change nothing; nor does a stopped work's.
  edit({ op: 'change', text: 'import a1 "b.step" size=5 sha256=ef' });
  for (const bad of [[['a1.4', 'faces/face#13']], [['a1.4', 'faces/face#13', 7]], 'x', [], [null],
    [['a1.4', 'faces/face#13', 'faces/face#1', 'more']]]) {
    say({ type: 'ran', rewrites: bad as never });
    assert.deepEqual(new Map(s.overrides), want);
  }
  const stopped = s.work!.id;
  end();
  assert.deepEqual(session.report(stopped, { type: 'ran', rewrites }), []);
  // An override set while the run goes, under the key as it was: the run's rewrites move it, and undoing the
  // override then takes it from where it is; undoing the edit after it puts the rest back.
  const mid = new Map(s.overrides);
  edit({ op: 'change', text: 'import a1 "b.step" size=6 sha256=12' });
  send({ type: 'appearance', changes: [['a1.4/faces/face#7', o(7)], ['a1.4/faces/face#13', o(99)]] });
  say({ type: 'ran', rewrites: [['a1.4', 'faces/face#13', 'faces/face#1'], ['a1.4', 'faces/face#7', 'faces/face#8']] });
  assert.deepEqual(new Map(s.overrides), new Map<string, Override>([['a1.4/faces/face#1', o(99)],
    ['a1.4/faces/face#8', o(7)], ['a1.4/faces/face#20', o(20)], ['a1.3/a1.4/faces/face#20', o(313)],
    ['a1.5/faces/face#12', o(512)], ['a1.4', o(4)]]));
  end();
  const both = new Map(s.overrides);
  const alone = new Map<string, Override>([['a1.4/faces/face#1', o(12)], ['a1.4/faces/face#20', o(20)],
    ['a1.3/a1.4/faces/face#20', o(313)], ['a1.5/faces/face#12', o(512)], ['a1.4', o(4)]]);
  send({ type: 'undo' });
  assert.deepEqual(new Map(s.overrides), alone);
  send({ type: 'redo' });
  assert.deepEqual(new Map(s.overrides), both);
  send({ type: 'undo' });
  send({ type: 'undo' });
  assert.deepEqual(new Map(s.overrides), mid);
  assert.deepEqual(new Map(replica.shared.overrides), mid);
  // The edit redone: its run's rewrites of the overrides as the edit left them, without what was done since.
  end();
  send({ type: 'redo' });
  assert.deepEqual(new Map(s.overrides), alone);
  end();
});

test('a run\'s rewrites with the edit\'s own rewriting of keys, with what was undone meanwhile, past the stack', () => {
  const { edit, send, end, say, s } = one({ undoDepth: 2 });
  edit({ op: 'insert', text: 'import a "b.step" size=3 sha256=ab' });
  end();
  const o = (n: number): Override => ({ alpha: n });
  send({ type: 'appearance', changes: [['a1.4/faces/face#12', o(12)]] });
  const had = new Map(s.overrides);
  // The edit points a1.4 at a1.6 and replaces the source; the run then rewrites the detail below a1.6.
  edit({ op: 'change', text: 'import a1 "b.step" size=4 sha256=cd' }, { op: 'refer', from: 'a1.4', to: 'a1.6' });
  assert.deepEqual([...s.overrides.keys()], ['a1.6/faces/face#12']);
  // An override set and undone while the run goes: redone after the run, it is under the key as it is.
  send({ type: 'appearance', changes: [['a1.6/faces/face#12', o(50)]] });
  send({ type: 'undo' });
  say({ type: 'ran', rewrites: [['a1.6', 'faces/face#12', 'faces/face#13']] });
  assert.deepEqual(new Map(s.overrides), new Map([['a1.6/faces/face#13', o(12)]]));
  send({ type: 'redo' });
  assert.deepEqual(new Map(s.overrides), new Map([['a1.6/faces/face#13', o(50)]]));
  send({ type: 'undo' });
  end();
  send({ type: 'undo' });
  assert.deepEqual(new Map(s.overrides), had);
  end();
  send({ type: 'redo' });
  assert.deepEqual(new Map(s.overrides), new Map([['a1.6/faces/face#13', o(12)]]));
  end();
  // Keys pointed at another name while the run goes (an edit that runs nothing): undone after the run, the key
  // that the run rewrote goes, and the one it had comes back as it was.
  edit({ op: 'change', text: 'import a1 "b.step" size=7 sha256=34' });
  edit({ op: 'refer', from: 'a1.6', to: 'a1.8' });
  say({ type: 'ran', rewrites: [['a1.8', 'faces/face#13', 'faces/face#30']] });
  assert.deepEqual(new Map(s.overrides), new Map([['a1.8/faces/face#30', o(12)]]));
  send({ type: 'undo' });
  assert.deepEqual(new Map(s.overrides), new Map([['a1.6/faces/face#13', o(12)]]));
  send({ type: 'redo' });
  assert.deepEqual(new Map(s.overrides), new Map([['a1.8/faces/face#30', o(12)]]));
  send({ type: 'undo' });
  end();
  // The edit's entry gone off a stack of two: what was done since is still read by the keys as they are.
  edit({ op: 'change', text: 'import a1 "b.step" size=5 sha256=ef' });
  send({ type: 'appearance', changes: [['a1.6/faces/face#13', o(1)]] });
  send({ type: 'appearance', changes: [['a1.6/faces/face#13', o(2)]] });
  say({ type: 'ran', rewrites: [['a1.6', 'faces/face#13', 'faces/face#14']] });
  assert.deepEqual(new Map(s.overrides), new Map([['a1.6/faces/face#14', o(2)]]));
  send({ type: 'undo' });
  assert.deepEqual(new Map(s.overrides), new Map([['a1.6/faces/face#14', o(1)]]));
  send({ type: 'undo' });
  assert.deepEqual(new Map(s.overrides), new Map([['a1.6/faces/face#14', o(12)]]));
});

test('new and load: everything replaced, the stacks emptied, the file read by the work', () => {
  const refuse = (file: unknown) => (file === 'bad' ? { code: 'host.no', data: null, message: 'no' } : undefined);
  const { edit, send, s, say, end, refused, replica } = one({ checkLoad: refuse });
  edit({ op: 'insert', text: 'component a "c"' });
  send({ type: 'appearance', changes: [['a1.1', { hidden: true }]] });
  assert.equal(refused({ type: 'load', file: 'bad' }).code, 'host.no');
  assert.equal(s.stacks.undo, 'appearance');
  const r = send({ type: 'load', file: { path: 'm.kzip' } });
  assert.deepEqual(types(r), ['ended', 'reset', 'began']);
  assert.deepEqual(r.effects.at(-1), { start: s.work!.id, kind: 'load', by: { client: 'a', user: 'ann' },
    file: { path: 'm.kzip' } });
  assert.deepEqual({ ...s.stacks }, { undo: null, redo: null, undoAt: 0, redoAt: 0 });
  assert.equal(text(s), 'kerne 1 next=1\n');
  assert.equal(s.overrides.size, 0);
  // No edit before the file's tree has come.
  assert.ok(isRefusal(refused({ type: 'edit', edits: [{ op: 'bar' }] }), 'session.busy'));
  say({ type: 'tree', text: 'kerne 1 next=9\nimport a4 "b.step" size=3 sha256=ab\nrollback\n'
    + 'appearance a4.5 hidden\nappearance (a4.2 a4.7) at="faces/face#3" transparent alpha=0.25 reveal=no\n' });
  assert.equal(text(s), 'kerne 1 next=9\nimport a4 "b.step" size=3 sha256=ab\nrollback\n');
  assert.deepEqual(Object.fromEntries(s.overrides), { 'a4.5': { hidden: true },
    'a4.2/a4.7/faces/face#3': { transparent: true, alpha: 0.25, reveal: false } });
  assert.equal(s.unsaved, false);
  assert.deepEqual(s.file, { path: 'm.kzip' });
  // Said again (with an override set meanwhile): the file's, as saved, in place of all of it.
  send({ type: 'appearance', changes: [['a4.9', { hidden: true }]] });
  send({ type: 'select', mode: 'set', paths: ['a4.9'] });
  assert.equal(s.unsaved, true);
  say({ type: 'tree', text: 'kerne 1 next=9\nimport a4 "b.step" size=3 sha256=ab\nrollback\n'
    + 'appearance a4.5 hidden\nappearance (a4.2 a4.7) transparent at="faces/face#3" alpha=0.25 reveal=no\n' });
  assert.deepEqual([...s.overrides.keys()], ['a4.5', 'a4.2/a4.7/faces/face#3']);
  assert.equal(s.selection.size, 0);
  assert.equal(s.unsaved, false);
  say({ type: 'ran', outcomes: 'h1' });
  say({ type: 'scene', scene: 'h2' });
  end();
  assert.deepEqual(s.ran, { type: 'ran', outcomes: 'h1' });
  assert.deepEqual([...replica.shared.overrides], [...s.overrides]);
  // New: empty, no file, and a run (of nothing) for the scene.
  edit({ op: 'insert', text: 'component a "c"' });
  const n = send({ type: 'new' });
  assert.deepEqual(types(n), ['ended', 'reset', 'began']);
  assert.deepEqual(n.effects.at(-1), { start: s.work!.id, kind: 'run', by: { client: 'a', user: 'ann' },
    fresh: true });
  assert.equal(text(s), 'kerne 1 next=1\n');
  assert.equal(s.file, undefined);
  assert.equal(s.ran, undefined);
  assert.equal(s.scene, undefined);
  assert.equal(s.stacks.undo, null);
  assert.equal(s.unsaved, false);
});

test('save: alone, not stopped; unsaved follows what changed, and a save that failed', () => {
  const { edit, send, s, say, end, refused, session } = one();
  const r0 = send({ type: 'save', request: { as: 'empty.kzip' } });
  assert.deepEqual(r0.effects, [{ start: s.work!.id, kind: 'save', by: { client: 'a', user: 'ann' },
    request: { as: 'empty.kzip' } }]);
  end();
  edit({ op: 'insert', text: 'component a "c"' });
  assert.equal(s.unsaved, true);
  // Not while the run is under way; then alone.
  assert.ok(isRefusal(refused({ type: 'save', request: {} }), 'session.busy'));
  end();
  send({ type: 'save', request: { as: 'm.kzip' } });
  assert.equal(s.unsaved, false);
  for (const cmd of [{ type: 'edit', edits: [{ op: 'insert', text: 'component b "d"' }] }, { type: 'new' },
    { type: 'load', file: 'f' }, { type: 'open', source: 'f' }, { type: 'undo' }, { type: 'mesh' },
    { type: 'settings', changes: { p: 1 }, mesh: true }] as Command[]) {
    const r = refused(cmd);
    assert.ok(isRefusal(r, 'session.busy'), cmd.type);
    assert.equal(r.data.work, 'save');
  }
  // Overrides are saved too: one changed meanwhile leaves the state unsaved.
  send({ type: 'appearance', changes: [['a1.1', { hidden: true }]] });
  assert.equal(s.unsaved, true);
  say({ type: 'saved', file: 'm.kzip' });
  end();
  assert.equal(s.file, 'm.kzip');
  assert.equal(s.unsaved, true);
  send({ type: 'save', request: {} });
  say({ type: 'saved' });
  end();
  assert.equal(s.file, 'm.kzip');
  assert.equal(s.unsaved, false);
  send({ type: 'select', mode: 'set', paths: ['a1.1'] });
  assert.equal(s.unsaved, false);
  send({ type: 'save', request: {} });
  end('failed');
  assert.equal(s.unsaved, true);
  // An undo of an edit that starts no run is still an edit: not during a save.
  edit({ op: 'group', ids: ['a1'], name: 'G' });
  send({ type: 'save', request: {} });
  assert.ok(isRefusal(refused({ type: 'undo' }), 'session.busy'));
  end();
  // A client joining during a save with something changed holds the same.
  send({ type: 'save', request: {} });
  send({ type: 'appearance', changes: [['a1.1', null]] });
  const j = session.join({ client: 'b', user: 'bob' });
  assert.ok(!isRefusal(j));
  const late = new Replica();
  late.join(j.joiner);
  assert.equal(late.shared.unsaved, true);
  assert.equal(digest(late.shared), digest(s));
});

test('a source opened and an optree: each takes the other\'s place', () => {
  const { edit, send, s, refused, end } = one();
  assert.ok(isRefusal(refused({ type: 'mesh' }), 'session.nothingOpen'));
  edit({ op: 'insert', text: 'component a "c"' });
  end();
  // An optree with something in it is open: meshed again, or run where no scene has come.
  assert.deepEqual(starts(send({ type: 'mesh' })), ['start run']);
  end();
  send({ type: 'settings', changes: { p: 1 }, mesh: true });
  end();
  assert.deepEqual(starts(send({ type: 'undo' })), ['start run']);
  end();
  send({ type: 'redo' });
  end();
  const o = send({ type: 'open', source: 'f.step' });
  assert.deepEqual(types(o), ['opened', 'began']);
  assert.equal(text(s), 'kerne 1 next=1\n');
  // (The tree doesn't come back by undo.)
  assert.deepEqual({ undo: s.stacks.undo, redo: s.stacks.redo }, { undo: null, redo: null });
  for (const cmd of [{ type: 'edit', edits: [{ op: 'bar' }] }, { type: 'save', request: {} }] as Command[]) {
    assert.ok(isRefusal(refused(cmd), 'session.noTree'), cmd.type);
  }
  send({ type: 'appearance', changes: [['a/b', { hidden: true }]] });
  assert.equal(s.unsaved, false);
  send({ type: 'new' });
  assert.equal(s.source, undefined);
  assert.equal(s.overrides.size, 0);
  assert.equal(s.stacks.undo, null);
  edit({ op: 'insert', text: 'component a "c"' });
});

test('the digest tells states apart by the file, what is unsaved, and what the run said', () => {
  const state = (f: (t: ReturnType<typeof one>) => void) => {
    const t = one();
    t.edit({ op: 'insert', text: 'component a "c"' });
    f(t);
    t.end();
    return digest(t.s);
  };
  const plain = state(() => {});
  assert.equal(state(() => {}), plain);
  assert.notEqual(state((t) => t.say({ type: 'ran', n: 1 })), plain);
  assert.notEqual(state((t) => t.say({ type: 'saved', file: 'f' })), plain);
  // (A save that fails leaves the state unsaved, and nothing else differs.)
  const saved = (outcome: 'done' | 'failed') => {
    const t = one();
    t.send({ type: 'load', file: 'f' });
    t.say({ type: 'tree', text: 'kerne 1 next=2\ncomponent a1 "c"\n' });
    t.end();
    t.send({ type: 'save', request: {} });
    t.end(outcome);
    return t.s;
  };
  assert.deepEqual([saved('done').unsaved, saved('failed').unsaved], [false, true]);
  assert.notEqual(digest(saved('done')), digest(saved('failed')));
});

test('the scene\'s digest follows the tree, not the file or what is unsaved', () => {
  const { edit, send, s, say, end } = one();
  edit({ op: 'insert', text: 'component a "c"' });
  end();
  const d = sceneDigest(s);
  send({ type: 'save', request: {} });
  say({ type: 'saved', file: 'x.kzip' });
  end();
  assert.equal(sceneDigest(s), d);
  edit({ op: 'insert', text: 'component a "d"' });
  end();
  assert.notEqual(sceneDigest(s), d);
});

test('commands as they come: edits checked field by field', () => {
  const at = (v: unknown) => {
    const r = parseCommand(v);
    return isRefusal(r, 'session.malformed') ? r.data.at : 'ok';
  };
  const edits = (...e: unknown[]) => at({ type: 'edit', edits: e });
  assert.equal(at({ type: 'new', junk: 1 }), 'ok');
  assert.deepEqual(parseCommand({ type: 'new', junk: 1 }), { type: 'new' });
  assert.equal(at({ type: 'load' }), 'file');
  assert.equal(at({ type: 'save' }), 'request');
  assert.equal(at({ type: 'edit', edits: {} }), 'edits');
  assert.equal(edits(), 'ok');
  assert.deepEqual(parseCommand({ type: 'edit', edits: [{ op: 'insert', text: 't', at: { index: 2, parent: 'g1',
    junk: 1 }, junk: 2 }] }), { type: 'edit', edits: [{ op: 'insert', text: 't', at: { index: 2, parent: 'g1' } }] });
  assert.equal(edits({ op: 'bar' }, { op: 'insert' }), 'edits[1]');
  assert.deepEqual(parseCommand({ type: 'edit', edits: [{ op: 'refer', from: 'a', to: 'b', junk: 1 },
    { op: 'detail', part: 'p', from: 'a', to: 'b', junk: 1 }] }), { type: 'edit', edits: [
    { op: 'refer', from: 'a', to: 'b' }, { op: 'detail', part: 'p', from: 'a', to: 'b' }] });
  for (const bad of [null, [], { op: 'nope' }, { op: 'insert', text: 1 }, { op: 'insert', text: '', at: 3 },
    { op: 'insert', text: '', at: { index: -1 } }, { op: 'insert', text: '', at: { index: 1.5 } },
    { op: 'insert', text: '', at: { index: 0, parent: 1 } }, { op: 'remove', ids: 'a1' }, { op: 'remove', ids: [1] },
    { op: 'move', id: 'a1' }, { op: 'move', id: 1, at: { index: 0 } }, { op: 'change' },
    { op: 'suppress', ids: ['a'] }, { op: 'suppress', ids: ['a'], suppressed: 1 }, { op: 'group', ids: ['a'] },
    { op: 'group', ids: 'a', name: 'n' }, { op: 'ungroup' }, { op: 'rename', id: 'g1' },
    { op: 'rename', name: 'n' }, { op: 'bar', at: { index: '0' } }, { op: 'refer', from: 'a1.1' },
    { op: 'refer', from: 1, to: 'a1.1' }, { op: 'detail', part: 'a1.1', from: 'f' },
    { op: 'detail', part: 'a1.1', to: 'f' }, { op: 'detail', from: 'f', to: 'g' }]) {
    assert.equal(edits(bad), 'edits[0]', JSON.stringify(bad));
  }
  for (const good of [{ op: 'remove', ids: [] }, { op: 'move', id: 'a1', at: { index: 0 } },
    { op: 'change', text: 'x' }, { op: 'suppress', ids: ['a'], suppressed: false },
    { op: 'group', ids: ['a'], name: '' }, { op: 'ungroup', id: 'g1' }, { op: 'rename', id: 'g1', name: 'n' },
    { op: 'bar', at: { index: 0 } }, { op: 'refer', from: 'a1.1', to: 'a1.2' },
    { op: 'detail', part: 'a1.1', from: 'f', to: 'g' }]) {
    assert.deepEqual(parseCommand({ type: 'edit', edits: [good] }), { type: 'edit', edits: [good] });
  }
});

test('overrides as records: lines written by hand, and back', () => {
  const overrides: [string, Override][] = [
    ['a2.1/a1.7/faces/face#3:1', { transparent: true, alpha: 0.25, reveal: false }],
    ['a1.57', { hidden: true }],
    ['a10.2', { triangleEdges: true, note: 'a "b"', list: [1, 'x', [true]] }],
    ['a2.1/a1.7', { hidden: false }],
    // Not written: no stable name first; a slot that is no key, is `at`, or holds what no line writes.
    ['top/part', { hidden: true }],
    ['a3.1', { 'bad key': 1, at: 2, none: null, deep: { x: 1 }, kept: 1, nan: NaN, mixed: [1, [null]] }],
  ];
  const lines = printOptree({ version: 1, nextId: 1, nodes: [], records: recordsOf(overrides) });
  assert.equal(lines, 'kerne 1 next=1\n'
    + 'appearance a1.57 hidden\n'
    + 'appearance a10.2 triangleEdges list=(1 "x" (yes)) note="a \\"b\\""\n'
    + 'appearance (a2.1 a1.7) hidden=no\n'
    + 'appearance (a2.1 a1.7) transparent at="faces/face#3:1" alpha=0.25 reveal=no\n'
    + 'appearance a3.1 kept=1\n');
  assert.deepEqual(Object.fromEntries(overridesOf(parseOptree(lines).optree.records)), {
    'a1.57': { hidden: true },
    'a10.2': { triangleEdges: true, list: [1, 'x', [true]], note: 'a "b"' },
    'a2.1/a1.7': { hidden: false },
    'a2.1/a1.7/faces/face#3:1': { transparent: true, alpha: 0.25, reveal: false },
    'a3.1': { kept: 1 },
  });
  // Lines by hand: a later one for a node in place of an earlier; what names no node passed over.
  const read = (t: string) => overridesOf(parseOptree(`kerne 1\n${t}`).optree.records);
  assert.deepEqual(read('appearance a1.2 hidden\nappearance a1.3 hidden\nappearance a1.2 alpha=1'),
    [['a1.3', { hidden: true }], ['a1.2', { alpha: 1 }]]);
  assert.deepEqual(read('appearance "a1.2" hidden\nappearance (a1.2 x) hidden\nappearance () hidden\nappearance'),
    []);
  assert.deepEqual(read('appearance a1.2 alpha=word at=faces "str" (1)'), [['a1.2', {}]]);
});

/** A small generator with a seed (mulberry32). */
function random(seed: number): (n: number) => number {
  let x = seed;
  return (n) => {
    x = x + 0x6d2b79f5 | 0;
    let t = Math.imul(x ^ x >>> 15, 1 | x);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) % n;
  };
}

/** A state as plain data, written without the package's own digest. */
function dump(s: Shared) {
  return JSON.stringify({ tree: printOptree(s.optree), file: s.file ?? 'none', unsaved: s.unsaved,
    ran: s.ran ?? 'none', source: s.source ?? 'none', overrides: [...s.overrides].sort(([a], [b]) => (a < b ? -1 : 1)),
    selection: [...s.selection], work: s.work ?? 'none', scene: s.scene ?? 'none', done: s.done ?? 'none',
    stacks: s.stacks });
}

test('a client joining at any point holds what one that saw every event holds, with an optree', () => {
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    const rnd = random(seed), session = new Session({ digestEvery: 2 });
    const replicas = new Map<string, Replica>();
    let joins = 0, edited = 0, refusals = 0, works = 0;
    const send = (evs: SessionEvent[]) => {
      for (const ev of evs) for (const r of replicas.values()) assert.equal(r.apply(ev), 'ok');
    };
    const join = () => {
      const client = `c${joins++}`, j = session.join({ client, user: 'u' });
      assert.ok(!isRefusal(j));
      send(j.events);
      const r = new Replica();
      r.join(j.joiner);
      replicas.set(client, r);
    };
    join();
    for (let step = 0; step < 500; step++) {
      const clients = [...replicas.keys()], client = clients[rnd(clients.length)]!;
      const ids: string[] = [], groups: string[] = [];
      const walk = (nodes: Shared['optree']['nodes']) => {
        for (const n of nodes) {
          if (n.kind === 'bar') continue;
          (n.kind === 'group' ? groups : ids).push(n.id);
          if (n.kind === 'group') walk(n.children);
        }
      };
      walk(session.shared.optree.nodes);
      const any = () => [...ids, ...groups][rnd(ids.length + groups.length)] ?? 'a1';
      const key = () => `${ids[rnd(ids.length)] ?? 'a1'}.${1 + rnd(2)}`;
      const place = () => ({ index: rnd(4),
        ...(rnd(3) || !groups.length ? {} : { parent: groups[rnd(groups.length)]! }) });
      const k = rnd(30);
      let cmd: Command | undefined;
      if (k < 6) {
        cmd = { type: 'edit', edits: [{ op: 'insert', text: rnd(3) ? `rename x ${key()} "n${step}"`
          : 'component x "c"\ngroup g "G"\n  instantiate y x.1\nend', ...(rnd(2) ? {} : { at: place() }) }] };
      } else if (k < 8) cmd = { type: 'edit', edits: [{ op: 'remove', ids: [any()] }] };
      else if (k < 10) cmd = { type: 'edit', edits: [{ op: 'move', id: any(), at: place() }] };
      else if (k < 12) {
        cmd = { type: 'edit', edits: [{ op: 'suppress', ids: [any()], suppressed: !rnd(2) },
          { op: 'bar', ...(rnd(3) ? { at: place() } : {}) }] };
      } else if (k === 12) cmd = { type: 'edit', edits: [{ op: 'group', ids: [any()], name: 'H' }] };
      else if (k === 13) cmd = { type: 'edit', edits: [{ op: 'ungroup', id: groups[rnd(groups.length)] ?? 'g1' }] };
      else if (k < 17) {
        cmd = { type: 'appearance', changes: [[key(), rnd(3) ? { hidden: !!rnd(2) } : null],
          [`${key()}/${key()}`, { alpha: rnd(3) }]] };
      } else if (k === 17) cmd = { type: 'select', mode: 'add', paths: [key(), `${key()}/${key()}`] };
      else if (k < 21) cmd = { type: 'undo' };
      else if (k < 23) cmd = { type: 'redo' };
      else if (k === 23) cmd = rnd(4) ? { type: 'save', request: {} } : rnd(2) ? { type: 'new' }
        : { type: 'load', file: `f${rnd(2)}` };
      else if (k === 24) cmd = rnd(12) ? { type: 'mesh' } : { type: 'open', source: 'f.step' };
      else if (k === 25) {
        if (rnd(3)) join();
        else if (replicas.size > 1) {
          replicas.delete(client);
          send(session.leave(client));
        }
      } else {
        const w = session.shared.work;
        if (w) {
          works++;
          const say = rnd(6) % 5;
          send(say === 0 ? session.end(w.id, rnd(4) ? 'done' : 'failed')
            : session.report(w.id, say === 1 ? { type: 'scene', n: step } : say === 2 ? { type: 'ran', n: step }
              : say === 3 && w.kind === 'load' ? { type: 'tree', text: 'kerne 1 next=4\ncomponent a1 "c"\n'
                + 'instantiate a3 a1.1\nappearance a3.1 hidden\n' }
                : say === 4 && w.kind === 'save' ? { type: 'saved', file: `s${rnd(2)}` } : { type: 'done', n: step }));
        }
      }
      if (cmd) {
        const r = session.command(client, cmd);
        if (isRefused(r)) refusals++;
        else {
          send(r.events);
          if (cmd.type === 'edit' && r.events.length) edited++;
        }
      }
      const want = dump(session.shared), sum = digest(session.shared);
      for (const [name, r] of replicas) {
        assert.equal(dump(r.shared), want, `seed ${seed} step ${step} ${name}`);
        assert.equal(digest(r.shared), sum);
      }
    }
    // (The script did reach its cases.)
    assert.ok(joins > 3 && edited > 40 && refusals > 20 && works > 20, `${joins} ${edited} ${refusals} ${works}`);
  }
});
