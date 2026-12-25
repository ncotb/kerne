// KerneTessellator's builds: the native binding (by default, or runAs 'native'; build.sh native) where it loads,
// else the WebAssembly module, with kerne.nativeUnavailable on each result where the binding was asked for or failed
// to load; each result's ranAs. Where the binding is built:
// both builds mesh every cad-brep test model alike (libm's last bits may differ, which can tip a refinement
// decision: spheres' faces do, by under 1 %: the same faces, each one's triangles within 2 %, and where the triangles
// are the same, positions within a few float steps), report progress, and stop when the progress function throws.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, test } from 'node:test';
import { hasCode, MESH_PROFILES, TARGETS, type TessellationResult, WORKER_PROCESS_MARK } from '@ncotb/cad-scene';
import { MODELS } from '../../cad-brep/test/models.ts';
import { bindingOf, KerneTessellator, VERSION, workerIsolation } from '../src/index.ts';
import { ANALYSES, MODELS as TESS_MODELS } from '../native/test/models.ts';

const pkg = path.join(import.meta.dirname, '..');
const binding = path.join(pkg, 'dist', `tess_kerne-${process.platform}-${process.arch}.node`);
const notBuilt = 'tess-kerne\'s native binding not built (run packages/tess-kerne/build.sh native)';
const req = (data: Uint8Array) => ({ target: TARGETS.rendering, format: 'cad-brep' as const, data,
  ...MESH_PROFILES.medium });
const cube = () => new Uint8Array(MODELS.cube().finish().buffer);

const unavailable = (r: TessellationResult) => r.diagnostics.find((d) => hasCode(d, 'kerne.nativeUnavailable'));

