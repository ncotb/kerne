import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import '../../cad-scene/test/host-modules.ts';
import { exportView, floatPositions, NO_MESH_JUDGE, partInstances, type Scene, setMeshJudge, sha256, TreePaths }
  from '@ncotb/cad-scene';
import { glb } from '@ncotb/gltf-export';
import { importModel, withImportChoices } from '@ncotb/importers';
import { isRefused, Session, type Command, type Json, type Pipeline, type WorkEvent, type WorkHost }
  from '@ncotb/kerne-session';
import { decodeMesh } from '../src/blobs.ts';
import { DEFAULT_DETECTION } from '../src/edges.ts';
import { OpenError } from '../src/open-error.ts';
import { createPipeline } from '../src/pipeline.ts';
import { defaultSettings, importChoicesOf, type TessellationSettings } from '../src/settings.ts';
import { owned, workerPipeline, type WorkerPipeline } from '../src/worker-pipeline.ts';
import { plate, scene as fixture, wire } from './fixtures.ts';
import setup, { fakeTessellation, type FakeData } from './worker-setup.ts';

// (As pipeline.test.ts: the stand-in's results come without records, and nothing here reads a verdict.)
setMeshJudge(NO_MESH_JUDGE);

const corpus = path.resolve(import.meta.dirname, '../../../test_corpus/third_party/gkv311-opencascade-dataset/step');
const step = path.join(corpus, 'as1-oc-214-mat.stp');
const skip = fs.existsSync(step) ? false : 'corpus not fetched';
const setupUrl = new URL('./worker-setup.ts', import.meta.url);

const hex = async (b: Uint8Array) => Buffer.from(await sha256(new Uint8Array(b))).toString('hex');

/** A BlobStore in memory that checks a hash it's given against the bytes, and counts the puts given one. */
function checkedBlobs() {
  const kept = new Map<string, { bytes: Uint8Array; kind: string }>();
  const counts = { given: 0, wrong: 0 };
  return { kept, counts, put: async (bytes: Uint8Array, kind: string, hash?: string) => {
    const real = await hex(bytes);
    if (hash !== undefined) {
      counts.given++;
      if (hash !== real) counts.wrong++;
    }
    if (!kept.has(real)) kept.set(real, { bytes: bytes.slice(), kind });
    return real;
  } };
}

/** A session over a pipeline, as a server joins them: each work's says kept, its work run to its end. */
function server(pipeline: Pipeline, settings: TessellationSettings, files: Record<string, Uint8Array>,
  read?: (name: string) => Promise<{ name: string; bytes: Uint8Array }>, source?: WorkHost['source']) {
  const session = new Session({ settings: settings as unknown as Record<string, Json> });
  session.join({ client: 'c', user: 'u' });
  const blobs = checkedBlobs();
  const said = new Map<number, WorkEvent[]>();
  const host = (work: number): WorkHost => ({
    say: (ev) => {
      said.get(work)!.push(ev);
      session.report(work, ev);
    },
    blobs,
    read: read ? (f) => read((f as { name: string }).name) : async (f) => {
      const name = (f as { name: string }).name;
      if (!(name in files)) throw new Error(`no file ${name}`);
      // (A copy each time, as a host gives: what the worker's given is detached here.)
      return { name, bytes: files[name]!.slice() };
    },
    shared: session.shared,
    ...(source ? { source } : {}),
  });
  const send = async (cmd: Command) => {
    const r = session.command('c', cmd);
    assert.ok(!isRefused(r), `${cmd.type} refused`);
    const ends: { work: number; outcome: string; detail?: Json }[] = [];
    for (const fx of r.effects) {
      if (!('start' in fx)) {
        pipeline.stop(fx.stop);
        continue;
      }
      said.set(fx.start, []);
      const end = await pipeline.start(fx, host(fx.start));
      session.end(fx.start, end.outcome, end.detail);
      ends.push({ work: fx.start, ...end });
    }
    return ends;
  };
  return { session, blobs, said, send, host };
}

