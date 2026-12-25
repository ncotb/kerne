// The builders of convert's words: each refusal's message (the only test pinning their words), the summary's text,
// and --summary-json's text in pieces.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { coded } from '@ncotb/cad-scene';
import { REFUSAL_MESSAGES, type RefusalCode, type RefusalData, refusalMessage, ConvertRefusal }
  from '../src/refusals.ts';
import { type ConvertSummary, summaryJson, summaryText } from '../src/convert.ts';

const cases: { [C in RefusalCode]: [RefusalData[C], string][] } = {
  args: [[{ said: "Unknown option '--x'", nodeCode: 'ERR_PARSE_ARGS_UNKNOWN_OPTION' }, "Unknown option '--x'"]],
  targetName: [
    [{ option: 'describe-target', given: 'cad', targets: ['a', 'b'] }, "--describe-target takes a or b, not 'cad'"],
    [{ option: 'target', given: 'none', targets: ['a', 'b', 'c'] }, "--target takes a, b or c, not 'none'"]],
  inputs: [[{ given: 2 }, 'expected one input file']],
  appearance: [[{ file: 'a.json', problem: coded('error', 'appearance.version', { version: '3', supported: [1] }) },
    'a.json: the appearance file\'s version 3 isn\'t read (only 1)']],
  noOutput: [[{}, 'expected an output file (-o)']],
  stdoutNeedsFormat: [[{}, 'writing standard output needs --format']],
  formatFromName: [[{ name: '.ply' }, "can't tell the format from '.ply'; use --format"]],
  unknownFormat: [[{ format: 'ply' }, "unknown format 'ply'"]],
  notAllowed: [
    [{ option: 'run-as', given: 'jit', allowed: ['native', 'wasm'] }, "--run-as must be native or wasm, not 'jit'"],
    [{ option: 'gltf-compression', given: 'zip', allowed: ['draco', 'meshopt', 'none'] },
      "--gltf-compression must be draco, meshopt or none, not 'zip'"],
    [{ option: 'step-schema', given: 'ap203', allowed: ['ap242', 'ap214'] },
      "--step-schema must be ap242 or ap214, not 'ap203'"],
    [{ option: 'unit', given: 'furlong', allowed: ['mm', 'in'] }, "--unit must be one of mm, in, not 'furlong'"],
    [{ option: 'heal-on', given: 'x', allowed: ['strayPole', 'loopSense'] },
      "--heal-on takes fixes from strayPole, loopSense, not 'x'"],
    [{ option: 'heal-off', given: 'x', allowed: ['strayPole'] }, "--heal-off takes fixes from strayPole, not 'x'"],
    [{ option: 'encoding', given: 'ebcdic', allowed: ['auto'] }, "unknown encoding 'ebcdic'"],
    [{ option: 'backend', given: 'gone', allowed: ['occt'] }, "unknown backend 'gone'"],
    [{ option: 'fallback', given: 'nope', allowed: ['occt'] }, "unknown fallback backend 'nope'"],
    [{ option: 'profile', given: 'x', allowed: ['coarse', 'fine'] }, "--profile must be coarse or fine, not 'x'"],
    [{ option: 'input-format', given: 'x', allowed: ['step', 'obj'] }, "--input-format must be step or obj, not 'x'"]],
  badNumber: [
    [{ option: 'deflection', rule: 'positive' }, '--deflection must be a positive number'],
    [{ option: 'workers', rule: 'nonNegative' }, '--workers must be a non-negative number'],
    [{ option: 'workers', rule: 'whole' }, '--workers must be a whole number'],
    [{ option: 'gltf-draco-bits', rule: 'range', min: 1, max: 30 },
      '--gltf-draco-bits must be a whole number from 1 to 30'],
    [{ option: 'min-angle', rule: 'atMost', max: 30 }, '--min-angle must be at most 30 degrees']],
  needs: [
    [{ option: 'gltf-draco-bits', needs: 'draco' }, '--gltf-draco-bits applies to Draco compression'],
    [{ option: 'step-meshes', needs: 'ap242' }, '--step-meshes needs ap242 (AP214 has no tessellated geometry)'],
    [{ option: 'cache-size', needs: 'cache' }, '--cache-size needs --cache'],
    [{ option: 'target', needs: 'meshes' },
      '--target applies to meshes: STEP output meshes nothing without --step-meshes'],
    [{ option: 'min-angle', needs: 'kerne' }, '--min-angle applies to the kerne backend (-b or --fallback)'],
    [{ option: 'mesh-records', needs: 'extras' },
      "--mesh-records needs --extras (glTF's and 3MF's records are in our extras)"],
    [{ option: 'gltf-manifold', needs: 'notDraco' },
      "--gltf-manifold needs --gltf-compression meshopt or none (Draco renumbers each primitive's vertices apart)"]],
  onlyFor: [
    [{ option: 'gltf-separate-bin', format: 'gltf' }, '--gltf-separate-bin applies to glb and gltf output'],
    [{ option: 'gltf-separate-bin', format: 'gltfFile' },
      '--gltf-separate-bin applies to gltf output (GLB holds its buffer)'],
    [{ option: '3mf-assembly', format: '3mf' }, '--3mf-assembly applies to 3mf output'],
    [{ option: 'step-meshes', format: 'step' }, '--step-meshes applies to step output'],
    [{ option: 'stl-ascii', format: 'stl' }, '--stl-ascii applies to stl output']],
  notFor: [
    [{ option: 'with-edges', format: '3mf' }, "--with-edges doesn't apply to 3mf output"],
    [{ option: 'extras', format: 'step' }, "--extras doesn't apply to step output"],
    [{ option: 'with-curves', format: 'stl' }, "--with-curves doesn't apply to stl output"],
    [{ option: 'double-sided', format: 'obj' }, "--double-sided doesn't apply to obj output"]],
  needsBrep: [[{ option: 'deflection', format: 'gltf' },
    '--deflection applies to B-rep parts (STEP input); gltf input holds meshes, written as they are']],
  needsCreases: [[{ option: 'crease-angle', format: 'glb', formats: ['3mf', 'stl', 'obj'] },
    '--crease-angle applies to 3mf, stl, obj input, whose normals it makes; glb input has its own']],
  together: [
    [{ options: ['verbose', 'quiet'] }, '--verbose and --quiet together'],
    [{ options: ['keep-failing', 'cache'] },
      "--keep-failing with --cache: its meshes aren't to be cached as normal ones"]],
  profiles: [[{ profiles: ['coarse', 'profile fine'] }, '--coarse, --profile fine: one meshing profile at most']],
  targets: [[{ targets: ['rendering', 'target analysis'] }, '--rendering, --target analysis: one target at most']],
  sidecarToStdout: [[{ format: 'gltf', sidecar: '.bin' },
    'gltf writes a .bin file beside the output, so not to standard output']],
  fallbackIsBackend: [[{ backend: 'kerne' }, "the fallback backend can't be the backend (kerne); none for none"]],
  fixTwice: [[{ fix: 'strayPole' }, 'strayPole both in --heal-on and --heal-off']],
  subtree: [[{ given: 'a/b:2' }, "--subtree: no node 'a/b:2' in the model's tree"]],
  read: [[{ input: 'a.stp', said: 'ENOENT: no such file', nodeCode: 'ENOENT' },
    "can't read a.stp: ENOENT: no such file"]],
  write: [[{ output: 'x.json', said: 'EISDIR' }, "can't write x.json: EISDIR"]],
  backendStart: [
    [{ backend: 'occt', said: 'no module' }, "can't start the occt backend: no module"],
    [{ backend: 'occt', fallback: 'smlib', said: 'no module' }, "can't start the occt or smlib backend: no module"]],
  heal: [[{ said: 'boom' }, "can't heal: boom"]],
  build: [[{ module: 'cad-geom', asked: 'native', ranAs: 'wasm', why: 'binding' },
    '--run-as native: cad-geom runs as wasm here (its native binding not built, or not loading)'],
  [{ module: 'cad-oracle', asked: 'wasm', ranAs: 'native', why: 'thread' },
    '--run-as wasm: cad-oracle runs as native here (this thread loaded it so first)']],
};

