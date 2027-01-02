// kerne-cli serve: the session over a WebSocket to several clients, blobs, roots, uploads, exports, logins, and the
// checks that refuse, against a scripted pipeline (serve-helpers.ts).

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import type { ServerMessage, SessionEvent } from '@ncotb/kerne-session';
import { kerneCli } from '../src/cli.ts';
import { checkoutViewer, installedViewer, SERVE_USAGE } from '../src/serve.ts';
import { SERVE_REFUSAL_MESSAGES, serveRefusal, type ServeRefusal } from '../src/serve/refusals.ts';
import type { Server } from '../src/serve/server.ts';
import { caughtUp, connect, dir, login, request, root, same, ScriptedPipeline, server, upgrade, type Client }
  from './serve-helpers.ts';

const events = (c: Client): SessionEvent[] => c.messages.flatMap((m) => (m.type === 'event' ? [m.event] : []));
const refusals = (c: Client) => c.messages.flatMap((m) => (m.type === 'refused' ? [[m.id, m.refusal.code]] : []));
const A_STP = { files: [{ root: 0, path: 'a.stp' }] };

test('serve: events in one order to every client, the sender too; each client\'s state the server\'s', async () => {
  const { s, p } = await server();
  try {
    const a = await connect(s), b = await connect(s);
    assert.notEqual(a.id, b.id);
    // B joined after A: A is told of it.
    await a.until((m) => m.type === 'event' && m.event.type === 'joined' && m.event.client === b.id);
    a.send({ type: 'open', source: A_STP });
    const w = await p.next();
    assert.equal(w.effect.kind, 'open');
    assert.deepEqual(w.effect.by, { client: a.id, user: 'local' });
    // The file the source names, read through the host.
    assert.deepEqual(await w.host.read(A_STP.files[0]!), { name: 'a.stp',
      bytes: new Uint8Array(fs.readFileSync(path.join(root, 'a.stp'))) });
    const hash = await w.host.blobs.put(new Uint8Array([9, 8, 7]), 'mesh');
    w.host.say({ type: 'scene', tree: { name: 'a' } });
    w.host.say({ type: 'mesh', part: 0, blobs: [hash] });
    const said = s.session.seq;
    b.send({ type: 'select', mode: 'set', paths: ['/a'] });
    await b.until(() => b.replica.seq > said);
    w.end('done');
    await caughtUp(a, s);
    await caughtUp(b, s);
    // The same events, in the same order, to both: A's after B's welcome are B's, and number on without gaps.
    const welcome = b.messages[0] as Extract<ServerMessage, { type: 'welcome' }>;
    assert.deepEqual(events(a).filter((e) => e.seq > welcome.seq), events(b));
    assert.deepEqual(events(b).map((e) => e.seq), events(b).map((_, i) => welcome.seq + 1 + i));
    assert.ok(events(b).length >= 6);
    assert.ok(same(a, s) && same(b, s));
    // The blob the mesh event names, by hash; immutable.
    const got = await request(s, `/blob/${hash}`);
    assert.deepEqual([got.status, [...got.bytes]], [200, [9, 8, 7]]);
    assert.match(got.headers.get('cache-control') ?? '', /immutable/);
    assert.equal((await request(s, `/blob/${'0'.repeat(64)}`)).body?.code, 'serve.notFound');
  } finally {
    await s.close();
  }
});

test('serve: refusals to their sender alone, by code: the session\'s, a path outside the root, an unknown upload',
  async () => {
  const { s } = await server();
  try {
    const a = await connect(s), b = await connect(s);
    const ids = [a.send({ type: 'select', mode: 'set', paths: ['/x'] }),
      a.send({ type: 'open', source: { files: [{ root: 0, path: '../secret.stp' }] } }),
      a.send({ type: 'open', source: { files: [{ root: 0, path: 'link.stp' }] } }),
      a.send({ type: 'open', source: { files: [{ root: 0, path: 'notthere.stp' }] } }),
      a.send({ type: 'open', source: { files: [{ root: 1, path: 'a.stp' }] } }),
      a.send({ type: 'open', source: { files: [{ upload: 'f'.repeat(32) }] } }),
      a.send({ type: 'open', source: { files: [] } }),
      a.send({ type: 'nonsense' }),
      a.send({ type: 'open', source: { files: [{ root: 0, path: '.hidden.stp' }] } })];
    await a.until(() => refusals(a).length === ids.length);
    assert.deepEqual(refusals(a), [[ids[0], 'session.nothingOpen'], [ids[1], 'serve.badPath'],
      [ids[2], 'serve.badPath'], [ids[3], 'serve.badPath'], [ids[4], 'serve.noRoot'], [ids[5], 'serve.noUpload'],
      [ids[6], 'serve.badRequest'], [ids[7], 'session.malformed'], [ids[8], 'serve.badPath']]);
    const r = a.messages.find((m) => m.type === 'refused' && m.id === ids[1]) as Extract<ServerMessage,
      { type: 'refused' }>;
    assert.deepEqual(r.refusal.data, { root: 0, path: '../secret.stp' });
    // Not a word of it to B (its own refusal comes after anything sent to it before), and nothing changed.
    const own = b.send({ type: 'nonsense' });
    await b.until(() => refusals(b).length > 0);
    assert.deepEqual(refusals(b), [[own, 'session.malformed']]);
    assert.equal(s.session.shared.source, undefined);
    // Not JSON at all: refused as malformed, id -1.
    a.ws.send('not json');
    await a.until((m) => m.type === 'refused' && m.id === -1);
  } finally {
    await s.close();
  }
});

