// SmlibTessellator's builds: the native binding (by default, or runAs 'native'; build.sh native) where it loads,
// else the WebAssembly module, with smlib.nativeUnavailable on each result where the binding was asked for or failed
// to load; each result's ranAs. Where the binding is built: one of another API version refused; both builds mesh
// every cad-brep test model with the same faces, triangle counts and vertices (the triangles between them may be
// chosen otherwise, ties broken another way by another compiler's arithmetic); one thread of a process holds the
// binding, others get the module; a part's mesh is the same whatever the process meshed before.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import { after, test } from 'node:test';
import { SURFACE_KIND, transformBrep } from '@ncotb/cad-brep';
import { hasCode, MESH_PROFILES, TARGETS, type TessellationRequest, type TessellationResult, WORKER_PROCESS_MARK }
  from '@ncotb/cad-scene';
import { MODELS } from '../../cad-brep/test/models.ts';
import { bindingOf, BYTES_PER_TRIANGLE, DEFAULT_MEMORY_BUDGET, KIND_RATIO, SmlibTessellator, workerIsolation }
  from '../src/index.ts';
import '../../cad-scene/test/host-modules.ts';

const pkg = path.join(import.meta.dirname, '..');
const binding = path.join(pkg, 'dist', `kerne_smlib-${process.platform}-${process.arch}.node`);
const notBuilt = 'kerne-smlib\'s native binding not built (run packages/kerne-smlib/build.sh native)';
const skip = fs.existsSync(binding) ? false : notBuilt;
const req = (data: Uint8Array, lin = 0.01): TessellationRequest => ({ target: TARGETS.rendering,
  format: 'cad-brep', data, origin: [0, 0, 0], linearDeflection: lin, angularDeflection: 0.26,
  edgeAngularDeflection: 0.26, edges: true });
const cube = () => new Uint8Array(MODELS.cube().finish().buffer);
/** The cube's request with `n` expected triangles for each of its faces, under `memoryBudget` where given. */
function counted(n: number, memoryBudget?: number): TessellationRequest {
  const ids = Array.from(MODELS.cube().finish().face.id);
  return { ...req(cube()), ...(memoryBudget !== undefined ? { memoryBudget } : {}),
    expectedTriangles: { entityId: Uint32Array.from(ids), expected: new Float64Array(ids.length).fill(n),
      partSize: 100 } };
}

const unavailable = (r: TessellationResult) => r.diagnostics.find((d) => hasCode(d, 'smlib.nativeUnavailable'));
const kindOf = (r: TessellationResult) => {
  const d = unavailable(r);
  return d && hasCode(d, 'smlib.nativeUnavailable') ? d.data.kind : undefined;
};

// A copy of the package's sources beside a dist holding only the WebAssembly module and glue (and `extra`, a file
// named as this platform's binding), its imports resolved through the repository's node_modules: where dist has no
// binding, as on a platform without one. `edit` changes the copy's src/index.ts.
const copies: string[] = [];
after(() => { for (const dir of copies) fs.rmSync(dir, { recursive: true, force: true }); });
async function copy(extra?: string, edit?: (src: string) => string): Promise<typeof import('../src/index.ts')> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kerne-smlib-'));
  copies.push(dir);
  fs.cpSync(path.join(pkg, 'src'), path.join(dir, 'src'), { recursive: true });
  if (edit) {
    const file = path.join(dir, 'src', 'index.ts');
    fs.writeFileSync(file, edit(fs.readFileSync(file, 'utf8')));
  }
  fs.copyFileSync(path.join(pkg, 'package.json'), path.join(dir, 'package.json'));
  fs.mkdirSync(path.join(dir, 'dist'));
  for (const f of ['kerne_smlib.mjs', 'kerne_smlib.wasm']) {
    fs.symlinkSync(path.join(pkg, 'dist', f), path.join(dir, 'dist', f));
  }
  if (extra) fs.copyFileSync(extra, path.join(dir, 'dist', path.basename(binding)));
  fs.symlinkSync(path.join(pkg, '../../node_modules'), path.join(dir, 'node_modules'));
  return await import(pathToFileURL(path.join(dir, 'src', 'index.ts')).href) as typeof import('../src/index.ts');
}

