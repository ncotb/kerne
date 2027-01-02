// pipeline-port.ts's two sides joined here by a queue of messages, each cloned as a thread's port clones them
// (structuredClone, its transfer list honoured), with a pipeline written for the test: what a work reads of the
// session's state, what it says, puts, reads and asks for, and how it ends, all as the host has them.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { sha256 } from '@ncotb/cad-scene';
import { parseOptree, printOptree } from '@ncotb/kerne-optree/text';
import { emptyShared, type Effect, type Json, type Pipeline, type WorkEvent, type WorkHost }
  from '@ncotb/kerne-session';
import { OpenError } from '../src/open-error.ts';
import { type FromWorker, portPipeline, type ToWorker } from '../src/pipeline-port.ts';
import { servePipeline } from '../src/pipeline-serve.ts';

const hex = async (b: Uint8Array) => Buffer.from(await sha256(new Uint8Array(b))).toString('hex');
const start = (n: number): Extract<Effect, { start: number }> => ({ start: n, kind: 'run',
  by: { client: 'c', user: 'u' } } as unknown as Extract<Effect, { start: number }>);

/** The two sides joined: the worker's pipeline, and everything each side sent. */
function joined(pipeline: Pipeline) {
  const toWorker: ToWorker[] = [], fromWorker: FromWorker[] = [];
  let take: (m: ToWorker) => void = () => {};
  const port = portPipeline((m, transfer) => {
    const c = structuredClone(m, { transfer });
    toWorker.push(c);
    queueMicrotask(() => take(c));
  });
  take = servePipeline(pipeline, (m, transfer) => {
    const c = structuredClone(m, { transfer });
    fromWorker.push(c);
    queueMicrotask(() => port.message(c));
  });
  return { port, toWorker, fromWorker };
}

function host(over: Partial<WorkHost> = {}) {
  const said: WorkEvent[] = [], puts: { bytes: Uint8Array; kind: string; hash?: string }[] = [];
  const shared = emptyShared();
  const h: WorkHost = { shared, say: (e) => said.push(e),
    blobs: { put: async (bytes, kind, hash) => (puts.push({ bytes, kind, ...(hash ? { hash } : {}) }), hash ?? '') },
    read: async (file) => ({ name: String(file), bytes: Uint8Array.of(1, 2, 3) }), ...over };
  return { h, said, puts, shared };
}

test('a work on the other side reads the session\'s state as it was at its start', async () => {
  let seen: WorkHost | undefined;
  const { port } = joined({ start: async (_e, h) => ((seen = h), { outcome: 'done', detail: { n: 7 } }),
    stop: () => {} });
  const { h, shared } = host();
  shared.optree = parseOptree('kerne-optree 1\nimport a1 "b.step" size=3 sha256=ab\n').optree;
  shared.settings.set('profile', 'fine');
  shared.detection = { angle: 30 };
  shared.overrides.set('a1.4', { alpha: 0.5 });
  shared.selection.add('a1.4/faces/face#12');
  const end = await port.start(start(3), h);
  assert.deepEqual(end, { outcome: 'done', detail: { n: 7 } });
  const s = seen!.shared;
  assert.equal(printOptree(s.optree), printOptree(shared.optree));
  assert.deepEqual([...s.settings], [['profile', 'fine']]);
  assert.deepEqual(s.detection, { angle: 30 });
  assert.deepEqual([...s.overrides], [['a1.4', { alpha: 0.5 }]]);
  assert.deepEqual([...s.selection], ['a1.4/faces/face#12']);
  // No source on the host: none on the other side.
  assert.equal(seen!.source, undefined);
  // A snapshot: the session's state changed since isn't the work's.
  assert.notEqual(s, shared);
});

