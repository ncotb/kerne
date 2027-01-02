// The session core: states written by hand for each command, undo and redo; refusals by code; and, over scripted
// sessions, that a client joining at any point holds what one that saw every event holds, and what the server does.
import assert from 'node:assert/strict';
import test from 'node:test';
import { applyEvent, digest, isRefusal, isRefused, parseCommand, REFUSAL_MESSAGES, refusal, Replica, Session,
  type Accepted,
  type Command, type Json, type SessionEvent, type Shared } from '../src/index.ts';

/** A state as plain data, written without the package's own digest or canonical text. */
function dump(s: Shared) {
  const sortKeys = (v: unknown): unknown => (Array.isArray(v) ? v.map(sortKeys)
    : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, x]) => [k, sortKeys(x)])) : v);
  return sortKeys({
    source: s.source ?? 'none', restored: s.restored, settings: Object.fromEntries(s.settings),
    detection: s.detection, overrides: Object.fromEntries(s.overrides), selection: [...s.selection],
    work: s.work ?? 'none', scene: s.scene ?? 'none', healing: [...s.healing].sort(),
    parts: [...s.parts].sort(([a], [b]) => a - b).map(([p, kept]) => [p, [...kept]]), done: s.done ?? 'none',
    stacks: s.stacks, clients: Object.fromEntries(s.clients),
  });
}

const ann = { client: 'a', user: 'ann' };

/** A session with one client, `a` (user `ann`), and a way to send its commands, refusals thrown. */
function one(options = {}) {
  const session = new Session(options);
  const joined = session.join({ client: 'a', user: 'ann' });
  assert.ok(!isRefusal(joined));
  const send = (cmd: Command): Accepted => {
    const r = session.command('a', cmd);
    if (isRefused(r)) throw new Error(r.code);
    return r;
  };
  const types = (r: Accepted) => r.events.map((e) => e.type);
  return { session, send, types, s: session.shared };
}

/** The stacks' kinds alone. */
const kinds = (k: { undo: unknown; redo: unknown }) => ({ undo: k.undo, redo: k.redo });

test('appearance: set, changed, removed; what changes nothing sends nothing', () => {
  const { send, s, types } = one();
  send({ type: 'open', source: 'f.step' });
  const r = send({ type: 'appearance', changes: [['a/b', { hidden: true }], ['a/c', { alpha: 0.5, reveal: true }]] });
  assert.deepEqual(types(r), ['appearance']);
  assert.deepEqual([...s.overrides], [['a/b', { hidden: true }], ['a/c', { alpha: 0.5, reveal: true }]]);
  assert.deepEqual(r.events[0]!.by, { client: 'a', user: 'ann' });
  // The same again (keys in another order): nothing.
  assert.deepEqual(send({ type: 'appearance', changes: [['a/c', { reveal: true, alpha: 0.5 }]] }).events, []);
  // Only the node that differs is sent.
  const r2 = send({ type: 'appearance', changes: [['a/b', { hidden: true }], ['a/c', null], ['a/d', null]] });
  assert.deepEqual(r2.events.map((e) => e.type === 'appearance' && e.changes), [[['a/c', null]]]);
  assert.deepEqual([...s.overrides], [['a/b', { hidden: true }]]);
  // Two changes to one node: the last counts.
  send({ type: 'appearance', changes: [['a/b', { alpha: 1 }], ['a/b', { alpha: 0.2 }]] });
  assert.deepEqual(s.overrides.get('a/b'), { alpha: 0.2 });
});

test('undo and redo: appearance, with the selection a command cleared', () => {
  const { send, s, session } = one();
  send({ type: 'open', source: 'f.step' });
  send({ type: 'appearance', changes: [['p', { alpha: 0.5 }]] });
  send({ type: 'select', mode: 'set', paths: ['p', 'q'] });
  // Hide selected: both hidden, the selection cleared.
  send({ type: 'appearance', changes: [['p', { alpha: 0.5, hidden: true }], ['q', { hidden: true }]], selection: [] });
  assert.deepEqual([...s.selection], []);
  assert.deepEqual(kinds(s.stacks), { undo: 'appearance', redo: null });
  const u = send({ type: 'undo' });
  assert.equal(u.events.length, 1);
  assert.equal(u.events[0]!.undone, 'undo');
  assert.deepEqual([...s.overrides], [['p', { alpha: 0.5 }]]);
  assert.deepEqual([...s.selection], ['p', 'q']);
  assert.deepEqual(kinds(s.stacks), { undo: 'appearance', redo: 'appearance' });
  // A selection change is no undo step: the next undo takes back the first override.
  send({ type: 'select', mode: 'add', paths: ['r'] });
  send({ type: 'undo' });
  assert.deepEqual([...s.overrides], []);
  assert.deepEqual([...s.selection], ['p', 'q', 'r']);
  send({ type: 'redo' });
  send({ type: 'redo' });
  assert.deepEqual([...s.overrides], [['p', { alpha: 0.5, hidden: true }], ['q', { hidden: true }]]);
  assert.deepEqual([...s.selection], []);
  assert.deepEqual(kinds(s.stacks), { undo: 'appearance', redo: null });
  assert.ok(isRefusal(session.command('a', { type: 'redo' }), 'session.nothingToRedo'));
  // A new change drops what could be made again.
  send({ type: 'undo' });
  send({ type: 'appearance', changes: [['z', { hidden: true }]] });
  assert.equal(s.stacks.redo, null);
  assert.ok(isRefusal(session.command('a', { type: 'redo' }), 'session.nothingToRedo'));
});