/** A worker pipeline on the stand-in, closed when the test ends. */
function inWorker(t: { after: (f: () => Promise<void>) => void }, settings: TessellationSettings,
  data: FakeData = {}): WorkerPipeline {
  const p = workerPipeline({ defaults: settings, setup: setupUrl, setupData: data });
  t.after(() => p.close());
  return p;
}

test('worker pipeline: a STEP file opened, meshed under new settings, edges found under new values, exported with '
  + 'a placement hidden: the same events and blobs as in this thread, every blob put with its true hash', { skip },
async (t) => {
  const settings = { ...defaultSettings('coarse'), heal: false };
  const files = { 'as1.stp': new Uint8Array(fs.readFileSync(step)) };
  const here = server(createPipeline({ tessellation: fakeTessellation(), workers: 2, defaults: settings }), settings,
    files);
  const there = server(inWorker(t, settings), settings, files);
  const read = await importModel({ format: 'step', bytes: files['as1.stp'] },
    withImportChoices(importChoicesOf(settings), {}));
  const shown = [...partInstances(read)].find((pi) => pi.visible)!;
  const exported: string[] = [];
  const script: Command[] = [
    { type: 'open', source: { files: [{ name: 'as1.stp' }] } },
    { type: 'export', request: { format: 'glb', name: 'as1', applyShown: true } },
    { type: 'settings', changes: { profile: 'fine', linearDeflection: 0.05 }, mesh: true },
    { type: 'detection', values: { angle: 10, grid: DEFAULT_DETECTION.grid } as unknown as Json },
    { type: 'detect', request: { on: 'all' } },
    { type: 'appearance', changes: [] },
    { type: 'export', request: { format: 'glb', name: 'as1', applyShown: true } },
  ];
  for (const cmd of script) {
    if (cmd.type === 'appearance') {
      // (The tree path of the first shown placement, as the session names it.)
      const tree = new TreePaths(read);
      const ref = (shown.path.length ? read.components[componentOf(read, shown.path)]!.parts : read.rootParts!)
        .indexOf(shown.ref);
      cmd.changes = [[tree.pathOf({ path: shown.path, ref })!, { hidden: true }]];
    }
    const [a] = await here.send(cmd);
    const [b] = await there.send(cmd);
    if (!a) {
      assert.equal(b, undefined, cmd.type);
      continue;
    }
    assert.equal(b!.outcome, a.outcome, `${cmd.type}: ${JSON.stringify(b!.detail)}`);
    assert.equal(a.outcome, 'done', cmd.type);
    assert.deepEqual(b!.detail, a.detail, cmd.type);
    assert.deepEqual(untimed(there.said.get(b!.work)), untimed(here.said.get(a.work)), cmd.type);
    if (cmd.type === 'export') exported.push((a.detail as { blob: string }).blob);
  }
  // Every blob the same, every one the worker put given its hash, each true.
  assert.deepEqual([...there.blobs.kept.keys()].sort(), [...here.blobs.kept.keys()].sort());
  assert.ok(there.blobs.counts.given > 0);
  assert.equal(there.blobs.counts.wrong, 0);
  assert.equal(here.blobs.counts.given, 0);
  // The snapshot reached the work: the meshes under fine differ from coarse's (the stand-in's first x is the
  // deflection), edges found with the new angle, and the hidden placement changed the export.
  const meshesOf = (ends: WorkEvent[]) => ends.filter((e) => e.type === 'mesh' && e.mesh)
    .map((e) => floatPositions(decodeMesh(there.blobs.kept.get(e.mesh as string)!.bytes))[0]);
  const works = [...there.said.keys()];
  const first = meshesOf(there.said.get(works[0]!)!);
  const fine = meshesOf(there.said.get(works[2]!)!);
  assert.ok(first.length > 0 && fine.length === first.length);
  assert.ok(fine.every((x, i) => x! < first[i]!), `${fine} under ${first}`);
  assert.equal(exported.length, 2);
  assert.notEqual(exported[0], exported[1]);
});

/**
 * Events as two runs share them: without their meshing's wall time (meshMs), and the parts' meshes by part, as they
 * come in the order their parts finish meshing, and those run side by side.
 */
