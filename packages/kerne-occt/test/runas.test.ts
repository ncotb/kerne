// OcctTessellator's builds: the native binding (by default, or runAs 'native'; build.sh native) where it loads, else
// the WebAssembly module, with occt.nativeUnavailable on each result where the binding was asked for or failed to
// load; each result's ranAs and the info's builds. Where the binding is built: one of another API version refused;
// both builds named by the build id they share; both mesh every cad-brep test model, and STEP, with the same faces,
// triangle counts and vertices, edges and diagnostics; OCCT's printing captured onto the part natively only in a
// kerne-workers child process, elsewhere left to the process's output; a failure's diag as the module's; one thread
// of a process holds the binding, others get the module.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import { after, test } from 'node:test';
import { hasCode, TARGETS, type TessellationRequest, type TessellationResult, WORKER_PROCESS_MARK }
  from '@ncotb/cad-scene';
import { MODELS } from '../../cad-brep/test/models.ts';
import { bindingOf, OcctTessellator, workerIsolation } from '../src/index.ts';
import '../../cad-scene/test/host-modules.ts';

const pkg = path.join(import.meta.dirname, '..');
const binding = path.join(pkg, 'dist', `kerne_occt-${process.platform}-${process.arch}.node`);
const wasmBuilt = fs.existsSync(path.join(pkg, 'dist', 'kerne_occt.wasm'));
const noModule = wasmBuilt ? false : 'kerne-occt not built (run packages/kerne-occt/build.sh)';
const skip = noModule || (fs.existsSync(binding) ? false
  : 'kerne-occt\'s native binding not built (run packages/kerne-occt/build.sh native)');
const req = (data: Uint8Array, lin = 0.01): TessellationRequest => ({ target: TARGETS.rendering,
  format: 'cad-brep', data, origin: [0, 0, 0], linearDeflection: lin, angularDeflection: 0.26, edges: true });
const cube = () => new Uint8Array(MODELS.cube().finish().buffer);

const unavailable = (r: TessellationResult) => r.diagnostics.find((d) => hasCode(d, 'occt.nativeUnavailable'));
const kindOf = (r: TessellationResult) => {
  const d = unavailable(r);
  return d && hasCode(d, 'occt.nativeUnavailable') ? d.data.kind : undefined;
};

// A copy of the package's sources beside a dist holding only the WebAssembly module and glue (and `extra`, a file
// named as this platform's binding), its imports resolved through the repository's node_modules: where dist has no
// binding, as on a platform without one. `edit` changes the copy's src/index.ts.
const copies: string[] = [];
after(() => { for (const dir of copies) fs.rmSync(dir, { recursive: true, force: true }); });
async function copy(extra?: string, edit?: (src: string) => string): Promise<typeof import('../src/index.ts')> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kerne-occt-'));
  copies.push(dir);
  fs.cpSync(path.join(pkg, 'src'), path.join(dir, 'src'), { recursive: true });
  if (edit) {
    const file = path.join(dir, 'src', 'index.ts');
    fs.writeFileSync(file, edit(fs.readFileSync(file, 'utf8')));
  }
  fs.copyFileSync(path.join(pkg, 'package.json'), path.join(dir, 'package.json'));
  fs.mkdirSync(path.join(dir, 'dist'));
  for (const f of ['kerne_occt.mjs', 'kerne_occt.wasm']) {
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
  { skip: noModule }, async () => {
    const absent = await copy();
    const a = new absent.OcctTessellator();
    await a.init();
    const ra = await a.tessellate(req(cube()));
    assert.deepEqual([ra.ranAs, unavailable(ra), a.info.builds], ['wasm', undefined, { occt: 'wasm' }]);
    assert.equal(ra.indices.length / 3, 12);
    assert.equal(absent.workerIsolation(), 'thread');
    const asked = new absent.OcctTessellator();
    await asked.init({ runAs: 'native' });
    const rk = await asked.tessellate(req(cube()));
    assert.deepEqual([rk.ranAs, kindOf(rk)], ['wasm', 'missing']);
    assert.equal(hasCode(unavailable(rk)!, 'occt.nativeUnavailable') && unavailable(rk)!.data.file,
      path.basename(binding));
    // (Each result says so: a failed part's too.)
    const failed = await asked.tessellate({ ...req(cube()), format: 'step', data: new TextEncoder().encode('x') });
    assert.ok(failed.diagnostics.some((d) => hasCode(d, 'mesh.partFailed')));
    assert.deepEqual([failed.ranAs, kindOf(failed)], ['wasm', 'missing']);
    // Loaded again as the module: nothing said.
    asked.dispose();
    await asked.init({ runAs: 'wasm' });
    assert.equal(unavailable(await asked.tessellate(req(cube()))), undefined);
    const broken = await copy(path.join(pkg, 'package.json'));
    const b = new broken.OcctTessellator();
    await b.init();
    const rb = await b.tessellate(req(cube()));
    assert.deepEqual([rb.ranAs, kindOf(rb)], ['wasm', 'loadFailed']);
  });