test('settings: changes by key, removal, meshing again, undone', () => {
  const { send, s, types, session } = one();
  assert.ok(isRefusal(session.command('a', { type: 'settings', changes: { profile: 'fine' }, mesh: true }),
    'session.nothingOpen'));
  assert.deepEqual([...s.settings], []);
  send({ type: 'settings', changes: { profile: 'medium', heal: true } });
  const o = send({ type: 'open', source: 'f.step' });
  assert.deepEqual(o.effects, [{ start: 1, kind: 'open', by: ann, source: 'f.step' }]);
  session.report(1, { type: 'scene', parts: 2 });
  session.end(1, 'done');
  const r = send({ type: 'settings', changes: { profile: 'fine', heal: true, timeout: 5 }, mesh: true });
  assert.deepEqual(types(r), ['settings', 'began']);
  assert.deepEqual(r.events[0]!.type === 'settings' && r.events[0]!.changes, { profile: 'fine', timeout: 5 });
  assert.deepEqual(r.effects, [{ start: 2, kind: 'mesh', by: ann }]);
  assert.deepEqual(s.work, { id: 2, kind: 'mesh' });
  // Undone while it meshes: that work stopped, the old values back (the new key gone), meshed again.
  const u = send({ type: 'undo' });
  assert.deepEqual(types(u), ['ended', 'settings', 'began']);
  assert.deepEqual(u.effects, [{ stop: 2 }, { start: 3, kind: 'mesh', by: ann }]);
  assert.deepEqual(Object.fromEntries(s.settings), { profile: 'medium', heal: true });
  // A setting removed, and back.
  send({ type: 'settings', changes: { heal: null } });
  assert.deepEqual(Object.fromEntries(s.settings), { profile: 'medium' });
  send({ type: 'undo' });
  assert.deepEqual(Object.fromEntries(s.settings), { profile: 'medium', heal: true });
  // Mesh again alone, nothing changed: no settings event, no undo step.
  const before = s.stacks.undo;
  assert.deepEqual(types(send({ type: 'settings', changes: { heal: true }, mesh: true })), ['ended', 'began']);
  assert.equal(s.stacks.undo, before);
});

test('open: the scene, overrides and selection replaced; undone, they come back; the scene\'s own hiding', () => {
  const { send, s, session, types } = one();
  send({ type: 'open', source: 'one.step' });
  session.report(1, { type: 'scene', n: 1, overrides: [['hid', { hidden: true }]] });
  session.report(1, { type: 'mesh', part: 0, hash: 'm0' });
  session.report(1, { type: 'done', diagnostics: [] });
  session.end(1, 'done');
  assert.deepEqual([...s.overrides], [['hid', { hidden: true }]]);
  send({ type: 'appearance', changes: [['hid', null], ['x', { alpha: 0.3 }]] });
  send({ type: 'select', mode: 'set', paths: ['x'] });
  const o = send({ type: 'open', source: 'two.step' });
  assert.deepEqual(types(o), ['opened', 'began']);
  assert.equal(s.source, 'two.step');
  assert.deepEqual([[...s.overrides], [...s.selection], s.scene, [...s.parts], s.done], [[], [], undefined, [],
    undefined]);
  session.report(2, { type: 'scene', n: 2 });
  // Undone before it ended: stopped, the first source opening again with its overrides and selection as they were.
  const u = send({ type: 'undo' });
  assert.deepEqual(types(u), ['ended', 'opened', 'began']);
  assert.deepEqual(u.effects, [{ stop: 2 }, { start: 3, kind: 'open', by: ann, source: 'one.step' }]);
  assert.deepEqual([...s.overrides], [['x', { alpha: 0.3 }]]);
  assert.deepEqual([...s.selection], ['x']);
  assert.equal(s.scene, undefined);
  // Its scene's own hiding doesn't come back over what the user had set.
  session.report(3, { type: 'scene', n: 1, overrides: [['hid', { hidden: true }]] });
  assert.deepEqual([...s.overrides], [['x', { alpha: 0.3 }]]);
  // The stopped work's late words count for nothing.
  assert.deepEqual(session.report(2, { type: 'mesh', part: 0, hash: 'late' }), []);
  assert.deepEqual(session.end(2, 'done'), []);
  assert.deepEqual([...s.parts], []);
  // The first open undone: nothing open.
  send({ type: 'undo' });
  const c = send({ type: 'undo' });
  assert.deepEqual(types(c), ['ended', 'closed']);
  assert.equal(s.source, undefined);
  assert.equal(s.work, undefined);
  assert.ok(isRefusal(session.command('a', { type: 'undo' }), 'session.nothingToUndo'));
  // Made again: the first source, fresh.
  const r = send({ type: 'redo' });
  assert.deepEqual(r.effects, [{ start: 4, kind: 'open', by: ann, source: 'one.step' }]);
  assert.deepEqual([...s.overrides], []);
});

