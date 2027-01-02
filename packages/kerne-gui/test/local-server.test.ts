// The viewer's own server (local-server.ts) with a pipeline written for the test and a client that is kerne-session's
// Replica: what it says for what it's sent, in order, and which blobs it keeps.
import assert from 'node:assert/strict';
import test from 'node:test';
import { printOptree } from '@ncotb/kerne-optree/text';
import { Replica, type Command, type Effect, type Json, type Outcome, type Pipeline, type ServerMessage,
  type WorkEvent, type WorkHost } from '@ncotb/kerne-session';
import { LocalServer } from '../src/local-server.ts';

type Start = Extract<Effect, { start: number }>;
const tick = () => new Promise((r) => setTimeout(r, 0));
const bytes = (n: number) => Uint8Array.of(n, n, n);
const INSERT = (sha: string): Command => ({ type: 'edit',
  edits: [{ op: 'insert', text: `import a "b.step" size=3 sha256=${sha}` }] });

/** A server, a pipeline whose works the test ends by hand, and the page as a replica. */
function made(over: Partial<Pipeline> = {}) {
  const works: { effect: Start; host: WorkHost; end: (outcome: Outcome, detail?: Json) => void }[] = [];
  const stops: number[] = [], said: ServerMessage[] = [], asked: unknown[] = [];
  const replica = new Replica();
  const pipeline: Pipeline = { stop: (w) => stops.push(w),
    start: (effect, host) => new Promise((resolve) => works.push({ effect, host,
      end: (outcome, detail) => resolve({ outcome, ...(detail === undefined ? {} : { detail }) }) })), ...over };
  const server = new LocalServer({ pipeline, settings: { profile: 'medium' }, detection: { angle: 30 },
    read: async (file) => (asked.push(file), { name: 'f.kzip', bytes: bytes(1) }),
    source: async (named) => (asked.push(named), bytes(2)),
    send: (m) => {
      said.push(m);
      if (m.type === 'welcome') replica.join(m);
      else if (m.type === 'event') assert.equal(replica.apply(m.event), 'ok');
    } });
  let id = 0;
  const send = (command: unknown) => (server.message(JSON.stringify({ id: ++id, command })), id);
  const types = () => said.splice(0).map((m) => (m.type === 'event' ? m.event.type : m.type));
  return { server, works, stops, said, asked, replica, send, types };
}

test('the page joins, its commands are answered after their events, its work runs and ends', async () => {
  const { server, works, replica, send, types, said } = made();
  server.join();
  assert.deepEqual(types(), ['welcome']);
  assert.deepEqual([...replica.shared.clients], [['page', 'page']]);
  assert.deepEqual([...replica.shared.settings], [['profile', 'medium']]);
  assert.deepEqual(replica.shared.detection, { angle: 30 });
  const n = send(INSERT('ab'));
  assert.deepEqual(said.at(-1), { type: 'taken', id: n });
  assert.deepEqual(types(), ['edited', 'began', 'taken']);
  assert.equal(works.length, 1);
  assert.equal(works[0]!.effect.kind, 'run');
  // The work reads the session's own state, and its files are the page's to find.
  assert.equal(printOptree(works[0]!.host.shared.optree), 'kerne 1 next=2\nimport a1 "b.step" size=3 sha256=ab\n');
  assert.equal((await works[0]!.host.read('x')).name, 'f.kzip');
  assert.deepEqual([...(await works[0]!.host.source!({ name: 'b.step', sha256: 'ab' }))!], [2, 2, 2]);
  works[0]!.host.say({ type: 'ran', outcomes: [] } as unknown as WorkEvent);
  assert.deepEqual(types(), ['work']);
  works[0]!.end('done');
  await tick();
  assert.deepEqual(types(), ['ended']);
  assert.equal(replica.shared.work, undefined);
  assert.equal(printOptree(replica.shared.optree), printOptree(works[0]!.host.shared.optree));
  // Joined again: welcomed with the state as it is, the replica made anew by its client.
  server.join();
  const welcome = said.at(-1) as Extract<ServerMessage, { type: 'welcome' }>;
  assert.equal(welcome.type, 'welcome');
  const again = new Replica();
  again.join(welcome);
  assert.equal(printOptree(again.shared.optree), printOptree(replica.shared.optree));
  assert.deepEqual([...again.shared.clients], [['page', 'page']]);
});

