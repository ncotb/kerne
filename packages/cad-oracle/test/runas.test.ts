// The two builds init can load: the Node-API binding (build.sh native) answers as the WebAssembly module does on
// cad-brep's test models (lengths, measures, fluxes, points classified, shells nested: statuses the same, numbers
// within libm's last bits), and init's choice: the binding by default where its file is there, the module where it
// isn't (nothing said), the module with why where the binding asked for is missing or isn't cad-oracle's, and runAs
// 'wasm' the module whatever is there.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import { loadNative } from '../src/core.ts';
import { curveEvaluator, openBrep, rowCount, surfaceEvaluator } from '../../cad-brep/src/index.ts';
import { MODELS } from '../../cad-brep/test/models.ts';
import { init, Oracle, type OracleModule } from '../src/index.ts';

const pkg = path.join(import.meta.dirname, '..');
const binding = path.join(pkg, 'dist', `cad_oracle-${process.platform}-${process.arch}.node`);
const notBuilt = 'cad-oracle\'s native binding not built (run packages/cad-oracle/build.sh native)';
const moduleBuilt = fs.existsSync(path.join(pkg, 'dist/cad_oracle.wasm'));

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
 * What the test asks of each model, by the build: every edge's length, every face's measure and flux, points
 * classified against every closed shell (the cube's corners, its middle, far off), every body's shells nested, a
 * mesh judged: per face with an id, a 3 x 3 grid of its surface's points (cad-brep's evaluator) in 8 triangles, and
 * its edges judged: per edge with an id and a bounded curve, 5 points along it, the inner ones moved off it.
 */
function answers(module: OracleModule, buffer: Uint8Array): unknown[] {
  using o = new Oracle(module, buffer);
  const d = openBrep(buffer.slice()), out: unknown[] = [];
  for (let e = 0; e < rowCount(d, 'edge'); e++) out.push(o.edgeLength(e));
  for (let f = 0; f < rowCount(d, 'face'); f++) out.push(o.face(f), o.faceFlux(f, [0.1, 0.2, 0.3]));
  for (let s = 0; s < rowCount(d, 'shell'); s++) {
    for (const p of [[0.5, 0.5, 0.5], [0.25, 0.75, 0.1], [5, 5, 5], [-3, 0.5, 0.5]] as const) {
      out.push(o.classify(s, [p[0], p[1], p[2]]));
    }
  }
  for (let b = 0; b < rowCount(d, 'body'); b++) out.push(o.nesting(b));
  const origin = [0.5, -0.25, 1], points: number[] = [], indices: number[] = [];
  const faces: { entityId: number; start: number; count: number }[] = [];
  for (let f = 0; f < rowCount(d, 'face'); f++) {
    const ev = d.face.surface[f]! >= 0 ? surfaceEvaluator(d, d.face.surface[f]!) : undefined;
    if (!ev || !d.face.id[f]) continue;
    const fin = (r: [number, number]) => [Math.max(r[0], -1), Math.min(r[1], 1)] as const;
    const [u0, u1] = fin(ev.u), [v0, v1] = fin(ev.v), first = points.length / 3, start = indices.length;
    for (let a = 0; a < 3; a++) {
      for (let b = 0; b < 3; b++) {
        const q = ev.point(u0 + (u1 - u0) * (a + 0.5) / 3, v0 + (v1 - v0) * (b + 0.5) / 3);
        points.push(q[0]! - origin[0]!, q[1]! - origin[1]!, q[2]! - origin[2]!);
      }
    }
    for (let a = 0; a < 2; a++) {
      for (let b = 0; b < 2; b++) {
        const k = first + 3 * a + b;
        indices.push(k, k + 3, k + 4, k, k + 4, k + 1);
      }
    }
    faces.push({ entityId: d.face.id[f]!, start, count: indices.length - start });
  }
  out.push(o.judgeMesh({ origin, positions: Float32Array.from(points), indices: Uint32Array.from(indices), faces },
    0.01, 0.3));
  const edgePositions: number[] = [], edges: { entityId: number; start: number; count: number }[] = [];
  for (let e = 0; e < rowCount(d, 'edge'); e++) {
    const c = d.edge.curve[e]! >= 0 ? curveEvaluator(d, d.edge.curve[e]!) : undefined;
    const [t0, t1] = [d.edge.range[2 * e]!, d.edge.range[2 * e + 1]!];
    if (!c || !d.edge.id[e] || !Number.isFinite(t0) || !Number.isFinite(t1)) continue;
    const start = edgePositions.length / 3;
    for (let k = 0; k <= 4; k++) {
      const q = c.point(t0 + (t1 - t0) * k / 4), off = k % 4 ? 0.002 * k : 0;
      edgePositions.push(q[0]! + off - origin[0]!, q[1]! - origin[1]!, q[2]! - off - origin[2]!);
    }
    edges.push({ entityId: d.edge.id[e]!, start, count: 5 });
  }
  out.push(o.judgeEdges({ origin, edgePositions: Float32Array.from(edgePositions), edges }));
  return out;
}

