import assert from 'node:assert/strict';
import { test } from 'node:test';
import { digest, Session, type Command, type Json, type ServerMessage, type SessionEvent }
  from '@ncotb/kerne-session';
import { connectedText, RemoteSession } from '../src/remote-session.ts';

/** A real session as the server, one page joined to it through a link whose messages the test passes by hand. */
function served(settings: Record<string, Json> = {}) {
  const session = new Session({ digestEvery: 1, settings });
  const written: string[] = [];
  let again = 0;
  const page = new RemoteSession({ write: (t) => written.push(t), again: () => { again++; } });
  const told: SessionEvent[] = [], states: string[] = [], refused: [number, string][] = [];
  let joins = 0;
  const same: boolean[] = [];
  page.onEvent = (ev) => told.push(ev);
  page.onState = (s) => states.push(s);
  page.onJoined = (_shared, sameScene) => { joins++; same.push(sameScene); };
  page.onRefused = (id, r) => refused.push([id, r.code]);
  const give = (m: ServerMessage) => page.message(JSON.stringify(m));
  const welcome = (client: string) => {
    const j = session.join({ client, user: 'ann' });
    if ('code' in j) throw new Error(j.code);
    give({ type: 'welcome', client, user: 'ann', seq: j.joiner.seq, events: j.joiner.events });
  };
  /** The page's written commands taken by the server, its answers given back; the events made. */
  const serve = (client: string): SessionEvent[] => {
    const out: SessionEvent[] = [];
    for (const t of written.splice(0)) {
      const m = JSON.parse(t) as { id: number; command: Command };
      const r = session.command(client, m.command);
      if ('code' in r) give({ type: 'refused', id: m.id, refusal: r });
      else {
        for (const event of r.events) { out.push(event); give({ type: 'event', event }); }
        give({ type: 'taken', id: m.id });
      }
    }
    return out;
  };
  return { session, page, written, told, states, refused, give, welcome, serve, same, joins: () => joins,
    again: () => again };
}

test('a session\'s client: nothing sent before the welcome; then in step with the server, event by event', () => {
  const t = served();
  assert.equal(t.page.state, 'joining');
  assert.equal(t.page.send({ type: 'open', source: 'f' }), false);
  assert.equal(t.written.length, 0);
  t.welcome('a');
  assert.deepEqual([t.page.state, t.page.client, t.page.user, t.joins(), t.page.seq], ['live', 'a', 'ann', 1, 1]);
  // Commands numbered from 1, each event told as it's applied, the state the server's.
  assert.equal(t.page.post({ type: 'open', source: 'f' }), 1);
  assert.equal(t.page.post({ type: 'appearance', changes: [['p', { hidden: true }]] }), 2);
  assert.equal(t.page.shared.source, undefined);
  const events = t.serve('a');
  assert.deepEqual(t.told, events);
  assert.deepEqual([t.page.shared.source, [...t.page.shared.overrides], t.page.seq],
    ['f', [['p', { hidden: true }]], t.session.seq]);
  assert.equal(digest(t.page.shared), digest(t.session.shared));
  // A refusal names the command's number; nothing changes.
  const id = t.page.post({ type: 'redo' });
  t.serve('a');
  assert.deepEqual(t.refused, [[id, 'session.nothingToRedo']]);
  assert.equal(t.again(), 0);
});

test('a session\'s client: an event out of place or a state that differs joins again, deaf till the welcome', () => {
  const t = served();
  t.welcome('a');
  t.page.post({ type: 'open', source: 'f' });
  const [opened] = t.serve('a');
  t.page.post({ type: 'appearance', changes: [['gone', { hidden: true }]] });
  const [began] = t.serve('a');
  assert.ok(opened && began);
  const before = t.told.length;
  // The next but one: not applied, not told, the connection asked for again.
  t.give({ type: 'event', event: { ...began, seq: began.seq + 2 } });
  assert.deepEqual([t.told.length, t.again(), t.page.state, t.page.seq], [before, 1, 'joining', began.seq]);
  // What's still on its way is dropped, and nothing is sent, till the welcome.
  t.give({ type: 'event', event: { ...began, seq: began.seq + 1 } });
  assert.equal(t.page.seq, began.seq);
  assert.equal(t.page.send({ type: 'undo' }), false);
  // (While it's away, another client takes back the override this page still holds: the join starts from nothing.)
  t.session.leave('a');
  t.session.join({ client: 'b', user: 'bob' });
  t.session.command('b', { type: 'appearance', changes: [['gone', null]] });
  t.welcome('a');
  assert.deepEqual([t.page.state, t.joins(), t.page.seq, t.page.shared.source, [...t.page.shared.overrides]],
    ['live', 2, t.session.seq, 'f', []]);
  assert.equal(digest(t.page.shared), digest(t.session.shared));
  // A digest that isn't the state's: told (it was applied), and joined again.
  t.page.post({ type: 'appearance', changes: [['p', { hidden: true }]] });
  const out: SessionEvent[] = [];
  for (const w of t.written.splice(0)) {
    const r = t.session.command('a', (JSON.parse(w) as { command: Command }).command);
    if (!('code' in r)) out.push(...r.events);
  }
  const marked = out.find((e) => e.digest !== undefined);
  assert.ok(marked, 'an event with a digest');
  for (const event of out) t.give({ type: 'event', event: event === marked ? { ...event, digest: 'x' } : event });
  assert.deepEqual([t.again(), t.page.state, t.told.includes(marked) || t.told.some((e) => e.seq === marked.seq)],
    [2, 'joining', true]);
});

