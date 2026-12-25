// Needs the built backends (packages/kerne-occt/build.sh, packages/kerne-smlib/build.sh)
// and the corpus (test_corpus/third_party/pull.sh); skipped without them.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import diagnostics_channel from 'node:diagnostics_channel';
import fs from 'node:fs';
import path from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import * as THREE from 'three';
import { CHECK, coded, type Diagnostic, type ExportView, exportView, failingParts, hasCode, type Mesh,
  meshDeflections, notManifoldParts, type Scene, TARGETS, tessellateScene } from '@ncotb/cad-scene';
import { glb } from '@ncotb/gltf-export';
import { exportStep, StepTessellator } from '@ncotb/step-export';
import { importStep, readMeshRecords } from '@ncotb/step-import';
import { openModel, parseStep, Reader, TEXT_ENCODINGS } from '@ncotb/step-parser';
import { OcctTessellator } from '@ncotb/kerne-occt';
import { KerneTessellator } from '@ncotb/tess-kerne';
import { SmlibTessellator } from '@ncotb/kerne-smlib';
import { KernePool } from '@ncotb/kerne-workers';
import { exportMeshesOf, failedParts, fallbackOf, listed, convert, type ConvertProgress, type ConvertSummary,
  partsToMesh, summaryText } from '../src/convert.ts';
import { type RefusalCode, refusalMessage } from '../src/refusals.ts';
import { assembly, kerneBuilt, cube, load, loadFile, NONE, refusal, refusedWith, root, run, saidWith, sink, skip,
  smlibBuilt, tmp, triangles, wireframe } from './convert-helpers.ts';
import { oracleHere } from '@ncotb/kerne-workers';
import { init as initGeom } from '@ncotb/cad-geom';
import { init as initOracle } from '@ncotb/cad-oracle';

// (cad-oracle as this thread's mesh judge, as each worker has it: results are recorded or tidied here too.)
await oracleHere();

type Run = Awaited<ReturnType<typeof run>>;

/**
 * A run in a process of its own (the bin), where --run-as is the first load of cad-geom's and cad-oracle's modules (in
 * this one they're loaded already): its exit code, and its summary (--summary-json) where it wrote one.
 */
function apart(args: string[]): { code: number | null; summary?: ConvertSummary } {
  const json = path.join(tmp, `apart-${process.pid}.json`);
  fs.rmSync(json, { force: true });
  const r = spawnSync(process.execPath, [path.join(import.meta.dirname, '../bin/kerne-cli.ts'), 'convert', ...args,
    '--summary-json', json, '-q'], { encoding: 'utf8' });
  return { code: r.status, ...fs.existsSync(json)
    ? { summary: JSON.parse(fs.readFileSync(json, 'utf8')) as ConvertSummary } : {} };
}
/** A run's parts: all, tessellated (absent: not meshed), with B-rep models, placed; and its triangles. */
const counted = (r: Run) => { const d = r.summary!; return [d.parts.total, d.parts.tessellated, d.parts.brep,
  d.parts.placed, d.triangles]; };
/** A run's diagnostics counted by severity: errors, warnings, notes. */
const bySeverity = (r: Run) => { const n = r.summary!.diagnostics; return [n.errors, n.warnings, n.notes]; };
/** A run's meshing: its profile's name (custom: none's), the linear deflection, the angles in degrees. */
const meshing = (r: Run) => { const { profile, deflections: d } = r.summary!;
  const deg = (x?: number) => (x === undefined ? undefined : Math.round(x * 180 / Math.PI * 1e9) / 1e9);
  return [profile, d.linearDeflection, deg(d.angularDeflection), deg(d.edgeAngularDeflection)]; };
/** Whether a run said any fallback.* code. */
const fellBack = (r: Run) => r.summary!.diagnostics.list.some((d) => d.code.startsWith('fallback.'));
/** The source ids of a run's errors. */
const errorIds = (r: Run) => r.summary!.diagnostics.list.filter((d) => d.severity === 'error')
  .map((d) => d.source?.id);

test('convert: the same file as the library pipeline, in a worker pool and on the main thread', { skip }, async () => {
  const out = path.join(tmp, 'as1.glb');
  // The library's own pipeline, for comparison.
  const tess = new OcctTessellator();
  await tess.init();
  const { scene } = await importStep(fs.readFileSync(assembly));
  // convert's default meshing is the library's (medium).
  await tessellateScene(scene, new StepTessellator(tess), { target: 'rendering', edges: true, forExport: true });
  tess.dispose();
  const view = exportView(scene, { ...meshDeflections({}), edges: true, curves: true });
  const expected = (await glb(scene, view, { name: 'as1-oc-214-mat' })).bytes;
  for (const workers of ['2', '0']) {
    const r = await run([assembly, '-o', out, '-b', 'occt', '--with-edges', '--with-curves', '-j', workers]);
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(new Uint8Array(fs.readFileSync(out)), expected, `workers ${workers}`);
    // (Healed by default: healing's time; on the five parts, their tolerances grown and p-curves kept off by at most
    // 1e-3 mm, and four parts' edges' ranges put on their p-curves' domains, notes, not warnings.)
    assert.deepEqual([counted(r), r.summary!.bytesWritten === fs.statSync(out).size, meshing(r), r.summary!.healed,
      Object.keys(r.summary!.times), bySeverity(r)], [[5, 5, 5, 18, 8048], true, ['medium', 0.1, 15, 7.5], true,
      ['import', 'tessellate', 'export', 'work'], [0, 0, 14]]);
  }
  const loaded = await load((await glb(scene, view, { name: 'as1-oc-214-mat', compression: 'none' })).bytes);
  assert.equal(loaded.name, 'as1-oc-214-mat');
  assert.equal(triangles(loaded), 8048);
  let lines = 0;
  loaded.traverse((x) => { if (x instanceof THREE.LineSegments) lines++; });
  assert.ok(lines > 0);
  // The defaults: no edges, single-sided; --double-sided.
  const plain = await run([assembly, '-o', out, ...NONE]);
  assert.equal(plain.code, 0);
  const p = await loadFile(out);
  let sides = new Set<number>(), noLines = true;
  p.traverse((x) => {
    if (x instanceof THREE.LineSegments) noLines = false;
    if (x instanceof THREE.Mesh) for (const m of [x.material].flat()) sides.add((m as THREE.Material).side);
  });
  assert.ok(noLines);
  assert.deepEqual([...sides], [THREE.FrontSide]);
  assert.equal((await run([assembly, '-o', out, '-b', 'occt', '--double-sided', '-q', ...NONE])).stderr, '');
  sides = new Set();
  (await loadFile(out)).traverse(
    (x) => { if (x instanceof THREE.Mesh) for (const m of [x.material].flat()) sides.add(
    (m as THREE.Material).side); });
  assert.deepEqual([...sides], [THREE.DoubleSide]);
});

test('convert: --coarse, --medium, --fine, each value replaced by -d or --angular-deflection', { skip }, async () => {
  const out = path.join(tmp, 'profile.glb');
  const tess = new OcctTessellator();
  await tess.init();
  const { scene } = await importStep(fs.readFileSync(assembly));
  const cases: [string[], Parameters<typeof tessellateScene>[2], (string | number)[]][] = [
    [['--coarse'], { target: 'rendering', profile: 'coarse' }, ['coarse', 0.2, 30, 15]],
    [['--medium'], { target: 'rendering', profile: 'medium' }, ['medium', 0.1, 15, 7.5]],
    [['--fine'], { target: 'rendering', profile: 'fine' }, ['fine', 0.05, 7.5, 3.75]],
    [['--fine', '-d', '0.03'], { target: 'rendering', profile: 'fine', linearDeflection: 0.03 },
      ['custom', 0.03, 7.5, 3.75]],
    // (An angle given alone: the profile's edges' angle kept, so this is coarse's edges with medium's other values.)
    [['--coarse', '--angular-deflection', '15', '-d', '0.1'], { target: 'rendering', profile: 'coarse',
      linearDeflection: 0.1,
      angularDeflection: Math.PI / 12 }, ['custom', 0.1, 15, 15]],
    [['--edge-angular-deflection', '10'], { target: 'rendering', profile: 'medium',
      edgeAngularDeflection: (10 * Math.PI) / 180 },
      ['custom', 0.1, 15, 10]],
    [['--angular-deflection', '20', '--edge-angular-deflection', '15'], { target: 'rendering',
      angularDeflection: (20 * Math.PI) / 180,
      edgeAngularDeflection: (15 * Math.PI) / 180 }, ['custom', 0.1, 20, 15]],
  ];
  const counts: number[] = [];
  for (const [flags, opts, said] of cases) {
    // (Each run's mesh the part's export mesh, as convert's is.)
    await tessellateScene(scene, new StepTessellator(tess), { ...opts, forExport: true });
    const expected = (await glb(scene, exportView(scene), { name: 'as1-oc-214-mat', compression: 'none' })).bytes;
    const r = await run([assembly, '-o', out, '-b', 'occt', ...flags, '-j', '2', ...NONE]);
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(new Uint8Array(fs.readFileSync(out)), expected, flags.join(' '));
    assert.deepEqual(meshing(r), said, flags.join(' '));
    counts.push(triangles(await load(expected)));
  }
  tess.dispose();
  assert.ok(counts[0]! < counts[1]! && counts[1]! < counts[2]!, `coarse < medium < fine: ${counts}`);
});

test('convert: --angular-deflection in degrees', { skip }, async () => {
  const out = path.join(tmp, 'angular.glb');
  const tess = new OcctTessellator();
  await tess.init();
  const { scene } = await importStep(fs.readFileSync(assembly));
  const ten = { target: 'rendering' as const, linearDeflection: 0.1, angularDeflection: (10 * Math.PI) / 180 };
  await tessellateScene(scene, new StepTessellator(tess), { ...ten, forExport: true });
  tess.dispose();
  const expected = (await glb(scene, exportView(scene), { name: 'as1-oc-214-mat', compression: 'none' })).bytes;
  assert.equal((await run([assembly, '-o', out, '-b', 'occt', '--angular-deflection', '10', '-j', '2', ...NONE]))
    .code, 0);
  const fine = new Uint8Array(fs.readFileSync(out));
  assert.deepEqual(fine, expected);
  assert.equal((await run([assembly, '-o', out, '-b', 'occt', '-j', '2', ...NONE])).code, 0);
  assert.ok(triangles(await load(fine)) > triangles(await loadFile(out)));
});

test('convert: AP242 tessellated geometry read as it is', { skip }, async () => {
    // A cube of complex triangulated faces (strips): read, nothing meshed.
    const cubeTess = path.join(root, 'test_corpus/third_party/gkv311-opencascade-dataset/step/bug33638.stp');
    const out = path.join(tmp, 'tess.glb');
    const read = await run([cubeTess, '-o', out, '-j', '0', ...NONE]);
    assert.equal(read.code, 0);
    assert.deepEqual([counted(read), bySeverity(read).slice(0, 2)], [[1, 0, 0, 1, 12], [0, 0]]);
    // (Its mesh the file's.)
    assert.deepEqual(read.summary!.exportMeshes, [{ part: 0, id: 54, from: 'file' }]);
    assert.equal(triangles(await loadFile(out)), 12);
  });

