// kerne-cli serve under faults and load: what a failing write, a throwing pipeline or session, or a file gone does
// (never the process down, never the session busy for good); exports and uploads let go; blobs the work has put and
// not yet said kept; pins kept per part (counted, a test of growth); the login failures pruned; a root at '/'.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import type { Effect, Json, Outcome, SessionEvent, WorkHost } from '@ncotb/kerne-session';
import { Auth, LOGIN_WINDOW_MS } from '../src/serve/auth.ts';
import { kerneCli } from '../src/cli.ts';
import { MemoryBlobStore } from '../src/serve/blobs.ts';
import { resolveInRoot } from '../src/serve/roots.ts';
import { caughtUp, connect, dir, login, request, root, ScriptedPipeline, server, type Client }
  from './serve-helpers.ts';

const events = (c: Client): SessionEvent[] => c.messages.flatMap((m) => (m.type === 'event' ? [m.event] : []));
const ended = (c: Client) => events(c).flatMap((e) => (e.type === 'ended' ? [e] : []));
const A_STP = { files: [{ root: 0, path: 'a.stp' }] };
const uploadTo = async (s: Parameters<typeof request>[0], bytes: number) => request(s, '/upload',
  { method: 'POST', headers: { Origin: s.url }, body: new Uint8Array(bytes) });

test('serve robust: an export whose --out write fails ends failed (serve.writeFailed), the session free again',
  async () => {
  const out = fs.mkdtempSync(path.join(dir, 'out-'));
  const { s, p } = await server({ out });
  try {
    const a = await connect(s);
    fs.rmSync(out, { recursive: true });
    // (Something open first: an export of nothing is refused.)
    a.send({ type: 'open', source: A_STP });
    (await p.next()).end('done');
    await a.until(() => ended(a).length === 1);
    a.send({ type: 'export', request: { format: 'glb' } });
    const ex = await p.next(2);
    const hash = await ex.host.blobs.put(new Uint8Array([1, 2]), 'export');
    ex.end('done', { blob: hash, name: 'model.glb' });
    await a.until(() => ended(a).length === 2);
    const e = ended(a)[1]!;
    assert.equal(e.outcome, 'failed');
    const d = e.detail as { code: string; data: { file: string; nodeCode?: string } };
    assert.deepEqual([d.code, d.data.file, d.data.nodeCode], ['serve.writeFailed', path.join(out, 'model.glb'),
      'ENOENT']);
    assert.equal(s.session.shared.work, undefined);
    // Still serving: the next command is taken.
    a.send({ type: 'export', request: { format: 'glb' } });
    await p.next(3);
  } finally {
    await s.close();
  }
});

/** A pipeline whose start throws before it returns anything. */
class ThrowingPipeline extends ScriptedPipeline {
  override start(effect: Extract<Effect, { start: number }>, host: WorkHost):
    Promise<{ outcome: Outcome; detail?: Json }> {
    if (effect.kind === 'export') throw Object.assign(new Error('no exporter'), { code: 'ENOEXPORT' });
    return super.start(effect, host);
  }
}

test('serve robust: a start that throws ends its work failed; a session that throws refuses (serve.internal)',
  async () => {
  const p = new ThrowingPipeline();
  const { s } = await server({ pipeline: p });
  try {
    const a = await connect(s);
    a.send({ type: 'open', source: A_STP });
    (await p.next()).end('done');
    await a.until(() => ended(a).length === 1);
    a.send({ type: 'export', request: { format: 'glb' } });
    await a.until(() => ended(a).length === 2);
    assert.deepEqual([ended(a)[1]!.outcome, (ended(a)[1]!.detail as { code?: string }).code], ['failed',
      'ENOEXPORT']);
    assert.equal(s.session.shared.work, undefined);
    const command = s.session.command.bind(s.session);
    s.session.command = () => { throw new Error('a fault'); };
    const id = a.send({ type: 'select', mode: 'set', paths: [] });
    await a.until((m) => m.type === 'refused' && m.id === id);
    const r = a.messages.find((m) => m.type === 'refused' && m.id === id) as { refusal: { code: string } };
    assert.equal(r.refusal.code, 'serve.internal');
    s.session.command = command;
    // Still serving.
    a.send({ type: 'export', request: { format: 'glb' } });
    await a.until(() => ended(a).length === 3);
  } finally {
    await s.close();
  }
});