test('work: what it says kept per part, the latest of each kind; ended', () => {
  const { send, s, session } = one();
  send({ type: 'open', source: 'f' });
  session.report(1, { type: 'importing', phase: 'parse' });
  session.report(1, { type: 'scene', n: 3 });
  session.report(1, { type: 'healing', parts: [0, 1, 2] });
  session.report(1, { type: 'healed', part: 1 });
  session.report(1, { type: 'mesh', part: 1, hash: 'a' });
  session.report(1, { type: 'files', part: 2, drawn: 0 });
  session.report(1, { type: 'edges', part: 2, hash: 'e' });
  session.report(1, { type: 'held', part: 1 });
  assert.deepEqual([...s.healing], [0, 2]);
  assert.deepEqual([...s.parts].map(([p, k]) => [p, [...k.values()]]), [
    [1, [{ type: 'held', part: 1 }]],
    [2, [{ type: 'files', part: 2, drawn: 0 }, { type: 'edges', part: 2, hash: 'e' }]]]);
  session.report(1, { type: 'files', part: 2, drawn: 1 });
  assert.deepEqual([...s.parts.get(2)!.values()].map((e) => e.type), ['edges', 'files']);
  session.report(1, { type: 'done', diagnostics: ['d'] });
  const e = session.end(1, 'done', { ms: 5 });
  assert.deepEqual(e.map((x) => x.type === 'ended' && [x.work, x.outcome, x.detail]), [[1, 'done', { ms: 5 }]]);
  assert.equal(s.work, undefined);
  assert.deepEqual(s.done, { type: 'done', diagnostics: ['d'] });
  // An export leaves the end's words standing.
  session.end(send({ type: 'export', request: 1 }).effects.flatMap((e) => ('start' in e ? [e.start] : []))[0]!, 'done');
  assert.deepEqual(s.done, { type: 'done', diagnostics: ['d'] });
  // What work of another number says isn't kept.
  applyEvent(s, { type: 'work', work: 99, event: { type: 'mesh', part: 7, hash: 'stray' } });
  assert.equal(s.parts.has(7), false);
  // Meshing again: the parts stay till their new meshes come, the end's words go.
  send({ type: 'mesh' });
  assert.equal(s.done, undefined);
  assert.equal(s.parts.size, 2);
});

test('refusals, by code and data; a refused command changes nothing', () => {
  const { send, session, s } = one();
  const refused = (cmd: unknown, client = 'a') => {
    const before = [dump(s), session.seq];
    const r = session.command(client, cmd);
    assert.ok(isRefusal(r), JSON.stringify(cmd));
    assert.deepEqual([dump(s), session.seq], before);
    return [r.code, r.data];
  };
  assert.deepEqual(refused({ type: 'mesh' }), ['session.nothingOpen', { command: 'mesh' }]);
  assert.deepEqual(refused({ type: 'export', request: {} }), ['session.nothingOpen', { command: 'export' }]);
  assert.deepEqual(refused({ type: 'detect', request: {} }), ['session.nothingOpen', { command: 'detect' }]);
  assert.deepEqual(refused({ type: 'appearance', changes: [['p', { hidden: true }]] }),
    ['session.nothingOpen', { command: 'appearance' }]);
  assert.deepEqual(refused({ type: 'select', mode: 'add', paths: ['p'] }),
    ['session.nothingOpen', { command: 'select' }]);
  assert.deepEqual(refused({ type: 'cancel' }), ['session.noWork', {}]);
  assert.deepEqual(refused({ type: 'undo' }), ['session.nothingToUndo', {}]);
  assert.deepEqual(refused({ type: 'mesh' }, 'nobody'), ['session.unknownClient', { client: 'nobody' }]);
  send({ type: 'open', source: 'f' });
  assert.deepEqual(refused({ type: 'export', request: {} }), ['session.busy', { command: 'export', work: 'open' }]);
  assert.deepEqual(refused({ type: 'detect', request: {} }), ['session.busy', { command: 'detect', work: 'open' }]);
  session.report(1, { type: 'scene' });
  session.end(1, 'done');
  send({ type: 'settings', changes: { p: 1 }, mesh: true });
  session.end(2, 'done');
  const x = send({ type: 'export', request: { format: 'glb' } });
  assert.deepEqual(x.effects, [{ start: 3, kind: 'export', by: ann, request: { format: 'glb' } }]);
  // During an export: nothing takes its place, not even an undo that would; what runs beside it does.
  assert.deepEqual(refused({ type: 'open', source: 'g' }), ['session.busy', { command: 'open', work: 'export' }]);
  assert.deepEqual(refused({ type: 'mesh' }), ['session.busy', { command: 'mesh', work: 'export' }]);
  assert.deepEqual(refused({ type: 'settings', changes: { p: 2 }, mesh: true }),
    ['session.busy', { command: 'settings', work: 'export' }]);
  assert.deepEqual(refused({ type: 'undo' }), ['session.busy', { command: 'undo', work: 'export' }]);
  assert.equal(s.stacks.undo, 'settings');
  send({ type: 'appearance', changes: [['n', { hidden: true }]] });
  send({ type: 'undo' });
  assert.deepEqual(send({ type: 'cancel' }).effects, [{ stop: 3 }]);
  assert.equal(s.work, undefined);
  assert.ok(isRefusal(session.join({ client: 'a', user: 'x' }), 'session.clientTaken'));
});

