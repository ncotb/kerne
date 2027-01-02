// kerne-cli serve from end to end: a real server on serve's own pipeline (serve/pipeline.ts: a worker thread) and
// real backends, its clients scripted on Node's WebSocket and fetch: a corpus file opened from a root, a second user
// joining while it loads, every blob either client's state names fetched, exports (a glb; a glTF and its .bin)
// fetched by the user who asked and no other; a user whose socket drops mid-load joining again with the state of one
// who saw every event; and serve's command line making that pipeline itself.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { decodeBlob } from '@ncotb/kerne-pipeline/blobs';
import { digest, type Json, type Pipeline, type ServerMessage, type WorkHost } from '@ncotb/kerne-session';
import { servePipeline } from '../src/serve/pipeline.ts';
import { kerneCli } from '../src/cli.ts';
import { startServer, type Server } from '../src/serve/server.ts';
import { connect, login, request, same, type Client } from './serve-helpers.ts';

const dir = path.resolve(import.meta.dirname, '../../../test_corpus/third_party/gkv311-opencascade-dataset/step');
const file = 'as1-oc-214-mat.stp';
const skip = fs.existsSync(path.join(dir, file)) ? false : 'corpus not fetched';

/** Every blob a client's events name: work events' `blobs`, and the export's end's file and diagnostics. */
function named(c: Client): Set<string> {
  const out = new Set<string>();
  const take = (e: { type: string; event?: { blobs?: Json }; detail?: Json }) => {
    if (e.type === 'work' && Array.isArray(e.event?.blobs)) for (const h of e.event.blobs) out.add(h as string);
    const d = e.detail as { diagnostics?: unknown } | undefined;
    if (e.type === 'ended' && typeof d?.diagnostics === 'string') out.add(d.diagnostics);
  };
  for (const m of c.messages as ServerMessage[]) {
    if (m.type === 'welcome') for (const e of m.events) take(e as Parameters<typeof take>[0]);
    if (m.type === 'event') take(m.event as Parameters<typeof take>[0]);
  }
  return out;
}

/** The ends a client has seen, in order. */
const ends = (c: Client) => c.messages.flatMap((m) => m.type === 'event' && m.event.type === 'ended' ? [m.event] : []);