test('serve robust: a client file that can\'t be read is a 404, not a crash; blobs are private to caches', async () => {
  const client = fs.mkdtempSync(path.join(dir, 'client-'));
  fs.writeFileSync(path.join(client, 'index.html'), '<!doctype html>');
  fs.writeFileSync(path.join(client, 'locked.js'), 'x');
  fs.chmodSync(path.join(client, 'locked.js'), 0);
  const { s, p } = await server({ client });
  try {
    const locked = await request(s, '/locked.js');
    assert.deepEqual([locked.status, locked.body?.code], [404, 'serve.notFound']);
    assert.equal((await request(s, '/')).status, 200);
    const a = await connect(s);
    a.send({ type: 'open', source: A_STP });
    const w = await p.next();
    const hash = await w.host.blobs.put(new Uint8Array([7]), 'mesh');
    const got = await request(s, `/blob/${hash}`);
    assert.equal(got.status, 200);
    const cache = (got.headers.get('cache-control') ?? '').split(',').map((x) => x.trim());
    assert.ok(cache.includes('private') && !cache.includes('public') && cache.includes('immutable'));
  } finally {
    fs.chmodSync(path.join(client, 'locked.js'), 0o644);
    await s.close();
  }
});

test('serve robust: an export\'s file let go after exportKeepMs, or when its user\'s next export ends', async () => {
  const { s, p } = await server({ exportKeepMs: 150 });
  try {
    const a = await connect(s);
    a.send({ type: 'open', source: A_STP });
    (await p.next()).end('done');
    await a.until(() => ended(a).length === 1);
    const exportOnce = async (n: number, bytes: number[]) => {
      a.send({ type: 'export', request: { format: 'glb' } });
      const ex = await p.next(n + 1);
      const hash = await ex.host.blobs.put(new Uint8Array(bytes), 'export');
      ex.end('done', { blob: hash, name: 'm.glb' });
      await a.until(() => ended(a).length === n + 1);
      return hash;
    };
    const first = await exportOnce(1, [1]);
    assert.equal((await request(s, `/export/${first}`)).status, 200);
    assert.ok(s.blobs.pinned(first));
    const second = await exportOnce(2, [2]);
    assert.equal((await request(s, `/export/${first}`)).body?.code, 'serve.noExport');
    assert.ok(!s.blobs.pinned(first));
    assert.equal((await request(s, `/export/${second}`)).status, 200);
    assert.equal(s.exports, 1);
    await new Promise((r) => setTimeout(r, 250));
    assert.equal((await request(s, `/export/${second}`)).body?.code, 'serve.noExport');
    assert.deepEqual([s.exports, s.blobs.pinned(second)], [0, false]);
  } finally {
    await s.close();
  }
});

test('serve robust: two users exporting the same bytes: an entry each, fetched by each, let go by each one\'s rule',
  async () => {
  const { s, p } = await server({ auth: { kind: 'users', users: new Map([['ann', 'a1'], ['bob', 'b2']]) } });
  try {
    const ann = await login(s, 'ann', 'a1') as string, bob = await login(s, 'bob', 'b2') as string;
    const a = await connect(s, { Cookie: ann }), b = await connect(s, { Cookie: bob });
    a.send({ type: 'open', source: A_STP });
    (await p.next()).end('done');
    await a.until(() => ended(a).length === 1);
    const exportBy = async (c: Client, n: number, bytes: number[]) => {
      c.send({ type: 'export', request: { format: 'glb' } });
      const ex = await p.next(n);
      const hash = await ex.host.blobs.put(new Uint8Array(bytes), 'export');
      ex.end('done', { blob: hash, name: 'm.glb' });
      await a.until(() => ended(a).length === n);
      return hash;
    };
    const fetchAs = async (cookie: string, hash: string) =>
      (await request(s, `/export/${hash}`, { headers: { Cookie: cookie } })).status;
    const same = await exportBy(a, 2, [5, 5]);
    assert.equal(await exportBy(b, 3, [5, 5]), same);
    assert.deepEqual([await fetchAs(ann, same), await fetchAs(bob, same), s.exports], [200, 200, 2]);
    // Ann's next export ends hers; Bob's stays, its blob still pinned.
    const other = await exportBy(a, 4, [6]);
    assert.deepEqual([await fetchAs(ann, same), await fetchAs(bob, same), await fetchAs(ann, other)], [404, 200, 200]);
    assert.ok(s.blobs.pinned(same));
  } finally {
    await s.close();
  }
});

