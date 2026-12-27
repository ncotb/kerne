// kerne-cli serve from end to end: a real server on serve's own pipeline (serve/pipeline.ts) and real backends, its
// clients scripted on Node's WebSocket and fetch: a corpus file opened from a root, a second user joining while it
// loads, every blob either client's state names fetched, exports (a glb; a glTF and its .bin) fetched by the user
// who asked and no other.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { decodeBlob } from '@ncotb/kerne-pipeline/blobs';
import type { Json, Pipeline, ServerMessage, WorkHost } from '@ncotb/kerne-session';
import { servePipeline } from '../src/serve/pipeline.ts';
import { startServer } from '../src/serve/server.ts';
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
    start: (e, host) => made.pipeline.start(e, { ...host, blobs: { put: async (b: Uint8Array, kind: string) => {
      const h = await host.blobs.put(b, kind);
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
    made.dispose();
  }
});