test('serve: a settings command naming a setting the host owns is refused whole (serve.hostSetting); others taken',
  async () => {
  const { s } = await server({ hostSettings: ['workers'], session: { settings: { profile: 'medium' } } });
  try {
    const a = await connect(s);
    const ids = [a.send({ type: 'settings', changes: { workers: 3 } }),
      a.send({ type: 'settings', changes: { profile: 'fine', workers: null } })];
    await a.until(() => refusals(a).length === ids.length);
    assert.deepEqual(refusals(a), [[ids[0], 'serve.hostSetting'], [ids[1], 'serve.hostSetting']]);
    const r = a.messages.find((m) => m.type === 'refused' && m.id === ids[1]) as Extract<ServerMessage,
      { type: 'refused' }>;
    assert.deepEqual(r.refusal.data, { setting: 'workers' });
    // Refused whole: the profile it also named unchanged, nothing of workers set.
    assert.equal(s.session.shared.settings.get('profile'), 'medium');
    assert.equal(s.session.shared.settings.has('workers'), false);
    // One naming no setting of the host's is taken.
    const ok = a.send({ type: 'settings', changes: { profile: 'fine' } });
    await a.until((m) => m.type === 'taken' && m.id === ok);
    assert.equal(s.session.shared.settings.get('profile'), 'fine');
  } finally {
    await s.close();
  }
  // With none (the default), the same command is taken.
  const { s: t } = await server();
  try {
    const a = await connect(t), id = a.send({ type: 'settings', changes: { workers: 3 } });
    await a.until((m) => m.type === 'taken' && m.id === id);
    assert.equal(t.session.shared.settings.get('workers'), 3);
  } finally {
    await t.close();
  }
});

test('serve: each command taken is answered to its sender alone, after its events; a refused one gets no taken',
  { timeout: 20_000 }, async () => {
  const { s, p } = await server();
  try {
    const a = await connect(s), b = await connect(s);
    // One that changes something and starts work: its events, the work's beginning among them, then taken.
    const open = a.send({ type: 'open', source: A_STP });
    await a.until((m) => m.type === 'taken' && m.id === open);
    const at = a.messages.findIndex((m) => m.type === 'taken' && m.id === open);
    const before = a.messages.slice(0, at);
    assert.ok(before.some((m) => m.type === 'event' && m.event.type === 'began'), 'its work began before taken');
    // One that changes nothing (a selection adding no path, with a scene to select in): taken alone, no event.
    // (Its work started already, before its taken: the first.)
    const w = await p.next(1);
    w.host.say({ type: 'scene', tree: { name: 'asm' } });
    await caughtUp(a, s);
    const n = a.messages.length, seq = s.session.seq;
    const none = a.send({ type: 'select', mode: 'add', paths: [] });
    await a.until((m) => m.type === 'taken' && m.id === none);
    assert.equal(s.session.seq, seq, 'nothing changed');
    assert.deepEqual(a.messages.slice(n).filter((m) => m.type !== 'beat'), [{ type: 'taken', id: none }]);
    // A refused one: refused alone, no taken.
    const bad = a.send({ type: 'nonsense' });
    await a.until((m) => m.type === 'refused' && m.id === bad);
    // (B's own command answered after anything for A would have reached it; A's own next too.)
    const own = b.send({ type: 'nonsense' }), after = a.send({ type: 'select', mode: 'add', paths: [] });
    await b.until((m) => m.type === 'refused' && m.id === own);
    await a.until((m) => m.type === 'taken' && m.id === after);
    assert.ok(!a.messages.some((m) => m.type === 'taken' && m.id === bad));
    assert.ok(!b.messages.some((m) => m.type === 'taken'), 'B is told of no command of A\'s taken');
    w.end('done', { diagnostics: 0 });
    await caughtUp(a, s);
  } finally {
    await s.close();
  }
});

test('serve: a client whose unsent bytes pass dropBytes is dropped, and joins again holding the session\'s state',
  { timeout: 20_000 }, async () => {
  // (No beats: one sent while the 8 MB welcome is still going out would find it past the limit too.)
  const { s, p } = await server({ dropBytes: 1024, beatMs: 60_000 });
  try {
    const a = await connect(s);
    a.send({ type: 'open', source: A_STP });
    const w = await p.next(1);
    await caughtUp(a, s);
    // (Two events in one turn, the first of 8 MB: the socket can't take its frame at once, so the second finds the
    // client's unsent bytes past the limit and drops it.)
    w.host.say({ type: 'scene', tree: { name: 'x'.repeat(8 * 2 ** 20) } });
    w.host.say({ type: 'importing' });
    await a.closed;
    assert.equal(a.ws.readyState, a.ws.CLOSED);
    // Joined again: its welcome the state, the scene's 8 MB with it; the load's later events and end reach it.
    const again = await connect(s);
    await caughtUp(again, s);
    assert.ok(same(again, s));
    w.host.say({ type: 'healing', parts: [0] });
    w.end('done', { diagnostics: 0 });
    await again.until((m) => m.type === 'event' && m.event.type === 'ended');
    await caughtUp(again, s);
    assert.ok(same(again, s));
    assert.equal(again.ws.readyState, again.ws.OPEN);
  } finally {
    await s.close();
  }
});

test('serve: a client joining at each point of a scripted load holds the session\'s state', async () => {
  const { s, p } = await server();
  try {
    const a = await connect(s);
    a.send({ type: 'settings', changes: { profile: 'fine' } });
    a.send({ type: 'open', source: A_STP });
    const w = await p.next();
    const steps: (() => unknown)[] = [
      () => w.host.say({ type: 'importing' }),
      () => w.host.say({ type: 'scene', tree: { name: 'asm' }, overrides: [['/asm/b', { hidden: true }]] }),
      () => w.host.say({ type: 'healing', parts: [0, 1] }),
      () => a.send({ type: 'appearance', changes: [['/asm/a', { opacity: 0.5 }]] }),
      () => w.host.say({ type: 'healed', part: 0 }),
      () => w.host.say({ type: 'mesh', part: 0, blobs: [] }),
      () => a.send({ type: 'select', mode: 'set', paths: ['/asm/a'] }),
      () => w.host.say({ type: 'mesh', part: 1, blobs: [] }),
      () => w.end('done', { diagnostics: 0 }),
      () => a.send({ type: 'undo' }),
    ];
    const joined: Client[] = [];
    for (const step of steps) {
      step();
      await caughtUp(a, s);
      const c = await connect(s);
      joined.push(c);
      await caughtUp(c, s);
      assert.ok(same(c, s), `joined after step ${joined.length}`);
    }
    // And each, kept connected, still is after the rest of the load.
    for (const c of joined) {
      await caughtUp(c, s);
      assert.ok(same(c, s));
    }
  } finally {
    await s.close();
  }
});