function untimed(evs: WorkEvent[] | undefined): unknown {
  if (!evs) return null;
  const meshes = evs.filter((e) => e.type === 'mesh').sort((a, b) => (a.part as number) - (b.part as number));
  const plain = (x: unknown) => JSON.parse(JSON.stringify(x, (k, v: unknown) => (k === 'meshMs' ? undefined : v)));
  return { events: plain(evs.filter((e) => e.type !== 'mesh')), meshes: plain(meshes) };
}

/** The component a placement's path ends in. */
function componentOf(s: Scene, p: readonly number[]): number {
  let c = s.roots[p[0]!]!.component;
  for (const i of p.slice(1)) c = s.components[c]!.children[i]!.component;
  return c;
}

test('worker pipeline: edges found with the session\'s detection values as they are at the start', async (t) => {
  const settings = defaultSettings('coarse');
  const s = fixture();
  s.parts = s.parts.map(({ brep: _, ...p }, i) => ({ ...p, meshForExport: i === 0 ? plate() : wire() }));
  const files = { 'model.glb': (await glb(s, exportView(s, { edges: true }), {})).bytes };
  const here = server(createPipeline({ tessellation: fakeTessellation(), workers: 2, defaults: settings }), settings,
    files);
  const there = server(inWorker(t, settings), settings, files);
  const edges: string[][] = [];
  for (const sv of [here, there]) {
    await sv.send({ type: 'open', source: { files: [{ name: 'model.glb' }] } });
    for (const values of [null, { angle: DEFAULT_DETECTION.angle, grid: 100 }]) {
      if (values) await sv.send({ type: 'detection', values: values as unknown as Json });
      const [end] = await sv.send({ type: 'detect', request: { on: 'all' } });
      assert.equal(end!.outcome, 'done');
      edges.push(sv.said.get(end!.work)!.map((e) => e.positions as string));
    }
  }
  const [hereDefault, hereWide, thereDefault, thereWide] = edges;
  assert.ok(hereDefault!.length > 0);
  // (Corners welded on a 100 mm grid: other edges, so the values matter for this model.)
  assert.notDeepEqual(hereWide, hereDefault);
  assert.deepEqual(thereDefault, hereDefault);
  assert.deepEqual(thereWide, hereWide);
});

test('worker pipeline: stopped once the scene is said, nothing more is passed on and the work ends cancelled, the '
  + 'stop having reached the worker', { skip }, async (t) => {
  const settings = { ...defaultSettings('coarse'), heal: false };
  // (Each request takes 2 s: run to its end, the load would take far longer than the stop allows.)
  const p = inWorker(t, settings, { delay: 2000 });
  const sv = server(p, settings, { 'as1.stp': new Uint8Array(fs.readFileSync(step)) });
  const r = sv.session.command('c', { type: 'open', source: { files: [{ name: 'as1.stp' }] } });
  assert.ok(!isRefused(r));
  const fx = r.effects.find((e) => 'start' in e)! as Extract<typeof r.effects[number], { start: number }>;
  const said: WorkEvent[] = [];
  let stopAt = -1;
  const host = sv.host(fx.start);
  sv.said.set(fx.start, []);
  const watched: WorkHost = { ...host, say: (ev) => {
    said.push(ev);
    if (ev.type === 'scene') {
      stopAt = said.length;
      p.stop(fx.start);
    }
  } };
  const t0 = performance.now();
  const end = await p.start(fx, watched);
  assert.equal(end.outcome, 'cancelled');
  assert.ok(stopAt > 0);
  assert.equal(said.length, stopAt);
  assert.ok(performance.now() - t0 < 2000 * 3, 'ended soon after the stop');
});

