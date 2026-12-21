// The two builds init can load: the Node-API binding (build.sh native) answers as the WebAssembly module does on
// cad-brep's test models (curves, surfaces, faces: statuses the same, numbers within libm's last bits), and init's
// choice: the binding by default where its file is there, the module where it isn't (nothing said), the module with
// why where the binding asked for is missing or isn't cad-geom's, and runAs 'wasm' the module whatever is there.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import { loadNative } from '../src/core.ts';
import { openBrep, rowCount } from '../../cad-brep/src/index.ts';
import { MODELS } from '../../cad-brep/test/models.ts';
import { Geometry, init, type GeomModule } from '../src/index.ts';

const pkg = path.join(import.meta.dirname, '..');
const binding = path.join(pkg, 'dist', `cad_geom-${process.platform}-${process.arch}.node`);
const notBuilt = 'cad-geom\'s native binding not built (run packages/cad-geom/build.sh native)';
const moduleBuilt = fs.existsSync(path.join(pkg, 'dist/cad_geom.wasm'));

/**
 * Whether two results agree: the same shape, integers and strings the same, other numbers within 1e-9 of the larger
 * magnitude (or 1e-12), NaN where the other is, typed arrays element by element.
 */
function close(a: unknown, b: unknown, where: string): void {
  if (typeof a === 'number' && typeof b === 'number') {
    if (a === b) return;
    if (Number.isNaN(a) || Number.isNaN(b)) return assert.ok(Number.isNaN(a) && Number.isNaN(b), where);
    if (Number.isInteger(a) && Number.isInteger(b) && Math.abs(a) < 2 ** 31) return assert.equal(a, b, where);
    return assert.ok(Math.abs(a - b) <= Math.max(1e-12, 1e-9 * Math.max(Math.abs(a), Math.abs(b))),
      `${where}: ${a} against ${b}`);
  }
  if (ArrayBuffer.isView(a) && ArrayBuffer.isView(b)) {
    const x = a as unknown as ArrayLike<number>, y = b as unknown as ArrayLike<number>;
    assert.equal(x.length, y.length, `${where}: length`);
    for (let i = 0; i < x.length; i++) close(x[i], y[i], `${where}[${i}]`);
    return;
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    assert.deepEqual(Object.keys(a).sort(), Object.keys(b).sort(), `${where}: keys`);
    for (const k of Object.keys(a)) close((a as never)[k], (b as never)[k], `${where}.${k}`);
    return;
  }
  assert.equal(a, b, where);
}

/**
 * What the test asks of each model, by the build: every curve's and surface's info and evaluations; every face's info
 * and its surface's points at the face's middle classified against it.
 */
function answers(module: GeomModule, buffer: Uint8Array): unknown[] {
  using g = new Geometry(module, buffer);
  const out: unknown[] = [g.curves, g.surfaces, g.partSize()];
  for (let i = 0; i < g.curves; i++) {
    const info = g.curveInfo(i);
    out.push(info);
    if (info.status !== 'ok') continue;
    const lo = Number.isFinite(info.lo) ? info.lo : -2, hi = Number.isFinite(info.hi) ? info.hi : 2;
    const ts = Array.from({ length: 7 }, (_, k) => lo + (hi - lo) * (k + 0.5) / 7);
    out.push(g.evalCurve(i, ts, 2), g.curveBreaks(i, lo, hi), g.curveBound(i, [lo, hi]),
      g.arcLength(i, [lo, hi], 1e-9));
  }
  for (let i = 0; i < g.surfaces; i++) {
    const info = g.surfaceInfo(i);
    out.push(info);
    if (info.status !== 'ok') continue;
    const fin = (r: [number, number]) => [Number.isFinite(r[0]) ? r[0] : -2, Number.isFinite(r[1]) ? r[1] : 2];
    const [u0, u1] = fin(info.u), [v0, v1] = fin(info.v);
    const uv: number[] = [];
    for (let a = 0; a < 3; a++) {
      for (let b = 0; b < 3; b++) uv.push(u0! + (u1! - u0!) * (a + 0.5) / 3, v0! + (v1! - v0!) * (b + 0.5) / 3);
    }
    out.push(g.evalSurface(i, uv, 2), g.surfaceNormal(i, uv), g.surfaceBound(i, [u0!, u1!, v0!, v1!]));
  }
  const faces = rowCount(openBrep(buffer.slice()), 'face');
  for (let f = 0; f < faces; f++) {
    const info = g.faceInfo(f);
    out.push(info);
    if (info.status !== 'ok') continue;
    out.push(g.classifyOnFace(f, [0, 0, 0.5, 0.5, 0.25, 0.75, -1, 2]));
  }
  return out;
}

test('runAs native: the binding answers each test model as the WebAssembly module does', { skip: !moduleBuilt },
  async (t) => {
  if (!fs.existsSync(binding)) return t.skip(notBuilt);
  const native = await init({ runAs: 'native' }), wasm = await init({ runAs: 'wasm' });
  assert.deepEqual([native.ranAs, native.nativeUnavailable, wasm.ranAs], ['native', undefined, 'wasm']);
  for (const [name, make] of Object.entries(MODELS)) {
    const bytes = new Uint8Array(make().finish().buffer);
    close(answers(native, bytes), answers(wasm, bytes), name);
  }
});