test('serve: work replaced says nothing more; a stop reaches the pipeline; an export goes to its user alone',
  async () => {
  const { s, p } = await server({ auth: { kind: 'users', users: new Map([['ann', 'a1'], ['bob', 'b2']]) } });
  try {
    const ann = await login(s, 'ann', 'a1'), bob = await login(s, 'bob', 'b2');
    assert.ok(typeof ann === 'string' && typeof bob === 'string');
    const a = await connect(s, { Cookie: ann }), b = await connect(s, { Cookie: bob });
    assert.deepEqual([a.user, b.user], ['ann', 'bob']);
    a.send({ type: 'open', source: A_STP });
    const first = await p.next();
    b.send({ type: 'open', source: { files: [{ root: 0, path: 'sub/b.glb' }] } });
    const second = await p.next(2);
    assert.deepEqual(p.stopped, [first.effect.start]);
    // The first work's words after its stop: no event.
    const before = s.session.seq;
    first.host.say({ type: 'scene', tree: { name: 'stale' } });
    first.end('done');
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(s.session.seq, before);
    second.host.say({ type: 'scene', tree: { name: 'b' } });
    second.end('done');
    await caughtUp(a, s);
    // Ann exports: the file hers alone, not a blob anyone fetches.
    a.send({ type: 'export', request: { format: 'glb' } });
    const ex = await p.next(3);
    assert.deepEqual(ex.effect.by.user, 'ann');
    const hash = await ex.host.blobs.put(new Uint8Array([4, 5, 6]), 'export');
    ex.end('done', { blob: hash, name: '../model.glb' });
    await caughtUp(a, s);
    const mine = await request(s, `/export/${hash}`, { headers: { Cookie: ann } });
    assert.deepEqual([mine.status, [...mine.bytes]], [200, [4, 5, 6]]);
    assert.match(mine.headers.get('content-disposition') ?? '', /filename="model\.glb"/);
    assert.equal((await request(s, `/export/${hash}`, { headers: { Cookie: bob } })).body?.code, 'serve.noExport');
    assert.equal((await request(s, `/blob/${hash}`, { headers: { Cookie: ann } })).body?.code, 'serve.notFound');
    // Every event names its user: ann's open, then bob's that replaced it.
    const opened = events(b).filter((e) => e.type === 'opened').map((e) => e.by?.user);
    assert.deepEqual(opened, ['ann', 'bob']);
  } finally {
    await s.close();
  }
});

test('serve: beats when nothing else is said; a client fallen behind closed, the others kept', async () => {
  const { s } = await server({ beatMs: 20 });
  try {
    const a = await connect(s);
    await a.until((m) => m.type === 'beat', 500);
  } finally {
    await s.close();
  }
  // (Every send finds it behind: closed on its first, the welcome's, so it never joins; the server stays up.)
  const slow = await server({ dropBytes: -1 });
  try {
    await assert.rejects(connect(slow.s));
    const status = await upgrade(slow.s, { Origin: slow.s.url, Host: new URL(slow.s.url).host });
    assert.equal(status.status, 101);
  } finally {
    await slow.s.close();
  }
});

test('serve: Host and Origin checked with or without a login; no cookie, a stale cookie, a wrong password refused',
  async () => {
  const { s } = await server({ auth: { kind: 'password', password: 'pw' } });
  try {
    const host = new URL(s.url).host;
    const rebound = await upgrade(s, { Origin: s.url, Host: 'evil.example:' + new URL(s.url).port });
    assert.deepEqual([rebound.status, rebound.body.code], [421, 'serve.badHost']);
    // The server's own name on another port: not its host either.
    assert.equal((await upgrade(s, { Origin: s.url, Host: '127.0.0.1:1' })).body.code, 'serve.badHost');
    assert.equal((await upgrade(s, { Origin: s.url.replace(/:\d+$/, ':1'), Host: host })).body.code,
      'serve.badOrigin');
    // A plain request's Host too (fetch won't set one: node:http does).
    const plain = await new Promise<number>((resolve) => http.get({ host: '127.0.0.1', port: new URL(s.url).port,
      path: '/session.json', headers: { Host: 'evil.example' } }, (res) => {
      res.resume();
      resolve(res.statusCode!);
    }));
    assert.equal(plain, 421);
    // The server's own host and port under the other scheme: not its origin.
    assert.equal((await upgrade(s, { Origin: s.url.replace(/^http:/, 'https:'), Host: host })).body.code,
      'serve.badOrigin');
    const other = await upgrade(s, { Origin: 'http://evil.example', Host: host });
    assert.deepEqual([other.status, other.body.code], [403, 'serve.badOrigin']);
    assert.equal((await upgrade(s, { Host: host })).body.code, 'serve.badOrigin');
    assert.equal((await upgrade(s, { Origin: s.url, Host: host })).body.code, 'serve.loginNeeded');
    assert.equal((await upgrade(s, { Origin: s.url, Host: host, Cookie: 'kerne-session=' + 'ab'.repeat(32) })).body
      .code, 'serve.loginNeeded');
    assert.equal((await upgrade(s, { Origin: s.url, Host: host }, '/other')).body.code, 'serve.notFound');
    assert.equal((await request(s, '/session.json')).body?.code, 'serve.loginNeeded');
    assert.equal((await request(s, '/')).status, 303);
    assert.deepEqual(await login(s, undefined, 'wrong'), { status: 401, code: 'serve.badLogin' });
    // A POST from another site: refused before the password is looked at.
    const cross = await request(s, '/login', { method: 'POST', headers: { Origin: 'http://evil.example',
      'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'pw' }) });
    assert.equal(cross.body?.code, 'serve.badOrigin');
    const cookie = await login(s, undefined, 'pw');
    assert.equal(typeof cookie, 'string');
    const info = await request(s, '/session.json', { headers: { Cookie: cookie as string } });
    assert.deepEqual([info.body?.server, info.body?.user], [true, 'local']);
    // Logged out: the cookie no longer counts.
    await request(s, '/logout', { method: 'POST', headers: { Cookie: cookie as string, Origin: s.url } });
    assert.equal((await request(s, '/session.json', { headers: { Cookie: cookie as string } })).body?.code,
      'serve.loginNeeded');
  } finally {
    await s.close();
  }
});

/** A POST of a login through node:http, which (unlike fetch) sets Host: its status, code and cookie's attributes. */
function rawLogin(s: Server, headers: Record<string, string>): Promise<{ status: number; code?: string;
  attributes?: string[] }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: new URL(s.url).port, path: '/login', method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers } }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c: string) => { text += c; });
      res.on('end', () => {
        const set = res.headers['set-cookie']?.[0];
        const code = res.statusCode === 200 ? undefined : (JSON.parse(text) as { code?: string }).code;
        resolve({ status: res.statusCode!, ...(code ? { code } : {}),
          ...(set ? { attributes: set.split(';').slice(1).map((x) => x.trim()) } : {}) });
      });
    });
    req.on('error', reject);
    req.end(JSON.stringify({ password: 'pw' }));
  });
}

