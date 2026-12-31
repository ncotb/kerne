// kerne-cli serve: blobs kept and sent compressed (the store's encoder, the routes' Content-Encoding by what a client
// accepts), and the login page.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { test } from 'node:test';
import zlib from 'node:zlib';
import { MemoryBlobStore, type BlobEncoder } from '../src/serve/blobs.ts';
import { loginPage } from '../src/serve/login-page.ts';
import { serveRefusal } from '../src/serve/refusals.ts';
import { acceptsEncoding, brotliBlobs, type Server } from '../src/serve/server.ts';
import { caughtUp, connect, dir, login, request, server } from './serve-helpers.ts';

/** A request by node:http, which decodes nothing and sends only the headers given. */
function raw(s: Server, p: string, headers: Record<string, string> = {}, method = 'GET'):
  Promise<{ status: number; headers: http.IncomingHttpHeaders; bytes: Buffer }> {
  return new Promise((resolve, reject) => {
    const u = new URL(s.url);
    http.request({ host: u.hostname, port: u.port, path: p, method, headers }, (res) => {
      const parts: Buffer[] = [];
      res.on('data', (c: Buffer) => parts.push(c));
      res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, bytes: Buffer.concat(parts) }));
    }).on('error', reject).end();
  });
}

/** Bytes a general codec shrinks well, and differently for each `seed`. */
function repetitive(n: number, seed: number): Uint8Array {
  const b = new Uint8Array(n);
  for (let i = 0; i < n; i++) b[i] = (i % 17) * seed & 255;
  return b;
}

test('serve compress: Accept-Encoding read by name, a quality of 0 a refusal, a star not a name', () => {
  for (const [header, takes] of [['br', true], ['gzip, deflate, br, zstd', true], ['gzip,BR;q=0.5', true],
    ['gzip, br;q=0', false], ['br;q=0.0, gzip', false], ['gzip, deflate', false], ['*', false], ['brotli', false],
    ['', false], [undefined, false], [['gzip', 'br'], true]] as const) {
    assert.equal(acceptsEncoding(header as string | string[] | undefined, 'br'), takes, String(header));
  }
});

test('serve compress: the store keeps a blob encoded where that\'s smaller, counted as kept; else as it was put',
  async () => {
  // (An encoder of the test's own: the first half of the bytes for kind `half`, the bytes and one more for `more`,
  // the same length for `same`, nothing for `none`, a failure for `fail`; each held until `release`.)
  let release!: () => void;
  const held = new Promise<void>((r) => { release = r; });
  const calls: string[] = [];
  const encoder: BlobEncoder = { encoding: 'x-half', encode: async (bytes, kind) => {
    calls.push(kind);
    await held;
    if (kind === 'fail') throw new Error('encoder');
    return kind === 'half' ? bytes.slice(0, bytes.length / 2) : kind === 'more' ? new Uint8Array(bytes.length + 1)
      : kind === 'same' ? bytes.slice() : undefined;
  } };
  const store = new MemoryBlobStore(1000, encoder);
  const put: Record<string, { hash: string; bytes: Uint8Array }> = {};
  for (const [i, kind] of ['half', 'more', 'same', 'none', 'fail'].entries()) {
    const bytes = new Uint8Array(100).fill(i + 1);
    put[kind] = { hash: await store.put(bytes, kind), bytes };
  }
  // Until encoded: as put.
  assert.equal(store.bytes, 500);
  assert.deepEqual([store.get(put.half!.hash)!.bytes, store.get(put.half!.hash)!.encoding], [put.half!.bytes,
    undefined]);
  // The same bytes again: one blob, encoded once.
  assert.equal(await store.put(new Uint8Array(100).fill(1), 'half'), put.half!.hash);
  release();
  await store.settled();
  assert.deepEqual(calls, ['half', 'more', 'same', 'none', 'fail']);
  const half = store.get(put.half!.hash)!;
  assert.deepEqual([half.bytes.length, half.encoding, [...half.bytes].every((x) => x === 1)], [50, 'x-half', true]);
  for (const kind of ['more', 'same', 'none', 'fail']) {
    const b = store.get(put[kind]!.hash)!;
    assert.deepEqual([b.bytes, b.encoding], [put[kind]!.bytes, undefined], kind);
  }
  assert.equal(store.bytes, 450);
  // No encoder: never encoded.
  const plain = new MemoryBlobStore(1000);
  const h = await plain.put(new Uint8Array(100), 'half');
  await plain.settled();
  assert.equal(plain.get(h)!.encoding, undefined);
});