test('serve e2e: a corpus file opened, a user joining mid-load, every blob fetched, the export its user\'s', { skip,
  timeout: 300_000 }, async () => {
  const made = servePipeline({ workers: 2 });
  // (The work held after its first blob's put until the second user has joined, so the join is mid-load whatever
  // the host's speed: the pipeline awaits each put before it says the event.)
  let open!: () => void;
  const joined = new Promise<void>((r) => { open = r; });
  let puts = 0;
  const pipeline: Pipeline = {
    start: (e, host) => made.pipeline.start(e, { ...host, blobs: {
      put: async (b: Uint8Array, kind: string, hash?: string) => {
        const h = await host.blobs.put(b, kind, hash);
        if (puts++ === 0) await joined;
        return h;
      } } } as WorkHost),
    stop: (n) => made.pipeline.stop(n),
  };
  const s = await startServer({ roots: [dir], port: 0, pipeline,
    auth: { kind: 'users', users: new Map([['ann', 'a'], ['bob', 'b']]) },
    session: { settings: made.defaults as unknown as Record<string, Json> },
    info: { version: 'test', backends: made.backends } });
  try {
    const ann = await login(s, 'ann', 'a'), bob = await login(s, 'bob', 'b');
    assert.ok(typeof ann === 'string' && typeof bob === 'string');
    assert.deepEqual((await request(s, '/session.json', { headers: { Cookie: ann } })).body?.backends,
      ['kerne', 'smlib']);
    const a = await connect(s, { Cookie: ann });
    a.send({ type: 'open', source: { files: [{ root: 0, path: file }] } });
    await a.until((m) => m.type === 'event' && m.event.type === 'work');
    const b = await connect(s, { Cookie: bob });
    assert.equal(ends(b).length, 0, 'bob joined before the load ended');
    open();
    const loaded = await a.until((m) => m.type === 'event' && m.event.type === 'ended', 240_000);
    assert.equal((loaded as { event: { outcome: string } }).event.outcome, 'done');
    await b.until(() => b.replica.seq === s.session.seq, 10_000);
    assert.ok(same(a, s) && same(b, s));
    // Every blob the state names, fetched by bob, its bytes those its hash names; meshes among them.
    const hashes = named(b);
    assert.deepEqual([...named(a)].sort(), [...hashes].sort());
    for (const h of hashes) {
      const got = await request(s, `/blob/${h}`, { headers: { Cookie: bob } });
      assert.equal(got.status, 200, h);
      assert.equal(createHash('sha256').update(got.bytes).digest('hex'), h);
    }
    const meshes = b.messages.filter((m) => m.type === 'event' && m.event.type === 'work'
      && m.event.event.type === 'mesh');
    const early = b.messages.flatMap((m) => m.type === 'welcome' ? m.events : [])
      .filter((e) => e.type === 'work' && e.event.type === 'mesh');
    assert.ok(meshes.length + early.length > 0);
    // Ann exports: the file hers, fetched by her only, its bytes a glb.
    a.send({ type: 'export', request: { format: 'glb' } });
    await a.until(() => ends(a).length === 2, 240_000);
    const ended = { event: ends(a)[1] as unknown as { outcome: string;
      detail: { blob: string; name: string; diagnostics: string } } };
    assert.equal(ended.event.outcome, 'done');
    const glb = await request(s, `/export/${ended.event.detail.blob}`, { headers: { Cookie: ann } });
    assert.equal(glb.status, 200);
    assert.equal(new TextDecoder().decode(glb.bytes.subarray(0, 4)), 'glTF');
    assert.equal((await request(s, `/export/${ended.event.detail.blob}`, { headers: { Cookie: bob } })).body?.code,
      'serve.noExport');
    const diag = await request(s, `/blob/${ended.event.detail.diagnostics}`, { headers: { Cookie: bob } });
    assert.ok(Array.isArray(decodeBlob(diag.bytes)));
    // Her glTF export next, its buffer beside it: the .gltf and its .bin hers, the glb hers no longer; neither
    // file bob's, by /export/ or as a blob.
    a.send({ type: 'export', request: { format: 'gltf', embed: false } });
    await a.until(() => ends(a).length === 3, 240_000);
    const gltf = ends(a)[2] as unknown as { outcome: string;
      detail: { blob: string; name: string; second?: { blob: string; name: string } } };
    assert.equal(gltf.outcome, 'done');
    const bin = gltf.detail.second?.blob;
    assert.ok(bin && bin !== gltf.detail.blob);
    const json = await request(s, `/export/${gltf.detail.blob}`, { headers: { Cookie: ann } });
    const buffer = await request(s, `/export/${bin}`, { headers: { Cookie: ann } });
    assert.deepEqual([json.status, buffer.status], [200, 200]);
    assert.match(buffer.headers.get('content-disposition') ?? '', /\.bin"/);
    const declared = (JSON.parse(new TextDecoder().decode(json.bytes)) as { buffers: { byteLength: number }[] })
      .buffers[0]!.byteLength;
    assert.equal(buffer.bytes.length >= declared && buffer.bytes.length < declared + 4, true);
    for (const h of [gltf.detail.blob, bin]) {
      assert.equal((await request(s, `/export/${h}`, { headers: { Cookie: bob } })).body?.code, 'serve.noExport');
      assert.equal((await request(s, `/blob/${h}`, { headers: { Cookie: bob } })).body?.code, 'serve.notFound');
    }
    assert.equal((await request(s, `/export/${ended.event.detail.blob}`, { headers: { Cookie: ann } })).body?.code,
      'serve.noExport');
    // A glb again: the .gltf and its .bin both hers no longer, neither pinned.
    a.send({ type: 'export', request: { format: 'glb' } });
    await a.until(() => ends(a).length === 4, 240_000);
    assert.equal((ends(a)[3] as { outcome: string }).outcome, 'done');
    for (const h of [gltf.detail.blob, bin]) {
      assert.equal((await request(s, `/export/${h}`, { headers: { Cookie: ann } })).body?.code, 'serve.noExport');
      assert.equal(s.blobs.pinned(h), false);
    }
    await Promise.all([a.close(), b.close()]);
  } finally {
    await s.close();
    await made.close();
  }
});

test('serve e2e: a user whose socket drops while the file loads joins again, holding what a user who saw every '
  + 'event holds', { skip, timeout: 300_000 }, async () => {
  const made = servePipeline({ workers: 2 });
  // (The work held after its first blob's put until ann has joined again, so her welcome comes with the load under
  // way whatever the host's speed.)
  let open!: () => void;
  const rejoined = new Promise<void>((r) => { open = r; });
  let puts = 0;
  const pipeline: Pipeline = {
    start: (e, host) => made.pipeline.start(e, { ...host, blobs: {
      put: async (b: Uint8Array, kind: string, hash?: string) => {
        const h = await host.blobs.put(b, kind, hash);
        if (puts++ === 0) await rejoined;
        return h;
      } } } as WorkHost),
    stop: (n) => made.pipeline.stop(n),
  };
  const s = await startServer({ roots: [dir], port: 0, pipeline,
    auth: { kind: 'users', users: new Map([['ann', 'a'], ['bob', 'b']]) },
    session: { settings: made.defaults as unknown as Record<string, Json> },
    info: { version: 'test', backends: made.backends } });
  try {
    const ann = await login(s, 'ann', 'a'), bob = await login(s, 'bob', 'b');
    assert.ok(typeof ann === 'string' && typeof bob === 'string');
    // Bob connected throughout: every event as it came.
    const b = await connect(s, { Cookie: bob });
    const a = await connect(s, { Cookie: ann });
    a.send({ type: 'open', source: { files: [{ root: 0, path: file }] } });
    await a.until((m) => m.type === 'event' && m.event.type === 'work');
    // (Her socket gone mid-load: the server sees it close, and she leaves the session.)
    await a.close();
    const again = await connect(s, { Cookie: ann });
    // Her welcome with the load under way: its work begun and not ended.
    const welcome = again.messages.find((m) => m.type === 'welcome') as Extract<ServerMessage, { type: 'welcome' }>;
    assert.ok(welcome.events.some((e) => e.type === 'began'));
    assert.ok(!welcome.events.some((e) => e.type === 'ended'));
    assert.equal(ends(b).length, 0, 'joined again before the load ended');
    open();
    const loaded = await again.until((m) => m.type === 'event' && m.event.type === 'ended', 240_000);
    assert.equal((loaded as { event: { outcome: string } }).event.outcome, 'done');
    await b.until(() => b.replica.seq === s.session.seq, 10_000);
    await again.until(() => again.replica.seq === s.session.seq, 10_000);
    assert.equal(digest(again.replica.shared), digest(b.replica.shared));
    assert.ok(same(again, s) && same(b, s));
    await Promise.all([again.close(), b.close()]);
  } finally {
    await s.close();
    await made.close();
  }
});

test('serve e2e: the command line makes serve\'s own pipeline: its backends and settings said, its workers its own '
  + '(never in the session\'s settings, a client\'s refused); stopped, exit 0',
  async () => {
  const stop = new AbortController();
  let serving!: (s: Server) => void;
  const up = new Promise<Server>((r) => { serving = r; });
  const io = { stdout: { write: () => true }, stderr: { write: () => true }, stdin: process.stdin } as never;
  const ran = kerneCli(['serve', '--port', '0', '-j', '1'], io, {}, { signal: stop.signal, onServing: serving });
  const s = await up;
  try {
    assert.deepEqual((await request(s, '/session.json')).body?.backends, ['kerne', 'smlib']);
    assert.equal(s.session.shared.settings.get('backend'), 'kerne');
    assert.equal(s.session.shared.settings.has('workers'), false);
    const c = await connect(s), id = c.send({ type: 'settings', changes: { workers: 3 } });
    const r = await c.until((m) => m.type === 'refused' && m.id === id) as Extract<ServerMessage, { type: 'refused' }>;
    assert.deepEqual([r.refusal.code, r.refusal.data], ['serve.hostSetting', { setting: 'workers' }]);
    await c.close();
  } finally {
    stop.abort();
    assert.equal(await ran, 0);
  }
});

test('serve e2e: the command line\'s own pipeline\'s worker gone once the command has stopped', { skip,
  timeout: 300_000 }, async () => {
  // (The diagnostic report lists the main thread's running workers; getActiveResourcesInfo names none on Node 26.
  // The count while serving shows the report names this one, so the count after can't pass for a blind listing.)
  const workers = () => (process.report.getReport() as { workers: unknown[] }).workers.length;
  const before = workers();
  const stop = new AbortController();
  let serving!: (s: Server) => void;
  const up = new Promise<Server>((r) => { serving = r; });
  const io = { stdout: { write: () => true }, stderr: { write: () => true }, stdin: process.stdin } as never;
  const ran = kerneCli(['serve', '--port', '0', '-j', '1', '--root', dir], io, {},
    { signal: stop.signal, onServing: serving });
  const s = await up;
  try {
    const a = await connect(s);
    a.send({ type: 'open', source: { files: [{ root: 0, path: file }] } });
    await a.until(() => ends(a).length === 1, 240_000);
    assert.equal((ends(a)[0] as { outcome: string }).outcome, 'done');
    assert.equal(workers(), before + 1);
    await a.close();
  } finally {
    stop.abort();
    assert.equal(await ran, 0);
  }
  assert.equal(workers(), before);
});

test('serve e2e: --cache reaches the pipeline\'s worker: a second load of the same file meshed from the cache', { skip,
  timeout: 300_000 }, async () => {
  const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'serve-cache-'));
  const runs = async (o: { cache?: string }) => {
    const made = servePipeline({ workers: 1, ...o });
    const s = await startServer({ roots: [dir], port: 0, pipeline: made.pipeline,
      session: { settings: made.defaults as unknown as Record<string, Json> } });
    try {
      const a = await connect(s);
      const out: unknown[] = [];
      for (let i = 1; i <= 2; i++) {
        a.send({ type: 'open', source: { files: [{ root: 0, path: file }] } });
        await a.until(() => ends(a).length === i, 240_000);
        assert.equal((ends(a)[i - 1] as { outcome: string }).outcome, 'done');
        const done = a.messages.flatMap((m) => m.type === 'event' && m.event.type === 'work'
          && m.event.event.type === 'done' ? [m.event.event] : []);
        out.push((done[i - 1]?.meshing as { cacheRun?: unknown } | undefined)?.cacheRun);
      }
      await a.close();
      return out as ({ hits: number; misses: number }[] | undefined)[];
    } finally {
      await s.close();
      await made.close();
    }
  };
  try {
    const [first, second] = await runs({ cache });
    // (The primary's cache first: every part meshed anew, then every one a hit.)
    assert.ok(first && second, 'counts reported');
    assert.equal(first[0]!.hits, 0);
    assert.ok(first[0]!.misses > 0);
    assert.deepEqual([second[0]!.hits, second[0]!.misses], [first[0]!.misses, 0]);
    assert.ok(fs.readdirSync(cache).length > 0);
    // Without --cache, no cache in the worker: no counts.
    assert.deepEqual(await runs({}), [undefined, undefined]);
  } finally {
    fs.rmSync(cache, { recursive: true, force: true });
  }
});