test('serve: --origin, a proxy that ends TLS: its Host and Origin accepted exactly, its https cookie Secure',
  async () => {
  const proxied = { Host: 'box.tailnet.ts.net', Origin: 'https://box.tailnet.ts.net' };
  const plain = await server({ auth: { kind: 'password', password: 'pw' } });
  const behind = await server({ auth: { kind: 'password', password: 'pw' }, origins: ['https://box.tailnet.ts.net'] });
  const insecure = await server({ auth: { kind: 'password', password: 'pw' }, origins: ['http://box.lan:8080'] });
  try {
    // Without the option: refused, the Host first.
    assert.deepEqual([(await upgrade(plain.s, proxied)).status, (await upgrade(plain.s, proxied)).body.code],
      [421, 'serve.badHost']);
    assert.equal((await rawLogin(plain.s, proxied)).code, 'serve.badHost');
    // With it: the upgrade reaches the login check, a login succeeds with a Secure cookie.
    assert.equal((await upgrade(behind.s, proxied)).body.code, 'serve.loginNeeded');
    const ok = await rawLogin(behind.s, proxied);
    assert.equal(ok.status, 200);
    assert.ok(ok.attributes?.includes('Secure'));
    assert.ok(ok.attributes?.includes('HttpOnly'));
    // The same host with an explicit default port is the same Host.
    assert.equal((await upgrade(behind.s, { ...proxied, Host: 'box.tailnet.ts.net:443' })).body.code,
      'serve.loginNeeded');
    // Only exactly: another scheme or port, as Origin or as Host, is refused.
    assert.equal((await upgrade(behind.s, { ...proxied, Origin: 'http://box.tailnet.ts.net' })).body.code,
      'serve.badOrigin');
    assert.equal((await upgrade(behind.s, { ...proxied, Origin: 'https://box.tailnet.ts.net:8443' })).body.code,
      'serve.badOrigin');
    assert.equal((await upgrade(behind.s, { ...proxied, Host: 'box.tailnet.ts.net:8443' })).body.code,
      'serve.badHost');
    assert.equal((await upgrade(behind.s, { ...proxied, Host: 'other.tailnet.ts.net' })).body.code, 'serve.badHost');
    assert.equal((await rawLogin(behind.s, { ...proxied, Origin: 'https://evil.example' })).code, 'serve.badOrigin');
    // The server's own address still works beside it, its cookie Secure as the proxied origin is https.
    const own = await rawLogin(behind.s, { Host: new URL(behind.s.url).host, Origin: behind.s.url });
    assert.ok(own.attributes?.includes('Secure'));
    // Forwarded headers are not read.
    assert.equal((await upgrade(plain.s, { ...proxied, 'X-Forwarded-Host': new URL(plain.s.url).host,
      'X-Forwarded-Proto': 'http' })).body.code, 'serve.badHost');
    // An http --origin with a port: accepted on that port, and its cookie not Secure.
    const lan = await rawLogin(insecure.s, { Host: 'box.lan:8080', Origin: 'http://box.lan:8080' });
    assert.equal(lan.status, 200);
    assert.ok(!lan.attributes?.includes('Secure'));
    assert.equal((await rawLogin(insecure.s, { Host: 'box.lan', Origin: 'http://box.lan:8080' })).code,
      'serve.badHost');
    // Without the option the server's own cookie is not Secure either (plain http on loopback).
    const mine = await rawLogin(plain.s, { Host: new URL(plain.s.url).host, Origin: plain.s.url });
    assert.ok(!mine.attributes?.includes('Secure'));
  } finally {
    await plain.s.close();
    await behind.s.close();
    await insecure.s.close();
  }
});

test('serve: failed logins limited per address', async () => {
  const { s } = await server({ auth: { kind: 'password', password: 'pw' } });
  try {
    for (let i = 0; i < 5; i++) {
      assert.equal((await login(s, undefined, 'no') as { code: string }).code, 'serve.badLogin');
    }
    assert.deepEqual(await login(s, undefined, 'pw'), { status: 429, code: 'serve.rateLimited' });
  } finally {
    await s.close();
  }
});