test('malformed commands, by the field that is wrong', () => {
  const at = (v: unknown) => {
    const r = parseCommand(v);
    return isRefusal(r, 'session.malformed') ? r.data.at : 'accepted';
  };
  assert.equal(at(null), 'command');
  assert.equal(at([]), 'command');
  assert.equal(at({ type: 'fly' }), 'type');
  assert.equal(at({ type: 'open' }), 'source');
  assert.equal(at({ type: 'open', source: { n: NaN } }), 'source');
  assert.equal(at({ type: 'open', source: new Date(0) }), 'source');
  assert.equal(at({ type: 'settings', changes: [1] }), 'changes');
  assert.equal(at({ type: 'settings', changes: {}, mesh: 1 }), 'mesh');
  assert.equal(at({ type: 'appearance', changes: [['p']] }), 'changes');
  assert.equal(at({ type: 'appearance', changes: [[1, null]] }), 'changes');
  assert.equal(at({ type: 'appearance', changes: [['p', null, 1]] }), 'changes');
  assert.equal(at({ type: 'appearance', changes: [['p', 'hidden']] }), 'changes');
  assert.equal(at({ type: 'appearance', changes: [], selection: [1] }), 'selection');
  assert.equal(at({ type: 'select', mode: 'toggle', paths: [] }), 'mode');
  assert.equal(at({ type: 'select', mode: 'add', paths: 'p' }), 'paths');
  assert.equal(at({ type: 'detection' }), 'values');
  assert.equal(at({ type: 'export' }), 'request');
  let deep: Json = 1;
  for (let i = 0; i < 40; i++) deep = [deep];
  assert.equal(at({ type: 'open', source: deep }), 'source');
  // Only its own fields are kept.
  assert.deepEqual(parseCommand({ type: 'select', mode: 'add', paths: ['p'], seq: 9 }),
    { type: 'select', mode: 'add', paths: ['p'] });
  assert.deepEqual(parseCommand({ type: 'undo', by: 'x' }), { type: 'undo' });
});

test('the refusals\' words', () => {
  assert.equal(refusal('session.busy', { command: 'open', work: 'export' }).message,
    'open: not while an export is under way');
  assert.equal(refusal('session.malformed', { at: 'paths' }).message, 'not a command: paths');
  assert.equal(REFUSAL_MESSAGES['session.nothingOpen']({ command: 'mesh' }), 'mesh: nothing is open');
});

test('meshing again before the scene has come opens the source again; detection\'s values', () => {
  const { send, s, types } = one();
  send({ type: 'open', source: 'f' });
  const r = send({ type: 'mesh' });
  assert.deepEqual(types(r), ['ended', 'began']);
  assert.deepEqual(r.effects, [{ stop: 1 }, { start: 2, kind: 'open', by: ann, source: 'f' }]);
  assert.deepEqual(send({ type: 'settings', changes: { p: 1 }, mesh: true }).effects,
    [{ stop: 2 }, { start: 3, kind: 'open', by: ann, source: 'f' }]);
  send({ type: 'detection', values: { angle: 30 } });
  const undo = s.stacks.undo;
  send({ type: 'undo' });
  assert.equal(s.detection, null);
  send({ type: 'redo' });
  // The same values again: nothing, and no undo step.
  assert.deepEqual(send({ type: 'detection', values: { angle: 30 } }).events, []);
  assert.equal(s.stacks.undo, undo);
  send({ type: 'undo' });
  assert.equal(s.detection, null);
});