test('a binding of another API version: refused, the module, said', { skip }, async () => {
  const other = await copy(binding, (src) => src.replace('const API_VERSION = 1;', 'const API_VERSION = 2;'));
  const o = new other.OcctTessellator();
  await o.init();
  const ro = await o.tessellate(req(cube()));
  assert.deepEqual([ro.ranAs, kindOf(ro)], ['wasm', 'apiVersion']);
});

test('the binding: by default and asked for, nothing said; the module with runAs wasm or a module given; the pool '
  + 'isolates it in processes; both builds named alike', { skip }, async () => {
  for (const runAs of [undefined, 'native'] as const) {
    const t = new OcctTessellator();
    await t.init(runAs ? { runAs } : {});
    const r = await t.tessellate(req(cube()));
    assert.deepEqual([r.ranAs, unavailable(r), r.indices.length / 3, t.info.builds],
      ['native', undefined, 12, { occt: 'native' }]);
    assert.equal(t.memoryBytes(), 0);
    // (In a worker process, the process's resident memory: within 64 MiB of it read just after.)
    const [inProcess, rss] = asWorkerProcess(t);
    assert.ok(inProcess > 0 && Math.abs(inProcess - rss) < 2 ** 26, `${inProcess} against ${rss}`);
  }
  const w = new OcctTessellator();
  await w.init({ runAs: 'wasm' });
  const rw = await w.tessellate(req(cube()));
  assert.deepEqual([rw.ranAs, unavailable(rw), w.info.builds], ['wasm', undefined, { occt: 'wasm' }]);
  assert.ok(w.memoryBytes() > 0);
  // (The module's memory whether or not in a worker process: its linear memory, not the process's.)
  assert.equal(asWorkerProcess(w)[0], w.memoryBytes());
  const given = new OcctTessellator();
  await given.init({ wasm: fs.readFileSync(path.join(pkg, 'dist', 'kerne_occt.wasm')) });
  assert.equal((await given.tessellate(req(cube()))).ranAs, 'wasm');
  assert.deepEqual([workerIsolation(), workerIsolation({ runAs: 'native' }), workerIsolation({ runAs: 'wasm' }),
    workerIsolation({ wasm: 'x.wasm' }), workerIsolation({ glue: 'x.mjs' }),
    workerIsolation({ runAs: 'native', native: '/nowhere.node' })], ['process', 'process', 'thread', 'thread', 'thread',
    'thread']);
  // A file given that isn't there: the module, said.
  const nowhere = new OcctTessellator();
  await nowhere.init({ native: '/nowhere/kerne_occt.node' });
  const rn = await nowhere.tessellate(req(cube()));
  assert.deepEqual([rn.ranAs, kindOf(rn)], ['wasm', 'missing']);
  for (const exports of [{}, { tessellateModel() {} }, { apiVersion() {}, tessellateModel() {}, tessellateStep() {},
    array() {}, messages() {} }]) {
    const notOurs = bindingOf(exports);
    assert.ok('kind' in notOurs && notOurs.kind === 'loadFailed');
  }
  // Both builds named alike, by the build id they share (the STEP route's too).
  const n = new OcctTessellator();
  await n.init({ runAs: 'native' });
  assert.equal(n.info.version, w.info.version);
  assert.match(n.info.version, /, [0-9a-f]{12}, adapter \d+, native builder$/);
  const ns = new OcctTessellator({ route: 'step' }), ws = new OcctTessellator({ route: 'step' });
  await ns.init({ runAs: 'native' });
  await ws.init({ runAs: 'wasm' });
  assert.equal(ns.info.version, ws.info.version);
  assert.match(ns.info.version, /, [0-9a-f]{12}, adapter \d+$/);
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
    const n = new OcctTessellator(), w = new OcctTessellator();
    await n.init({ runAs: 'native' });
    await w.init({ runAs: 'wasm' });
    let meshed = 0;
    for (const [name, model] of Object.entries(MODELS)) {
      const data = new Uint8Array(model().finish().buffer);
      const a = await n.tessellate({ ...req(data), measures: true }), b = await w.tessellate({ ...req(data),
        measures: true });
      assert.deepEqual([a.ranAs, b.ranAs], ['native', 'wasm']);
      assert.deepEqual(faceShapes(a), faceShapes(b), name);
      assert.deepEqual(a.edges?.map((e) => [e.entityId, e.kind, e.count]), b.edges?.map((e) => [e.entityId, e.kind,
        e.count]), name);
      // (A part the builder refuses fails alike on both, its diagnostics the same.)
      assert.deepEqual(a.diagnostics.map((d) => [d.code, d.data]), b.diagnostics.map((d) => [d.code, d.data]), name);
      if (a.indices.length) meshed++;
      // OCCT's measures (doubles) the same faces' and validity, their values within 1e-9 relative.
      assert.deepEqual(a.measures?.map((q) => [q.entityId, q.valid]), b.measures?.map((q) => [q.entityId, q.valid]),
        name);
      a.measures?.forEach((q, i) => {
        const o = b.measures![i]!;
        for (const k of ['area', 'perimeter'] as const) {
          assert.ok(Math.abs(q[k] - o[k]) <= 1e-9 * Math.max(Math.abs(o[k]), 1e-12), `${name} #${q.entityId} ${k}`);
        }
      });
      const splits = (r: TessellationResult) => r.splitOf ? [r.splitOf.length, r.splitOf.filter((x, v) => x !== v)
        .length] : undefined;
      assert.deepEqual(splits(a), splits(b), name);
    }
    // (Most of the models: a check meshing none would compare nothing.)
    assert.ok(meshed >= Object.keys(MODELS).length / 2, `${meshed} of ${Object.keys(MODELS).length} meshed`);
  });