/**
 * `memoryBytes()` of `t` with this thread marked as a kerne-workers worker process's (its mark set: worker.process.ts),
 * and this process's resident memory just after.
 */
function asWorkerProcess(t: { memoryBytes(): number }): [number, number] {
  const g = globalThis as Record<symbol, unknown>;
  g[WORKER_PROCESS_MARK] = true;
  try {
    return [t.memoryBytes(), process.memoryUsage.rss()];
  } finally {
    delete g[WORKER_PROCESS_MARK];
  }
}

test('no binding: the module, nothing said unless native was asked for; a file that isn\'t one said on each result',
  async () => {
    const absent = await copy();
    const a = new absent.SmlibTessellator();
    await a.init();
    const ra = await a.tessellate(req(cube()));
    assert.deepEqual([ra.ranAs, unavailable(ra), a.info.builds], ['wasm', undefined, { smlib: 'wasm' }]);
    assert.equal(ra.indices.length / 3, 12);
    assert.equal(absent.workerIsolation(), 'thread');
    const asked = new absent.SmlibTessellator();
    await asked.init({ runAs: 'native' });
    const rk = await asked.tessellate(req(cube()));
    assert.deepEqual([rk.ranAs, kindOf(rk)], ['wasm', 'missing']);
    assert.equal(hasCode(unavailable(rk)!, 'smlib.nativeUnavailable') && unavailable(rk)!.data.file,
      path.basename(binding));
    // (Each result says so: the refused budget's too.)
    const refused = await asked.tessellate(counted(1e6, 1));
    assert.ok(refused.diagnostics.some((d) => hasCode(d, 'smlib.memoryRefused')));
    assert.equal(kindOf(refused), 'missing');
    // Loaded again as the module: nothing said.
    asked.dispose();
    await asked.init({ runAs: 'wasm' });
    assert.equal(unavailable(await asked.tessellate(req(cube()))), undefined);
    const broken = await copy(path.join(pkg, 'package.json'));
    const b = new broken.SmlibTessellator();
    await b.init();
    const rb = await b.tessellate(req(cube()));
    assert.deepEqual([rb.ranAs, kindOf(rb)], ['wasm', 'loadFailed']);
  });

test('a binding of another API version: refused, the module, said', { skip }, async () => {
  const other = await copy(binding, (src) => src.replace('const API_VERSION = 1;', 'const API_VERSION = 2;'));
  const o = new other.SmlibTessellator();
  await o.init();
  const ro = await o.tessellate(req(cube()));
  assert.deepEqual([ro.ranAs, kindOf(ro)], ['wasm', 'apiVersion']);
});