test('the stacks say the event that last made or undid their top change, the change\'s own event', () => {
  const { send, s } = one();
  const at = () => [s.stacks.undoAt, s.stacks.redoAt];
  // (The join is event 1.)
  assert.deepEqual(at(), [0, 0]);
  // opened 2, began 3.
  send({ type: 'open', source: 'f' });
  assert.deepEqual(at(), [2, 0]);
  send({ type: 'appearance', changes: [['p', { hidden: true }]] });
  assert.deepEqual(at(), [4, 0]);
  // A second change of the same kind: the kinds as they were, the number its own.
  send({ type: 'appearance', changes: [['q', { hidden: true }]] });
  assert.deepEqual([s.stacks.undo, ...at()], ['appearance', 5, 0]);
  send({ type: 'settings', changes: { p: 1 } });
  assert.deepEqual(at(), [6, 0]);
  send({ type: 'undo' });
  assert.deepEqual(at(), [5, 7]);
  send({ type: 'undo' });
  assert.deepEqual(at(), [4, 8]);
  // Made again: the redo's event, not the change's first.
  send({ type: 'redo' });
  assert.deepEqual(at(), [9, 7]);
  send({ type: 'undo' });
  send({ type: 'undo' });
  assert.deepEqual(at(), [2, 11]);
  // The open undone, its work still under way: stopped (12), then closed (13), which is the change's.
  const r = send({ type: 'undo' });
  assert.deepEqual(r.events.map((e) => [e.type, e.seq]), [['ended', 12], ['closed', 13]]);
  assert.deepEqual(at(), [0, 13]);
});

test('a host that can\'t undo an open: both stacks emptied by one', () => {
  const { send, s, session } = one({ undoOpen: false });
  send({ type: 'settings', changes: { p: 1 } });
  send({ type: 'open', source: 'f' });
  assert.deepEqual(kinds(s.stacks), { undo: null, redo: null });
  assert.ok(isRefusal(session.command('a', { type: 'undo' }), 'session.nothingToUndo'));
  send({ type: 'appearance', changes: [['p', { hidden: true }]] });
  send({ type: 'undo' });
  assert.deepEqual(kinds(s.stacks), { undo: null, redo: 'appearance' });
  send({ type: 'open', source: 'g' });
  assert.deepEqual(kinds(s.stacks), { undo: null, redo: null });
  assert.ok(isRefusal(session.command('a', { type: 'redo' }), 'session.nothingToRedo'));
});

test('a host with no empty state: the first open isn\'t undone and empties the stacks, later opens are', () => {
  const { send, s, session } = one({ undoFirstOpen: false });
  send({ type: 'settings', changes: { p: 1 } });
  send({ type: 'open', source: 'f' });
  assert.deepEqual(kinds(s.stacks), { undo: null, redo: null });
  assert.ok(isRefusal(session.command('a', { type: 'undo' }), 'session.nothingToUndo'));
  send({ type: 'appearance', changes: [['p', { hidden: true }]] });
  send({ type: 'open', source: 'g' });
  assert.deepEqual(kinds(s.stacks), { undo: 'open', redo: null });
  const back = send({ type: 'undo' }).events.find((e) => e.type === 'opened');
  assert.ok(back && back.type === 'opened');
  assert.equal(back.source, 'f');
  assert.deepEqual(back.restore, { overrides: [['p', { hidden: true }]], selection: [] });
  assert.equal(s.source, 'f');
  // (Past the appearance change, nothing: the first open stays.)
  send({ type: 'undo' });
  assert.deepEqual(kinds(s.stacks), { undo: null, redo: 'appearance' });
  assert.equal(s.source, 'f');
  // (With the default, the first open is undone: its work still under way stopped, the session closed.)
  const all = one();
  all.send({ type: 'open', source: 'f' });
  assert.deepEqual(all.types(all.send({ type: 'undo' })), ['ended', 'closed']);
});

test('the host\'s check of a source: its refusal, nothing changed; not asked again by an undo', () => {
  const asked: unknown[] = [];
  const { send, s, session } = one({ checkOpen: (source: unknown) => {
    asked.push(source);
    return source === 'bad' ? { code: 'host.badPath', data: { path: 'bad' }, message: 'no such file' } : undefined;
  } });
  send({ type: 'open', source: 'good' });
  const before = [dump(s), session.seq];
  const r = session.command('a', { type: 'open', source: 'bad' });
  assert.ok(isRefused(r) && !isRefusal(r));
  assert.deepEqual([r.code, r.data], ['host.badPath', { path: 'bad' }]);
  // (The work under way goes on.)
  assert.deepEqual([dump(s), session.seq], before);
  assert.deepEqual(s.work, { id: 1, kind: 'open' });
  send({ type: 'open', source: 'other' });
  send({ type: 'undo' });
  assert.deepEqual(asked, ['good', 'bad', 'other']);
  assert.ok(!isRefused(send({ type: 'redo' })) && isRefused(session.command('a', { type: 'fly' })));
});