test('a session\'s client: told of silence, the connection is lost; heard again, live', () => {
  const t = served();
  t.welcome('a');
  t.page.silent();
  assert.equal(t.page.state, 'lost');
  assert.equal(t.page.send({ type: 'open', source: 'f' }), false);
  // A beat: live again.
  t.give({ type: 'beat' });
  assert.equal(t.page.state, 'live');
  assert.equal(t.page.send({ type: 'open', source: 'f' }), true);
  // The connection closed: lost, till a welcome.
  t.page.closed();
  assert.deepEqual(t.states, ['live', 'lost', 'live', 'lost']);
  t.session.leave('a');
  t.welcome('a');
  assert.equal(t.page.state, 'live');
  // Joining isn't lost by silence: there's nothing to be in step with yet.
  const fresh = served();
  fresh.page.silent();
  assert.equal(fresh.page.state, 'joining');
});

test('a session\'s client: the settings as they stand, what differs sent as one change', () => {
  const t = served({ profile: 'medium', heal: false });
  t.welcome('a');
  // (`cache` isn't a setting of the session's: the page's own, never sent.)
  t.page.settings({ profile: 'fine', heal: true, cache: true });
  t.serve('a');
  assert.deepEqual(Object.fromEntries(t.page.shared.settings), { profile: 'fine', heal: true });
  // Only what differs is sent; nothing where nothing does.
  t.page.settings({ profile: 'fine', heal: false });
  assert.deepEqual(t.written.map((w) => (JSON.parse(w) as { command: unknown }).command),
    [{ type: 'settings', changes: { heal: false } }]);
  t.serve('a');
  t.page.settings({ profile: 'fine', heal: false });
  assert.equal(t.written.length, 0);
});

test('a session\'s client: a join starts from nothing, so what the session no longer has is gone', () => {
  const t = served();
  t.welcome('a');
  t.page.post({ type: 'open', source: 'f' });
  t.serve('a');
  assert.equal(t.page.shared.source, 'f');
  // While it's away, another client undoes the open: nothing is open, which no event of the join says.
  t.page.closed();
  t.session.leave('a');
  t.session.join({ client: 'b', user: 'bob' });
  t.session.command('b', { type: 'undo' });
  assert.equal(t.session.shared.source, undefined);
  t.welcome('a');
  assert.equal(t.page.shared.source, undefined);
  assert.equal(digest(t.page.shared), digest(t.session.shared));
});

test('connectedText: how many are connected, and who where they are several users', () => {
  assert.equal(connectedText(new Map([['a', 'u']])), '1 connected');
  assert.equal(connectedText(new Map([['a', 'u'], ['b', 'u'], ['c', 'u']])), '3 connected');
  assert.equal(connectedText(new Map([['a', 'zoe'], ['b', 'amy'], ['c', 'zoe']])), '3 connected: amy, zoe (2)');
});

/** A source opened by the page and its work ended, so commands on a scene are taken. */
function withScene(t: ReturnType<typeof served>, client: string, source: string): void {
  t.page.post({ type: 'open', source });
  const began = t.serve(client).find((e) => e.type === 'began');
  assert.ok(began && began.type === 'began');
  for (const event of t.session.end(began.work, 'done')) t.give({ type: 'event', event });
}

/** Whether a promise has settled by now (microtasks run). */
async function isDone(p: Promise<void>): Promise<boolean> {
  let done = false;
  void p.then(() => { done = true; });
  await new Promise((resolve) => setImmediate(resolve));
  return done;
}

test('a session\'s client is quiet once its commands are answered and no work is under way', async () => {
  const t = served();
  assert.equal(t.page.quiet, false);
  const joined = t.page.settled();
  assert.equal(await isDone(joined), false);
  t.welcome('a');
  assert.equal(await isDone(joined), true);
  assert.equal(t.page.quiet, true);
  withScene(t, 'a', 'e');
  assert.equal(t.page.quiet, true);
  // A command that changes something: not quiet on its event alone, only once the server says it took it.
  const id = t.page.post({ type: 'appearance', changes: [['p', { hidden: true }]] });
  const m = JSON.parse(t.written.splice(0)[0]!) as { command: Command };
  const r = t.session.command('a', m.command);
  assert.ok(!('code' in r));
  const changed = t.page.settled();
  for (const event of r.events) t.give({ type: 'event', event });
  assert.equal(r.events.length, 1);
  assert.equal(await isDone(changed), false);
  // (Another command's answer isn't this one's.)
  t.give({ type: 'taken', id: id + 7 });
  assert.equal(await isDone(changed), false);
  t.give({ type: 'taken', id });
  assert.equal(await isDone(changed), true);
  // A command refused is answered too.
  t.page.post({ type: 'redo' });
  const refusedOne = t.page.settled();
  assert.equal(await isDone(refusedOne), false);
  t.serve('a');
  assert.equal(t.refused.length, 1);
  assert.equal(await isDone(refusedOne), true);
  // Work a command started: answered, but not quiet until the work ends.
  t.page.post({ type: 'open', source: 'f' });
  const opened = t.serve('a');
  const work = opened.find((e) => e.type === 'began');
  assert.ok(work && work.type === 'began');
  const worked = t.page.settled();
  assert.equal(t.page.quiet, false);
  assert.equal(await isDone(worked), false);
  for (const event of t.session.end(work.work, 'done')) t.give({ type: 'event', event });
  assert.equal(await isDone(worked), true);
  // Silent: not quiet, though nothing is owed; quiet again when the server is heard.
  t.page.silent();
  const heard = t.page.settled();
  assert.equal(await isDone(heard), false);
  t.give({ type: 'beat' });
  assert.equal(await isDone(heard), true);
});