test('convert: --strict exits 3 when a part fails, with the output written', { skip }, async () => {
  // The cube with its shell's faces replaced by a reference to nothing: OCCT makes no shape.
  const broken = path.join(tmp, 'broken.stp');
  const text = fs.readFileSync(cube, 'latin1');
  fs.writeFileSync(broken, text.replace(/CLOSED_SHELL\('',\([^)]*\)\)/, "CLOSED_SHELL('',(#999999))"), 'latin1');
  const out = path.join(tmp, 'broken.glb');
  const lax = await run([broken, '-o', out, '-j', '0', ...NONE]);
  assert.equal(lax.code, 0);
  assert.deepEqual(counted(lax).slice(0, 3), [1, 0, 1]);
  fs.rmSync(out);
  assert.equal((await run([broken, '-o', out, '-j', '0', '--strict'])).code, 3);
  // Nothing to draw: a .gltf without a buffer, so no .bin even when asked for.
  assert.equal((await run([broken, '-o', path.join(tmp, 'empty.gltf'), '-j', '0', '--gltf-separate-bin'])).code, 0);
  assert.equal(JSON.parse(fs.readFileSync(path.join(tmp, 'empty.gltf'), 'utf8')).buffers, undefined);
  assert.ok(!fs.existsSync(path.join(tmp, 'empty.bin')));
  // (A GLB with nothing to draw: no meshes.)
  const empty = fs.readFileSync(out);
  assert.equal(empty.subarray(0, 4).toString('latin1'), 'glTF');
  assert.equal(JSON.parse(empty.subarray(20, 20 + empty.readUInt32LE(12)).toString('utf8')).meshes, undefined);
  const whole = await run([cube, '-o', out, '-j', '0', '--strict']);
  assert.equal(whole.code, 0);
  // (A file of one part: a root part, counted placed.)
  assert.deepEqual(counted(whole), [1, 1, 1, 1, 12]);
});

test('convert: --run-as reaches tess-kerne, in the pool and on the main thread: native, where its binding can\'t be '
  + 'loaded, the WebAssembly module, each part warned of; wasm, nothing said', { skip }, async () => {
  const binding = path.join(root, 'packages/tess-kerne/dist', `tess_kerne-${process.platform}-${process.arch}.node`);
  const out = path.join(tmp, 'runas.glb');
  const warned = (r: { summary?: ConvertSummary }) => r.summary!.diagnostics.list
    .filter((d) => d.code === 'kerne.nativeUnavailable').length;
  // (Each in a process of its own: this one's cad-geom and cad-oracle are one build already. Native only where
  // theirs are built, else refused before meshing.)
  const helpers = ['cad-geom', 'cad-oracle'].every((p) => fs.existsSync(path.join(root, 'packages', p, 'dist',
    `${p.replace('-', '_')}-${process.platform}-${process.arch}.node`)));
  for (const j of ['0', '1']) {
    const n = apart([cube, '-o', out, '--run-as', 'native', '--fallback', 'none', '-j', j]);
    if (helpers) {
      assert.equal(n.code, 0);
      assert.equal(warned(n), fs.existsSync(binding) ? 0 : 1, `-j ${j}`);
    } else assert.equal(n.code, 2);
    const w = apart([cube, '-o', out, '--run-as', 'wasm', '--fallback', 'none', '-j', j]);
    assert.deepEqual([w.code, warned(w)], [0, 0]);
  }
});

test('convert: --run-as reaches SMLib and, here and in the workers, cad-geom and cad-oracle: wasm, nothing said, '
  + 'whatever the backend; native where cad-geom\'s or cad-oracle\'s binding isn\'t built refused, saying which',
  { skip }, async () => {
  const out = path.join(tmp, 'runas-all.glb');
  const warned = (r: { summary?: ConvertSummary }) => r.summary!.diagnostics.list
    .filter((d) => d.code === 'smlib.nativeUnavailable').length;
  const w = apart([cube, '-o', out, '-b', 'smlib', '--fallback', 'none', '--run-as', 'wasm', '-j', '1']);
  assert.deepEqual([w.code, warned(w)], [0, 0]);
  // (The summary says the builds here and in the pool's workers, which said them as they started.)
  const wasm = { geom: 'wasm', oracle: 'wasm' };
  assert.deepEqual(w.summary!.builds, { here: wasm, workers: wasm });
  // Not asked: this process's defaults here, the workers' not said; on this thread (-j 0) no workers either way.
  const plain = apart([cube, '-o', out, '-b', 'smlib', '--fallback', 'none', '-j', '1']).summary!.builds!;
  assert.equal(plain.workers, undefined);
  assert.deepEqual(apart([cube, '-o', out, '-b', 'smlib', '--fallback', 'none', '--run-as', 'wasm', '-j', '0'])
    .summary!.builds, { here: wasm });
  // (Any backend takes it now: OCCT's run has cad-geom and cad-oracle as asked.)
  assert.equal(apart([cube, '-o', out, '-b', 'occt', '--fallback', 'none', '--run-as', 'wasm', '-j', '1']).code, 0);
  const binding = (p: string, f: string) => fs.existsSync(path.join(root, 'packages', p, 'dist',
    `${f}-${process.platform}-${process.arch}.node`));
  const missing = !binding('cad-geom', 'cad_geom') ? 'cad-geom' : !binding('cad-oracle', 'cad_oracle') ? 'cad-oracle'
    : undefined;
  // (Here, so the refusal's data can be read: asking native, a binding missing is said before this thread's build.)
  if (missing) {
    const n = await run([cube, '-o', out, '-b', 'occt', '--fallback', 'none', '--run-as', 'native', '-j', '1']);
    assert.deepEqual(refusal(n), [2, 'build', { module: missing, asked: 'native', ranAs: 'wasm', why: 'binding' }]);
  } else {
    assert.equal(apart([cube, '-o', out, '-b', 'occt', '--fallback', 'none', '--run-as', 'native', '-j', '1']).code, 0);
  }
});

test('convert: two runs in one process asking different builds: the one this thread\'s cad-geom and cad-oracle '
  + 'already are meshes, the other refused, saying the thread\'s build', { skip }, async () => {
  const out = path.join(tmp, 'runas-thread.glb');
  // (This thread's modules: what its plain loads answer, loaded at the file's start.)
  const geom = (await initGeom()).ranAs, oracle = (await initOracle()).ranAs;
  const other = geom === 'native' ? 'wasm' : 'native';
  const same = await run([cube, '-o', out, '-b', 'occt', '--fallback', 'none', '--run-as', geom, '-j', '1']);
  assert.deepEqual(oracle === geom ? same.code : refusal(same), oracle === geom ? 0
    : [2, 'build', { module: 'cad-oracle', asked: geom, ranAs: oracle, why: 'thread' }]);
  const refused = await run([cube, '-o', out, '-b', 'occt', '--fallback', 'none', '--run-as', other, '-j', '1']);
  const unbuilt = other === 'native' && !fs.existsSync(path.join(root, 'packages/cad-geom/dist',
    `cad_geom-${process.platform}-${process.arch}.node`));
  assert.deepEqual(refusal(refused), [2, 'build', { module: 'cad-geom', asked: other,
    ranAs: unbuilt ? 'wasm' : geom, why: unbuilt ? 'binding' : 'thread' }]);
});

test('convert: wireframe curves on request; --workers 0 starts no worker, -j 1 one per backend',
  { skip: skip || (!fs.existsSync(wireframe) && 'corpus not fetched') }, async () => {
  const out = path.join(tmp, 'wire.glb');
  const names = async () => { const n: string[] = [];
    (await loadFile(out)).traverse((x) => { if (x instanceof THREE.LineSegments) n.push(x.name); });
    return n; };
  // (Workers are threads, or child processes for a native tess-kerne.)
  let started = 0;
  const count = () => started++;
  diagnostics_channel.subscribe('worker_threads', count);
  diagnostics_channel.subscribe('child_process', count);
  try {
    assert.equal((await run([wireframe, '-o', out, '-j', '0', ...NONE])).code, 0);
    assert.deepEqual(await names(), []);
    assert.equal(started, 0);
    assert.equal((await run([wireframe, '-o', out, '--with-curves', '-j', '1', ...NONE])).code, 0);
    const curves = await names();
    assert.ok(curves.length > 0 && curves.every((n) => n === 'curves'), JSON.stringify(curves));
    // (A pool starts one worker at first, the backend's and the fallback's.)
    assert.equal(started, 2);
    assert.equal((await run([wireframe, '-o', out, '--fallback', 'none', '-j', '1'])).code, 0);
    assert.equal(started, 3);
  } finally {
    diagnostics_channel.unsubscribe('worker_threads', count);
    diagnostics_channel.unsubscribe('child_process', count);
  }
});

test('convert: each part tidied (joined, filled, oriented) in the pool, by tessellateScene too; with --workers 0, '
  + 'here', { skip: skip || (!kerneBuilt && 'tess-kerne not built') }, async () => {
  const out = path.join(tmp, 'tidied.glb');
  const run0 = KernePool.prototype.run;
  const jobs: string[] = [];
  KernePool.prototype.run = function <T>(this: KernePool, job: { module: string; export: string },
    input: unknown, opts?: object): Promise<T> {
    jobs.push(job.export);
    return run0.call(this, job, input, opts) as Promise<T>;
  } as typeof run0;
  try {
    assert.equal((await run([cube, '-o', out, '-b', 'kerne', '--fallback', 'none', '-j', '1'])).code, 0);
    assert.deepEqual(jobs.filter((x) => x === 'tidyJob'), ['tidyJob']);
    jobs.length = 0;
    assert.equal((await run([cube, '-o', out, '-b', 'kerne', '--fallback', 'none', '-j', '0'])).code, 0);
    assert.deepEqual(jobs, []);
  } finally {
    KernePool.prototype.run = run0;
  }
});