test('worker pipeline: what the work had said already when stopped, still on its way, isn\'t passed on', { skip },
  async (t) => {
    const settings = { ...defaultSettings('coarse'), heal: false };
    const source = new Uint8Array(fs.readFileSync(step));
    const read = async (name: string) => ({ name, bytes: source.slice() });
    const open = { type: 'open', source: { files: [{ name: 'as1.stp' }] } } as Command;
    const p = inWorker(t, settings);
    const sv = server(p, settings, {}, read);
    // (The import's progress is said with no blobs, so nothing holds the worker back from saying it while this thread
    // is busy: those says are on their way when the stop comes.)
    const r = sv.session.command('c', open);
    assert.ok(!isRefused(r));
    const fx = r.effects.find((e) => 'start' in e)! as Extract<typeof r.effects[number], { start: number }>;
    const said: WorkEvent[] = [];
    const host: WorkHost = { ...sv.host(fx.start), say: (ev) => {
      said.push(ev);
      if (said.length > 1) return;
      const until = performance.now() + 300;
      while (performance.now() < until);
      p.stop(fx.start);
    } };
    const end = await p.start(fx, host);
    // (Cancelled, or done where the worker ended before the stop reached it: either way nothing more passed on.)
    assert.ok(['cancelled', 'done'].includes(end.outcome), end.outcome);
    assert.equal(said.length, 1);
    // The same open run to its end says more than one event, the first of them progress.
    const all = server(inWorker(t, settings), settings, {}, read);
    const [whole] = await all.send(open);
    const evs = all.said.get(whole!.work)!;
    assert.ok(evs.length > 2 && evs[0]!.type === 'importing' && evs[1]!.type === 'importing',
      JSON.stringify(evs.slice(0, 3).map((e) => e.type)));
  });

test('worker pipeline: a read\'s failure ends the work failed, an OpenError\'s code kept; a blob the store refuses '
  + 'fails it; bytes of their own transferred, a view of part of a buffer copied', { skip }, async (t) => {
  const settings = { ...defaultSettings('coarse'), heal: false };
  const bytes = new Uint8Array(fs.readFileSync(step));
  const open = { type: 'open', source: { files: [{ name: 'as1.stp' }] } } as Command;
  const failing = server(inWorker(t, settings), settings, {}, async () => {
    throw new OpenError('noModel', 'gone');
  });
  const [a] = await failing.send(open);
  assert.equal(a!.outcome, 'failed');
  assert.equal((a!.detail as { code: string }).code, 'noModel');
  const missing = server(inWorker(t, settings), settings, {});
  const [b] = await missing.send(open);
  assert.equal(b!.outcome, 'failed');
  assert.equal((b!.detail as { code?: string }).code, undefined);
  // The store refusing: the work fails.
  const refusing = server(inWorker(t, settings), settings, { 'as1.stp': bytes.slice() });
  refusing.blobs.put = async () => { throw new Error('full'); };
  const [c] = await refusing.send(open);
  assert.equal(c!.outcome, 'failed');
  // A file of its own is given away; one viewing part of a buffer is copied, and stays.
  const own = bytes.slice();
  const big = new Uint8Array(bytes.length + 16);
  big.set(bytes, 8);
  const part = big.subarray(8, 8 + bytes.length);
  for (const [given, detached] of [[own, true], [part, false]] as const) {
    const sv = server(inWorker(t, settings), settings, {}, async (name) => ({ name, bytes: given }));
    const [d] = await sv.send(open);
    assert.equal(d!.outcome, 'done');
    assert.equal(given.byteLength === 0, detached);
  }
  assert.equal(owned(part).buffer.byteLength, bytes.length);
  // Bytes given away before (detached here): the read fails, and so the work.
  const given = bytes.slice();
  const twice = server(inWorker(t, settings), settings, {}, async (name) => ({ name, bytes: given }));
  assert.equal((await twice.send(open))[0]!.outcome, 'done');
  assert.equal((await twice.send(open))[0]!.outcome, 'failed');
});