test('serve: roots listed; uploads kept under their limit and opened; the viewer\'s build served from --client',
  async () => {
  const client = path.join(dir, 'client');
  fs.mkdirSync(client, { recursive: true });
  fs.writeFileSync(path.join(client, 'index.html'), '<!doctype html>');
  const { s, p } = await server({ uploadLimit: 8, client });
  try {
    const roots = await request(s, '/roots');
    assert.deepEqual(roots.body, { roots: [{ index: 0, name: 'root', files: [{ path: 'a.stp', size: 13 },
      { path: 'sub/b.glb', size: 3 }] }] });
    const big = await request(s, '/upload', { method: 'POST', headers: { Origin: s.url }, body: new Uint8Array(9) });
    assert.deepEqual([big.status, big.body?.code], [413, 'serve.tooLarge']);
    // Sent in chunks, with no length to refuse it by: refused as it passes the limit.
    const chunks = new ReadableStream<Uint8Array>({ start(c) {
      c.enqueue(new Uint8Array(5));
      c.enqueue(new Uint8Array(5));
      c.close();
    } });
    const streamed = await request(s, '/upload', { method: 'POST', headers: { Origin: s.url }, body: chunks,
      duplex: 'half' } as RequestInit);
    assert.deepEqual([streamed.status, streamed.body?.code], [413, 'serve.tooLarge']);
    // A length declared over the limit: refused before any of the body is sent.
    const early = await new Promise<number | string>((resolve) => {
      const req = http.request({ host: '127.0.0.1', port: new URL(s.url).port, path: '/upload', method: 'POST',
        headers: { Origin: s.url, Host: new URL(s.url).host, 'Content-Length': String(2 ** 30) } }, (res) => {
        res.resume();
        resolve(res.statusCode!);
      });
      req.on('error', () => resolve('error'));
      setTimeout(() => { resolve('no answer'); req.destroy(); }, 2000);
      req.flushHeaders();
    });
    assert.equal(early, 413);
    const up = await request(s, '/upload', { method: 'POST', headers: { Origin: s.url },
      body: new Uint8Array([1, 2]) });
    assert.equal(up.status, 200);
    const a = await connect(s);
    a.send({ type: 'open', source: { files: [{ upload: up.body!.upload, name: 'mine.stl' }] } });
    const w = await p.next();
    assert.deepEqual(await w.host.read((w.effect.source as { files: unknown[] }).files[0] as never),
      { name: 'mine.stl', bytes: new Uint8Array([1, 2]) });
    const page = await request(s, '/');
    assert.deepEqual([page.status, page.headers.get('content-type')], [200, 'text/html; charset=utf-8']);
    assert.equal((await request(s, '/../serve-helpers.ts')).status, 404);
    assert.equal((await request(s, '/nothing.js')).body?.code, 'serve.notFound');
  } finally {
    await s.close();
  }
});

test('serve: the viewer\'s page marked a server\'s client before its first </head>, GET and HEAD alike; other '
  + 'files and a page without one as they are; no service worker', async () => {
  const client = path.join(dir, 'client-meta');
  fs.mkdirSync(client, { recursive: true });
  const page = '<!doctype html><html><head><title>v</title></head><body><p>&lt;/head&gt;</p></head></body></html>';
  const marked = '<!doctype html><html><head><title>v</title><meta name="kerne-session" content="1"></head>'
    + '<body><p>&lt;/head&gt;</p></head></body></html>';
  fs.writeFileSync(path.join(client, 'index.html'), page);
  fs.writeFileSync(path.join(client, 'app.js'), 'const s = "</head>";');
  const { s } = await server({ client });
  try {
    const text = (r: { bytes: Uint8Array }) => new TextDecoder().decode(r.bytes);
    for (const at of ['/', '/index.html']) {
      const got = await request(s, at), head = await request(s, at, { method: 'HEAD' });
      assert.deepEqual([got.status, text(got), got.headers.get('cache-control')], [200, marked, 'no-cache']);
      assert.equal(got.headers.get('content-length'), String(Buffer.byteLength(marked)));
      assert.deepEqual([head.status, head.headers.get('content-length'), head.headers.get('cache-control'),
        head.bytes.length], [200, String(Buffer.byteLength(marked)), 'no-cache', 0]);
    }
    const js = await request(s, '/app.js');
    assert.deepEqual([js.status, text(js)], [200, 'const s = "</head>";']);
    // No service worker, whatever the build holds: registerSW.js an empty script, the worker's scripts not found.
    for (const f of ['registerSW.js', 'sw.js', 'workbox-1a2b.js']) fs.writeFileSync(path.join(client, f), 'x = 1;');
    const reg = await request(s, '/registerSW.js'), regHead = await request(s, '/registerSW.js', { method: 'HEAD' });
    assert.deepEqual([reg.status, reg.headers.get('content-type'), regHead.status], [200, 'text/javascript', 200]);
    assert.ok(text(reg).split('\n').every((l) => l === '' || l.startsWith('//')), 'registers nothing');
    assert.equal(regHead.headers.get('content-length'), String(reg.bytes.length));
    for (const at of ['/sw.js', '/workbox-1a2b.js']) {
      const r = await request(s, at);
      assert.deepEqual([r.status, r.body?.code, r.body?.data], [404, 'serve.notFound', { path: at }]);
    }
    assert.equal(text(await request(s, '/')), marked);
    fs.writeFileSync(path.join(client, 'index.html'), '<!doctype html><p>no head</p>');
    const bare = await request(s, '/');
    assert.deepEqual([bare.status, text(bare), bare.headers.get('content-length')],
      [200, '<!doctype html><p>no head</p>', '29']);
  } finally {
    await s.close();
  }
});

test('serve: the first open isn\'t undone; a second open\'s undo opens the first again', async () => {
  const { s, p } = await server();
  try {
    const a = await connect(s);
    const B_GLB = { files: [{ root: 0, path: 'sub/b.glb' }] };
    a.send({ type: 'open', source: A_STP });
    await p.next();
    await caughtUp(a, s);
    const none = a.send({ type: 'undo' });
    await a.until((m) => m.type === 'refused' && m.id === none);
    assert.deepEqual(refusals(a), [[none, 'session.nothingToUndo']]);
    a.send({ type: 'open', source: B_GLB });
    await p.next(2);
    await caughtUp(a, s);
    const back = a.send({ type: 'undo' });
    await a.until((m) => (m.type === 'refused' && m.id === back) || events(a).filter((e) => e.type === 'opened')
      .length === 3);
    assert.deepEqual(refusals(a), [[none, 'session.nothingToUndo']]);
    await p.next(3);
    await caughtUp(a, s);
    assert.deepEqual(events(a).flatMap((e) => (e.type === 'opened' ? [e.source] : [])), [A_STP, B_GLB, A_STP]);
  } finally {
    await s.close();
  }
});

test('serve: --log writes every event as a line of JSON', async () => {
  const lines: string[] = [];
  const { s } = await server({ log: (l) => lines.push(l) });
  try {
    const a = await connect(s);
    a.send({ type: 'detection', values: { angle: 30 } });
    // (Caught up already before the command arrives: wait for its event.)
    await a.until(() => a.replica.seq === 2);
    assert.deepEqual(lines.map((l) => (JSON.parse(l) as SessionEvent).type), ['joined', 'detection']);
    assert.deepEqual(lines.map((l) => (JSON.parse(l) as SessionEvent).seq), [1, 2]);
  } finally {
    await s.close();
  }
});