test('a command refused, a message that is no command, text that is no message: each answered refused', () => {
  const { server, send, said, types } = made();
  server.join();
  types();
  const n = send({ type: 'edit', edits: [{ op: 'remove', ids: ['zz'] }] });
  assert.equal(said[0]!.type, 'refused');
  assert.equal((said[0] as { id: number }).id, n);
  assert.equal((said[0] as { refusal: { code: string } }).refusal.code, 'session.edit');
  server.message('{"id":7}');
  server.message('not json');
  server.message('null');
  assert.deepEqual(said.slice(1).map((m) => [m.type, (m as { id: number }).id]),
    [['refused', 7], ['refused', -1], ['refused', -1]]);
});

test('blobs: kept while the state names them or their work goes on, an end\'s until taken, else let go', async () => {
  const { server, works, send } = made();
  server.join();
  send(INSERT('ab'));
  const w = works[0]!, put = (n: number) => w.host.blobs.put(bytes(n), 'mesh', `h${n}`);
  assert.equal(await put(1), 'h1');
  await put(2);
  await put(3);
  // The same hash put again is kept once, as it first came.
  const first = server.blob('h1');
  await w.host.blobs.put(bytes(9), 'mesh', 'h1');
  assert.equal(server.blob('h1'), first);
  w.host.say({ type: 'scene', blobs: ['h1'] } as unknown as WorkEvent);
  w.host.say({ type: 'mesh', part: 0, blobs: ['h2'] } as unknown as WorkEvent);
  // (Under way: what it put and hasn't named stays, whatever else the session is told meanwhile.)
  send({ type: 'settings', changes: { note: 1 } });
  assert.deepEqual(server.kept, { blobs: 3, bytes: 9 });
  w.end('done');
  await tick();
  assert.deepEqual([server.blob('h1'), server.blob('h2'), server.blob('h3')].map((b) => b && [...b]),
    [[1, 1, 1], [2, 2, 2], undefined]);
  // A part's mesh told again: the one before it goes when its work ends. A put after the end isn't kept.
  send({ type: 'mesh' });
  const m = works[1]!;
  await m.host.blobs.put(bytes(4), 'mesh', 'h4');
  m.host.say({ type: 'mesh', part: 0, blobs: ['h4'] } as unknown as WorkEvent);
  m.end('done');
  await tick();
  await m.host.blobs.put(bytes(5), 'mesh', 'h5');
  assert.deepEqual(['h1', 'h2', 'h4', 'h5'].map((h) => !!server.blob(h)), [true, false, true, false]);
  // An export's files and what it says: named by its end alone, each kept until taken once, then gone.
  send({ type: 'export', request: {} });
  const x = works[2]!;
  for (const n of [6, 7, 8, 9, 10]) await x.host.blobs.put(bytes(n), 'export', `h${n}`);
  x.end('done', { blob: 'h6', second: { blob: 'h7', name: 'a.bin' }, diagnostics: 'h8', notes: 'h9', name: 'a.glb' });
  await tick();
  assert.deepEqual(['h6', 'h7', 'h8', 'h9', 'h10'].map((h) => !!server.blob(h)), [true, true, true, true, false]);
  assert.deepEqual([...server.take('h6')!], [6, 6, 6]);
  assert.equal(server.blob('h6'), undefined);
  assert.ok(server.blob('h7') && server.blob('h1') && server.blob('h4'));
  assert.equal(server.take('nothing'), undefined);
  // What's taken is the taker's own buffer, whole: a copy where the bytes are part of a larger buffer (the other
  // part stays good when the first is transferred away), or where the state still names the blob.
  send({ type: 'export', request: {} });
  const both = new Uint8Array([1, 2, 3, 4, 5]);
  await works[3]!.host.blobs.put(both.subarray(0, 2), 'export', 'p1');
  await works[3]!.host.blobs.put(both.subarray(2), 'export', 'p2');
  works[3]!.end('done', { blob: 'p1', second: { blob: 'p2', name: 'b' }, diagnostics: 'h1' });
  await tick();
  const p1 = server.take('p1')!;
  assert.deepEqual([[...p1], p1.byteOffset, p1.buffer.byteLength], [[1, 2], 0, 2]);
  structuredClone(p1, { transfer: [p1.buffer as ArrayBuffer] });
  const p2 = server.take('p2')!;
  assert.deepEqual([[...p2], p2.byteOffset, p2.buffer.byteLength], [[3, 4, 5], 0, 3]);
  const stated = server.take('h1')!;
  structuredClone(stated, { transfer: [stated.buffer as ArrayBuffer] });
  assert.deepEqual([...server.blob('h1')!], [1, 1, 1]);
  // A blob whose buffer is its own and that nothing else names is given as it is, no copy.
  send({ type: 'export', request: {} });
  const own = bytes(12);
  await works[4]!.host.blobs.put(own, 'export', 'h12');
  works[4]!.end('done', { blob: 'h12' });
  await tick();
  assert.equal(server.take('h12'), own);
  // One refused (ended failed) says why in a blob, kept too; what the end before named and nobody took goes.
  send({ type: 'export', request: {} });
  await works[5]!.host.blobs.put(bytes(7), 'export', 'h7');
  await works[5]!.host.blobs.put(bytes(8), 'export', 'h8');
  works[5]!.end('done', { blob: 'h7', diagnostics: 'h8' });
  await tick();
  send({ type: 'export', request: {} });
  await works[6]!.host.blobs.put(bytes(11), 'export', 'h11');
  works[6]!.end('failed', { diagnostics: 'h11', refused: true });
  await tick();
  assert.deepEqual(['h7', 'h8', 'h11'].map((h) => !!server.blob(h)), [false, false, true]);
  // An end that names nothing kept leaves what the last named.
  send({ type: 'mesh' });
  works[7]!.end('done', { blob: 'never put' });
  await tick();
  assert.ok(server.blob('h11'));
  // A put with no hash is the pipeline's bug, not the store's to hash.
  send({ type: 'mesh' });
  await assert.rejects(works[8]!.host.blobs.put(bytes(1), 'mesh'), /without its hash/);
});