test('the binding: by default and asked for, nothing said; the module with runAs wasm or a module given; the pool '
  + 'isolates it in processes', { skip }, async () => {
  for (const runAs of [undefined, 'native'] as const) {
    const t = new SmlibTessellator();
    await t.init(runAs ? { runAs } : {});
    const r = await t.tessellate(req(cube()));
    assert.deepEqual([r.ranAs, unavailable(r), r.indices.length / 3, t.info.builds],
      ['native', undefined, 12, { smlib: 'native' }]);
    assert.equal(t.memoryBytes(), 0);
    // (In a worker process, the process's resident memory: within 64 MiB of it read just after.)
    const [inProcess, rss] = asWorkerProcess(t);
    assert.ok(inProcess > 0 && Math.abs(inProcess - rss) < 2 ** 26, `${inProcess} against ${rss}`);
    // (Half the machine's memory, the module's 3.5 GB otherwise.)
    assert.equal(t.info.limits?.memoryBudget, os.totalmem() / 2);
  }
  const w = new SmlibTessellator();
  await w.init({ runAs: 'wasm' });
  const rw = await w.tessellate(req(cube()));
  assert.deepEqual([rw.ranAs, unavailable(rw)], ['wasm', undefined]);
  assert.ok(w.memoryBytes() > 0);
  // (The module's memory whether or not in a worker process: its linear memory, not the process's.)
  assert.equal(asWorkerProcess(w)[0], w.memoryBytes());
  assert.equal(w.info.limits?.memoryBudget, DEFAULT_MEMORY_BUDGET);
  const given = new SmlibTessellator();
  await given.init({ wasm: fs.readFileSync(path.join(pkg, 'dist', 'kerne_smlib.wasm')) });
  assert.equal((await given.tessellate(req(cube()))).ranAs, 'wasm');
  assert.deepEqual([workerIsolation(), workerIsolation({ runAs: 'native' }), workerIsolation({ runAs: 'wasm' }),
    workerIsolation({ wasm: 'x.wasm' }), workerIsolation({ glue: 'x.mjs' }),
    workerIsolation({ runAs: 'native', native: '/nowhere.node' })], ['process', 'process', 'thread', 'thread', 'thread',
    'thread']);
  // A file given that isn't there: the module, said.
  const nowhere = new SmlibTessellator();
  await nowhere.init({ native: '/nowhere/kerne_smlib.node' });
  const rn = await nowhere.tessellate(req(cube()));
  assert.deepEqual([rn.ranAs, kindOf(rn)], ['wasm', 'missing']);
  for (const exports of [{}, { tessellate() {} }, { apiVersion() {}, tessellate() {} }]) {
    const notOurs = bindingOf(exports);
    assert.ok('kind' in notOurs && notOurs.kind === 'loadFailed');
  }
  // Both builds named alike, by the build id they share.
  const n = new SmlibTessellator();
  await n.init({ runAs: 'native' });
  assert.equal(n.info.version, w.info.version);
  assert.match(n.info.version, /, [0-9a-f]{12}, adapter \d+$/);
  // A request with counts: under the native default (half the machine's memory) meshed as asked, where the module's
  // 3.5 GB coarsens it. (Where half the memory is well above the module's budget.)
  if (os.totalmem() / 2 > DEFAULT_MEMORY_BUDGET * 1.1) {
    const between = (DEFAULT_MEMORY_BUDGET + os.totalmem() / 2) / 2
      / (6 * KIND_RATIO[SURFACE_KIND.plane]! * BYTES_PER_TRIANGLE);
    const coarsened = (r: TessellationResult) => r.diagnostics.some((d) => hasCode(d, 'smlib.memoryCoarsened'));
    assert.deepEqual([coarsened(await n.tessellate(counted(between))),
      coarsened(await w.tessellate(counted(between)))], [false, true]);
  }
});

/** Each face's id, triangle count, and its vertices' positions (as a sorted list). */
function faceShapes(r: TessellationResult) {
  return r.faces.map((f) => {
    const v = new Set<number>();
    for (let t = f.start; t < f.start + f.count; t++) v.add(r.indices[t]!);
    const points = [...v].map((k) => Array.from(r.positions.subarray(3 * k, 3 * k + 3)).join()).sort();
    return { id: f.entityId, triangles: f.count / 3, points };
  });
}