/** Copies of the package made by withoutBinding, removed after the tests. */
const copies: string[] = [];
after(() => { for (const c of copies) fs.rmSync(c, { recursive: true, force: true }); });

/**
 * The package's sources beside a dist holding the WebAssembly module and, as its binding's file, `extra` if given:
 * inside the package (build/), so its imports resolve as the package's do.
 */
async function withoutBinding(extra?: string, nextVersion = false): Promise<typeof import('../src/index.ts')> {
  fs.mkdirSync(path.join(pkg, 'build'), { recursive: true });
  const dir = fs.mkdtempSync(path.join(pkg, 'build', 'runas-'));
  copies.push(dir);
  fs.cpSync(path.join(pkg, 'src'), path.join(dir, 'src'), { recursive: true });
  if (nextVersion) {
    // (The loader asking for the next API version: as a binding left from an older build would be refused.)
    const index = path.join(dir, 'src/index.ts'), s = fs.readFileSync(index, 'utf8');
    assert.equal(s.split('loadNative(file, API_VERSION)').length, 2);
    fs.writeFileSync(index, s.replace('loadNative(file, API_VERSION)', 'loadNative(file, API_VERSION + 1)'));
  }
  fs.mkdirSync(path.join(dir, 'dist'));
  for (const f of ['cad_geom.mjs', 'cad_geom.wasm']) {
    fs.copyFileSync(path.join(pkg, 'dist', f), path.join(dir, 'dist', f));
  }
  if (extra) fs.copyFileSync(extra, path.join(dir, 'dist', path.basename(binding)));
  return import(path.join(dir, 'src/index.ts'));
}

test('runAs unset: the binding where its file is there, nothing said; the module where it isn\'t, nothing said; '
  + 'the module with why where the file there isn\'t a binding of cad-geom\'s', { skip: !moduleBuilt }, async (t) => {
  const absent = await (await withoutBinding()).init();
  assert.deepEqual([absent.ranAs, absent.nativeUnavailable], ['wasm', undefined]);
  // (A file that isn't an addon at all, and an addon that isn't cad-geom's: another package's binding, where built.)
  const junk = await (await withoutBinding(path.join(pkg, 'package.json'))).init();
  assert.deepEqual([junk.ranAs, junk.nativeUnavailable?.kind], ['wasm', 'loadFailed']);
  assert.notEqual(junk.nativeUnavailable?.reason, '');
  const other = path.join(pkg, '../cad-oracle/dist', `cad_oracle-${process.platform}-${process.arch}.node`);
  if (fs.existsSync(other)) {
    const wrong = await (await withoutBinding(other)).init();
    assert.deepEqual([wrong.ranAs, wrong.nativeUnavailable?.kind], ['wasm', 'loadFailed']);
  }
  if (!fs.existsSync(binding)) return t.skip(notBuilt);
  const stale = await (await withoutBinding(binding, true)).init();
  assert.deepEqual([stale.ranAs, stale.nativeUnavailable?.kind], ['wasm', 'apiVersion']);
  const present = await init();
  assert.deepEqual([present.ranAs, present.nativeUnavailable], ['native', undefined]);
});

test('runAs native: a binding missing leaves the module answering, saying why; runAs wasm the module, nothing said',
  { skip: !moduleBuilt }, async () => {
  const missing = await init({ runAs: 'native', native: path.join(pkg, 'dist', 'nothing-here.node') });
  assert.deepEqual([missing.ranAs, missing.nativeUnavailable], ['wasm',
    { kind: 'missing', file: 'nothing-here.node', reason: '' }]);
  // (A file named alone is asked for too, not the default's binding.)
  const named = await init({ native: path.join(pkg, 'dist', 'nothing-here.node') });
  assert.deepEqual([named.ranAs, named.nativeUnavailable?.kind], ['wasm', 'missing']);
  const wasm = await init({ runAs: 'wasm' });
  assert.deepEqual([wasm.ranAs, wasm.nativeUnavailable], ['wasm', undefined]);
  // A module given (its bytes) means the module, whatever binding is there.
  const bytes = fs.readFileSync(path.join(pkg, 'dist/cad_geom.wasm'));
  const given = await init({ wasm: new Uint8Array(bytes) });
  assert.deepEqual([given.ranAs, given.nativeUnavailable], ['wasm', undefined]);
});

test('loadNative: the binding of another API version refused, saying so; its own taken', async (t) => {
  if (!fs.existsSync(binding)) return t.skip(notBuilt);
  const version = (await init({ runAs: 'native' })).core.call('api_version');
  assert.deepEqual(loadNative(binding, version + 1), { unavailable: { kind: 'apiVersion',
    file: path.basename(binding), reason: '' } });
  assert.ok('binding' in loadNative(binding, version));
});