test('serve: the command line: a port out of range, a certificate without its key, workers and the cache\'s size',
  async () => {
  const io = () => {
    const out = { stdout: '', stderr: '' };
    return { out, io: { stdout: { write: (t: string) => { out.stdout += t; return true; } },
      stderr: { write: (t: string) => { out.stderr += t; return true; } }, stdin: process.stdin } as never };
  };
  const refused: string[] = [], options: unknown[] = [];
  // (A pipeline given and the server stopped as it starts: a command line it takes exits 0.)
  const stopped = AbortSignal.abort();
  const run = (argv: string[]) => kerneCli(['serve', ...argv], io().io, {}, { onRefused: (r: ServeRefusal) => {
    refused.push(r.code);
    if (r.code === 'serve.badOption') options.push([r.data.option, r.data.given]);
  }, pipeline: new ScriptedPipeline(), signal: stopped });
  assert.equal(await run(['--port', '0']), 0);
  assert.equal(await run(['--port', '70000']), 1);
  assert.equal(await run(['--cert', 'c.pem']), 1);
  assert.equal(await run(['--root', path.join(dir, 'none')]), 1);
  assert.equal(await run(['--password', 'a', '--user', 'b:c']), 1);
  assert.equal(await run(['--user', 'nocolon']), 1);
  for (const bad of ['https://box.ts.net/viewer', 'ftp://box', 'box.ts.net', 'https://u@box.ts.net']) {
    assert.equal(await run(['--origin', 'https://fine.ts.net', '--origin', bad]), 1);
  }
  for (const bad of [['-j', '0'], ['--workers', '1.5'], ['--workers', 'x'], ['--cache-size', '0']]) {
    assert.equal(await run(['--port', '0', ...bad]), 1);
  }
  // Good ones pass.
  assert.equal(await run(['--port', '0', '--origin', 'https://box.ts.net/', '-j', '3', '--cache-size', '64']), 0);
  assert.deepEqual(refused, ['serve.badOption', 'serve.badOption', 'serve.badOption', 'serve.badOption',
    'serve.badUsers', 'serve.badOption', 'serve.badOption', 'serve.badOption', 'serve.badOption', 'serve.badOption',
    'serve.badOption', 'serve.badOption', 'serve.badOption']);
  assert.deepEqual(options.slice(4), [['origin', 'https://box.ts.net/viewer'], ['origin', 'ftp://box'],
    ['origin', 'box.ts.net'], ['origin', 'https://u@box.ts.net'], ['workers', '0'], ['workers', '1.5'],
    ['workers', 'x'], ['cache-size', '0']]);
  const h = io();
  assert.equal(await kerneCli(['serve', '--help'], h.io), 0);
  assert.equal(h.out.stdout, SERVE_USAGE);
});

test('serve: a work failing for the pipeline\'s worker said on standard error by its code, a model\'s failure not',
  async () => {
  const p = new ScriptedPipeline(), stop = new AbortController();
  let stderr = '';
  const io = { stdout: { write: () => true }, stderr: { write: (t: string) => { stderr += t; return true; } },
    stdin: process.stdin } as never;
  let serving!: (s: Server) => void;
  const up = new Promise<Server>((r) => { serving = r; });
  // (--client given, so no notice of a viewer missing joins the lines.)
  const ran = kerneCli(['serve', '--port', '0', '--root', root, '--client', dir], io, {}, { pipeline: p,
    signal: stop.signal, onServing: serving });
  const s = await up;
  try {
    const a = await connect(s);
    const lines: string[] = [];
    for (const [i, detail] of [{ code: 'workerLost', error: 'gone' }, { code: 'setupFailed', error: 'no pools' },
      { code: 'open.unreadable', error: 'x' }].entries()) {
      a.send({ type: 'open', source: A_STP });
      (await p.next(i + 1)).end('failed', detail);
      await a.until(() => events(a).filter((e) => e.type === 'ended').length === i + 1);
      lines.push(stderr.split('\n').filter((l) => l && !l.includes(s.url)).join('\n'));
    }
    const said = (code: 'serve.workerLost' | 'serve.setupFailed', error: string) =>
      `kerne-cli serve: ${SERVE_REFUSAL_MESSAGES[code]({ error })}`;
    assert.deepEqual(lines, [said('serve.workerLost', 'gone'),
      `${said('serve.workerLost', 'gone')}\n${said('serve.setupFailed', 'no pools')}`,
      `${said('serve.workerLost', 'gone')}\n${said('serve.setupFailed', 'no pools')}`]);
    await a.close();
  } finally {
    stop.abort();
    assert.equal(await ran, 0);
  }
});

test('serve: blobs past the budget go least recently used first, never one the session\'s state names', async () => {
  const { s, p } = await server({ blobBudget: 12 });
  try {
    const a = await connect(s);
    a.send({ type: 'open', source: A_STP });
    const w = await p.next();
    // (The work's own puts stay pinned until it next says something: the rest go to the store as no work's.)
    const put = (n: number) => s.blobs.put(new Uint8Array(4).fill(n), 'mesh');
    const kept = () => [1, 2, 3, 4, 5, 6].filter((n) => s.blobs.has(hashes[n]!));
    const hashes: Record<number, string> = {};
    hashes[1] = await w.host.blobs.put(new Uint8Array(4).fill(1), 'mesh');
    w.host.say({ type: 'mesh', part: 0, blobs: [hashes[1]] });
    await caughtUp(a, s);
    hashes[2] = await put(2);
    hashes[3] = await put(3);
    assert.deepEqual(kept(), [1, 2, 3]);
    // 16 bytes past 12: the oldest unnamed goes; the named one, older, stays.
    hashes[4] = await put(4);
    assert.deepEqual(kept(), [1, 3, 4]);
    // A fetch counts as a use: 3 fetched, 4 is now the least recently used.
    assert.equal((await request(s, `/blob/${hashes[3]}`)).status, 200);
    hashes[5] = await put(5);
    assert.deepEqual([kept(), s.blobs.bytes], [[1, 3, 5], 12]);
    // The same bytes again: kept once.
    assert.equal(await put(5), hashes[5]);
    assert.equal(s.blobs.size, 3);
    // No longer named (the part's mesh replaced): it goes first.
    w.host.say({ type: 'mesh', part: 0, blobs: [] });
    await caughtUp(a, s);
    hashes[6] = await put(6);
    assert.deepEqual(kept(), [3, 5, 6]);
  } finally {
    await s.close();
  }
});