test('worker pipeline: the worker dying ends the work failed (workerLost) and the next starts a new one; a setup '
  + 'that fails ends it failed (setupFailed)', { skip }, async (t) => {
  const settings = { ...defaultSettings('coarse'), heal: false };
  // (Each read a copy: the worker's is transferred, so detached here.)
  const source = new Uint8Array(fs.readFileSync(step));
  const read = async (name: string) => ({ name, bytes: source.slice() });
  const open = { type: 'open', source: { files: [{ name: 'as1.stp' }] } } as Command;
  const dying = server(inWorker(t, settings, { exit: true }), settings, {}, read);
  const [a] = await dying.send(open);
  assert.equal(a!.outcome, 'failed');
  assert.equal((a!.detail as { code: string }).code, 'workerLost');
  // Dying once: the next work on the same pipeline starts a new worker, which opens the file.
  const marker = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'kerne-worker-')), 'die');
  fs.writeFileSync(marker, '');
  t.after(() => fs.rmSync(path.dirname(marker), { recursive: true, force: true }));
  const once = inWorker(t, settings, { exitWhile: marker });
  const again = server(once, settings, {}, read);
  const [died] = await again.send(open);
  assert.equal((died!.detail as { code: string }).code, 'workerLost');
  fs.rmSync(marker);
  const [reopened] = await again.send(open);
  assert.equal(reopened!.outcome, 'done', JSON.stringify(reopened!.detail));
  const refused = server(inWorker(t, settings, { throws: true }), settings, {}, read);
  const [b] = await refused.send(open);
  assert.equal(b!.outcome, 'failed');
  assert.equal((b!.detail as { code: string }).code, 'setupFailed');
  assert.equal(setup({}).workers, 2);
  // Closed: a start ends failed at once.
  const p = inWorker(t, settings);
  await p.close();
  const sv = server(p, settings, {}, read);
  const [c] = await sv.send(open);
  assert.equal(c!.outcome, 'failed');
  assert.equal((c!.detail as { code: string }).code, 'workerLost');
});

// The host's thread's longest stall while a corpus model loads: a timer's lateness. The bound is a frame and a half
// at 60 Hz doubled for a loaded host; the same load in this thread stalls far longer, which the control checks, so
// the bound can tell the two apart. Both mesh with the stand-in and don't heal: what stalls a thread is the import,
// judging and encoding, done on the pipeline's thread, never the meshing, which the pool's workers do.
const STALL_BOUND_MS = 50;
const big = path.join(corpus, 'bug26451_Test_STEP.stp');

/** The longest a 5 ms timer was late while `work` ran, the gap after its last tick included. */
async function longestStall(work: () => Promise<unknown>): Promise<number> {
  let worst = 0;
  let last = performance.now();
  const timer = setInterval(() => {
    const now = performance.now();
    worst = Math.max(worst, now - last - 5);
    last = now;
  }, 5);
  try {
    await work();
  } finally {
    clearInterval(timer);
  }
  // (A thread blocked to the end never ran the timer again: the last gap counts too.)
  return Math.max(worst, performance.now() - last - 5);
}

test(`worker pipeline: a corpus model loaded stalls this thread under ${STALL_BOUND_MS} ms; loaded in this thread, `
  + 'longer', { skip: fs.existsSync(big) ? false : 'corpus not fetched' }, async (t) => {
  const settings = { ...defaultSettings('coarse'), heal: false };
  // (Each read a copy of its own, as a host gives: the worker's is transferred, so detached here.)
  const file = new Uint8Array(fs.readFileSync(big));
  const read = async (name: string) => ({ name, bytes: file.slice() });
  const open = { type: 'open', source: { files: [{ name: 'big.stp' }] } } as Command;
  const there = server(inWorker(t, settings), settings, {}, read);
  const here = server(createPipeline({ tessellation: fakeTessellation(), workers: 2, defaults: settings }), settings,
    {}, read);
  const stall = async (sv: typeof here) => {
    let outcome = '';
    const t0 = performance.now();
    const worst = await longestStall(async () => {
      const [end] = await sv.send(open);
      outcome = `${end!.outcome} ${JSON.stringify(end!.detail ?? null)}`;
    });
    assert.equal(outcome, 'done null');
    return { worst, ms: performance.now() - t0 };
  };
  const worker = await stall(there);
  const local = await stall(here);
  const meshes = (sv: typeof here) => [...sv.said.values()].flat().filter((e) => e.type === 'mesh').length;
  assert.ok(meshes(there) > 0);
  assert.equal(meshes(here), meshes(there));
  t.diagnostic(`longest stall: ${worker.worst.toFixed(1)} ms in a worker (${worker.ms.toFixed(0)} ms), `
    + `${local.worst.toFixed(1)} ms in this thread (${local.ms.toFixed(0)} ms)`);
  assert.ok(worker.worst < STALL_BOUND_MS, `${worker.worst} ms`);
  assert.ok(local.worst > STALL_BOUND_MS * 2, `the control: ${local.worst} ms`);
});

