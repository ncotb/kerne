import assert from 'node:assert/strict';
import { test } from 'node:test';
import { digest, Session, type Command, type ServerMessage, type SessionEvent } from '@ncotb/kerne-session';
import { LOST_MS, RemoteSession } from '../src/remote-session.ts';

/** A real session as the server, one page joined to it through a link whose messages the test passes by hand. */
function served() {
  const session = new Session({ digestEvery: 1 });
  const written: string[] = [];
  let again = 0, clock = 1000;
  const page = new RemoteSession({ write: (t) => written.push(t), again: () => { again++; } }, () => clock);
  const told: SessionEvent[] = [], states: string[] = [], refused: [number, string][] = [];
  let joins = 0;
  page.onEvent = (ev) => told.push(ev);
  page.onState = (s) => states.push(s);
  page.onJoined = () => { joins++; };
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
      else for (const event of r.events) { out.push(event); give({ type: 'event', event }); }
    }
    return out;
  };
  return { session, page, written, told, states, refused, give, welcome, serve, joins: () => joins,
    again: () => again, pass: (ms: number) => { clock += ms; } };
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

test('a session\'s client: silent past the limit, the connection is lost; heard again, live', () => {
  const t = served();
  t.welcome('a');
  t.pass(LOST_MS);
  t.page.tick();
  assert.equal(t.page.state, 'live');
  t.pass(1);
  t.page.tick();
  assert.equal(t.page.state, 'lost');
  assert.equal(t.page.send({ type: 'open', source: 'f' }), false);
  // A beat: live again, and the silence counted from it.
  t.give({ type: 'beat' });
  assert.equal(t.page.state, 'live');
  t.pass(LOST_MS);
  t.page.tick();
  assert.equal(t.page.state, 'live');
  // The connection closed: lost at once; not live again by a tick, only by a welcome.
  t.page.closed();
  t.page.tick();
  assert.deepEqual(t.states, ['live', 'lost', 'live', 'lost']);
  t.session.leave('a');
  t.welcome('a');
  assert.equal(t.page.state, 'live');
  // Joining isn't lost by silence: there's nothing to be in step with yet.
  const fresh = served();
  fresh.pass(10 * LOST_MS);
  fresh.page.tick();
  assert.equal(fresh.page.state, 'joining');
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