test('serve: the checkout\'s viewer found from the module\'s own place: a checkout\'s, none installed or alone',
  () => {
  assert.equal(checkoutViewer(), path.resolve(import.meta.dirname, '../../kerne-gui/dist'));
  const t = fs.mkdtempSync(path.join(dir, 'tree-'));
  const at = (...p: string[]) => {
    fs.mkdirSync(path.join(t, ...p.slice(0, -1)), { recursive: true });
    fs.writeFileSync(path.join(t, ...p), '{}');
    return pathToFileURL(path.join(t, ...p)).href;
  };
  const checkout = at('a', 'packages', 'kerne-cli', 'src', 'serve.ts');
  assert.equal(checkoutViewer(checkout), null, 'no kerne-gui beside it');
  at('a', 'packages', 'kerne-gui', 'package.json');
  assert.equal(checkoutViewer(checkout), path.join(t, 'a', 'packages', 'kerne-gui', 'dist'));
  assert.equal(checkoutViewer(at('a', 'packages', 'kerne-cli', 'lib', 'serve.js')),
    path.join(t, 'a', 'packages', 'kerne-gui', 'dist'));
  at('b', 'node_modules', '@ncotb', 'kerne-gui', 'package.json');
  assert.equal(checkoutViewer(at('b', 'node_modules', '@ncotb', 'kerne-cli', 'src', 'serve.ts')), null);
  at('c', 'packages', 'kerne-gui', 'package.json');
  assert.equal(checkoutViewer(at('c', 'packages', 'other', 'src', 'serve.ts')), null, 'not kerne-cli');
});

test('serve: without --client the viewer\'s build where it\'s built, else none and a notice; --client wins',
  async () => {
  const build = (name: string, page?: string) => {
    const d = fs.mkdtempSync(path.join(dir, `${name}-`));
    if (page !== undefined) fs.writeFileSync(path.join(d, 'index.html'), page);
    return d;
  };
  const built = build('built', 'the default'), given = build('given', 'the given'), empty = build('empty');
  const run = async (argv: string[], viewerDir: string | null, installedDir: string | null = null) => {
    let stderr = '';
    const notices: ServeRefusal[] = [], stop = new AbortController();
    const io = { stdout: { write: () => true }, stderr: { write: (t: string) => { stderr += t; return true; } },
      stdin: process.stdin } as never;
    let serving!: (s: Server) => void;
    const up = new Promise<Server>((r) => { serving = r; });
    const ran = kerneCli(['serve', '--port', '0', ...argv], io, {}, { pipeline: new ScriptedPipeline(),
      signal: stop.signal, onServing: serving, onNotice: (n: ServeRefusal) => notices.push(n), viewerDir,
      installedDir });
    const s = await up;
    try {
      const r = await request(s, '/');
      return { status: r.status, page: r.status === 200 ? new TextDecoder().decode(r.bytes) : r.body?.code, notices,
        stderr: stderr.split('\n').filter((l) => l && !l.includes(s.url)) };
    } finally {
      stop.abort();
      assert.equal(await ran, 0);
    }
  };
  const said = (d: string | null) => `kerne-cli serve: ${serveRefusal('serve.noClient', { dir: d }).message}`;
  // The default where built: served, nothing said.
  assert.deepEqual(await run([], built), { status: 200, page: 'the default', notices: [], stderr: [] });
  // No build there, or no checkout: serve starts with no viewer, and says so by its code.
  for (const d of [empty, path.join(dir, 'never-made'), null]) {
    const r = await run([], d);
    assert.deepEqual([r.status, r.page], [404, 'serve.notFound']);
    assert.deepEqual(r.notices.map((n) => [n.code, n.data]), [['serve.noClient', { dir: d }]]);
    assert.deepEqual(r.stderr, [said(d)]);
  }
  // The installed package's build: served where the first place holds none, never over one that does; one that
  // holds no build is as none.
  const installed = build('installed', 'the installed');
  for (const d of [empty, null]) {
    assert.deepEqual(await run([], d, installed), { status: 200, page: 'the installed', notices: [], stderr: [] });
    const r = await run([], d, empty);
    assert.deepEqual([r.status, r.notices.map((n) => [n.code, n.data])], [404, [['serve.noClient', { dir: d }]]]);
  }
  assert.deepEqual(await run([], built, installed), { status: 200, page: 'the default', notices: [], stderr: [] });
  // --client over the default and the installed, built or not.
  for (const d of [built, empty, null]) {
    assert.deepEqual(await run(['--client', given], d, installed),
      { status: 200, page: 'the given', notices: [], stderr: [] });
  }
});

test('serve: the installed viewer is the package\'s build directory where it holds one; none where the package ' +
  'isn\'t installed or holds no build; another failure of its import thrown', async () => {
  const d = fs.mkdtempSync(path.join(dir, 'pkg-'));
  assert.equal(await installedViewer(async () => ({ buildDir: d })), null, 'no index.html');
  fs.writeFileSync(path.join(d, 'index.html'), '');
  assert.equal(await installedViewer(async () => ({ buildDir: d })), d);
  const missing = Object.assign(new Error('x'), { code: 'ERR_MODULE_NOT_FOUND' });
  assert.equal(await installedViewer(() => Promise.reject(missing)), null);
  await assert.rejects(installedViewer(() => Promise.reject(new SyntaxError('broken'))), SyntaxError);
  // (The repository's own package: there, with no build.)
  assert.equal(await installedViewer(), null);
});