test('serve robust: an upload no source has named yet survives other users\' commands until it\'s opened', async () => {
  const { s, p } = await server();
  try {
    const a = await connect(s), b = await connect(s);
    const id = (await uploadTo(s, 3)).body!.upload as string;
    // Bob's command lands between Ann's upload and her open.
    b.send({ type: 'detection', values: { angle: 12 } });
    await b.until(() => events(b).some((e) => e.type === 'detection'));
    assert.equal(s.uploads.count, 1);
    a.send({ type: 'open', source: { files: [{ upload: id, name: 'u.stp' }] } });
    await p.next();
    await caughtUp(a, s);
    assert.ok(!a.messages.some((m) => m.type === 'refused'));
    assert.equal(s.uploads.count, 1);
  } finally {
    await s.close();
  }
});

test('serve robust: uploads deleted once no source (open, or an undo or redo away) names them, or never named after '
  + 'uploadKeepMs; a total bounded', async () => {
  const kept = fs.mkdtempSync(path.join(dir, 'uploads-'));
  const { s, p } = await server({ uploadLimit: 8, uploadTotal: 12, uploadDir: kept, uploadKeepMs: 300,
    session: { undoDepth: 1 } });
  const files = () => fs.readdirSync(kept).length;
  try {
    const a = await connect(s);
    const one = (await uploadTo(s, 6)).body!.upload as string;
    const two = (await uploadTo(s, 5)).body!.upload as string;
    assert.deepEqual(s.uploads, { count: 2, bytes: 11 });
    // 11 kept and 2 more: past the total of 12.
    const full = await uploadTo(s, 2);
    assert.deepEqual([full.status, full.body?.code, (full.body?.data as { limit: number }).limit],
      [413, 'serve.uploadsFull', 12]);
    assert.deepEqual([s.uploads, files()], [{ count: 2, bytes: 11 }, 2]);
    // In chunks, no length declared: refused as it passes the total, its partial file deleted.
    const chunks = new ReadableStream<Uint8Array>({ start(c) {
      c.enqueue(new Uint8Array(1));
      c.enqueue(new Uint8Array(1));
      c.close();
    } });
    const streamed = await request(s, '/upload', { method: 'POST', headers: { Origin: s.url }, body: chunks,
      duplex: 'half' } as RequestInit);
    assert.deepEqual([streamed.status, streamed.body?.code], [413, 'serve.uploadsFull']);
    assert.deepEqual([s.uploads, files()], [{ count: 2, bytes: 11 }, 2]);
    // Opened: named by the source; the other, never named, kept until uploadKeepMs, then deleted.
    a.send({ type: 'open', source: { files: [{ upload: one, name: 'one.stp' }] } });
    await p.next();
    await caughtUp(a, s);
    assert.deepEqual(s.uploads, { count: 2, bytes: 11 });
    await a.until(() => s.uploads.count === 1, 2000);
    assert.deepEqual(s.uploads, { count: 1, bytes: 6 });
    const gone = a.send({ type: 'open', source: { files: [{ upload: two, name: 'two.stp' }] } });
    await a.until((m) => m.type === 'refused' && m.id === gone);
    assert.equal((a.messages.find((m) => m.type === 'refused' && m.id === gone) as { refusal: { code: string } })
      .refusal.code, 'serve.noUpload');
    // Another open: the upload stays, an undo away.
    a.send({ type: 'open', source: A_STP });
    await p.next(2);
    await caughtUp(a, s);
    assert.deepEqual(s.uploads, { count: 1, bytes: 6 });
    // A change of another kind pushes that undo out (a stack of one): nothing names the upload, deleted.
    a.send({ type: 'detection', values: { angle: 12 } });
    await a.until(() => events(a).some((e) => e.type === 'detection'));
    assert.deepEqual(s.uploads, { count: 0, bytes: 0 });
    await a.until(() => files() === 0, 2000);
  } finally {
    await s.close();
  }
});