test('the host\'s check of settings: its refusal, nothing changed nor meshed; not asked again by an undo', () => {
  const asked: unknown[] = [];
  const { send, s, session } = one({ checkSettings: (changes: Record<string, unknown>) => {
    asked.push(changes);
    return 'workers' in changes ? { code: 'host.ownSetting', data: { setting: 'workers' }, message: 'the host\'s' }
      : undefined;
  } });
  send({ type: 'open', source: 'f' });
  send({ type: 'settings', changes: { linear: 0.1 } });
  const before = [dump(s), session.seq];
  // (Refused whole: the setting it could have changed isn't, and nothing is meshed again or pushed to undo.)
  for (const changes of [{ workers: 3 }, { linear: 0.2, workers: 3 }]) {
    const r = session.command('a', { type: 'settings', changes, mesh: true });
    assert.ok(isRefused(r) && !isRefusal(r));
    assert.deepEqual([r.code, r.data], ['host.ownSetting', { setting: 'workers' }]);
    assert.deepEqual([dump(s), session.seq], before);
  }
  assert.equal(s.settings.get('linear'), 0.1);
  // (Named though unchanged: asked all the same. An undo sets the earlier value without asking.)
  assert.ok(!isRefused(send({ type: 'settings', changes: { linear: 0.1 } })));
  send({ type: 'undo' });
  assert.equal(s.settings.get('linear') ?? null, null);
  assert.deepEqual(asked, [{ linear: 0.1 }, { workers: 3 }, { linear: 0.2, workers: 3 }, { linear: 0.1 }]);
});

test('the settings a session starts with: there for who joins, not undone', () => {
  const session = new Session({ settings: { linear: 0.1, heal: true, none: null }, detection: { angle: 30 } });
  const first = session.join({ client: 'a', user: 'ann' });
  if (isRefused(first)) throw new Error(first.code);
  assert.deepEqual(first.joiner.events.filter((e) => e.type === 'settings').map((e) =>
    e.type === 'settings' && e.changes),
    [{ heal: true, linear: 0.1 }]);
  assert.ok(isRefusal(session.command('a', { type: 'undo' }), 'session.nothingToUndo'));
  const r = session.command('a', { type: 'settings', changes: { linear: 0.1, heal: false } });
  assert.ok(!isRefused(r));
  assert.deepEqual(r.events.map((e) => e.type === 'settings' && e.changes), [{ heal: false }]);
  session.command('a', { type: 'undo' });
  assert.deepEqual([...session.shared.settings].sort(), [['heal', true], ['linear', 0.1]]);
  assert.deepEqual(first.joiner.events.filter((e) => e.type === 'detection'),
    [{ type: 'detection', values: { angle: 30 } }]);
  const same = session.command('a', { type: 'detection', values: { angle: 30 } });
  assert.ok(!isRefused(same) && same.events.length === 0);
  session.command('a', { type: 'detection', values: { angle: 40 } });
  session.command('a', { type: 'undo' });
  assert.deepEqual(session.shared.detection, { angle: 30 });
});

test('the undo stack keeps its newest', () => {
  const { send, s, session } = one({ undoDepth: 2 });
  for (const v of [1, 2, 3]) send({ type: 'detection', values: v });
  send({ type: 'undo' });
  send({ type: 'undo' });
  assert.equal(s.detection, 1);
  assert.ok(isRefusal(session.command('a', { type: 'undo' }), 'session.nothingToUndo'));
});

test('selection: set, add, remove, in the order selected; no event where nothing changes', () => {
  const { send, s } = one();
  send({ type: 'open', source: 'f' });
  send({ type: 'select', mode: 'set', paths: ['b', 'a'] });
  send({ type: 'select', mode: 'add', paths: ['c', 'b'] });
  assert.deepEqual([...s.selection], ['b', 'a', 'c']);
  assert.deepEqual(send({ type: 'select', mode: 'add', paths: ['a'] }).events, []);
  assert.deepEqual(send({ type: 'select', mode: 'remove', paths: ['z'] }).events, []);
  assert.deepEqual(send({ type: 'select', mode: 'set', paths: ['b', 'a', 'c'] }).events, []);
  send({ type: 'select', mode: 'remove', paths: ['a', 'z'] });
  assert.deepEqual([...s.selection], ['b', 'c']);
  assert.equal(send({ type: 'select', mode: 'set', paths: ['c', 'b'] }).events.length, 1);
  assert.deepEqual([...s.selection], ['c', 'b']);
});

