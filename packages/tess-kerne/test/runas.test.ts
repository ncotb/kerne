// KerneTessellator's builds: the native binding (runAs 'native', build.sh native) where it loads, else the
// WebAssembly module with kerne.nativeUnavailable on each result; each result's ranAs. Where the binding is built:
// both builds mesh every cad-brep test model alike (libm's last bits may differ, which can tip a refinement
// decision: spheres' faces do, by under 1 %: the same faces, each one's triangles within 2 %, and where the triangles
// are the same, positions within a few float steps), report progress, and stop when the progress function throws.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { hasCode, MESH_PROFILES, TARGETS, type TessellationResult } from '@ncotb/cad-scene';
import { MODELS } from '../../cad-brep/test/models.ts';
import { bindingOf, KerneTessellator, VERSION, workerIsolation } from '../src/index.ts';

const pkg = path.join(import.meta.dirname, '..');
const binding = path.join(pkg, 'dist', `tess_kerne-${process.platform}-${process.arch}.node`);
const notBuilt = 'tess-kerne\'s native binding not built (run packages/tess-kerne/build.sh native)';
const req = (data: Uint8Array) => ({ target: TARGETS.rendering, format: 'cad-brep' as const, data,
  ...MESH_PROFILES.medium });
const cube = () => new Uint8Array(MODELS.cube().finish().buffer);

const unavailable = (r: TessellationResult) => r.diagnostics.find((d) => hasCode(d, 'kerne.nativeUnavailable'));

test('runAs: the WebAssembly module by default, saying so on each result, nothing said of the native build',
  async () => {
  const t = new KerneTessellator();
  await t.init();
  const r = await t.tessellate(req(cube()));
  assert.deepEqual([r.ranAs, unavailable(r)], ['wasm', undefined]);
  assert.ok(r.indices.length > 0);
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
  // Init again without asking for it: nothing said.
  await broken.init();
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

test("workerIsolation: 'process' only where init would load the native binding: runAs native and its file there",
  (t) => {
    assert.equal(workerIsolation(), 'thread');
    assert.equal(workerIsolation({ runAs: 'wasm' }), 'thread');
    assert.equal(workerIsolation({ runAs: 'native', native: path.join(pkg, 'dist', 'no-such.node') }), 'thread');
    // (Given explicitly, any file there: only its presence is checked, nothing loaded.)
    assert.equal(workerIsolation({ runAs: 'native', native: path.join(pkg, 'package.json') }), 'process');
    if (!fs.existsSync(binding)) return t.skip(notBuilt);
    assert.equal(workerIsolation({ runAs: 'native' }), 'process');
  });