test('serve compress: a blob evicted before its encoding ends isn\'t counted, nor kept', async () => {
  let release!: () => void;
  const held = new Promise<void>((r) => { release = r; });
  const store = new MemoryBlobStore(100, { encoding: 'x',
    encode: async (b) => { await held; return b.slice(0, 10); } });
  const first = await store.put(new Uint8Array(80).fill(1), 'mesh');
  const second = await store.put(new Uint8Array(80).fill(2), 'mesh');
  assert.deepEqual([store.has(first), store.has(second), store.bytes], [false, true, 80]);
  release();
  await store.settled();
  assert.deepEqual([store.has(first), store.get(second)!.bytes.length, store.bytes], [false, 10, 10]);
});

test('serve compress: brotli\'s encoder leaves small blobs alone and gives back what decodes to the bytes',
  async () => {
  assert.equal(await brotliBlobs.encode(repetitive(1023, 3), 'mesh'), undefined);
  const bytes = repetitive(1024, 3), encoded = await brotliBlobs.encode(bytes, 'mesh');
  assert.ok(encoded && encoded.length < bytes.length / 4);
  assert.deepEqual(new Uint8Array(zlib.brotliDecompressSync(encoded)), bytes);
});

test('serve compress: a blob sent as brotli to a client that takes it, decoded to any other; small ones and ' +
  '--no-compress\'s plain', async () => {
  const big = repetitive(64 * 1024, 5), small = repetitive(100, 7);
  for (const compress of [true, false]) {
    const { s } = await server(compress ? {} : { compress: false });
    try {
      const hb = await s.blobs.put(big, 'mesh'), hs = await s.blobs.put(small, 'mesh');
      await s.blobs.settled();
      const taken = await raw(s, `/blob/${hb}`, { 'Accept-Encoding': 'gzip, br' });
      assert.equal(taken.status, 200);
      assert.equal(taken.headers.vary, 'Accept-Encoding');
      assert.equal(taken.headers.etag, `"${hb}"`);
      if (compress) {
        assert.equal(taken.headers['content-encoding'], 'br');
        assert.ok(taken.bytes.length < big.length / 4);
        assert.equal(Number(taken.headers['content-length']), taken.bytes.length);
        assert.deepEqual(new Uint8Array(zlib.brotliDecompressSync(taken.bytes)), big);
        assert.ok(s.blobs.bytes < big.length / 4 + small.length);
        // HEAD: the same headers, no body.
        const head = await raw(s, `/blob/${hb}`, { 'Accept-Encoding': 'br' }, 'HEAD');
        assert.deepEqual([head.headers['content-encoding'], head.headers['content-length'], head.bytes.length],
          ['br', taken.headers['content-length'], 0]);
      } else {
        assert.deepEqual([taken.headers['content-encoding'], new Uint8Array(taken.bytes)], [undefined, big]);
        assert.equal(s.blobs.bytes, big.length + small.length);
      }
      // A client that doesn't take brotli, or refuses it: the bytes as put.
      const others: Record<string, string>[] = [{}, { 'Accept-Encoding': 'gzip' }, { 'Accept-Encoding': 'br;q=0' }];
      for (const accept of others) {
        const plain = await raw(s, `/blob/${hb}`, accept);
        assert.deepEqual([plain.status, plain.headers['content-encoding'], plain.headers['content-length']],
          [200, undefined, String(big.length)]);
        assert.deepEqual(new Uint8Array(plain.bytes), big);
      }
      const little = await raw(s, `/blob/${hs}`, { 'Accept-Encoding': 'br' });
      assert.deepEqual([little.headers['content-encoding'], new Uint8Array(little.bytes)], [undefined, small]);
    } finally {
      await s.close();
    }
  }
});