test('convert refusals: each code\'s words from its data; the failures exit 2, the rest 1', () => {
  assert.deepEqual(Object.keys(cases).sort(), Object.keys(REFUSAL_MESSAGES).sort());
  const failures = ['read', 'write', 'backendStart', 'heal', 'build'];
  for (const code of Object.keys(cases) as RefusalCode[]) {
    for (const [data, words] of cases[code]) {
      assert.equal(refusalMessage(code, data as never), words, code);
      const r = new ConvertRefusal(code, data as never);
      assert.deepEqual([r.code, r.data, r.message, r.exit], [code, data, words, failures.includes(code) ? 2 : 1]);
    }
  }
});

const summary = (over: Partial<ConvertSummary> = {}): ConvertSummary => ({
  exit: 0, parts: { total: 5, brep: 4, tessellated: 3, placed: 18, failed: [], failing: [], withheld: [],
    notManifold: [] },
  triangles: 8048, bytesWritten: 230_000, profile: 'medium',
  deflections: { linearDeflection: 0.1, angularDeflection: Math.PI / 12, edgeAngularDeflection: Math.PI / 24 },
  healed: false, times: { import: 1200, tessellate: 3400, export: 50 }, caches: [],
  diagnostics: { errors: 0, warnings: 1, notes: 1, list: [] }, keptFailing: false, ...over });