test('convert: --timeout reaches the pool: at 1 ms every part times out, and the run still writes its output',
  { skip }, async () => {
  const out = path.join(tmp, 'timeout.glb');
  const r = await run([assembly, '-o', out, '--timeout', '0.001', '-j', '2']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(counted(r).slice(0, 3), [5, 0, 5]);
  // (Each part failed by the time limit: an error of its with the limit's code and 1 ms.)
  const failed = r.summary!.parts.failed;
  assert.equal(failed.length, 5);
  for (const f of failed) {
    assert.ok(f.errors.some(({ data }) => {
      const t = data as { errorCode?: string; timeoutMs?: number };
      return (t.errorCode === 'timeout' || t.errorCode === 'cpuTimeout') && t.timeoutMs === 1;
    }), JSON.stringify(f));
  }
});

test('convert says the pool\'s time per part: the analysis target\'s 900 s, else the pool\'s 120 s; --timeout '
  + 'wins over the target\'s', { skip }, async () => {
  const out = path.join(tmp, 'limit.glb');
  const said = async (args: string[]) => {
    const r = await run([cube, '-o', out, '-j', '1', '-v', ...args]);
    assert.equal(r.code, 0, r.stderr);
    return r.summary!.timeoutMs;
  };
  assert.equal(await said(['--target', 'analysis']), 900_000);
  assert.equal(await said(['--target', 'rendering']), 120_000);
  assert.equal(await said([]), 120_000);
  assert.equal(await said(['--target', 'analysis', '--timeout', '30']), 30_000);
  assert.equal(await said(['--target', 'analysis', '--timeout', '0']), 0);
  // (On the main thread, no pool: none said.)
  assert.equal((await run([cube, '-o', out, '-j', '0', '--target', 'analysis'])).summary!.timeoutMs, undefined);
});

test('convert: the cache answers a second run', { skip }, async () => {
  // (kerne's cache: the fallback's, smlib's, asked nothing.)
  const cached = (r: Run) => r.summary!.caches.filter((c) => c.name === 'kerne').map((c) => [c.name, c.hits,
    c.misses, c.errors]);
  const misses = (n: number) => [['kerne', 0, n, 0]];
  const cache = path.join(tmp, 'cache');
  const out = path.join(tmp, 'cached.glb');
  const first = await run([assembly, '-o', out, '--cache', cache, '-j', '1']);
  assert.deepEqual(cached(first), misses(5));
  const bytes = fs.readFileSync(out);
  const second = await run([assembly, '-o', out, '--cache', cache, '--cache-size', '64', '-j', '1']);
  assert.deepEqual(cached(second), [['kerne', 5, 0, 0]]);
  assert.deepEqual(fs.readFileSync(out), bytes);
  // A different deflection, linear or either angle, is a different request.
  for (const flags of [['-d', '0.05'], ['--angular-deflection', '20'],
    // So is a different edges' angle alone.
    ['--edge-angular-deflection', '10']]) {
    assert.deepEqual(cached(await run([assembly, '-o', out, '--cache', cache, ...flags, '-j', '1'])), misses(5),
      flags.join(' '));
  }
  // Size 0 disables the cache.
  assert.deepEqual(cached(await run([assembly, '-o', out, '--cache', cache, '--cache-size', '0', '-j', '1'])),
    misses(0));
});

const opensUp = path.join(root, 'test_corpus/third_party/gkv311-opencascade-dataset/step/bug28118_18547.stp');
const overArea = path.join(root, 'test_corpus/third_party/gkv311-opencascade-dataset/step/cax_stepLib/s1-c5-214/'
  + 'HEAD_BACK.stp');
test('convert: --fallback: a part OCCT meshes badly meshed by SMLib (the default), or not with none; bad choices',
  { skip: skip || (!smlibBuilt && 'kerne-smlib not built') || (!fs.existsSync(overArea) && 'corpus not fetched') },
  async () => {
  const out = path.join(tmp, 'fallback.glb');
  // HEAD_BACK.stp #593: OCCT meshes face #314 over its area, in error under rendering, SMLib meshes it right.
  // (#593's face #314 taken from smlib under the target; else occt's, in error by its area, withheld.)
  const fell = (r: Run) => saidWith(r, 'fallback.faces').some((d) => d.severity === 'warning' && d.source?.id === 593
    && d.data.primary === 'occt' && d.data.fallback === 'smlib' && d.data.target === 'rendering'
    && d.data.faces.length === 1 && d.data.faces[0] === 314);
  const over = (r: Run) => saidWith(r, 'face.verdict').some((d) => d.severity === 'error' && d.data.face === 314
    && d.data.by === 'occt' && d.data.findings.some((f) => f.criterion === 'crit-area'));
  const r = await run([overArea, '-o', out, '-b', 'occt', '-j', '1']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual([fell(r), over(r)], [true, false]);
  // (Its mesh in the summary: OCCT's, with one face by SMLib; without the fallback, one face withheld.)
  const meshOf = (x: Run) => { const { backendVersion, ...m } = x.summary!.exportMeshes![0]!;
    return [typeof backendVersion, m]; };
  assert.deepEqual(meshOf(r), ['string', { part: 0, id: 593, from: 'tessellated', backend: 'occt',
    fallbackBackend: 'smlib', fromFallback: 1 }]);
  const none = await run([overArea, '-o', out, '-b', 'occt', '-j', '1', '--fallback', 'none']);
  assert.deepEqual([fell(none), over(none), errorIds(none), none.summary!.parts.withheld], [false, true, [314],
    [{ part: 0, id: 593 }]]);
  assert.deepEqual(meshOf(none), ['string', { part: 0, id: 593, from: 'tessellated', backend: 'occt', withheld: 1 }]);
  // (A face withheld, its part written under rendering: no part failing, yet --strict's exit 3.)
  const strict = await run([overArea, '-o', out, '-b', 'occt', '-j', '1', '--fallback', 'none', '--strict']);
  assert.deepEqual([strict.code, strict.summary!.parts.failing, errorIds(strict)], [3, [], [314]]);
  // (Healed by default: its two B-spline edges off a plane and a cylinder given their circle's arcs, among the
  // warnings, their tolerances kept.)
  assert.deepEqual(saidWith(none, 'heal.curveFromFaces').map((d) => [d.severity, d.source?.id,
    d.data.edges.map((e) => [e.edge.id, e.kind])]), [['warning', 593, [[236, 'circle'], [307, 'circle']]]]);
  assert.deepEqual(saidWith(none, 'heal.tolerancesGrown'), []);
  // bug28118_18547.stp #11: OCCT leaves 2 edges open that the join closes, so it isn't sent to the fallback.
  const joined = await run([opensUp, '-o', out, '-b', 'occt', '-j', '1', '-v']);
  assert.deepEqual(saidWith(joined, 'mesh.joined').map((d) => [d.severity, d.source?.id, d.data.edges.length]),
    [['info', 11, 2]]);
  assert.deepEqual([errorIds(joined), fellBack(joined)], [[], false]);
  // SMLib's fallback is tess-kerne by default; a fallback that is the backend, or unknown, is refused.
  const sm = await run([overArea, '-o', out, '-j', '1', '-b', 'smlib']);
  assert.equal(sm.code, 0, sm.stderr);
  assert.deepEqual([errorIds(sm), fellBack(sm)], [[], false]);
  const backends = ['occt', 'smlib', 'kerne'];
  for (const [args, code, data] of [[['--fallback', 'kerne'], 'fallbackIsBackend', { backend: 'kerne' }],
    [['--fallback', 'nope'], 'notAllowed', { option: 'fallback', given: 'nope', allowed: [...backends, 'none'] }],
    [['-b', 'gone'], 'notAllowed', { option: 'backend', given: 'gone', allowed: backends }],
    [['-v', '-q'], 'together', { options: ['verbose', 'quiet'] }]] as const) {
    assert.deepEqual(refusal(await run([cube, '-o', out, ...args])), [1, code, data], args.join(' '));
  }
});

// SMLib in a worker pool and on the main thread: the library's pipeline with SMLib, not OCCT's (8048 triangles).
test('convert: smlib', { skip: skip || (!smlibBuilt && 'kerne-smlib not built') }, async () => {
  const tess = new SmlibTessellator();
  await tess.init();
  const { scene } = await importStep(fs.readFileSync(assembly));
  await tessellateScene(scene, new StepTessellator(tess), { target: 'rendering', edges: true, forExport: true });
  tess.dispose();
  const expected = (await glb(scene, exportView(scene, { ...meshDeflections({}), edges: true }),
    { name: 'as1-oc-214-mat', compression: 'none' })).bytes;
  const n = triangles(await load(expected));
  assert.ok(n > 0 && n !== 8048, `${n} triangles`);
  const out = path.join(tmp, 'as1-smlib.glb');
  for (const workers of ['1', '0']) {
    const r = await run([assembly, '-o', out, '--with-edges', '-b', 'smlib', '-j', workers, ...NONE]);
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(counted(r).slice(0, 3), [5, 5, 5]);
    assert.deepEqual(new Uint8Array(fs.readFileSync(out)), expected, `workers ${workers}`);
  }
});

// Our own tessellator: the library's pipeline with it, in a pool and on the main thread; --min-angle as the request's
// minAngle; --keep-failing keeps a face failed by construction, seen as meshed: conical-surface's face #77 at a
// deflection of 1.2e-6 mm, past its point cap (it meshes within the cap from 3e-6 up), whatever the mesher's other
// failures.
test('convert: kerne, --min-angle, --cap-ceiling, --keep-failing',
  { skip: skip || (!kerneBuilt && 'tess-kerne not built') }, async () => {
  const expected = async (minAngle?: number) => {
    const tess = new KerneTessellator();
    await tess.init();
    const { scene } = await importStep(fs.readFileSync(assembly));
    const a = minAngle === undefined ? {} : { minAngle };
    await tessellateScene(scene, new StepTessellator(tess), { target: 'rendering', edges: true, forExport: true,
      ...a });
    tess.dispose();
    return (await glb(scene, exportView(scene, { ...meshDeflections({}), ...a, edges: true }),
      { name: 'as1-oc-214-mat', compression: 'none' })).bytes;
  };
  const out = path.join(tmp, 'as1-kerne.glb');
  const plain = await expected(), none = await expected(0);
  assert.ok(triangles(await load(none)) < triangles(await load(plain)), 'min angle 0: fewer triangles');
  for (const workers of ['1', '0']) {
    const r = await run([assembly, '-o', out, '--with-edges', '-b', 'kerne', '-j', workers, ...NONE]);
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(counted(r).slice(0, 3), [5, 5, 5]);
    assert.deepEqual(new Uint8Array(fs.readFileSync(out)), plain, `workers ${workers}`);
    const m = await run([assembly, '-o', out, '--with-edges', '-b', 'kerne', '--min-angle', '0', '-j',
      workers, ...NONE]);
    assert.equal(m.code, 0, m.stderr);
    assert.deepEqual(new Uint8Array(fs.readFileSync(out)), none, `--min-angle 0, workers ${workers}`);
  }
  // --cap-ceiling reaches tess-kerne, in the pool and here: faces at their point cap (kept as defects under
  // rendering), more of them under a ceiling of 1 triangle than of 20.
  for (const workers of ['1', '0']) {
    const capped = async (...flags: string[]) => saidWith(await run([assembly, '-o', out, '-b', 'kerne', '--fallback',
      'none', '-j', workers, ...NONE, ...flags]), 'mesh.keptDefects').reduce((n, d) => n
      + d.data.defects.filter((f) => f.capped).length, 0);
    const [one, twenty] = [await capped('--cap-ceiling', '1'), await capped('--cap-ceiling', '20')];
    assert.ok(one > twenty && twenty > 0, `workers ${workers}: ${one}, ${twenty}`);
  }
  // HEAD_BACK.stp #593 under analysis: kerne's faces in error withheld, the part failing; either switch keeps them.
  if (fs.existsSync(overArea)) {
    const parts = async (...flags: string[]) => {
      const r = await run([overArea, '-o', out, '-b', 'kerne', '--fallback', 'none', '--analysis', '-j', '1',
        ...flags]);
      assert.equal(r.code, 0, r.stderr);
      return [r.summary!.parts.withheld, r.summary!.parts.failing];
    };
    const hb = [{ part: 0, id: 593 }];
    assert.deepEqual(await parts(), [hb, hb]);
    assert.deepEqual(await parts('--keep-failing'), [[], []]);
    assert.deepEqual(await parts('--keep-failing-faces'), [[], []]);
  }
  const failing = path.join(root,
    'test_corpus/third_party/occt-import-js/test/testfiles/conical-surface/conical-surface.step');
  if (!fs.existsSync(failing)) return;
  // (Under manufacturing: no face fails to mesh, with or without the switch, which the summary says.)
  const failedToMesh = (r: Run) => saidWith(r, 'mesh.facesFailed').length + saidWith(r, 'mesh.causes').length;
  for (const workers of ['2', '0']) {
    const r = await run([failing, '-o', out, '-b', 'kerne', '--fallback', 'none', '--manufacturing',
      '-j', workers]);
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual([failedToMesh(r), r.summary!.keptFailing], [0, false]);
    const k = await run([failing, '-o', out, '-b', 'kerne', '--fallback', 'none', '--keep-failing',
      '--manufacturing', '-j', workers]);
    assert.equal(k.code, 0, k.stderr);
    assert.deepEqual([failedToMesh(k), k.summary!.keptFailing, k.summary!.diagnostics.errors], [0, true, 0]);
    // As the fallback too: occt first, kerne keeping what it meshes.
    const f = await run([failing, '-o', out, '-b', 'occt', '--fallback', 'kerne', '--keep-failing',
      '--manufacturing', '-j', workers]);
    assert.equal(f.code, 0, f.stderr);
  }
});

test('convert: standard input and output, gzipped input', { skip }, async () => {
  const stdin = new PassThrough();
  stdin.end(gzipSync(fs.readFileSync(cube)));
  const r = await run(['-', '-o', '-', '-f', 'glb', '-j', '0', ...NONE], stdin);
  assert.equal(r.code, 0, r.stderr);
  const o = await load(r.stdoutBytes);
  assert.equal(o.name, 'stdin');
  assert.equal(triangles(o), 12);
});

test('convert: usage errors and failures', async () => {
  // Outputs in the temporary directory, so a broken check that goes on to convert writes nothing elsewhere.
  const scratch = path.join(tmp, 'usage.glb');
  // (A usage error is said before the input is read: these cases name a file that doesn't exist, so they run
  // without the corpus.)
  const input = path.join(tmp, 'never-read.stp');
  const usage = async (args: string[], code: RefusalCode, data: unknown) => {
    assert.deepEqual(refusal(await run(args)), [1, code, data], args.join(' '));
  };
  const unknown = async (args: string[]) => {
    const r = await run(args);
    assert.deepEqual([r.code, r.refused?.code, (r.refused?.data as { nodeCode?: string }).nodeCode],
      [1, 'args', 'ERR_PARSE_ARGS_UNKNOWN_OPTION'], args.join(' '));
  };
  await usage([], 'inputs', { given: 0 });
  await usage([input], 'noOutput', {});
  await usage([input, '-o', '-'], 'stdoutNeedsFormat', {});
  await usage([input, '-o', path.join(tmp, 'x.ply')], 'formatFromName', { name: '.ply' });
  // (three.js JSON, removed.)
  await usage([input, '-o', path.join(tmp, 'x.json')], 'formatFromName', { name: '.json' });
  await usage([input, '-o', scratch, '-f', 'threejs'], 'unknownFormat', { format: 'threejs' });
  await usage([input, '-o', scratch, '-f', 'ply'], 'unknownFormat', { format: 'ply' });
  await usage([input, '-o', scratch, '-b', 'nope'], 'notAllowed', { option: 'backend', given: 'nope',
    allowed: ['occt', 'smlib', 'kerne'] });
  await usage([input, '-o', scratch, '--encoding', 'ebcdic'], 'notAllowed', { option: 'encoding', given: 'ebcdic',
    allowed: ['auto', ...TEXT_ENCODINGS] });
  const positive = (option: string) => ({ option, rule: 'positive' }), nonNegative = (option: string) => ({ option,
    rule: 'nonNegative' }), atMost = (option: string, max: number) => ({ option, rule: 'atMost', max });
  await usage([input, '-o', scratch, '-d', '0'], 'badNumber', positive('deflection'));
  await usage([input, '-o', scratch, '--angular-deflection', 'x'], 'badNumber', positive('angular-deflection'));
  await usage([input, '-o', scratch, '--angular-deflection', '181'], 'badNumber', atMost('angular-deflection', 180));
  await usage([input, '-o', scratch, '--edge-angular-deflection', '0'], 'badNumber',
    positive('edge-angular-deflection'));
  await usage([input, '-o', scratch, '--edge-angular-deflection', '181'], 'badNumber',
    atMost('edge-angular-deflection', 180));
  await usage([input, '-o', scratch, '--fine', '--coarse'], 'profiles', { profiles: ['coarse', 'fine'] });
  await usage([input, '-o', scratch, '--unit', 'furlong'], 'notAllowed', { option: 'unit', given: 'furlong',
    allowed: ['mm', 'cm', 'm', 'in', 'ft'] });
  // Options renamed or removed since 0.1.0 are unknown.
  for (const old of ['--edges', '--curves', '--gltf-no-edges', '--gltf-faces-only', '--gltf-unlit-lines',
    '--gltf-embed']) {
    await unknown([input, '-o', scratch, old]);
  }
  await unknown([input, '-o', scratch, '--angular', '10']);
  await usage([input, '-o', scratch, '--workers=-1'], 'badNumber', nonNegative('workers'));
  await usage([input, '-o', scratch, '-j', '1.5'], 'badNumber', { option: 'workers', rule: 'whole' });
  await usage([input, '-o', scratch, '--timeout=-3'], 'badNumber', nonNegative('timeout'));
  await usage([input, '-o', scratch, '--cache-size', '5'], 'needs', { option: 'cache-size', needs: 'cache' });
  for (const f of [['--min-angle', '5'], ['--cap-ceiling', '1000'], ['--keep-failing']]) {
    const needs = { option: f[0]!.slice(2), needs: 'kerne' };
    await usage([input, '-o', scratch, '-b', 'occt', ...f], 'needs', needs);
    // (SMLib's fallback is tess-kerne by default, which takes them.)
    await usage([input, '-o', scratch, '-b', 'smlib', '--fallback', 'none', ...f], 'needs', needs);
  }
  if (fs.existsSync(cube)) {
    assert.equal((await run([cube, '-o', scratch, '-b', 'smlib', '--min-angle', '5', '-j', '0']))
      .code, 0);
  }
  await usage([input, '-o', scratch, '-b', 'kerne', '--min-angle', '31'], 'badNumber', atMost('min-angle', 30));
  await usage([input, '-o', scratch, '-b', 'kerne', '--min-angle=-1'], 'badNumber', nonNegative('min-angle'));
  await usage([input, '-o', scratch, '--cap-ceiling', '0'], 'badNumber', positive('cap-ceiling'));
  await usage([input, '-o', scratch, '--cap-ceiling', 'x'], 'badNumber', positive('cap-ceiling'));
  await usage([input, '-o', scratch, '--cap-ceiling', '1.5'], 'badNumber', { option: 'cap-ceiling', rule: 'whole' });
  await usage([input, '-o', scratch, '-b', 'kerne', '--keep-failing', '--cache', tmp], 'together',
    { options: ['keep-failing', 'cache'] });
  await usage([input, '-o', scratch, '-b', 'kerne', '--fallback', 'kerne'], 'fallbackIsBackend', { backend: 'kerne' });
  await usage([input, '-o', scratch, '--run-as', 'jit'], 'notAllowed', { option: 'run-as', given: 'jit',
    allowed: ['native', 'wasm'] });
  await unknown([input, '-o', scratch, '--bogus']);
  const stp = path.join(tmp, 'usage.stp');
  await usage([input, '-o', scratch, '--step-meshes'], 'onlyFor', { option: 'step-meshes', format: 'step' });
  await usage([input, '-o', scratch, '--step-schema', 'ap214'], 'onlyFor', { option: 'step-schema', format: 'step' });
  await usage([input, '-o', stp, '--step-schema', 'ap203'], 'notAllowed', { option: 'step-schema', given: 'ap203',
    allowed: ['ap242', 'ap214'] });
  await usage([input, '-o', stp, '--step-schema', 'ap214', '--step-meshes'], 'needs', { option: 'step-meshes',
    needs: 'ap242' });
  for (const o of ['--with-edges', '--with-curves', '--unlit-lines', '--double-sided', '--keep-hidden',
    '--keep-empty', '--extras']) await usage([input, '-o', stp, o], 'notFor', { option: o.slice(2), format: 'step' });
  // Records: STEP's beside its meshes, glTF's and 3MF's in our extras.
  await usage([input, '-o', stp, '--mesh-records'], 'needs', { option: 'mesh-records', needs: 'meshes' });
  for (const out of [scratch, path.join(tmp, 'usage.3mf')]) {
    await usage([input, '-o', out, '--mesh-records'], 'needs', { option: 'mesh-records', needs: 'extras' });
  }
  const help = await run(['-h']);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /^Usage: kerne-cli convert/);
  assert.match(help.stdout,
    /--timeout <s> +per part, in a worker \(default 120; under the analysis target\n +900\); 0: none/);
  assert.doesNotMatch(help.stdout, /three\.?js/);
  assert.match(help.stdout, /glb +\.glb/);
  assert.match(help.stdout, /gltf +\.gltf/);
  assert.match(help.stdout, /3mf +\.3mf/);
  assert.match(help.stdout, /step +\.stp, \.step/);
  // Standard error: a usage refusal's words, then the usage (--help's).
  assert.equal((await run([input])).stderr,
    `kerne-cli convert: ${refusalMessage('noOutput', {})}\n\n${help.stdout}`);
  // Failures: an unreadable input; an output that can't be opened (nothing written); said without the usage.
  const missing = await run([path.join(tmp, 'missing.stp'), '-o', path.join(tmp, 'x.glb')]);
  const read = refusedWith(missing, 'read');
  assert.deepEqual([missing.code, read?.input, read?.nodeCode], [2, path.join(tmp, 'missing.stp'), 'ENOENT']);
  assert.equal(missing.stderr, `kerne-cli convert: ${missing.refused!.message}\n`);
  if (fs.existsSync(cube)) {
    const bad = await run([cube, '-o', path.join(tmp, 'no/such/dir/x.glb'), '-j', '0']);
    const write = refusedWith(bad, 'write');
    assert.deepEqual([bad.code, write?.output, write?.nodeCode], [2, path.join(tmp, 'no/such/dir/x.glb'), 'ENOENT']);
  }
});

test('convert: STEP, the same as the library, nothing meshed; --step-meshes meshes; --step-schema ap214', { skip },
  async () => {
    const concat = (cs: Iterable<Uint8Array>) => Buffer.concat([...cs]);
    const { scene } = await importStep(new Uint8Array(fs.readFileSync(assembly)));
    for (const [ext, schema] of [['.stp', 'ap242'], ['.step', 'ap214']] as const) {
      const out = path.join(tmp, `as1${ext}`);
      const r = await run([assembly, '-o', out, ...(schema === 'ap214' ? ['--step-schema', 'ap214'] : []), '-j', '0']);
      assert.equal(r.code, 0, r.stderr);
      assert.equal(r.stdout, '');
      assert.deepEqual([counted(r).slice(0, 4), r.summary!.healed, Object.keys(r.summary!.times)],
        [[5, undefined, 5, 18], true, ['import', 'heal', 'export']]);
      assert.ok(r.summary!.bytesWritten > 0);
      assert.deepEqual(fs.readFileSync(out), concat(exportStep(scene, { name: 'as1-oc-214-mat', schema }).chunks));
    }
    // With meshes: tessellated (a worker pool), each B-rep part's mesh beside it, read back as a file mesh.
    const out = path.join(tmp, 'as1-meshes.stp');
    const r = await run([assembly, '-o', out, '--step-meshes', '--coarse', '--mesh-records']);
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(counted(r).slice(0, 4), [5, 5, 5, 18]);
    const back = (await importStep(new Uint8Array(fs.readFileSync(out)))).scene;
    assert.ok(back.parts.every((p) => p.brep && !('lods' in p) && p.meshesFromFile?.length === 1));
    // Each mesh's stated chordal deviation the worst its records (written with --mesh-records) prove: the largest
    // distance over its faces written (with triangles, not withheld) where every one is measured or bounded, else
    // none.
    const model = await openModel(parseStep(fs.readFileSync(out)));
    const rd = new Reader(model), proven = new Map<string, number | undefined>();
    for (let p = 0; p < model.file.count; p++) {
      if (!rd.is(p, 'SHAPE_REPRESENTATION_RELATIONSHIP') || rd.is(p, 'REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION')
        || !rd.is(rd.ref(p, 'rep_1'), 'TESSELLATED_SHAPE_REPRESENTATION')) continue;
      const brep = rd.ref(p, 'rep_2'), got = readMeshRecords(rd, rd.ref(p, 'rep_1'), brep);
      assert.ok(got.found && got.ok, JSON.stringify(got));
      const rec = got.records.faceTriageRecords!, withheld = new Set(got.records.withheldFaces ?? []);
      let worst: number | undefined = 0;
      rec.entityId.forEach((id, k) => {
        if (!rec.triangles[k] || withheld.has(id)) return;
        const check = rec.deflectionCheck[k], d = rec.maxSurfaceDeflectionMillimeters[k]!;
        worst = worst === undefined || (check !== CHECK.measured && check !== CHECK.bounded) || !Number.isFinite(d)
          ? undefined : Math.max(worst, d);
      });
      proven.set(rd.str(brep, 'name')!, worst === 0 ? undefined : worst);
    }
    assert.equal(proven.size, back.parts.length);
    // The stated chordal deviation takes the faces' edges too (tess-kerne bounds each edge's polyline), whose records
    // the file's text form doesn't carry: every part's faces proven here, so each states one, at least their worst.
    for (const part of back.parts) {
      const want = proven.get(part.name), got = part.meshesFromFile![0]!.statedAccuracy?.chordal;
      assert.ok(want !== undefined && got !== undefined && got >= want * (1 - 1e-9), `${part.name}: ${want} ${got}`);
    }
    // Converted again under the same target and limits: a part whose mesh's records cover every face of its model,
    // each distance and angle measured, nothing withheld, writes that mesh from the file, unmeshed; the others are
    // meshed again.
    const fromFile = new Map<string, boolean>();
    for (const part of back.parts) {
      const rec = part.meshesFromFile![0]!.faceTriageRecords!, withheld = part.meshesFromFile![0]!.withheldFaces;
      const row = new Map(Array.from(rec.entityId, (id, k) => [id, k]));
      fromFile.set(part.name, !withheld?.length && Array.from(part.brep!.model.face.id).every((id) => {
        const k = row.get(id);
        return k !== undefined && rec.deflectionCheck[k] !== CHECK.unmeasured
          && rec.surfaceAngleCheck[k] !== CHECK.unmeasured;
      }));
    }
    assert.ok([...fromFile.values()].some((x) => x), JSON.stringify([...fromFile]));
    const again = await run([out, '-o', path.join(tmp, 'as1-again.stp'), '--step-meshes', '--coarse',
      '--mesh-records']);
    assert.equal(again.code, 0, again.stderr);
    const names = back.parts.map((p) => p.name);
    assert.deepEqual(again.summary!.exportMeshes!.map((m) => [names[m.part], m.from]),
      names.map((n) => [n, fromFile.get(n) ? 'file' : 'tessellated']));
    // To glTF with --extras: every part's measures written, those of the parts taken from the file (healed and
    // measured without meshing) too; five parts, five measures.
    const glbOut = path.join(tmp, 'as1-again.glb');
    const g = await run([out, '-o', glbOut, '--coarse', '--extras', '--gltf-compression', 'none']);
    assert.equal(g.code, 0, g.stderr);
    assert.ok(g.summary!.exportMeshes!.some((m) => m.from === 'file'));
    const measures = new Set<string>();
    (await loadFile(glbOut)).traverse((o) => {
      if (o.userData.measures) measures.add(JSON.stringify(o.userData.measures));
    });
    assert.equal(measures.size, back.parts.length);
    // Written without --mesh-records, so without records: each file mesh judged in the pool against its model, and the
    // parts whose meshes the judge finds good taken from the file all the same.
    const plain = path.join(tmp, 'as1-plain.stp');
    assert.equal((await run([assembly, '-o', plain, '--step-meshes', '--coarse'])).code, 0);
    const judged = await run([plain, '-o', path.join(tmp, 'as1-judged.stp'), '--step-meshes', '--coarse']);
    assert.equal(judged.code, 0, judged.stderr);
    const from = judged.summary!.exportMeshes!.map((m) => m.from);
    assert.ok(from.includes('file'), JSON.stringify(from));
  });

test('convert heals every B-rep part before judging its file meshes: a face turned in the file (healing turns it '
  + 'back) keeps its mesh from the file healed, and fails unhealed', { skip }, async () => {
  // The cube's mesh written beside it without --mesh-records (no records: judged on reading), then one face's sense
  // turned.
  const meshed = path.join(tmp, 'cube-meshes.stp'), turned = path.join(tmp, 'cube-turned.stp');
  assert.equal((await run([cube, '-o', meshed, '--step-meshes', '--coarse', '-j', '0'])).code, 0);
  const text = fs.readFileSync(meshed, 'latin1'), face = /^(#\d+=ADVANCED_FACE\('',\(#\d+\),#\d+,)\.T\.\);/m;
  assert.match(text, face);
  fs.writeFileSync(turned, text.replace(face, '$1.F.);'), 'latin1');
  const out = path.join(tmp, 'cube-turned-out.stp');
  for (const workers of ['0', '1']) {
    const healed = await run([turned, '-o', out, '--step-meshes', '--coarse', '-j', workers, '--heal']);
    assert.deepEqual([healed.code, healed.summary!.exportMeshes!.map((m) => m.from),
      saidWith(healed, 'heal.sensesFlipped').length], [0, ['file'], 1], workers);
  }
  // (Unhealed, the file's mesh runs against the turned face and the face's own meshes fail: no mesh.)
  const asIs = await run([turned, '-o', out, '--step-meshes', '--coarse', '-j', '0', '--no-heal']);
  assert.deepEqual(asIs.summary!.exportMeshes!.map((m) => m.from), ['none']);
});

test('convert: --unit, as the library writes it; the format\'s default without it', { skip }, async () => {
  const concat = (cs: Iterable<Uint8Array>) => Buffer.concat([...cs]);
  const { scene } = await importStep(new Uint8Array(fs.readFileSync(assembly)));
  const out = path.join(tmp, 'as1-in.stp');
  const r = await run([assembly, '-o', out, '--unit', 'in', '-j', '0']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(fs.readFileSync(out), concat(exportStep(scene, { name: 'as1-oc-214-mat', unit: 25.4 }).chunks));
  assert.match(fs.readFileSync(out, 'latin1'), /CONVERSION_BASED_UNIT\('INCH'/);
  // glTF in millimetres: its top nodes scale by 1 / 1 instead of 1 / 1000.
  const glbOut = path.join(tmp, 'cube-mm.glb');
  assert.equal((await run([cube, '-o', glbOut, '--unit', 'mm', '-j', '0', '--gltf-compression', 'none'])).code, 0);
  const bytes = fs.readFileSync(glbOut);
  const json = JSON.parse(bytes.subarray(20, 20 + bytes.readUInt32LE(12)).toString('utf8')) as
    { nodes: { matrix?: number[]; scale?: number[] }[]; scenes: { nodes: number[] }[] };
  const top = json.nodes[json.scenes[0]!.nodes[0]!]!;
  const scale = top.matrix ? Math.hypot(top.matrix[0]!, top.matrix[1]!, top.matrix[2]!) : top.scale?.[0] ?? 1;
  assert.ok(Math.abs(scale - 1) < 1e-9, JSON.stringify(top));
});

test('convert: the bin script', { skip }, async () => {
  const out = path.join(tmp, 'bin.glb');
  const stderr = execFileSync(process.execPath,
    [path.join(import.meta.dirname, '../bin/kerne-cli.ts'), 'convert', cube, '-o', out, '-j', '1', ...NONE],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  assert.equal(stderr, '');
  assert.equal(triangles(await loadFile(out)), 12);
});

// A broken file (references to instances it doesn't define): its problems warnings in the summary, never on standard
// output (which holds the JSON) or printed as OCCT prints them (`*** ERR ...`). (OCCT reads each part's model as
// written STEP, which has no dangling references, so it prints nothing for this file; kerne-occt's tests check that
// what it prints comes back as warnings.)
const noisy = path.join(root, 'test_corpus/third_party/gkv311-opencascade-dataset/step/bug32314_corrupted.stp');

test("convert: a broken file's problems are warnings, nothing printed but the output",
  { skip: skip || (!fs.existsSync(noisy) && 'corpus not fetched') }, () => {
  const json = path.join(tmp, 'noisy-summary.json');
  for (const workers of ['0', '2']) {
    const r = spawnSync(process.execPath,
      [path.join(import.meta.dirname, '../bin/kerne-cli.ts'), 'convert', noisy, '-o', '-', '-f', 'glb',
        '-b', 'occt', '-j', workers, '--summary-json', json],
      { maxBuffer: 2 ** 28 });
    const d = JSON.parse(fs.readFileSync(json, 'utf8')) as ConvertSummary;
    assert.equal(r.status, 0);
    assert.equal(r.stdout.subarray(0, 4).toString('latin1'), 'glTF', `workers ${workers}`);
    // Nothing on standard error but the summary's lines: parts, times, healing's and meshing's by part, the meshes
    // written, the counts, then the first 20 errors and warnings and, past 20, a line saying there are more.
    const problems = d.diagnostics.errors + d.diagnostics.warnings;
    const listedLines = Math.min(20, problems) + (problems > 20 ? 1 : 0);
    const stderr = r.stderr.toString('utf8');
    assert.equal(stderr.split('\n').length - 1, 5 + listedLines, stderr);
    // (Healed by default: healing's warnings among them, and its notes of p-curves rewritten in their edges' parameters
    // and ranges put on their domains.)
    assert.deepEqual([d.diagnostics.errors, d.diagnostics.warnings, d.diagnostics.notes], [3, 16, 23]);
    const dangling = d.diagnostics.list.filter((x) => x.code === 'import.danglingRefs' && x.source?.id === 392938);
    assert.deepEqual(dangling.map((x) => x.severity), ['warning']);
    const ids = (dangling[0]!.data as { ids: number[] }).ids;
    assert.deepEqual([ids.length, ids[0], ids[1]], [13, 11, 393036]);
    assert.ok(ids.includes(393179));
  }
});

test('convert: the summary lists the first 20 errors and warnings, errors first, each in the order found', () => {
  // (Diagnostics whose message is their text: import.step's.)
  const said = (severity: Diagnostic['severity'], text: string) => coded(severity, 'import.step', { text, code: 'x' });
  const d = (severity: Diagnostic['severity'], n: number, id?: number): Diagnostic => ({
    ...said(severity, `${severity} ${n}`), ...(id ? { source: { format: 'step' as const, id } } : {}) });
  assert.equal(listed([d('warning', 1, 5), d('info', 1), d('error', 1), d('warning', 2), d('error', 2, 7)]),
    '  error: error 1\n  error: #7: error 2\n  warning: #5: warning 1\n  warning: warning 2\n');
  // A face's own verdict names it first (its data's face its source): its id not said again; another id still said,
  // and said for a message that only reads so.
  const face = (id: number, named: number, code = true) => {
    const x: Diagnostic = { ...said('error', `face #${named}: why`), source: { format: 'step', id } };
    return code ? { ...x, code: 'face.noTriangles', data: { face: named } } as Diagnostic : x;
  };
  assert.equal(listed([face(9, 9), face(9, 90), face(90, 9), face(9, 9, false)]),
    '  error: face #9: why\n  error: #9: face #90: why\n  error: #90: face #9: why\n  error: #9: face #9: why\n');
  // 20 shown, then "..." for the rest; the errors among them all.
  const many = [...Array.from({ length: 25 }, (_, i) => d('warning', i)), d('error', 0)];
  const lines = listed(many).split('\n');
  assert.deepEqual([lines[0], lines[19], lines[20], lines.length],
    ['  error: error 0', '  warning: warning 18', '  ...', 22]);
  assert.equal(listed(many.slice(0, 19)).split('\n').length, 20);
  assert.equal(listed(many.slice(6)).includes('...'), false);
  assert.equal(listed(many.slice(5)).includes('...'), true);
  assert.equal(listed([]), '');
  // Every one (--verbose): errors, warnings, then the notes, no "...".
  const all = listed([d('info', 1), ...many], true).split('\n');
  assert.deepEqual([all[0], all[1], all[25], all[26], all.length], ['  error: error 0', '  warning: warning 0',
    '  warning: warning 24', '  info: info 1', 28]);
});

test('convert: --describe-target prints a target\'s levels, meshing limits and fallback trigger; bad names refused',
  async () => {
  const d = await run(['--describe-target', 'manufacturing']);
  assert.equal(d.code, 0);
  assert.match(d.stdout, /^target manufacturing:\n {2}crit-complete /);
  assert.match(d.stdout, new RegExp('\n {2}meshing limits: smallest angle 10 deg, elementary faces\' stretch capped at '
    + '16, thin facets\' tilt at most 2 x the angle\n'));
  assert.match(d.stdout, /\n {2}fallback: asked where a face is in error, or the part failed\n$/);
  const targets = ['rendering', 'manufacturing', 'analysis'];
  for (const given of ['cad', 'manifold', 'none']) {
    assert.deepEqual(refusal(await run(['--describe-target', given])), [1, 'targetName', { option: 'describe-target',
      given, targets }], given);
  }
  assert.deepEqual(refusal(await run(['--target', 'manifold', cube, '-o', path.join(tmp, 'x.glb')])), [1, 'targetName',
    { option: 'target', given: 'manifold', targets }]);
  // No target is none: every mesh has one.
  assert.deepEqual(refusal(await run(['--target', 'none', cube, '-o', path.join(tmp, 'x.glb')])), [1, 'targetName',
    { option: 'target', given: 'none', targets }]);
  // A target, or what applies under one, for STEP's exact geometry, which meshes nothing; the two opt-ins together.
  const stp = path.join(tmp, 'x.stp'), glb = path.join(tmp, 'x.glb');
  for (const [args, option] of [[['--target', 'rendering'], 'target'], [['--manufacturing'], 'manufacturing'],
    [['--all-or-nothing'], 'all-or-nothing'], [['--keep-failing-faces'], 'keep-failing-faces'],
    [['--failing-parts', 'write'], 'failing-parts']] as const) {
    assert.deepEqual(refusal(await run([cube, '-o', stp, ...args])), [1, 'needs', { option, needs: 'meshes' }],
      args.join(' '));
  }
  assert.deepEqual(refusal(await run([cube, '-o', glb, '--all-or-nothing', '--keep-failing-faces'])),
    [1, 'together', { options: ['all-or-nothing', 'keep-failing-faces'] }]);
  assert.deepEqual(refusal(await run([cube, '-o', glb, '--failing-parts', 'refuse', '--keep-failing-faces'])),
    [1, 'together', { options: ['failing-parts refuse', 'keep-failing-faces'] }]);
  assert.deepEqual(refusal(await run([cube, '-o', glb, '--all-or-nothing', '--failing-parts', 'write'])),
    [1, 'together', { options: ['all-or-nothing', 'failing-parts write'] }]);
  assert.deepEqual(refusal(await run([cube, '-o', glb, '--failing-parts', 'skip'])), [1, 'notAllowed',
    { option: 'failing-parts', given: 'skip', allowed: ['leave-out', 'refuse', 'write'] }]);
  // (With --all-or-nothing, refuse is the same.)
  assert.notEqual(refusal(await run([cube, '-o', glb, '--all-or-nothing', '--failing-parts', 'refuse']))?.[1],
    'together');
  // Synonyms that disagree, each named as given; a profile no profile's name.
  for (const [args, code, data] of [
    [['--manufacturing', '--target', 'analysis'], 'targets', { targets: ['manufacturing', 'target analysis'] }],
    [['--analysis', '--rendering'], 'targets', { targets: ['rendering', 'analysis'] }],
    [['--coarse', '--profile', 'fine'], 'profiles', { profiles: ['coarse', 'profile fine'] }],
    [['--profile', 'huge'], 'notAllowed', { option: 'profile', given: 'huge', allowed: ['coarse', 'medium', 'fine'] }],
  ] as const) {
    assert.deepEqual(refusal(await run([cube, '-o', glb, ...args])), [1, code, data], args.join(' '));
  }
});

test('convert: the target by format (glTF rendering, 3MF and STEP with --step-meshes manufacturing), '
  + 'its synonyms; best effort: faces in error withheld, a part failing written without meshes, said; '
  + '--all-or-nothing, --keep-failing-faces, --strict', { skip }, async () => {
  // Each part's summary under a target, by its source id: the criteria of the faces withheld, each with how many,
  // and those kept.
  const summaries = (r: Run) => saidWith(r, 'target.summary').map((d) => [d.severity, d.data.target.name,
    d.data.withheld.length, d.data.errors.map((e) => [e.criterion, e.faces.length]), d.data.kept?.length]);
  // The parts failing a target, each named by its source id, and whether they were written.
  const partsFailing = (r: Run) => saidWith(r, 'target.partsFailing').map((d) => [d.severity, d.data.target,
    d.data.parts.map((p) => typeof p.id), d.data.written]);
  const out = path.join(tmp, 'target.glb'), plain = path.join(tmp, 'plain.glb');
  for (const workers of ['2', '0']) {
    // The cube in 2 triangles a face passes rendering: the default the same as asking for it, either way.
    const r = await run([cube, '-o', out, '-b', 'occt', '-j', workers, '-v']);
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual([saidWith(r, 'target.summary'), r.summary!.target], [[], 'rendering']);
    for (const flags of [['--target', 'rendering'], ['--rendering'], ['--rendering', '--target', 'rendering']]) {
      assert.equal((await run([cube, '-o', plain, '-b', 'occt', ...flags, '-j', workers])).code, 0);
      assert.deepEqual(fs.readFileSync(out), fs.readFileSync(plain), flags.join(' '));
    }
    // Analysis: its 14 mm diagonals past 5 % of its size (tess-kerne's, measured in a worker or, with -j 0, on this
    // thread as a worker does), on every face and in SMLib's mesh too: each withheld, the part, left with no faces,
    // failing and written without meshes.
    const a = await run([cube, '-o', out, '-b', 'occt', '--target', 'analysis', '-j', workers]);
    assert.equal(a.code, 0, a.stderr);
    assert.ok(fs.existsSync(out));
    assert.deepEqual(partsFailing(a), [['warning', 'analysis', ['number'], true]]);
    assert.deepEqual(counted(a), [1, 1, 1, 0, 0]);
    // (Written as a node without a mesh: the GLB's JSON chunk, after its 12-byte header and the chunk's 8.)
    const glbJson = (file: string) => {
      const bytes = fs.readFileSync(file);
      return JSON.parse(bytes.subarray(20, 20 + bytes.readUInt32LE(12)).toString('utf8')) as
        { nodes?: { name?: string; mesh?: number }[]; meshes?: unknown[] };
    };
    const written = glbJson(out);
    assert.deepEqual([written.nodes?.length, written.nodes?.[0]?.mesh, written.meshes], [1, undefined, undefined]);
    // (A foreign backend's distance and angle unchecked: never in error.)
    assert.deepEqual(summaries(a), [['warning', 'analysis', 6, [['crit-longest-edge', 6]], undefined]]);
    const inError = (x: Run) => saidWith(x, 'face.verdict').filter((d) => d.severity === 'error' && d.data.error
      && d.data.target.name === 'analysis' && d.data.findings.some((f) => f.criterion === 'crit-longest-edge'));
    assert.equal(inError(a).length, 6, a.stderr);
    // (The synonym the same.)
    const bytes = fs.readFileSync(out);
    assert.equal((await run([cube, '-o', out, '-b', 'occt', '--analysis', '-j', workers])).code, 0);
    assert.deepEqual(fs.readFileSync(out), bytes);
    assert.equal((await run([cube, '-o', out, '-b', 'occt', '--target', 'analysis', '--strict', '-j', workers]))
      .code, 3);
    // --all-or-nothing: the run fails, nothing written.
    fs.rmSync(out);
    const all = await run([cube, '-o', out, '-b', 'occt', '--target', 'analysis', '--all-or-nothing', '-j', workers]);
    assert.equal(all.code, 4, all.stderr);
    assert.ok(!fs.existsSync(out));
    assert.deepEqual(partsFailing(all), [['error', 'analysis', ['number'], false]]);
    // --failing-parts: refuse as --all-or-nothing; leave-out the default; write, the part kept with its mesh (here
    // every face withheld: nothing to draw), said so.
    const refused = await run([cube, '-o', out, '-b', 'occt', '--analysis', '--failing-parts', 'refuse', '-j',
      workers]);
    assert.deepEqual([refused.code, fs.existsSync(out), partsFailing(refused)], [4, false,
      [['error', 'analysis', ['number'], false]]]);
    assert.equal((await run([cube, '-o', out, '-b', 'occt', '--analysis', '--failing-parts', 'leave-out', '-j',
      workers])).code, 0);
    assert.deepEqual(fs.readFileSync(out), bytes);
    const w = await run([cube, '-o', out, '-b', 'occt', '--analysis', '--failing-parts', 'write', '-j', workers]);
    assert.deepEqual([w.code, partsFailing(w), saidWith(w, 'target.partsFailing')[0]?.data.meshes], [0,
      [['warning', 'analysis', ['number'], true]], true]);
    assert.equal((await run([cube, '-o', out, '-b', 'occt', '--analysis', '--failing-parts', 'write', '--strict', '-j',
      workers])).code, 3);
    // --keep-failing-faces: the faces kept, each still an error, the part whole and passing.
    const k = await run([cube, '-o', out, '-b', 'occt', '--target', 'analysis', '--keep-failing-faces', '--strict',
      '-j', workers]);
    assert.equal(k.code, 0, k.stderr);
    assert.deepEqual([counted(k), partsFailing(k), summaries(k)], [[1, 1, 1, 1, 12], [],
      [['warning', 'analysis', 0, [['crit-longest-edge', 6]], 6]]]);
    assert.deepEqual(inError(k).map((d) => d.data.kept), [true, true, true, true, true, true]);
  }
  // A part with no mesh fails every target: written without meshes, or nothing with --all-or-nothing.
  const broken = path.join(tmp, 'broken-target.stp');
  fs.writeFileSync(broken, fs.readFileSync(cube, 'latin1').replace(/CLOSED_SHELL\('',\([^)]*\)\)/,
    "CLOSED_SHELL('',(#999999))"), 'latin1');
  const json = path.join(tmp, 'broken-target-x.glb');
  const b = await run([broken, '-o', json, '-j', '0']);
  assert.equal(b.code, 0);
  assert.ok(fs.existsSync(json));
  // (Named by its source id.)
  assert.deepEqual(partsFailing(b), [['warning', 'rendering', ['number'], true]]);
  fs.rmSync(json);
  assert.equal((await run([broken, '-o', json, '-j', '0', '--all-or-nothing'])).code, 4);
  assert.ok(!fs.existsSync(json));
  const m = await run([broken, '-o', path.join(tmp, 'broken-target.3mf'), '-j', '0']);
  assert.equal(m.code, 0);
  assert.deepEqual(partsFailing(m), [['warning', 'manufacturing', ['number'], true]]);
  const g = await run([broken, '-o', path.join(tmp, 'broken-target.glb'), '-j', '0']);
  assert.equal(g.code, 0);
  assert.deepEqual(partsFailing(g), [['warning', 'rendering', ['number'], true]]);
  // A part without a B-rep, its file mesh a face in error under analysis (a sliver: crit-smallest-angle): written as it
  // is, said in a summary, failing nothing; with --all-or-nothing it fails the run as a B-rep part would.
  const sliver = path.join(tmp, 'sliver.stp'), sliverOut = path.join(tmp, 'sliver.glb');
  fs.writeFileSync(sliver, SLIVER);
  const kept = await run([sliver, '-o', sliverOut, '--target', 'analysis', '-j', '0']);
  assert.deepEqual([kept.code, partsFailing(kept), summaries(kept)], [0, [], [['warning', 'analysis', 0,
    [['crit-smallest-angle', 1]], 1]]]);
  assert.deepEqual(kept.summary!.exportMeshes!.map((m) => [m.part, m.from]), [[0, 'file']]);
  fs.rmSync(sliverOut);
  const all = await run([sliver, '-o', sliverOut, '--target', 'analysis', '-j', '0', '--all-or-nothing']);
  assert.deepEqual([all.code, partsFailing(all), fs.existsSync(sliverOut)], [4, [['error', 'analysis', ['number'],
    false]], false]);
  assert.deepEqual(all.summary!.parts.failing.map((p) => p.part), [0]);
  // Under rendering the sliver is no error: written either way.
  assert.equal((await run([sliver, '-o', sliverOut, '-j', '0', '--all-or-nothing'])).code, 0);
  // STEP: a part without a B-rep written as its mesh only with --step-meshes; without, left out, said.
  const sliverStp = path.join(tmp, 'sliver-out.stp');
  const notWritten = (r: Run) => r.summary!.diagnostics.list.flatMap((d) => (hasCode(d, 'export.partNotWritten')
    ? [[d.data.part, d.data.why]] : []));
  const bare = await run([sliver, '-o', sliverStp, '-j', '0']);
  assert.deepEqual([bare.code, notWritten(bare), /TRIANGULATED_FACE/.test(fs.readFileSync(sliverStp, 'latin1'))],
    [0, [[0, 'meshesNotAsked']], false]);
  const meshed = await run([sliver, '-o', sliverStp, '--step-meshes', '-j', '0']);
  assert.deepEqual([meshed.code, notWritten(meshed), /TRIANGULATED_FACE/.test(fs.readFileSync(sliverStp, 'latin1'))],
    [0, [], true]);
  // STEP with --step-meshes: manufacturing by default.
  const sm = await run([cube, '-o', path.join(tmp, 'target.stp'), '--step-meshes', '-j', '0']);
  assert.deepEqual([sm.code, sm.summary!.target], [0, 'manufacturing']);
  // A part with a face withheld fails a target that wants closed meshes, whatever its other faces: the assembly
  // under analysis on the main thread, each of its 5 parts with faces in error, a few of them under 6.7 degrees
  // (crit-smallest-angle past 1.5 x).
  const placed = (r: Run) => r.summary!.parts.placed;
  assert.equal(placed(await run([assembly, '-o', out, '-b', 'occt', '-j', '0'])), 18);
  // (-v: each face in error an error of its own, listed before the parts' summaries.)
  const x = await run([assembly, '-o', out, '-b', 'occt', '--target', 'analysis', '-j', '0', '-v']);
  assert.equal(x.code, 0, x.stderr);
  assert.equal(summaries(x).filter(([severity, target, withheld, errors]) => severity === 'warning'
    && target === 'analysis' && (withheld as number) > 0
    && (errors as [string, number][]).some(([c]) => c === 'crit-smallest-angle')).length, 5);
  assert.deepEqual([placed(x), x.summary!.parts.failing.length, x.summary!.parts.withheld.length], [0, 5, 5]);
  // (Kept: placed, none failing.)
  const kx = await run([assembly, '-o', out, '-b', 'occt', '--target', 'analysis', '--keep-failing-faces', '-j', '0']);
  assert.deepEqual([kx.code, placed(kx), kx.summary!.parts.failing.length], [0, 18, 0]);
  // --profile as its switch.
  const pc = await run([assembly, '-o', out, '-b', 'occt', '--profile', 'coarse', '-j', '0']);
  const coarse = fs.readFileSync(out);
  assert.equal((await run([assembly, '-o', out, '-b', 'occt', '--coarse', '-j', '0'])).code, 0);
  assert.deepEqual([pc.code, meshing(pc)[0], fs.readFileSync(out).equals(coarse)], [0, 'coarse', true]);
});

// Progress as data (onProgress): told with -q and standard error not a terminal, each count never going back, and the
// last the run's: every part healed and every B-rep part meshed, as the summary says.
test('convert: progress as data, to onProgress', { skip }, async () => {
  const told: ConvertProgress[] = [];
  let summary: ConvertSummary | undefined;
  const out = sink(), err = sink();
  const code = await convert([assembly, '-o', path.join(tmp, 'progress.glb'), '-b', 'occt', '-j', '2', '-q'],
    { stdout: out.stream, stderr: err.stream, stdin: Readable.from([]) },
    { onSummary: (s) => { summary = s; }, onProgress: (p) => { told.push(p); } });
  assert.equal(code, 0);
  assert.equal(err.text(), '');
  assert.ok(told.length >= 2, `told ${told.length} times`);
  for (let i = 1; i < told.length; i++) {
    for (const k of ['healed', 'meshed'] as const) assert.ok(told[i]![k] >= told[i - 1]![k], `${k} at ${i}`);
  }
  const last = told[told.length - 1]!;
  // (Each told what it was then: the first less done than the last.)
  assert.ok(told[0]!.healed + told[0]!.meshed < last.healed + last.meshed, JSON.stringify(told[0]));
  assert.ok(last.healing > 0);
  assert.equal(last.healed, last.healing);
  assert.deepEqual([last.meshed, last.meshing], [summary!.parts.brep, summary!.parts.brep]);
});

// The summary as data (--summary-json, onSummary): the same object both ways, its counts the text's, the faces withheld
// by criterion (the cube's 6 faces under analysis, each past crit-longest-edge, from tess-kerne's worker knowing the
// part's size), the part failing the target, a part with no mesh failed, STEP output not tessellated.
test('convert: the summary as data, to --summary-json and onSummary', { skip }, async () => {
  const runs = async (args: string[]) => {
    const file = path.join(tmp, 'summary.json');
    fs.rmSync(file, { force: true });
    let told: ConvertSummary | undefined;
    const out = sink(), err = sink();
    const code = await convert([...args, '--summary-json', file], { stdout: out.stream, stderr: err.stream,
      stdin: Readable.from([]) }, { onSummary: (s) => { told = s; } });
    const data = JSON.parse(fs.readFileSync(file, 'utf8')) as ConvertSummary;
    assert.deepEqual(data, JSON.parse(JSON.stringify(told)));
    return { code, data, stderr: err.text() };
  };
  const out = path.join(tmp, 'summary.glb');
  const a = await runs([cube, '-o', out, '-b', 'occt', '--target', 'analysis', '--all-or-nothing', '-j', '2']);
  assert.equal(a.code, 4, a.stderr);
  const d = a.data;
  assert.equal(d.exit, 4);
  assert.equal(d.target, 'analysis');
  assert.deepEqual(d.withheld, { faces: 6, byCriterion: { 'crit-longest-edge': 6 } });
  assert.deepEqual([d.parts.failing.length, d.parts.withheld.length], [1, 1]);
  assert.deepEqual(d.parts.failed, []);
  assert.equal(d.parts.tessellated, 1);
  assert.equal(typeof d.parts.failing[0]!.id, 'number');
  assert.equal(d.times.export, undefined);
  // (The counts the list's, by severity.)
  const n = (k: string) => d.diagnostics.list.filter((x) => x.severity === k).length;
  assert.deepEqual([d.diagnostics.errors, d.diagnostics.warnings, d.diagnostics.notes],
    [n('error'), n('warning'), n('info')]);
  assert.ok(d.diagnostics.errors > 0 && d.diagnostics.warnings > 0);
  // Best effort: written without its meshes, nothing placed; --quiet still writes the JSON.
  const x = await runs([cube, '-o', out, '-b', 'occt', '--target', 'analysis', '-j', '2', '-q']);
  assert.equal(x.code, 0);
  assert.equal(x.stderr, '');
  assert.deepEqual([x.data.exit, x.data.parts.placed, x.data.triangles, x.data.parts.failing.length,
    x.data.parts.failed.length], [0, 0, 0, 1, 0]);
  // (Written without its mesh.)
  assert.deepEqual(x.data.exportMeshes, [{ part: 0, id: x.data.parts.failing[0]!.id, from: 'none' }]);
  assert.ok(x.data.bytesWritten > 0 && x.data.times.export !== undefined);
  // (Its faces withheld and the parts failing for their mesh counted as --all-or-nothing counts them, though its
  // levels go before the output is written.)
  assert.deepEqual([x.data.withheld, x.data.parts.withheld, x.data.parts.notManifold],
    [d.withheld, d.parts.withheld, d.parts.notManifold]);
  // Rendering: nothing withheld, the triangles the output's.
  const r = await runs([cube, '-o', out, '-b', 'occt', '-j', '2']);
  assert.deepEqual([r.code, r.data.target, r.data.withheld, r.data.parts.placed, r.data.triangles],
    [0, 'rendering', { faces: 0, byCriterion: {} }, 1, 12]);
  assert.equal(r.data.profile, 'medium');
  // The fallback's counts: nothing by it on the cube; none without a fallback, or without meshing (below).
  assert.deepEqual(r.data.fallback, { whole: 0, wholeBy: {}, parts: 0, faces: 0 });
  const nf = await runs([cube, '-o', out, '-b', 'occt', '--fallback', 'none', '-j', '2']);
  assert.deepEqual([nf.code, nf.data.fallback], [0, undefined]);
  // Its mesh in the summary, OCCT's (with SMLib the fallback, or none).
  for (const [run, fallback] of [[r, { fallbackBackend: 'smlib' }], [nf, {}]] as const) {
    const [m] = run.data.exportMeshes!;
    assert.deepEqual([run.data.exportMeshes!.length, { ...m, backendVersion: typeof m!.backendVersion }],
      [1, { part: 0, id: d.parts.failing[0]!.id, from: 'tessellated', backend: 'occt', backendVersion: 'string',
        ...fallback }]);
  }
  // A part with no mesh: failed, and failing the target.
  const broken = path.join(tmp, 'broken-summary.stp');
  fs.writeFileSync(broken, fs.readFileSync(cube, 'latin1').replace(/CLOSED_SHELL\('',\([^)]*\)\)/,
    "CLOSED_SHELL('',(#999999))"), 'latin1');
  const b = await runs([broken, '-o', path.join(tmp, 'broken-summary.glb'), '-j', '0']);
  assert.deepEqual([b.code, b.data.parts.failed.length, b.data.parts.failing.length], [0, 1, 1]);
  // (Its shell without faces: nothing meshed and no error said, so none listed.)
  assert.deepEqual(b.data.parts.failed[0]!.errors, []);
  // STEP output, not meshed: no tessellated count, the placements the scene's.
  const st = await runs([assembly, '-o', path.join(tmp, 'summary.stp'), '-j', '0']);
  assert.equal(st.code, 0, st.stderr);
  assert.equal(st.data.parts.tessellated, undefined);
  assert.deepEqual([st.data.parts.total, st.data.parts.placed], [5, 18]);
  assert.equal(st.data.withheld, undefined);
  assert.equal(st.data.fallback, undefined);
  assert.equal(st.data.exportMeshes, undefined);
});
// Each failed part's errors: the part's own (by its source) of severity error, code and data whole; not a face's (its
// own source), a warning, another part's, a meshed part's; none for a part that said none.
test('failedParts: the B-rep parts without a mesh, each with its errors\' codes and data', () => {
  const src = (id: number) => ({ format: 'step', id });
  const brep = { format: 'step', model: new DataView(new ArrayBuffer(8)) };
  const parts = [{ sources: [src(1)], brep }, { sources: [src(2)], brep }, { sources: [src(3)], brep },
    { sources: [src(4)] }, { sources: [src(5)], brep }];
  const scene = { parts } as unknown as Parameters<typeof failedParts>[0];
  const [s0, s1, s2, , s4] = parts.map((p) => p.sources[0]!);
  const cap = { error: 'over its CPU time', errorCode: 'cpuTimeout', timeoutMs: 120_000 };
  const failed = { backend: 'tess-kerne', kind: 'invalidModel', reason: 'r' };
  const diagnostics = [
    { severity: 'error', message: 'm', code: 'tessellation.failed', data: cap, source: s1 },
    { severity: 'warning', message: 'm', code: 'mesh.notManifold', data: {}, source: s1 },
    { severity: 'error', message: 'm', code: 'mesh.faceFailed', data: { kind: 'x' }, source: src(2) },
    { severity: 'error', message: 'm', code: 'mesh.partFailed', data: failed, source: s1 },
    { severity: 'error', message: 'm', code: 'mesh.partFailed', data: failed, source: s0 },
    { severity: 'error', message: 'm', code: 'mesh.partFailed', data: failed, source: s4 },
  ] as unknown as Parameters<typeof failedParts>[2];
  // Part 0 meshed; 3 no B-rep; 4 failed too (its error listed).
  const meshes = new Map([[0, {}]]);
  assert.deepEqual(failedParts(scene, meshes, diagnostics), [
    [1, [{ code: 'tessellation.failed', data: cap }, { code: 'mesh.partFailed', data: failed }]],
    [2, []],
    [4, [{ code: 'mesh.partFailed', data: failed }]]]);
  void s2;
});

// Each part's mesh in the output by what the view writes, not by the part's slot: tessellated (its backends, the
// fallback's faces counted or 'all', faces withheld counted), the file's (provenance unsaid or 'file'), none (not in
// the view, though it has a slot); its source's id where it has one.
test('exportMeshesOf: each part\'s mesh written and where it came from', () => {
  const tessParams = (fallbackBackend?: string) => ({ primaryBackend: 'occt', primaryBackendVersion: '8.1',
    ...(fallbackBackend ? { fallbackBackend, fallbackBackendVersion: '1' } : {}), target: 'rendering' as const,
    deflectionLimitMillimeters: 0.1, surfaceAngleLimitDegrees: 15, edgeAngleLimitDegrees: 7.5,
    minTriCornerLimitDegrees: 0, keepFailingFaces: false });
  const mesh = (m: object) => ({ origin: [0, 0, 0], positions: new Float32Array(), indices: new Uint32Array(),
    faces: [], ...m }) as unknown as Mesh;
  const meshes = [mesh({ provenance: 'tessellated', tessParams: tessParams('smlib'), facesFromFallback: [3, 4],
    withheldFaces: [7] }), mesh({ provenance: 'tessellated', tessParams: tessParams('smlib'),
    facesFromFallback: 'all' }), mesh({ provenance: 'tessellated', tessParams: tessParams() }), mesh({}),
  mesh({ provenance: 'file', withheldFaces: [2, 5] }), mesh({ provenance: 'tessellated', tessParams: tessParams() })];
  const parts = meshes.map((m, i) => ({ sources: i === 2 ? [] : [{ format: 'step', id: 10 + i }],
    meshForExport: m }));
  const scene = { parts } as unknown as Scene;
  // (Part 5 not written; part 1 drawn by two looks.)
  const view = { looks: [0, 1, 1, 2, 3, 4].map((part) => ({ part, mesh: meshes[part] })) } as unknown as ExportView;
  const t = { from: 'tessellated', backend: 'occt', backendVersion: '8.1' };
  assert.deepEqual(exportMeshesOf(scene, view), [
    { part: 0, id: 10, ...t, fallbackBackend: 'smlib', fromFallback: 2, withheld: 1 },
    { part: 1, id: 11, ...t, fallbackBackend: 'smlib', fromFallback: 'all' },
    { part: 2, ...t },
    { part: 3, id: 13, from: 'file' },
    { part: 4, id: 14, from: 'file', withheld: 2 },
    { part: 5, id: 15, from: 'none' }]);
});

// What the fallback meshed: whole parts by why (a thrown problem by its errorCode), faces counted once per part
// however often said, a part with faces counted once; sourceless and other codes not counted.
test('fallbackOf: parts whole by why, and the parts and faces with faces by the fallback', () => {
  const [a, b, c, e] = [1, 2, 3, 4].map((id) => ({ format: 'step', id }));
  const base = { primary: 'kerne', fallback: 'smlib' };
  const d = (code: string, data: object, source?: object) => ({ severity: 'warning', message: 'm', code,
    data: { ...base, ...data }, ...(source ? { source } : {}) });
  const diagnostics = [
    d('fallback.part', { problems: [{ kind: 'threw', error: 'w', errorCode: 'cpuTimeout' }] }, a),
    d('fallback.part', { problems: [{ kind: 'threw', error: 'w' }] }, b),
    d('fallback.part', { problems: [{ kind: 'faces', how: 'failed', count: 2 }, { kind: 'open', count: 1 }] }, c),
    d('fallback.part', {}, e),
    d('fallback.faces', { target: 'manufacturing', problems: [], faces: [10, 11] }, c),
    d('fallback.faces', { target: 'manufacturing', problems: [], faces: [11, 12] }, c),
    d('fallback.faces', { target: 'manufacturing', problems: [], faces: [10] }, e),
    d('fallback.faces', { target: 'manufacturing', problems: [], faces: [99] }),
    d('fallback.noBetter', { problems: [] }, a),
    d('fallback.wire', { kind: 'curve', id: 5 }, b),
  ] as unknown as Parameters<typeof fallbackOf>[0];
  assert.deepEqual(fallbackOf(diagnostics), { whole: 4,
    wholeBy: { 'threw:cpuTimeout': 1, threw: 1, faces: 1, 'none said': 1 }, parts: 2, faces: 4 });
  assert.deepEqual(fallbackOf([]), { whole: 0, wholeBy: {}, parts: 0, faces: 0 });
});

// A product whose only shape is a tessellated solid (no B-rep): a tetrahedron's three faces and a sliver (face #104,
// its smallest angle about 0.0004 radians).
const SLIVER = `ISO-10303-21;HEADER;FILE_NAME('t.stp','',(''),(''),'pp','sys','');
FILE_SCHEMA(('AP242_MANAGED_MODEL_BASED_3D_ENGINEERING_MIM_LF { 1 0 10303 442 1 1 4 }'));ENDSEC;DATA;
#10=(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.));
#11=(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.));
#16=(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNIT_ASSIGNED_CONTEXT((#10,#11))REPRESENTATION_CONTEXT('mm',''));
#20=CARTESIAN_POINT('',(0.,0.,0.));
#21=DIRECTION('',(0.,0.,1.));
#22=DIRECTION('',(1.,0.,0.));
#23=AXIS2_PLACEMENT_3D('',#20,#21,#22);
#1=APPLICATION_CONTEXT('');
#2=PRODUCT_CONTEXT('',#1,'mechanical');
#3=PRODUCT_DEFINITION_CONTEXT('part definition',#1,'design');
#200=PRODUCT('P','P','',(#2));
#201=PRODUCT_DEFINITION_FORMATION('','',#200);
#202=PRODUCT_DEFINITION('','',#201,#3);
#203=PRODUCT_DEFINITION_SHAPE('','',#202);
#204=SHAPE_REPRESENTATION('top',(#23),#16);
#205=SHAPE_DEFINITION_REPRESENTATION(#203,#204);
#100=COORDINATES_LIST('',5,((0.,0.,0.),(10.,0.,0.),(0.,10.,0.),(0.,0.,10.),(5.,0.001,0.)));
#101=TRIANGULATED_FACE('bottom',#100,3,((0.,0.,-1.),(0.,0.,-1.),(0.,0.,-1.)),$,(1,3,2),((1,2,3)));
#102=TRIANGULATED_FACE('side y',#100,4,((1.,-1.,0.)),$,(),((1,2,4)));
#103=COMPLEX_TRIANGULATED_FACE('side x',#100,4,(),$,(),((3,1,4)),());
#104=TRIANGULATED_FACE('sliver',#100,5,((0.,0.,1.)),$,(),((1,2,5)));
#105=TESSELLATED_SOLID('',(#101,#102,#103,#104),$);
#106=TESSELLATED_SHAPE_REPRESENTATION('tetra',(#23,#105),#16);
#300=SHAPE_REPRESENTATION_RELATIONSHIP('','',#106,#204);
ENDSEC;END-ISO-10303-21;
`;

// A part's export mesh decides, not its other meshes: another slot's withholding a face or not a manifold, its
// export mesh clean, doesn't fail it; its export mesh absent (tessellateScene clears it where a part fails) does; a
// part without a B-rep only where it's named kept in error.
const slotPart = (slot: object | undefined, other: object = {}, brep = true) => ({ name: 'p', sources: [],
  properties: {}, origin: [0, 0, 0], ...(brep ? { brep: { model: new DataView(new ArrayBuffer(8)) } } : {}),
  meshForAnalysis: { origin: [0, 0, 0], positions: new Float32Array(), indices: new Uint32Array(), faces: [],
    ...other },
  ...(slot ? { meshForExport: { origin: [0, 0, 0], positions: new Float32Array(), indices: new Uint32Array(),
    faces: [], ...slot } } : {}) });

test('failingParts: a part whose export mesh withholds a face, or is absent; not under rendering but where absent',
  () => {
  const scene = { parts: [slotPart({ withheldFaces: [7] }), slotPart({}, { withheldFaces: [7] }), slotPart(undefined),
    slotPart(undefined, {}, false), slotPart({})] } as unknown as Scene;
  assert.deepEqual(failingParts(scene, 'analysis'), [0, 2]);
  // (Under rendering, written with its hole; a part without a mesh fails it all the same.)
  assert.deepEqual(failingParts(scene, 'rendering'), [2]);
  // Parts without a B-rep kept with a file mesh in error, under any target; a B-rep part named there only by its mesh.
  assert.deepEqual(failingParts(scene, 'rendering', [3, 4]), [2, 3]);
  assert.deepEqual(failingParts(scene, 'analysis', [3]), [0, 2, 3]);
});

test('partsToMesh: the parts with a B-rep and no export mesh', () => {
  const scene = { parts: [slotPart({}), slotPart(undefined), slotPart(undefined, {}, false), slotPart({}, {}, false),
    slotPart(undefined)] } as unknown as Scene;
  assert.deepEqual(partsToMesh(scene), [1, 4]);
});

test('failingParts: an export mesh not a closed manifold (Mesh.defectFaces) fails manufacturing and analysis, not '
  + 'rendering', () => {
  const scene = { parts: [slotPart({ defectFaces: [21] }), slotPart({}), slotPart({}, { defectFaces: [21] })] } as
    unknown as Scene;
  for (const [target, failing] of [['rendering', []], ['manufacturing', [0]], ['analysis', [0]]] as const) {
    assert.deepEqual(failingParts(scene, target), failing, target);
    // The summary's reason: of the parts failing, those for the mesh (parts 1 and 2, failing as given, have none).
    assert.deepEqual(notManifoldParts(scene, [0, 1, 2], target), target === 'rendering' ? [] : [0], target);
  }
});

test('convert: --encoding: names in raw GBK guessed and read so, or read in the encoding given', { skip },
  async () => {
    // as1 with nut_3 named in GBK's raw bytes (D7F3 D0CD: \u5de6 \u578b).
    const gbk = path.join(tmp, 'as1-gbk.stp');
    const text = fs.readFileSync(assembly, 'latin1'), occurrence = "NEXT_ASSEMBLY_USAGE_OCCURRENCE('6','nut_3'";
    assert.equal(text.split(occurrence).length, 2);
    fs.writeFileSync(gbk, text.replace(occurrence, "NEXT_ASSEMBLY_USAGE_OCCURRENCE('6','nut_\xd7\xf3T\xd0\xcd'"),
      'latin1');
    const names = async (args: string[]) => {
      const r = await run([gbk, '-o', '-', '-f', 'glb', '--workers', '0', '--coarse', ...NONE, ...args]);
      assert.equal(r.code, 0, r.stderr);
      const found: string[] = [];
      // (Without three.js's loader's suffixes for names it has seen.)
      (await load(r.stdoutBytes)).traverse((o) => {
        if (o.name.startsWith('nut_') && !/^nut_\d/.test(o.name)) found.push(o.name.replace(/_\d+$/, ''));
      });
      return [...new Set(found)];
    };
    assert.deepEqual(await names([]), ['nut_\u5de6T\u578b']);
    assert.deepEqual(await names(['--encoding', 'gbk']), ['nut_\u5de6T\u578b']);
    assert.deepEqual(await names(['--encoding', 'iso-8859-1']), ['nut_\u00d7\u00f3T\u00d0\u00cd']);
  });