test('runAs native: the binding answers each test model as the WebAssembly module does', { skip: !moduleBuilt },
  async (t) => {
  if (!fs.existsSync(binding)) return t.skip(notBuilt);
  const native = await init({ runAs: 'native' }), wasm = await init({ runAs: 'wasm' });
  assert.deepEqual([native.ranAs, native.nativeUnavailable, wasm.ranAs], ['native', undefined, 'wasm']);
  let judged = 0, edgesJudged = 0;
  for (const [name, make] of Object.entries(MODELS)) {
    const bytes = new Uint8Array(make().finish().buffer), a = answers(native, bytes), b = answers(wasm, bytes);
    // (The edge searches' steps: each build's arithmetic can take another step to the same distance.)
    const steps = (x: unknown[]) => (x.at(-1) as { work: number }).work;
    assert.ok(Math.abs(steps(a) - steps(b)) <= 0.01 * steps(b), `${name}: ${steps(a)} steps against ${steps(b)}`);
    (a.at(-1) as { work: number }).work = (b.at(-1) as { work: number }).work = 0;
    close(a, b, name);
    const j = a.at(-2) as { deviation: Float64Array }, je = a.at(-1) as { deviation: Float64Array };
    judged += j.deviation.filter((x) => x > 0).length;
    edgesJudged += je.deviation.filter((x) => x > 0).length;
  }
  // (Faces and edges judged, some off their surface or curve: the mesh's numbers reached both builds.)
  assert.ok(judged > 10, `${judged} faces judged`);
  assert.ok(edgesJudged > 10, `${edgesJudged} edges judged`);
  // Strings from the C API: oracle.h's Why's names.
  const names = (m: OracleModule) => Array.from({ length: 4 }, (_, k) => m.core.text('why_name', k));
  assert.deepEqual(names(native), names(wasm));
  assert.equal(names(wasm)[0], 'none');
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
  for (const f of ['cad_oracle.mjs', 'cad_oracle.wasm']) {
    fs.copyFileSync(path.join(pkg, 'dist', f), path.join(dir, 'dist', f));
  }
  if (extra) fs.copyFileSync(extra, path.join(dir, 'dist', path.basename(binding)));
  return import(path.join(dir, 'src/index.ts'));
}

test('runAs unset: the binding where its file is there, nothing said; the module where it isn\'t, nothing said; '
  + 'the module with why where the file there isn\'t a binding of cad-oracle\'s', { skip: !moduleBuilt }, async (t) => {
  const absent = await (await withoutBinding()).init();
  assert.deepEqual([absent.ranAs, absent.nativeUnavailable], ['wasm', undefined]);
  // (A file that isn't an addon at all, and an addon that isn't cad-oracle's: another package's binding, where built.)
  const junk = await (await withoutBinding(path.join(pkg, 'package.json'))).init();
  assert.deepEqual([junk.ranAs, junk.nativeUnavailable?.kind], ['wasm', 'loadFailed']);
  assert.notEqual(junk.nativeUnavailable?.reason, '');
  const other = path.join(pkg, '../cad-geom/dist', `cad_geom-${process.platform}-${process.arch}.node`);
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
  const bytes = fs.readFileSync(path.join(pkg, 'dist/cad_oracle.wasm'));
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