test('work stopped by the work that takes its place: told to the pipeline, and what it says and puts counts no more',
  async () => {
    const { server, works, stops, send, types, replica } = made();
    server.join();
    send(INSERT('ab'));
    types();
    send(INSERT('cd'));
    assert.deepEqual(stops, [works[0]!.effect.start]);
    assert.equal(works.length, 2);
    types();
    works[0]!.end('cancelled');
    await tick();
    works[0]!.host.say({ type: 'scene', blobs: ['late'] } as unknown as WorkEvent);
    await works[0]!.host.blobs.put(bytes(1), 'mesh', 'late');
    assert.deepEqual(types(), []);
    assert.equal(server.blob('late'), undefined);
    assert.equal(replica.shared.work!.id, works[1]!.effect.start);
    // An end said twice counts once.
    works[1]!.end('done');
    await tick();
    assert.deepEqual(types(), ['ended']);
  });

test('a pipeline that throws or rejects ends its work failed, with what it said', async () => {
  let n = 0;
  const { server, send, said, types, replica } = made({ start: () => {
    if (n++ === 0) throw new Error('no worker');
    return Promise.reject(new Error('broke'));
  }, stop: () => { throw new Error('stop failed'); } });
  server.join();
  send(INSERT('ab'));
  await tick();
  const ended = said.find((m) => m.type === 'event' && m.event.type === 'ended') as { event: { outcome: string;
    detail: Json } };
  assert.deepEqual([ended.event.outcome, ended.event.detail], ['failed', { said: 'no worker' }]);
  types();
  send(INSERT('cd'));
  await tick();
  const second = said.find((m) => m.type === 'event' && m.event.type === 'ended') as typeof ended;
  assert.deepEqual(second.event.detail, { said: 'broke' });
  assert.equal(replica.shared.work, undefined);
});

test('a pipeline whose stop throws: the command that stopped the work is still taken, its own work started', () => {
  const started: number[] = [];
  const { server, send, said } = made({ start: (e) => (started.push(e.start), new Promise(() => {})),
    stop: () => { throw new Error('stop failed'); } });
  server.join();
  send(INSERT('ab'));
  const n = send(INSERT('cd'));
  assert.equal(started.length, 2);
  assert.deepEqual(said.at(-1), { type: 'taken', id: n });
});