test('serve compress: an export\'s file fetched and written under --out as it was made, though kept compressed',
  async () => {
  const out = fs.mkdtempSync(path.join(dir, 'out-'));
  const { s, p } = await server({ out });
  try {
    const a = await connect(s);
    a.send({ type: 'open', source: { files: [{ root: 0, path: 'a.stp' }] } });
    const open = await p.next();
    open.host.say({ type: 'scene', tree: { name: 'a' } });
    open.end('done');
    await caughtUp(a, s);
    a.send({ type: 'export', request: { format: 'step' } });
    const ex = await p.next(2);
    const file = repetitive(32 * 1024, 9);
    const hash = await ex.host.blobs.put(file, 'export');
    await s.blobs.settled();
    assert.equal(s.blobs.get(hash)!.encoding, 'br');
    ex.end('done', { blob: hash, name: 'model.step' });
    await caughtUp(a, s);
    const fetched = await raw(s, `/export/${hash}`, { 'Accept-Encoding': 'br' });
    assert.equal(fetched.headers['content-encoding'], 'br');
    assert.deepEqual(new Uint8Array(zlib.brotliDecompressSync(fetched.bytes)), file);
    assert.deepEqual(new Uint8Array((await raw(s, `/export/${hash}`)).bytes), file);
    for (let i = 0; i < 100 && !fs.existsSync(path.join(out, 'model.step')); i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.deepEqual(new Uint8Array(fs.readFileSync(path.join(out, 'model.step'))), file);
  } finally {
    await s.close();
  }
});

test('serve login page: a name field only where users log in by name; a problem said, escaped', () => {
  const one = loginPage({ names: false }), named = loginPage({ names: true });
  for (const page of [one, named]) {
    assert.match(page, /<form method="post" action="\/login">/);
    assert.match(page, /<input id="password" name="password" type="password"/);
    assert.match(page, /<button type="button" id="show" aria-controls="password" aria-pressed="false">/);
    assert.match(page, /<meta name="viewport"/);
    assert.ok(!page.includes('role="alert"'));
  }
  assert.ok(!one.includes('name="user"') && named.includes('name="user"'));
  const said = loginPage({ names: false, problem: 'a <b> & "c"' });
  assert.match(said, /<p id="problem" role="alert">a &#60;b&#62; &#38; &#34;c&#34;<\/p>/);
});

test('serve login page: served to anyone; its form answered with the page saying why, or a cookie and the viewer; ' +
  'a script\'s login with the refusal', async () => {
  for (const named of [false, true]) {
    const { s } = await server({ auth: named ? { kind: 'users', users: new Map([['ann', 'a1']]) }
      : { kind: 'password', password: 'pw' } });
    try {
      const page = await request(s, '/login');
      assert.equal(page.status, 200);
      assert.match(page.headers.get('content-type') ?? '', /^text\/html/);
      assert.equal(new TextDecoder().decode(page.bytes), loginPage({ names: named }));
      const post = (fields: Record<string, string>) => request(s, '/login', { method: 'POST',
        headers: { Origin: s.url, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(fields).toString() });
      const wrong = await post({ ...(named ? { user: 'ann' } : {}), password: 'no' });
      assert.equal(wrong.status, 401);
      assert.equal(new TextDecoder().decode(wrong.bytes), loginPage({ names: named,
        problem: serveRefusal('serve.badLogin', {}).message }));
      assert.equal(wrong.headers.get('set-cookie'), null);
      const right = await post({ ...(named ? { user: 'ann' } : {}), password: named ? 'a1' : 'pw' });
      assert.deepEqual([right.status, right.headers.get('location')], [303, '/']);
      assert.match(right.headers.get('set-cookie') ?? '', /=[0-9a-f]{64}/);
      // A script's (JSON): the refusal, by its code.
      assert.deepEqual(await login(s, named ? 'ann' : undefined, 'no'), { status: 401, code: 'serve.badLogin' });
    } finally {
      await s.close();
    }
  }
});