test('the STEP route on both builds: the same mesh of a model written as STEP', { skip }, async () => {
  const { stepPartBytes } = await import('@ncotb/step-export');
  const { data: step, rootId } = stepPartBytes(MODELS.cube().finish());
  const n = new OcctTessellator({ route: 'step' }), w = new OcctTessellator({ route: 'step' });
  await n.init({ runAs: 'native' });
  await w.init({ runAs: 'wasm' });
  const ask: TessellationRequest = { ...req(step), format: 'step', rootId };
  const a = await n.tessellate(ask), b = await w.tessellate(ask);
  assert.deepEqual([a.ranAs, b.ranAs, a.indices.length / 3], ['native', 'wasm', 12]);
  assert.deepEqual(faceShapes(a), faceShapes(b));
  assert.deepEqual(a.diagnostics.map((d) => d.code), b.diagnostics.map((d) => d.code));
});

test('natively, OCCT\'s printing on the part in a pool\'s child process, as the module\'s (its codes and kinds); '
  + 'on another thread of a shared process, left to the process\'s output, not on the part', { skip }, async () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'kerne-occt-print-')), 'bad.stp');
    copies.push(path.dirname(file));
    fs.writeFileSync(file, 'not STEP');
    const out = execFileSync(process.execPath, [path.join(import.meta.dirname, 'fixtures', 'printing.ts'), file],
      { encoding: 'utf8', timeout: 120_000 });
    const lines = out.split('\n').filter((l) => l.trim());
    const json = lines.filter((l) => l.startsWith('{'));
    assert.equal(json.length, 1, out);
    type Said = { ranAs: string; said: [string, unknown][] };
    const { pool, here } = JSON.parse(json[0]!) as Record<'pool' | 'here', Said>;
    // The module's, for the same input: what the pool's child must match, by codes and the failure's data.
    const w = new OcctTessellator({ route: 'step' });
    await w.init({ runAs: 'wasm' });
    const rw = await w.tessellate({ target: TARGETS.rendering, format: 'step', data: new TextEncoder().encode(
      'not STEP'), linearDeflection: 1, angularDeflection: 0.5 });
    const codes = (said: [string, unknown][]) => said.map(([c]) => c);
    assert.deepEqual(codes(rw.diagnostics.map((d) => [d.code, d.data])), ['occt.printed', 'mesh.partFailed']);
    assert.equal(pool.ranAs, 'native');
    assert.deepEqual(codes(pool.said), ['occt.printed', 'mesh.partFailed']);
    assert.deepEqual(pool.said[1], ['mesh.partFailed', rw.diagnostics[1]!.data]);
    // On this process's own thread: the failure alone on the part, OCCT's words printed (the only non-JSON output:
    // the pool's child captured its own).
    assert.deepEqual([here.ranAs, codes(here.said)], ['native', ['mesh.partFailed']]);
    assert.ok(lines.length > json.length, out);
  });

test('natively, a failure\'s diag as the module\'s: OCCT\'s text as given, quotes and backslashes escaped',
  { skip }, () => {
    const m: { exports: Record<string, (...a: unknown[]) => unknown> } = { exports: {} };
    process.dlopen(m, binding);
    const what = 'BRep_API: "command" not done at C:\\occt\\x';
    m.exports.testFailureDiag!(what);
    assert.deepEqual(JSON.parse(m.exports.diag!() as string), { error: 'Standard_Failure', what });
    m.exports.free!();
  });

test('one thread of a process holds the binding: another gets the module, said; one that ended gives it up',
  { skip }, async () => {
    const t = new OcctTessellator();
    await t.init();
    assert.equal((await t.tessellate(req(cube()))).ranAs, 'native');
    // A second instance on this thread shares it.
    const again = new OcctTessellator();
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
    assert.deepEqual(got, { ranAs: 'wasm', triangles: 12, said: [['occt.nativeUnavailable', 'loadFailed']] });
    // In a process whose worker held it and ended, the main thread gets it.
    const out = execFileSync(process.execPath, [path.join(import.meta.dirname, 'fixtures', 'hold-release.ts')],
      { encoding: 'utf8', timeout: 120_000 });
    assert.deepEqual(JSON.parse(out), { worker: { ranAs: 'native', triangles: 12, said: [] },
      main: { ranAs: 'native', triangles: 12 } });
  });