test('serve: an upload\'s answer is the source an open of it gives, its ?name= the name read; a bad name refused',
  async () => {
  const { s, p } = await server({});
  try {
    const send = (q: string) => request(s, `/upload${q}`, { method: 'POST', headers: { Origin: s.url },
      body: new Uint8Array([7, 8, 9]) });
    const named = await send(`?name=${encodeURIComponent('my part \u00e9.step')}`);
    assert.equal(named.status, 200);
    const id = named.body!.upload as string;
    assert.deepEqual(named.body,
      { upload: id, size: 3, source: { files: [{ upload: id, name: 'my part \u00e9.step' }] } });
    // (The answer's source sent as it is: the work reads the file under the name given.)
    const a = await connect(s);
    a.send({ type: 'open', source: named.body!.source as never });
    const w = await p.next();
    assert.deepEqual(await w.host.read((w.effect.source as { files: unknown[] }).files[0] as never),
      { name: 'my part \u00e9.step', bytes: new Uint8Array([7, 8, 9]) });
    await a.close();
    const bare = await send('');
    assert.deepEqual(bare.body?.source, { files: [{ upload: bare.body!.upload }] });
    for (const bad of ['', '.', '..', 'a/b', 'a\\b', 'a\u0000b']) {
      const r = await send(`?name=${encodeURIComponent(bad)}`);
      assert.deepEqual([r.status, r.body?.code, r.body?.data], [400, 'serve.badRequest', { at: 'name' }], bad);
    }
  } finally {
    await s.close();
  }
});

test('serve: /source/<n> the open source\'s n-th file as it is on disk, flagged where it differs from what the open '
  + 'read', async () => {
  const top = path.join(dir, 'source-root');
  fs.mkdirSync(top, { recursive: true });
  const x = path.join(top, 'x.stp'), y = path.join(top, 'y b.stp');
  fs.writeFileSync(x, 'one');
  fs.writeFileSync(y, 'two!');
  // (Opens not undone, so an open's source is the only one the session names.)
  const { s, p } = await server({ roots: [top], session: { undoOpen: false } });
  try {
    const get = (n: string, init?: RequestInit) => request(s, `/source/${n}`, init);
    const what = async (n: string, init?: RequestInit) => {
      const r = await get(n, init);
      return [r.status, new TextDecoder().decode(r.bytes), r.headers.get('content-disposition'),
        r.headers.get('x-kerne-changed')];
    };
    const notFound = async (n: string) => {
      const r = await get(n);
      assert.deepEqual([r.status, r.body?.code, r.body?.data], [404, 'serve.notFound', { path: `/source/${n}` }], n);
    };
    // Nothing open.
    await notFound('0');
    const up = await request(s, `/upload?name=${encodeURIComponent('my part.glb')}`, { method: 'POST',
      headers: { Origin: s.url }, body: new Uint8Array([65, 66]) });
    const id = up.body!.upload as string;
    const source = { files: [{ root: 0, path: 'x.stp' }, { root: 0, path: 'y b.stp' }, { upload: id,
      name: 'my part.glb' }] };
    const a = await connect(s);
    a.send({ type: 'open', source });
    const w = await p.next();
    await caughtUp(a, s);
    // Before the open has read a file there's nothing to compare it with: served, not flagged.
    fs.writeFileSync(x, 'uno');
    assert.deepEqual(await what('0'), [200, 'uno', 'attachment; filename="x.stp"', null]);
    for (const f of source.files) await w.host.read(f as never);
    w.host.say({ type: 'scene', tree: { name: 'x' } });
    w.end('done');
    await caughtUp(a, s);
    assert.deepEqual(await what('0'), [200, 'uno', 'attachment; filename="x.stp"', null]);
    assert.deepEqual(await what('1'), [200, 'two!', 'attachment; filename="y_b.stp"', null]);
    assert.deepEqual(await what('2'), [200, 'AB', 'attachment; filename="my_part.glb"', null]);
    const head = await get('1', { method: 'HEAD' });
    assert.deepEqual([head.status, head.bytes.length, head.headers.get('content-length'),
      head.headers.get('content-disposition')], [200, 0, '4', 'attachment; filename="y_b.stp"']);
    for (const n of ['3', '-1', '01', '1.0', 'x', '', '0/']) await notFound(n);
    // Changed since the open read it: the same size (its first byte alone) by its hash, another size; the bytes as
    // they are now. Back as it was read, not flagged.
    fs.writeFileSync(x, 'ano');
    fs.writeFileSync(y, 'two!!');
    assert.deepEqual(await what('0'), [200, 'ano', 'attachment; filename="x.stp"', '1']);
    assert.deepEqual(await what('1'), [200, 'two!!', 'attachment; filename="y_b.stp"', '1']);
    assert.equal((await get('0', { method: 'HEAD' })).headers.get('x-kerne-changed'), '1');
    // Read again by work that isn't an open (an export): still compared with what the open read.
    a.send({ type: 'export', request: { format: 'glb' } });
    const ex = await p.next(2);
    await ex.host.read(source.files[0]! as never);
    ex.end('cancelled');
    await caughtUp(a, s);
    assert.deepEqual(await what('0'), [200, 'ano', 'attachment; filename="x.stp"', '1']);
    fs.writeFileSync(x, 'uno');
    assert.deepEqual(await what('0'), [200, 'uno', 'attachment; filename="x.stp"', null]);
    // Gone from disk: not found.
    fs.rmSync(y);
    await notFound('1');
    fs.writeFileSync(y, 'two!');
    // Another open: its files are what /source/ serves. The first open's reads are forgotten once no source names
    // them: opened again, before its read, x isn't flagged.
    a.send({ type: 'open', source: { files: [{ root: 0, path: 'y b.stp' }] } });
    const w2 = await p.next(3);
    await caughtUp(a, s);
    assert.deepEqual(await what('0'), [200, 'two!', 'attachment; filename="y_b.stp"', null]);
    await notFound('1');
    w2.end('done');
    await caughtUp(a, s);
    a.send({ type: 'open', source: { files: [{ root: 0, path: 'x.stp' }] } });
    await p.next(4);
    await caughtUp(a, s);
    fs.writeFileSync(x, 'one');
    assert.deepEqual(await what('0'), [200, 'one', 'attachment; filename="x.stp"', null]);
  } finally {
    await s.close();
  }
  // Login-checked as every route.
  const { s: locked } = await server({ roots: [top], auth: { kind: 'password', password: 'pw' } });
  try {
    const r = await request(locked, '/source/0');
    assert.deepEqual([r.status, r.body?.code], [401, 'serve.loginNeeded']);
  } finally {
    await locked.close();
  }
});