test('worker pipeline: its own setup (kerne-workers\' pool, the real backends, the oracle on its thread) meshes a '
  + 'model', { skip, timeout: 300_000 }, async (t) => {
  const settings = defaultSettings('coarse');
  const p = workerPipeline({ defaults: settings, workers: 2 });
  t.after(() => p.close());
  const sv = server(p, settings, { 'as1.stp': new Uint8Array(fs.readFileSync(step)) });
  const [end] = await sv.send({ type: 'open', source: { files: [{ name: 'as1.stp' }] } });
  assert.equal(end!.outcome, 'done', JSON.stringify(end!.detail));
  const meshes = sv.said.get(end!.work)!.filter((e) => e.type === 'mesh');
  assert.ok(meshes.length > 0 && meshes.every((e) => typeof e.mesh === 'string'));
});

test('worker pipeline: Node\'s alone, so no other module of the package imports it or names a node: module', () => {
  const src = path.resolve(import.meta.dirname, '../src');
  const nodeOnly = new Set(['worker-pipeline.ts', 'pipeline-worker.ts']);
  const files = fs.readdirSync(src).filter((f) => f.endsWith('.ts'));
  assert.ok(files.length > nodeOnly.size);
  for (const f of files) {
    if (nodeOnly.has(f)) continue;
    const text = fs.readFileSync(path.join(src, f), 'utf8');
    assert.doesNotMatch(text, /from '(node:[^']+|\.\/(worker-pipeline|pipeline-worker)\.ts)'/, f);
  }
});

test('worker pipeline: an optree run, the tree sent as its text, its source asked for across the threads',
  async (t) => {
    const settings = { ...defaultSettings('coarse'), heal: false };
    const tet = new TextEncoder().encode(['solid t', 'facet normal 0 0 0', 'outer loop', 'vertex 0 0 0',
      'vertex 1 0 0', 'vertex 0 1 0', 'endloop', 'endfacet', 'endsolid t', ''].join('\n'));
    const h = await hex(tet);
    const asked: unknown[] = [];
    const source: WorkHost['source'] = async (named) => {
      asked.push(named);
      return named.sha256 === h ? tet.slice() : undefined;
    };
    const there = server(inWorker(t, settings), settings, {}, undefined, source);
    const [run] = await there.send({ type: 'edit', edits: [{ op: 'insert',
      text: `import a1 "t.stl" size=${tet.length} sha256=${h}\n` }] });
    assert.equal(run!.outcome, 'done', JSON.stringify(run!.detail));
    assert.deepEqual(asked, [{ name: 't.stl', size: tet.length, sha256: h }]);
    const evs = there.said.get(run!.work)!.map((e) => e.type).filter((x) => x !== 'importing');
    assert.deepEqual(evs.slice(0, 2), ['ran', 'scene']);
    assert.equal(evs.at(-1), 'done');
    // A host without `source`: the import has none, its outcome failed.
    const none = server(inWorker(t, settings), settings, {});
    const [bare] = await none.send({ type: 'edit', edits: [{ op: 'insert',
      text: `import a1 "t.stl" size=${tet.length} sha256=${h}\n` }] });
    assert.equal(bare!.outcome, 'done', JSON.stringify(bare!.detail));
    assert.deepEqual(none.said.get(bare!.work)!.map((e) => e.type).filter((x) => x !== 'importing').slice(0, 1),
      ['ran']);
  });