test('serve robust: what the work puts stays until it says it, past a budget the state already fills', async () => {
  const { s, p } = await server({ blobBudget: 6 });
  try {
    const a = await connect(s);
    a.send({ type: 'open', source: A_STP });
    const w = await p.next();
    const big = await w.host.blobs.put(new Uint8Array(6).fill(9), 'mesh');
    w.host.say({ type: 'mesh', part: 0, blobs: [big] });
    const x = await w.host.blobs.put(new Uint8Array(4).fill(1), 'mesh');
    const y = await w.host.blobs.put(new Uint8Array(4).fill(2), 'mesh');
    w.host.say({ type: 'mesh', part: 1, blobs: [x, y] });
    await caughtUp(a, s);
    for (const h of [big, x, y]) assert.equal((await request(s, `/blob/${h}`)).status, 200, h);
    // Said again, the same blobs: kept throughout (pinned anew before the old pins go), though past the budget.
    w.host.say({ type: 'mesh', part: 1, blobs: [x, y] });
    await caughtUp(a, s);
    assert.deepEqual([s.blobs.has(x), s.blobs.has(y)], [true, true]);
    // Said, and then no longer named: they may go.
    w.host.say({ type: 'mesh', part: 1, blobs: [] });
    await w.host.blobs.put(new Uint8Array(1), 'mesh');
    await caughtUp(a, s);
    assert.deepEqual([s.blobs.has(x), s.blobs.has(y), s.blobs.has(big)], [false, false, true]);
  } finally {
    await s.close();
  }
});

test('serve robust: what an event of no part names is kept past the budget, as a part\'s is', async () => {
  const { s, p } = await server({ blobBudget: 4 });
  try {
    const a = await connect(s);
    a.send({ type: 'open', source: A_STP });
    const w = await p.next();
    w.host.say({ type: 'scene', tree: { name: 'x' } });
    const d = await w.host.blobs.put(new Uint8Array(4).fill(3), 'diagnostics');
    w.host.say({ type: 'done', blobs: [d] });
    await w.host.blobs.put(new Uint8Array(4).fill(4), 'mesh');
    await caughtUp(a, s);
    assert.equal(s.blobs.has(d), true);
  } finally {
    await s.close();
  }
});

test('serve robust: pins kept per part: the work of a scene of n parts past the budget grows as n', async () => {
  const pins = async (n: number) => {
    const { s, p } = await server({ blobBudget: 1 });
    try {
      const a = await connect(s);
      a.send({ type: 'open', source: A_STP });
      const w = await p.next();
      w.host.say({ type: 'scene', tree: { name: 'x' } });
      for (let i = 0; i < n; i++) {
        const h = await w.host.blobs.put(new Uint8Array(Uint32Array.of(i, n).buffer), 'mesh');
        w.host.say({ type: 'mesh', part: i, blobs: [h] });
      }
      await caughtUp(a, s);
      assert.equal(s.blobs.size, n);
      return s.blobs.pinCalls + s.blobs.visited;
    } finally {
      await s.close();
    }
  };
  const small = await pins(100), large = await pins(400);
  assert.ok(large < 4.5 * small, `${small} then ${large}`);
});

test('serve robust: an export\'s progress, about once a part, costs no pins: n parts\' export grows as n', async () => {
  const pins = async (n: number) => {
    const { s, p } = await server({ blobBudget: 1 });
    try {
      const a = await connect(s);
      a.send({ type: 'open', source: A_STP });
      const w = await p.next();
      w.host.say({ type: 'scene', tree: { name: 'x' } });
      for (let i = 0; i < n; i++) {
        const h = await w.host.blobs.put(new Uint8Array(Uint32Array.of(i, n).buffer), 'mesh');
        w.host.say({ type: 'mesh', part: i, blobs: [h] });
      }
      w.end('done');
      await a.until(() => ended(a).length === 1);
      a.send({ type: 'export', request: { format: 'glb' } });
      const ex = await p.next(2);
      const before = s.blobs.pinCalls + s.blobs.visited;
      for (let i = 0; i < n; i++) ex.host.say({ type: 'export-progress', done: i + 1, total: n });
      await caughtUp(a, s);
      return s.blobs.pinCalls + s.blobs.visited - before;
    } finally {
      await s.close();
    }
  };
  // (Counted from the export's start: each progress event names no blob and isn't a scene, so it repins nothing.)
  const small = await pins(100), large = await pins(400);
  assert.ok(large < 4.5 * Math.max(1, small), `${small} then ${large}`);
});