// A copy of the package's sources beside a dist holding only the WebAssembly module and glue (and `extra`, a file
// named as this platform's binding), its imports resolved through the repository's node_modules: where dist has no
// binding, as on a platform without one.
const copies: string[] = [];
after(() => { for (const dir of copies) fs.rmSync(dir, { recursive: true, force: true }); });
async function withoutBinding(extra?: string): Promise<typeof import('../src/index.ts')> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tess-kerne-'));
  copies.push(dir);
  fs.cpSync(path.join(pkg, 'src'), path.join(dir, 'src'), { recursive: true });
  fs.copyFileSync(path.join(pkg, 'package.json'), path.join(dir, 'package.json'));
  fs.mkdirSync(path.join(dir, 'dist'));
  for (const f of ['tess_kerne.mjs', 'tess_kerne.wasm']) {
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

test('runAs unset: the native binding where its file is there, nothing said; the WebAssembly module where it isn\'t, '
  + 'or with a module or glue given, nothing said; a binding there that fails to load said on each result',
  async (t) => {
  const absent = await withoutBinding();
  const a = new absent.KerneTessellator();
  await a.init();
  const ra = await a.tessellate(req(cube()));
  assert.deepEqual([ra.ranAs, unavailable(ra)], ['wasm', undefined]);
  // (Its info names the build, for a cache's key: the version is the same for both builds of the same sources.)
  assert.deepEqual(a.info.builds, { 'tess-kerne': 'wasm' });
  assert.ok(ra.indices.length > 0);
  assert.equal(absent.workerIsolation(), 'thread');
  const broken = await withoutBinding(path.join(pkg, 'package.json'));
  const b = new broken.KerneTessellator();
  await b.init();
  const rb = await b.tessellate(req(cube()));
  const d = unavailable(rb)!;
  assert.ok(d && hasCode(d, 'kerne.nativeUnavailable'));
  assert.deepEqual([rb.ranAs, d.data.kind, d.data.file], ['wasm', 'loadFailed', path.basename(binding)]);
  // (Only the file's presence is checked: the child process falls back.)
  assert.equal(broken.workerIsolation(), 'process');
  if (!fs.existsSync(binding)) return t.skip(notBuilt);
  const n = new KerneTessellator();
  await n.init();
  const rn = await n.tessellate(req(cube()));
  assert.deepEqual([rn.ranAs, unavailable(rn), n.info.builds], ['native', undefined, { 'tess-kerne': 'native' }]);
  for (const given of [{ wasm: pathToFileURL(path.join(pkg, 'dist', 'tess_kerne.wasm')).href },
    { glue: pathToFileURL(path.join(pkg, 'dist', 'tess_kerne.mjs')).href }]) {
    const w = new KerneTessellator();
    await w.init(given);
    const rw = await w.tessellate(req(cube()));
    assert.deepEqual([rw.ranAs, unavailable(rw)], ['wasm', undefined], Object.keys(given)[0]);
    assert.equal(workerIsolation(given), 'thread', Object.keys(given)[0]);
  }
});

test('runAs native: a binding missing or failing to load leaves the WebAssembly module meshing, each result saying '
  + 'why', async () => {
  const missing = new KerneTessellator();
  await missing.init({ runAs: 'native', native: path.join(pkg, 'dist', 'no-such.node') });
  const r = await missing.tessellate(req(cube()));
  const d = unavailable(r)!;
  assert.ok(d && hasCode(d, 'kerne.nativeUnavailable'));
  assert.deepEqual([r.ranAs, d.severity, d.data.kind, d.data.file], ['wasm', 'warning', 'missing', 'no-such.node']);
  assert.ok(r.indices.length > 0);
  // A file given asks for the binding, runAs unset too.
  const given = new KerneTessellator();
  await given.init({ native: path.join(pkg, 'dist', 'no-such.node') });
  const g = await given.tessellate(req(cube()));
  assert.deepEqual([g.ranAs, unavailable(g)?.data.kind], ['wasm', 'missing']);
  // Said again on the next result, and a failed part's too.
  const again = await missing.tessellate(req(cube()));
  assert.ok(unavailable(again));
  const failed = await missing.tessellate(req(new Uint8Array(64)));
  assert.deepEqual([failed.indices.length, failed.ranAs, !!unavailable(failed)], [0, 'wasm', true]);
  // A file that isn't a binding: loadFailed, with the loader's words.
  const broken = new KerneTessellator();
  await broken.init({ runAs: 'native', native: path.join(pkg, 'package.json') });
  const b = unavailable(await broken.tessellate(req(cube())))!;
  assert.ok(hasCode(b, 'kerne.nativeUnavailable'));
  assert.equal(b.data.kind, 'loadFailed');
  assert.ok(b.data.reason.length > 0);
  // Init again asking for the module: nothing said.
  await broken.init({ runAs: 'wasm' });
  assert.equal(unavailable(await broken.tessellate(req(cube()))), undefined);
});

test('bindingOf: another addon\'s exports aren\'t the binding', () => {
  assert.deepEqual(bindingOf({ hello: () => 1 }), { kind: 'loadFailed', reason: 'not tess-kerne\'s binding' });
  assert.equal('kind' in bindingOf({ apiVersion: () => 30 }), true);
  const b = { apiVersion: () => 30, tessellate: () => 0 };
  assert.equal(bindingOf(b), b);
});

test('runAs native: the binding meshes each model as the WebAssembly module does, its version the module\'s',
  async (t) => {
  if (!fs.existsSync(binding)) return t.skip(notBuilt);
  const n = new KerneTessellator(), w = new KerneTessellator();
  await n.init({ runAs: 'native' });
  await w.init({ runAs: 'wasm' });
  // (The build's id, which a cache keys on: one for both builds of the same sources, check-dist's of the module.)
  const id = execFileSync(process.execPath, [path.join(pkg, '../../scripts/check-dist.ts'), '--hash',
    'tess_kerne.wasm'], { encoding: 'utf8' }).slice(0, 12);
  assert.deepEqual([n.info.version, w.info.version], [`${VERSION}, ${id}`, `${VERSION}, ${id}`]);
  const differ: string[] = [];
  for (const [name, make] of Object.entries(MODELS)) {
    const data = new Uint8Array(make().finish().buffer);
    const a = await n.tessellate({ ...req(data), edges: true, records: true }), b = await w.tessellate({ ...req(data),
      edges: true, records: true });
    assert.deepEqual([a.ranAs, b.ranAs, unavailable(a)], ['native', 'wasm', undefined], name);
    assert.deepEqual(a.faces.map((f) => f.entityId), b.faces.map((f) => f.entityId), name);
    for (let k = 0; k < a.faces.length; k++) {
      const x = a.faces[k]!.count, y = b.faces[k]!.count;
      assert.ok(Math.abs(x - y) <= 0.02 * Math.max(x, y), `${name}: face ${k}, ${x / 3} and ${y / 3} triangles`);
    }
    assert.deepEqual(a.diagnostics.map((d) => d.code), b.diagnostics.map((d) => d.code), name);
    if (!(a.indices.length === b.indices.length && a.indices.every((x, k) => x === b.indices[k]))) {
      differ.push(name);
      continue;
    }
    assert.deepEqual(a.edges, b.edges, name);
    assert.equal(a.positions.length, b.positions.length, name);
    const f = new Float32Array(2), i = new Int32Array(f.buffer);
    for (let k = 0; k < a.positions.length; k++) {
      f[0] = a.positions[k]!, f[1] = b.positions[k]!;
      assert.ok(Math.abs(i[0]! - i[1]!) <= 4 || Math.abs(f[0] - f[1]) < 1e-6, `${name}: position ${k}`);
    }
  }
  // (Most the same triangles: those that aren't are those with spheres.)
  assert.ok(differ.length <= 2, differ.join(', '));
  // The binding's memory: 0, but in a worker process the process's resident memory (within 64 MiB of it read just
  // after); the module's its linear memory either way.
  assert.equal(n.memoryBytes(), 0);
  const [inProcess, rss] = asWorkerProcess(n);
  assert.ok(inProcess > 0 && Math.abs(inProcess - rss) < 2 ** 26, `${inProcess} against ${rss}`);
  assert.ok(w.memoryBytes() > 0);
  assert.equal(asWorkerProcess(w)[0], w.memoryBytes());
});

test('the model and the analysis at any byte offset (a view deserialized from a worker\'s message) meshed as at '
  + 'offset 0, natively and as WebAssembly, the analysis read; one that isn\'t an analysis refused with '
  + 'kerne.analysisRefused, the part meshed without it', async (t) => {
  // (poleLunes with lunesEdgePast's analysis meshes otherwise than without it: that the analysis was read shows.)
  const model = new Uint8Array(TESS_MODELS.poleLunes().finish().buffer), analysis = ANALYSES.lunesEdgePast!.data();
  const at = (b: Uint8Array, offset: number) => {
    const out = new Uint8Array(new ArrayBuffer(offset + b.length + 8), offset, b.length);
    out.set(b);
    return out;
  };
  const refused = (r: TessellationResult) => r.diagnostics.filter((d) => hasCode(d, 'kerne.analysisRefused'))
    .map((d) => hasCode(d, 'kerne.analysisRefused') ? d.data.size : -1);
  const mesh = (r: TessellationResult) => [...r.indices].join(',') + '|' + [...r.positions].join(',');
  for (const runAs of ['native', 'wasm'] as const) {
    if (runAs === 'native' && !fs.existsSync(binding)) {
      await t.test(runAs, (s) => s.skip(notBuilt));
      continue;
    }
    await t.test(runAs, async () => {
      const k = new KerneTessellator();
      await k.init({ runAs });
      const run = (data: Uint8Array, a?: Uint8Array) => k.tessellate({ ...req(data), linearDeflection: 0.01,
        edgeAngularDeflection: 0.26, ...(a ? { analysis: a } : {}) });
      const plain = await run(model), aligned = await run(at(model, 0), at(analysis, 0));
      assert.equal(aligned.ranAs, runAs);
      assert.deepEqual(refused(aligned), []);
      assert.notEqual(mesh(aligned), mesh(plain));
      for (const offset of [1, 4, 31]) {
        for (const [m, a] of [[offset, 0], [0, offset], [offset, offset]] as const) {
          const r = await run(at(model, m), at(analysis, a));
          assert.deepEqual(refused(r), [], `model at ${m}, analysis at ${a}`);
          assert.equal(mesh(r), mesh(aligned), `model at ${m}, analysis at ${a}`);
        }
      }
      // (Every analysis fixture, its model with it: each at unaligned offsets as aligned, to its last byte.)
      for (const [name, x] of Object.entries(ANALYSES)) {
        const m = new Uint8Array(TESS_MODELS[x.model]().finish().buffer), d = x.data();
        const at0 = mesh(await run(m, at(d, 0)));
        for (const offset of [1, 31]) assert.equal(mesh(await run(m, at(d, offset))), at0, `${name} at ${offset}`);
      }
      // (Not an analysis: its magic overwritten, at an aligned and an unaligned offset.)
      for (const offset of [0, 3]) {
        const bad = at(analysis, offset);
        bad[0] = 0;
        const r = await run(model, bad);
        assert.deepEqual(refused(r), [analysis.length]);
        assert.equal(mesh(r), mesh(plain));
      }
    });
  }
});

test('runAs native: progress reported; a progress function that throws stops the call, the error the caller\'s, '
  + 'and the next call meshes', async (t) => {
  if (!fs.existsSync(binding)) return t.skip(notBuilt);
  const n = new KerneTessellator();
  await n.init({ runAs: 'native' });
  const data = new Uint8Array(MODELS.seamCylinder().finish().buffer);
  let seen = 0;
  await n.tessellate(req(data), () => { seen++; });
  assert.ok(seen > 0);
  class Stop extends Error {}
  await assert.rejects(n.tessellate(req(data), () => { throw new Stop(); }), Stop);
  const r = await n.tessellate(req(data));
  assert.ok(r.indices.length > 0 && !unavailable(r));
});

// (The budget reaches the build only through its setter, and a test model can't need half a machine's memory: the
// test watches the setter.)
test('runAs: the memory budget each call is given: natively half the machine\'s memory, the WebAssembly module\'s '
  + 'own default otherwise (-1); an init\'s or a request\'s budget either way', async (t) => {
  const seen = async (runAs: 'native' | 'wasm', init: object, extra: object) => {
    const k = new KerneTessellator();
    await k.init({ runAs, ...init });
    const core = (k as unknown as { m: { _tc_set_memory_budget: (b: number) => void } }).m;
    const set = core._tc_set_memory_budget, got: number[] = [];
    core._tc_set_memory_budget = (b) => { got.push(b); set(b); };
    await k.tessellate({ ...req(cube()), ...extra });
    return got;
  };
  assert.deepEqual(await seen('wasm', {}, {}), [-1]);
  assert.deepEqual(await seen('wasm', { memoryBudget: 5e8 }, {}), [5e8]);
  assert.deepEqual(await seen('wasm', { memoryBudget: 5e8 }, { memoryBudget: 7e8 }), [7e8]);
  if (!fs.existsSync(binding)) return t.skip(notBuilt);
  assert.deepEqual(await seen('native', {}, {}), [os.totalmem() / 2]);
  assert.deepEqual(await seen('native', { memoryBudget: 5e8 }, {}), [5e8]);
  assert.deepEqual(await seen('native', {}, { memoryBudget: 0 }), [0]);
});

test("workerIsolation: 'process' only where init would load the native binding: runAs native or unset, and its file "
  + 'there', (t) => {
    assert.equal(workerIsolation({ runAs: 'wasm' }), 'thread');
    assert.equal(workerIsolation({ runAs: 'native', native: path.join(pkg, 'dist', 'no-such.node') }), 'thread');
    // (Given explicitly, any file there: only its presence is checked, nothing loaded.)
    assert.equal(workerIsolation({ runAs: 'native', native: path.join(pkg, 'package.json') }), 'process');
    if (!fs.existsSync(binding)) return t.skip(notBuilt);
    assert.equal(workerIsolation({ runAs: 'native' }), 'process');
    assert.equal(workerIsolation(), 'process');
  });