/** A small deterministic generator. */
function random(seed: number) {
  let x = seed;
  return (n: number) => {
    x = x + 0x6d2b79f5 | 0;
    let t = Math.imul(x ^ x >>> 15, 1 | x);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) % n;
  };
}

test('a client joining at any point holds what one that saw every event holds', () => {
  for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
    const rnd = random(seed), session = new Session({ digestEvery: 3 });
    const replicas = new Map<string, Replica>();
    let joins = 0, events = 0, works = 0;
    const send = (evs: SessionEvent[]) => {
      events += evs.length;
      for (const ev of evs) for (const r of replicas.values()) assert.equal(r.apply(ev), 'ok');
    };
    const join = () => {
      const client = `c${joins++}`, j = session.join({ client, user: `u${joins % 2}` });
      assert.ok(!isRefusal(j));
      send(j.events);
      const r = new Replica();
      r.join(j.joiner);
      // (What it's sent grows with the scene, not with the session's age: bounded here by the parts.)
      assert.ok(j.joiner.events.length <= 12 + 3 * 5 + replicas.size + 1, `${j.joiner.events.length}`);
      replicas.set(client, r);
    };
    join();
    const paths = ['a', 'a/b', 'a/c', 'd', 'd/e'];
    for (let step = 0; step < 400; step++) {
      const clients = [...replicas.keys()], client = clients[rnd(clients.length)]!;
      const path = () => paths[rnd(paths.length)]!;
      const k = rnd(20);
      let cmd: Command | undefined;
      if (k === 0) cmd = { type: 'open', source: `f${rnd(3)}` };
      else if (k < 4) {
        cmd = { type: 'appearance', changes: [[path(), rnd(3) ? { hidden: !!rnd(2), alpha: rnd(3) } : null],
          [path(), rnd(2) ? { hidden: true } : null]], ...(rnd(3) ? {} : { selection: rnd(2) ? [] : [path()] }) };
      } else if (k < 7) {
        cmd = { type: 'select', mode: (['set', 'add', 'remove'] as const)[rnd(3)]!, paths: [path(), path()] };
      }
      else if (k < 9) cmd = { type: 'settings', changes: { p: rnd(3), q: rnd(2) ? rnd(2) : null }, mesh: !rnd(2) };
      else if (k === 9) cmd = { type: 'mesh' };
      else if (k === 10) cmd = { type: 'cancel' };
      else if (k === 11) cmd = { type: 'detection', values: { angle: rnd(3) } };
      else if (k === 12) cmd = { type: rnd(2) ? 'detect' : 'export', request: { n: rnd(2) } };
      else if (k < 15) cmd = { type: 'undo' };
      else if (k === 15) cmd = { type: 'redo' };
      else if (k === 16) {
        if (rnd(3)) join();
        else if (replicas.size > 1) {
          replicas.delete(client);
          send(session.leave(client));
        }
      } else {
        // The work says something, or ends.
        const w = session.shared.work;
        if (w) {
          const part = rnd(5), say = rnd(9);
          works++;
          send(say === 0 ? session.end(w.id, rnd(4) ? 'done' : 'failed')
            : session.report(w.id, say === 1 ? { type: 'scene', n: step, overrides: [[path(), { hidden: true }]] }
              : say === 2 ? { type: 'healing', parts: [0, 1, 2, 3, 4].filter(() => rnd(2)) }
                : say === 3 ? { type: 'healed', part } : say === 4 ? { type: 'done', n: step }
                  : say === 5 ? { type: 'importing', n: step }
                    : { type: (['mesh', 'held', 'files', 'edges'] as const)[rnd(4)]!, part, n: step }));
        }
      }
      if (cmd) {
        const r = session.command(client, cmd);
        if (!isRefused(r)) send(r.events);
      }
      const want = dump(session.shared), sum = digest(session.shared);
      for (const [name, r] of replicas) {
        assert.deepEqual(dump(r.shared), want, `seed ${seed} step ${step} ${name}`);
        assert.equal(digest(r.shared), sum);
        assert.equal(r.seq, session.seq);
      }
    }
    // (The script did reach its cases.)
    assert.ok(joins > 3 && events > 200 && works > 20, `${joins} ${events} ${works}`);
  }
});

test('a replica tells a gap and a state that differs', () => {
  const session = new Session({ digestEvery: 1 }), j = session.join({ client: 'a', user: 'u' });
  assert.ok(!isRefusal(j));
  const r = new Replica();
  r.join(j.joiner);
  const evs = (cmd: Command) => (session.command('a', cmd) as Accepted).events;
  for (const ev of evs({ type: 'open', source: 'f' })) assert.equal(r.apply(ev), 'ok');
  const [e1] = evs({ type: 'select', mode: 'set', paths: ['p'] });
  const [e2] = evs({ type: 'select', mode: 'add', paths: ['q'] });
  assert.equal(r.apply(e2!), 'gap');
  assert.deepEqual([...r.shared.selection], []);
  assert.equal(r.apply(e1!), 'ok');
  assert.equal(r.apply(e1!), 'gap');
  r.shared.selection.add('stray');
  assert.equal(r.apply(e2!), 'diverged');
});