test('both builds mesh every test model with the same faces, triangle counts and vertices, edges and diagnostics',
  { skip }, async () => {
    const n = new SmlibTessellator(), w = new SmlibTessellator();
    await n.init({ runAs: 'native' });
    await w.init({ runAs: 'wasm' });
    for (const [name, model] of Object.entries(MODELS)) {
      const data = new Uint8Array(model().finish().buffer);
      const a = await n.tessellate({ ...req(data), measures: true }), b = await w.tessellate({ ...req(data),
        measures: true });
      assert.deepEqual([a.ranAs, b.ranAs], ['native', 'wasm']);
      assert.deepEqual(faceShapes(a), faceShapes(b), name);
      assert.deepEqual(a.edges?.map((e) => [e.entityId, e.kind, e.count]), b.edges?.map((e) => [e.entityId, e.kind,
        e.count]), name);
      assert.deepEqual(a.diagnostics.map((d) => [d.code, d.data]), b.diagnostics.map((d) => [d.code, d.data]), name);
      assert.ok(a.indices.length > 0, name);
      // SMLib's measures (doubles) the same faces' and validity, their values within 1e-5 (its numeric integration
      // is the arithmetic another compiler varies most); as many vertices split from another.
      assert.ok(a.measures?.length, name);
      assert.deepEqual(a.measures!.map((q) => [q.entityId, q.valid]), b.measures!.map((q) => [q.entityId, q.valid]));
      a.measures!.forEach((q, i) => {
        const o = b.measures![i]!;
        for (const k of ['area', 'perimeter'] as const) {
          assert.ok(Math.abs(q[k] - o[k]) <= 1e-5 * Math.max(Math.abs(o[k]), 1e-12), `${name} #${q.entityId} ${k}`);
        }
      });
      const splits = (r: TessellationResult) => r.splitOf ? [r.splitOf.length, r.splitOf.filter((x, v) => x !== v)
        .length] : undefined;
      assert.deepEqual(splits(a), splits(b), name);
    }
  });

test('one thread of a process holds the binding: another gets the module, said; one that ended gives it up',
  { skip }, async () => {
    const t = new SmlibTessellator();
    await t.init();
    assert.equal((await t.tessellate(req(cube()))).ranAs, 'native');
    // A second instance on this thread shares it.
    const again = new SmlibTessellator();
    await again.init();
    assert.equal((await again.tessellate(req(cube()))).ranAs, 'native');
    // Both listeners before the first wait: a worker that ended has its messages delivered and 'exit' emitted in one
    // callback, before an await after 'message' could listen for 'exit'.
    const worker = new Worker(new URL('./fixtures/hold-worker.ts', import.meta.url));
    const exited = new Promise((resolve) => worker.once('exit', resolve));
    const got = await new Promise((resolve, reject) => {
      worker.once('message', resolve);
      worker.once('error', reject);
    });
    await exited;
    assert.deepEqual(got, { ranAs: 'wasm', triangles: 12, said: [['smlib.nativeUnavailable', 'loadFailed']] });
    // In a process whose worker held it and ended, the main thread gets it.
    const out = execFileSync(process.execPath, [path.join(import.meta.dirname, 'fixtures', 'hold-release.ts')],
      { encoding: 'utf8', timeout: 120_000 });
    assert.deepEqual(JSON.parse(out), { worker: { ranAs: 'native', triangles: 12, said: [] },
      main: { ranAs: 'native', triangles: 12 } });
  });

test('natively, a part\'s mesh is the same whatever the process meshed before', { skip }, async () => {
  const k = (s: number) => new Uint8Array(transformBrep(MODELS.everyKind().finish(),
    [s, 0, 0, 0, s, 0, 0, 0, s, 0, 0, 0]).data.buffer);
  // (The large part at a deflection bounded natively too: about 170,000 triangles.)
  const alone = JSON.parse(execFileSync(process.execPath, [path.join(import.meta.dirname, 'fixtures',
    'history.ts')], { encoding: 'utf8' })) as unknown;
  const t = new SmlibTessellator();
  await t.init({ runAs: 'native' });
  await t.tessellate(req(k(1000), 0.5));
  const r = await t.tessellate(req(k(0.01), 0.0005));
  assert.equal(r.ranAs, 'native');
  assert.deepEqual({ positions: Array.from(r.positions), indices: Array.from(r.indices) }, alone);
});