test('says in order; a blob hashed on the worker\'s side and put with the hash; a read and a source answered',
  async () => {
    const fresh = Uint8Array.of(9, 8, 7), kept = new Uint8Array(8).fill(5).subarray(2, 5);
    const whole = Uint8Array.of(6, 6);
    let got: { read?: { name: string; bytes: Uint8Array }; source?: Uint8Array | undefined; none?: unknown;
      hashes?: string[] } = {};
    const { port } = joined({ stop: () => {}, start: async (_e, h) => {
      h.say({ type: 'progress', done: 1, total: 2 } as unknown as WorkEvent);
      const hashes = [await h.blobs.put(fresh, 'mesh'), await h.blobs.put(kept, 'model'),
        await h.blobs.put(whole, 'model')];
      h.say({ type: 'progress', done: 2, total: 2 } as unknown as WorkEvent);
      got = { hashes, read: await h.read('f.step'),
        source: await h.source!({ name: 's.step', size: 2, sha256: 'ab' }),
        none: await h.source!({ name: 'gone.step', sha256: 'cd' }) };
      return { outcome: 'done' };
    } });
    const asked: unknown[] = [];
    const { h, said, puts } = host({ source: async (named) => (asked.push(named),
      named.name === 's.step' ? Uint8Array.of(4, 4) : undefined) });
    assert.deepEqual(await port.start(start(1), h), { outcome: 'done' });
    assert.deepEqual(said, [{ type: 'progress', done: 1, total: 2 }, { type: 'progress', done: 2, total: 2 }]);
    assert.deepEqual(puts.map((p) => [[...p.bytes], p.kind]), [[[9, 8, 7], 'mesh'], [[5, 5, 5], 'model'],
      [[6, 6], 'model']]);
    assert.deepEqual(puts.map((p) => p.hash), [await hex(Uint8Array.of(9, 8, 7)), await hex(Uint8Array.of(5, 5, 5)),
      await hex(Uint8Array.of(6, 6))]);
    assert.deepEqual(got.hashes, puts.map((p) => p.hash));
    // Bytes made for the put are given away; a model's, which view a buffer the pipeline keeps, are copied.
    assert.equal(fresh.byteLength, 0);
    assert.deepEqual([[...kept], [...whole]], [[5, 5, 5], [6, 6]]);
    assert.deepEqual([got.read!.name, [...got.read!.bytes]], ['f.step', [1, 2, 3]]);
    assert.deepEqual([...got.source!], [4, 4]);
    assert.equal(got.none, undefined);
    assert.deepEqual(asked, [{ name: 's.step', size: 2, sha256: 'ab' }, { name: 'gone.step', sha256: 'cd' }]);
  });

test('failures cross: a read\'s OpenError keeps its code, a put\'s and a source\'s their words; a throw ends failed',
  async () => {
    const caught: unknown[] = [];
    const { port } = joined({ stop: () => {}, start: async (e, h) => {
      if (e.start === 2) throw new Error('broke');
      for (const f of [() => h.read('x'), () => h.blobs.put(Uint8Array.of(1), 'mesh'),
        () => h.source!({ name: 'n', sha256: 'ab' })]) await f().catch((err: unknown) => caught.push(err));
      return { outcome: 'cancelled' };
    } });
    const { h } = host({ read: async () => { throw new OpenError('notFound', 'no file'); },
      blobs: { put: async () => { throw new Error('full'); } }, source: async () => { throw new Error('offline'); } });
    assert.deepEqual(await port.start(start(1), h), { outcome: 'cancelled' });
    assert.ok(caught[0] instanceof OpenError);
    assert.equal((caught[0] as OpenError).code, 'notFound');
    assert.deepEqual(caught.slice(1).map((e) => (e as Error).message), ['full', 'offline']);
    assert.deepEqual(await port.start(start(2), h), { outcome: 'failed', detail: { error: 'broke' } });
  });

test('a stop reaches the worker once, and nothing the work says after it is passed on; lost ends every work',
  async () => {
    const stops: number[] = [];
    let go!: () => void;
    const gate = new Promise<void>((r) => (go = r));
    const put: unknown[] = [];
    const { port, toWorker } = joined({ stop: (w) => stops.push(w), start: async (e, h) => {
      if (e.start === 5) return new Promise(() => {});
      await gate;
      h.say({ type: 'progress', done: 1, total: 1 } as unknown as WorkEvent);
      put.push(await h.blobs.put(Uint8Array.of(1), 'mesh'));
      put.push(await h.read('x').catch((err: unknown) => (err as Error).message));
      return { outcome: 'cancelled' };
    } });
    const { h, said, puts } = host();
    const ended = port.start(start(4), h);
    await new Promise((r) => setTimeout(r, 0));
    port.stop(4);
    port.stop(4);
    port.stop(9);
    go();
    assert.deepEqual(await ended, { outcome: 'cancelled' });
    assert.deepEqual(stops, [4]);
    assert.equal(toWorker.filter((m) => m.t === 'stop').length, 1);
    assert.deepEqual([said, puts], [[], []]);
    // (The put is answered, so the work isn't left waiting; the read fails.)
    assert.equal(put.length, 2);
    assert.equal(put[1], 'work stopped');
    const hung = port.start(start(5), h);
    await new Promise((r) => setTimeout(r, 0));
    port.lost('workerLost', 'gone');
    assert.deepEqual(await hung, { outcome: 'failed', detail: { error: 'gone', code: 'workerLost' } as Json });
  });

test('the host\'s side imports nothing heavy: the optree\'s text, the session, and open-error.ts, which imports '
  + 'nothing', () => {
    const from = (file: string) => [...fs.readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8')
      .matchAll(/^(?:import|export)\b[^;]*?\bfrom\s+'([^']+)'/gm)].map((m) => m[1]).sort();
    assert.deepEqual(from('pipeline-port.ts'), ['./open-error.ts', '@ncotb/kerne-optree/text', '@ncotb/kerne-session']);
    assert.deepEqual(from('open-error.ts'), []);
    // (The check sees cad-scene where it is imported: the worker's side.)
    assert.ok(from('pipeline-serve.ts').includes('@ncotb/cad-scene'));
  });