test('the digest tells states apart, whatever order their maps were filled in', () => {
  const state = (edit: (s: Shared) => void) => {
    const { session, send } = one();
    send({ type: 'open', source: { files: ['f'] } });
    session.report(1, { type: 'scene', n: 1 });
    session.report(1, { type: 'mesh', part: 3, hash: 'x' });
    send({ type: 'appearance', changes: [['a', { hidden: true }], ['b', { alpha: 0.5 }]] });
    send({ type: 'settings', changes: { p: 1, q: 2 } });
    send({ type: 'select', mode: 'set', paths: ['a', 'b'] });
    edit(session.shared);
    return digest(session.shared);
  };
  const base = state(() => {});
  assert.match(base, /^[0-9a-f]{16}$/);
  assert.equal(state((s) => { const o = s.overrides.get('a')!; s.overrides.delete('a'); s.overrides.set('a', o); }),
    base);
  assert.equal(state((s) => { s.settings.delete('p'); s.settings.set('p', 1); }), base);
  const edits: ((s: Shared) => void)[] = [
    (s) => { s.source = { files: ['g'] }; }, (s) => { s.restored = true; }, (s) => { s.settings.set('p', 2); },
    (s) => { s.settings.delete('q'); }, (s) => { s.detection = 1; }, (s) => { s.overrides.delete('b'); },
    (s) => { s.overrides.set('a', { hidden: false }); }, (s) => { s.overrides.set('ab', {}); },
    (s) => { s.selection.delete('a'); s.selection.add('a'); }, (s) => { s.selection.add('c'); },
    (s) => { s.work = undefined; }, (s) => { s.work!.kind = 'mesh'; }, (s) => { s.scene = { type: 'scene', n: 2 }; },
    (s) => { s.healing.add(1); }, (s) => { s.parts.get(3)!.set('mesh', { type: 'mesh', part: 3, hash: 'y' }); },
    (s) => { s.parts.set(4, s.parts.get(3)!); s.parts.delete(3); }, (s) => { s.done = { type: 'done' }; },
    (s) => { s.stacks.redo = 'open'; }, (s) => { s.clients.set('b', 'u'); }, (s) => { s.clients.set('a', 'bob'); },
  ];
  // (Pieces don't run together: two paths aren't one.)
  edits.push((x) => { x.selection.clear(); x.selection.add('xy'); },
    (x) => { x.selection.clear(); x.selection.add('x'); x.selection.add('y'); });
  const seen = new Set([base]);
  for (const [i, edit] of edits.entries()) {
    const d = state(edit);
    assert.ok(!seen.has(d), `edit ${i}`);
    seen.add(d);
  }
});

test('sources: the one open and each an undo or redo would open, gone once nothing can open them', () => {
  const { session, send } = one();
  const names = () => session.sources().map((x) => (x as { f: string }).f).sort();
  assert.deepEqual(names(), []);
  send({ type: 'open', source: { f: 'p' } });
  assert.deepEqual([...new Set(names())], ['p']);
  send({ type: 'open', source: { f: 'q' } });
  assert.deepEqual([...new Set(names())], ['p', 'q']);
  // Undone: q is what a redo would open, p is open.
  send({ type: 'undo' });
  assert.deepEqual([...new Set(names())], ['p', 'q']);
  // A new open drops the redo: nothing opens q again.
  send({ type: 'open', source: { f: 'r' } });
  assert.deepEqual([...new Set(names())], ['p', 'r']);
  // Undone to nothing open: both still to be had, by a redo.
  send({ type: 'undo' });
  send({ type: 'undo' });
  assert.equal(session.shared.source, undefined);
  assert.deepEqual([...new Set(names())], ['p', 'r']);
  // The stack keeping one entry: p is named only as what undoing q's open brings back.
  const short = one({ undoDepth: 1 });
  short.send({ type: 'open', source: { f: 'p' } });
  short.send({ type: 'open', source: { f: 'q' } });
  assert.deepEqual(short.session.sources().map((x) => (x as { f: string }).f).sort(), ['p', 'q', 'q']);
  // A host that can't undo an open keeps only the one open.
  const flat = one({ undoOpen: false });
  flat.send({ type: 'open', source: { f: 'p' } });
  flat.send({ type: 'open', source: { f: 'q' } });
  assert.deepEqual(flat.session.sources(), [{ f: 'q' }]);
});