test('a session\'s client: a command unanswered when the connection closes is owed no longer', async () => {
  const t = served();
  t.welcome('a');
  withScene(t, 'a', 'e');
  t.page.post({ type: 'appearance', changes: [['p', { hidden: true }]] });
  t.written.splice(0);
  assert.equal(t.page.quiet, false);
  t.page.closed();
  const again = t.page.settled();
  assert.equal(await isDone(again), false);
  t.session.leave('a');
  t.welcome('a2');
  assert.equal(await isDone(again), true);
  // The same where the page itself asks to join again (an event missed).
  t.page.post({ type: 'appearance', changes: [['q', { hidden: true }]] });
  t.written.splice(0);
  const other = t.session.join({ client: 'b', user: 'bob' });
  assert.ok(!('code' in other));
  const r = t.session.command('b', { type: 'appearance', changes: [['r', { hidden: true }]] });
  assert.ok(!('code' in r));
  t.give({ type: 'event', event: r.events[0]! });
  assert.equal(t.again(), 1);
  t.session.leave('a2');
  t.welcome('a3');
  assert.equal(t.page.quiet, true);
});

test('a session\'s client: a join says whether the scene is the one the state before had', () => {
  const t = served();
  const rejoin = (client: string, last: string) => {
    t.session.leave(last);
    t.welcome(client);
    return t.same.at(-1);
  };
  t.welcome('a');
  // (The first join has no state before.)
  assert.deepEqual(t.same, [false]);
  withScene(t, 'a', 'e');
  assert.equal(rejoin('a2', 'a'), true);
  // Another source, nothing said of either: not the same scene.
  withScene(t, 'a2', 'h');
  assert.equal(rejoin('a2', 'a2'), true);
  t.session.leave('a2');
  const moved = t.session.join({ client: 'm', user: 'bob' });
  assert.ok(!('code' in moved));
  const to = t.session.command('m', { type: 'open', source: 'e' });
  assert.ok(!('code' in to));
  const toWork = to.events.find((e) => e.type === 'began');
  assert.ok(toWork && toWork.type === 'began');
  t.session.end(toWork.work, 'done');
  t.session.leave('m');
  t.welcome('a2');
  assert.equal(t.same.at(-1), false);
  // Overrides, the selection and who is connected aren't the scene.
  const b = t.session.join({ client: 'b', user: 'bob' });
  assert.ok(!('code' in b));
  const r = t.session.command('b', { type: 'appearance', changes: [['p', { hidden: true }]] });
  assert.ok(!('code' in r) && r.events.length === 1);
  assert.equal(rejoin('a3', 'a2'), true);
  assert.deepEqual([...t.page.shared.overrides], [['p', { hidden: true }]]);
  // Work under way at the join, or before it: not the same, whatever comes of it.
  const m = t.session.command('b', { type: 'mesh' });
  assert.ok(!('code' in m));
  const began = m.events.find((e) => e.type === 'began');
  assert.ok(began && began.type === 'began');
  assert.equal(rejoin('a4', 'a3'), false);
  // (Under way before and after: still not the same.)
  assert.equal(rejoin('a4', 'a4'), false);
  for (const event of t.session.end(began.work, 'done')) t.give({ type: 'event', event });
  assert.equal(rejoin('a5', 'a4'), true);
  // What the work said while the page was away: another scene.
  const again = t.session.command('b', { type: 'mesh' });
  assert.ok(!('code' in again));
  const work = again.events.find((e) => e.type === 'began');
  assert.ok(work && work.type === 'began');
  t.session.report(work.work, { type: 'scene', tree: { name: 'other' } });
  t.session.end(work.work, 'done');
  assert.equal(rejoin('a6', 'a5'), false);
  // Another source with nothing said of it yet.
  const other = t.session.command('b', { type: 'open', source: 'g' });
  assert.ok(!('code' in other));
  const opened = other.events.find((e) => e.type === 'began');
  assert.ok(opened && opened.type === 'began');
  t.session.end(opened.work, 'done');
  assert.equal(rejoin('a7', 'a6'), false);
  assert.equal(rejoin('a8', 'a7'), true);
});