test('serve robust: failed logins of addresses that never succeed pruned past the window', () => {
  let now = 0;
  const auth = new Auth({ kind: 'password', password: 'pw' }, () => now);
  for (let i = 0; i < 10; i++) auth.login(`10.0.0.${i}`, undefined, 'wrong');
  assert.equal(auth.failing, 10);
  now = LOGIN_WINDOW_MS + 1;
  for (let i = 0; i < 3; i++) auth.login('10.0.1.1', undefined, 'wrong');
  assert.equal(auth.failing, 1);
});

test('serve robust: a root at the filesystem\'s root still resolves the files below it', () => {
  const real = fs.realpathSync(path.join(root, 'a.stp'));
  const rel = real.split(path.sep).filter((x) => x).join('/');
  assert.equal(resolveInRoot(path.parse(real).root, rel), real);
});

test('serve robust: a loopback --host stays http without a certificate; an empty password refused', async () => {
  const quiet = { stdout: { write: () => true }, stderr: { write: () => true }, stdin: process.stdin } as never;
  for (const host of ['127.0.0.1', 'localhost', '::1']) {
    const stop = new AbortController();
    let url = '';
    const done = kerneCli(['serve', '--host', host, '--port', '0'], quiet, {}, { pipeline: new ScriptedPipeline(),
      signal: stop.signal, onServing: (srv) => { url = srv.url; stop.abort(); } });
    assert.equal(await done, 0, host);
    assert.ok(url.startsWith('http://'), url);
  }
  const refused: unknown[] = [];
  const users = path.join(dir, 'users-empty.txt'), first = path.join(dir, 'password-empty.txt');
  fs.writeFileSync(users, 'ann:a1\nbob:\n');
  fs.writeFileSync(first, '\nsecond line\n');
  for (const argv of [['--password', ''], ['--password-file', first], ['--users-file', users], ['--user', 'cy:']]) {
    // (Served after all, it stops at once: a refusal missed fails here, not by hanging.)
    const stop = new AbortController();
    stop.abort();
    assert.equal(await kerneCli(['serve', ...argv], quiet, {}, { pipeline: new ScriptedPipeline(), signal: stop.signal,
      onRefused: (r) => { refused.push([r.code, (r.data as { option?: string }).option]); } }), 1, argv.join(' '));
  }
  assert.deepEqual(refused, [['serve.badOption', 'password'], ['serve.badOption', 'password-file'],
    ['serve.badUsers', 'users-file'], ['serve.badUsers', 'user']]);
});

test('serve robust: the work\'s put given a hash keeps the bytes under it, as they are', async () => {
  const { s, p } = await server();
  try {
    const a = await connect(s);
    a.send({ type: 'open', source: A_STP });
    const w = await p.next();
    const bytes = new Uint8Array([5, 6, 7]), given = 'ef'.repeat(32);
    assert.equal(await w.host.blobs.put(bytes, 'mesh', given), given);
    assert.equal(s.blobs.get(given)!.bytes, bytes);
    w.end('done');
    await a.until(() => a.messages.some((m) => m.type === 'event' && m.event.type === 'ended'));
  } finally {
    await s.close();
  }
});

test('serve robust: a put given its hash keeps the bytes under it, unhashed and uncopied; putPinned pins', async () => {
  const store = new MemoryBlobStore(100);
  const bytes = new Uint8Array([1, 2, 3]), given = 'ab'.repeat(32);
  assert.equal(await store.put(bytes, 'mesh', given), given);
  assert.equal(store.get(given)!.bytes, bytes);
  assert.equal(store.pinned(given), false);
  // (Unhashed: the bytes' own SHA-256 names nothing.)
  const own = await store.put(new Uint8Array([1, 2, 3]), 'mesh');
  assert.notEqual(own, given);
  assert.equal(await store.putPinned(new Uint8Array([4]), 'mesh', 'cd'.repeat(32)), 'cd'.repeat(32));
  assert.equal(store.pinned('cd'.repeat(32)), true);
});