test('convert summaryText: the summary\'s words from its data', () => {
  const said = [coded('warning', 'import.step', { text: 'w', code: 'x' }), coded('info', 'import.step',
    { text: 'n', code: 'x' })];
  assert.equal(summaryText(summary(), said, false), '5 parts (3 of 4 brep parts tessellated), 18 placed; '
    + '8048 triangles; 0.2 MB written\nimport 1.2 s, tessellation 3.4 s (medium: 0.1 mm, 15 deg, edges 7.5 deg), '
    + 'export 0.1 s\n0 errors, 1 warnings, 1 notes\n  warning: w\n');
  // Healed and meshed, caches, kept faces, the pool's time per part (with -v, which lists the notes too).
  const work = { wallMs: 3400, healMs: 1000, meshMs: 3000, healShare: 0.25, healed: 4, meshed: 4 };
  assert.equal(summaryText(summary({ healed: true, times: { import: 1200, tessellate: 3400, export: 50, work },
    caches: [{ name: 'kerne', hits: 2, misses: 3, errors: 0 },
      { name: 'smlib', hits: 0, misses: 1, errors: 2 }], keptFailing: true, timeoutMs: 120_000 }),
  said, true), '5 parts (3 of 4 brep parts tessellated), 18 placed; 8048 triangles; 0.2 MB written\n'
    + 'import 1.2 s, healing and tessellation 3.4 s (medium: 0.1 mm, 15 deg, edges 7.5 deg), export 0.1 s\n'
    + 'by part: healing 1.0 s (25%), tessellation 3.0 s (75%)\n'
    + 'cache (kerne): 2 hits, 3 misses\ncache (smlib): 0 hits, 1 misses, 2 errors\n'
    + 'debugging (--keep-failing): kerne kept the faces it would fail for their mesh\n'
    + 'time per part in a worker: 120 s\n0 errors, 1 warnings, 1 notes\n  warning: w\n  info: n\n');
  assert.match(summaryText(summary({ timeoutMs: 0 }), [], true), /\ntime per part in a worker: none\n/);
  // The meshes written, under a target: by where they came from, those with faces by the fallback among the
  // tessellated.
  const t = (fromFallback?: number | 'all') => ({ part: 0, from: 'tessellated' as const, backend: 'kerne',
    backendVersion: 'v', ...(fromFallback !== undefined ? { fromFallback } : {}) });
  assert.equal(summaryText(summary({ target: 'rendering', exportMeshes: [t(), t(3), t('all'),
    { part: 3, from: 'file' }, { part: 4, from: 'none' }] }), [], false), '5 parts (3 of 4 brep parts tessellated), '
    + '18 placed; 8048 triangles; 0.2 MB written\nimport 1.2 s, tessellation 3.4 s (medium: 0.1 mm, 15 deg, edges '
    + '7.5 deg), export 0.1 s\nmeshes written: 3 tessellated (2 with faces by the fallback), 1 from the file; parts '
    + 'without one: 1\n0 errors, 1 warnings, 1 notes\n');
  // Not meshed (STEP output), healed.
  const { tessellated: _, ...parts } = summary().parts;
  assert.equal(summaryText(summary({ parts, healed: true, times: { import: 1200, heal: 800, export: 50 },
    diagnostics: { errors: 0, warnings: 0, notes: 0, list: [] } }), [], false),
  '5 parts (4 brep parts, not tessellated), 18 placed; 0.2 MB written\nimport 1.2 s, healing 0.8 s, export 0.1 s\n'
    + '0 errors, 0 warnings, 0 notes\n');
});

test('convert summaryJson: the summary as JSON, indented, in pieces: its lists one entry a piece', () => {
  const list = Array.from({ length: 1000 }, (_, i) => ({ severity: 'info' as const, code: 'mesh.joined' as const,
    data: { edges: [i] }, ...(i % 2 ? { source: { format: 'step' as const, id: i } } : {}) }));
  const exportMeshes = Array.from({ length: 1000 }, (_, i) => ({ part: i, from: i % 2 ? 'file' as const
    : 'tessellated' as const, ...(i % 2 ? {} : { backend: 'kerne', backendVersion: 'v', fromFallback: i }) }));
  const many = { diagnostics: { errors: 0, warnings: 0, notes: 1000, list } };
  // (The export meshes also before the diagnostics, in a summary not made by convert.)
  const { diagnostics, ...rest } = summary(many);
  for (const s of [summary(), summary(many), summary({ exportMeshes: [] }), summary({ ...many, exportMeshes }),
    { exportMeshes, ...rest, diagnostics }]) {
    const pieces = [...summaryJson(s)], text = pieces.join('');
    assert.deepEqual(JSON.parse(text), s);
    // (Indented as JSON.stringify indents, but for the lists' entries, one a line.)
    const { list: _, ...counts } = s.diagnostics;
    assert.equal(text.replace(/"list": \[(\n {6}\{.*)*\n? *\]/, '"list": []')
      .replace(/"exportMeshes": \[(\n {4}\{.*)*\n? *\]/, '"exportMeshes": []'),
    `${JSON.stringify({ ...s, diagnostics: { ...counts, list: [] }, ...(s.exportMeshes ? { exportMeshes: [] } : {}) },
      null, 2)}\n`);
    assert.ok(text.endsWith('}\n') && !text.includes('\u0000'));
    // (No piece holds more than one entry.)
    assert.ok(pieces.length >= s.diagnostics.list.length + (s.exportMeshes?.length ?? 0) + 2);
    assert.ok(pieces.reduce((m, p) => Math.max(m, p.length), 0) < 2000);
  }
});
