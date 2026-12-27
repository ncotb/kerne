// Copy as kerne-cli command (cli-command.ts): each option only where it differs from kerne-cli's default and kerne-cli
// takes it for the input's and the output's formats; the words quoted for a shell.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cliCommand, type CommandInput, shellLine } from '../src/cli-command.ts';
import { DEFAULT_EXPORT, exportMeshingOf } from '../src/export-formats.ts';
import { defaultFixes, defaultSettings } from '../src/tessellation.ts';

const settings = defaultSettings('medium');
const read = { heal: settings.heal, healFixes: defaultFixes(), healFit: settings.healFit, dropDegenerate: true,
  repairNestedEdges: true, creaseAngle: 30, octNormals: true };
const base = (over: Partial<CommandInput> = {}): CommandInput => ({ file: 'm.stp', output: 'm.glb',
  request: { ...DEFAULT_EXPORT }, meshing: exportMeshingOf(settings, 'glb'), read, ...over });
const opts = (x: CommandInput) => cliCommand(x).slice(5);

test('cliCommand: the defaults, nothing but the files', () => {
  assert.deepEqual(cliCommand(base()), ['kerne-cli', 'convert', 'm.stp', '-o', 'm.glb']);
  // (Each format's own defaults: 3MF's manufacturing target, OBJ's Y up, STEP without meshes.)
  for (const [format, output] of [['3mf', 'm.3mf'], ['obj', 'm.obj'], ['stl', 'm.stl'], ['step', 'm.stp']] as const) {
    assert.deepEqual(opts(base({ output, request: { ...DEFAULT_EXPORT, format },
      meshing: exportMeshingOf(settings, format) })), [], format);
  }
});

test('cliCommand: a format\'s options only with its output; the meshing\'s where meshes are written', () => {
  const request = { ...DEFAULT_EXPORT, doubleSided: true, compression: 'none' as const, colorgroup: true,
    stlEncoding: 'ascii' as const, objUp: 'z' as const, unit: 'cm' as const, edges: true, failing: 'write' as const };
  assert.deepEqual(opts(base({ request })), ['--with-edges', '--double-sided', '--gltf-compression', 'none',
    '--unit', 'cm', '--failing-parts', 'write']);
  assert.deepEqual(opts(base({ output: 'm.3mf', request: { ...request, format: '3mf' },
    meshing: exportMeshingOf(settings, '3mf') })), ['--3mf-colorgroup', '--unit', 'cm', '--failing-parts', 'write']);
  assert.deepEqual(opts(base({ output: 'm.stl', request: { ...request, format: 'stl' } })), ['--stl-ascii', '--unit',
    'cm', '--target', 'rendering', '--failing-parts', 'write']);
  // STEP without meshes: no meshing options.
  assert.deepEqual(opts(base({ output: 'm.stp', request: { ...request, format: 'step' } })), ['--unit', 'cm']);
  // Draco's bits only with Draco; the .gltf's buffer beside it.
  assert.deepEqual(opts(base({ output: 'm.gltf', request: { ...DEFAULT_EXPORT, format: 'gltf', dracoBits: 12,
    embed: false } })), ['--gltf-draco-bits', '12', '--gltf-separate-bin']);
});

test('cliCommand: the meshing, healing and reading options with B-rep input; with mesh input, those it takes', () => {
  const meshing = { ...exportMeshingOf(settings, 'glb'), backend: 'smlib' as const, fallback: 'none' as const,
    profile: 'custom' as const, linearDeflection: 0.05, angularDeflection: 10, edgeAngularDeflection: 4,
    target: 'analysis' as const, timeout: 60, minAngle: 5, keepFailing: true };
  const healed = { ...read, healFixes: { ...defaultFixes(), strayPole: false, shortEdgeCollapse: true }, healFit: 0.01,
    repairNestedEdges: false, dropDegenerate: false, creaseAngle: 45 };
  assert.deepEqual(opts(base({ meshing, read: healed, encoding: 'gbk', capCeiling: 1000 })), ['--target', 'analysis',
    '--backend', 'smlib', '--fallback', 'none', '--deflection', '0.05', '--angular-deflection', '10',
    '--edge-angular-deflection', '4', '--timeout', '60', '--heal-on', 'shortEdgeCollapse', '--heal-off',
    'strayPole', '--heal-fit', '0.01', '--no-repair-nested-edges', '--encoding', 'gbk', '--no-drop-degenerate']);
  // (tess-kerne's options where it meshes; healing off, no fixes.)
  assert.deepEqual(opts(base({ meshing: { ...meshing, fallback: 'kerne' }, read: { ...read, heal: false },
    capCeiling: 1000 })).filter((w) => w.startsWith('--') && !/deflection|backend|fallback|target|timeout/.test(w)),
  ['--min-angle', '--keep-failing', '--cap-ceiling', '--no-heal']);
  // Mesh input: its target and failing parts, the crease angle (STL's), dropDegenerate; no B-rep options.
  assert.deepEqual(opts(base({ file: 'm.stl', meshing, read: healed, encoding: 'gbk' })), ['--target', 'analysis',
    '--no-drop-degenerate', '--crease-angle', '45']);
  assert.deepEqual(opts(base({ file: 'm.glb', read: healed })), ['--no-drop-degenerate']);
  // Compact normals off: one flag, for a file's meshes as read (any input) or the B-rep's as meshed, or both.
  const plain = { ...exportMeshingOf(settings, 'glb'), octNormals: false };
  assert.deepEqual(opts(base({ file: 'm.glb', read: { ...read, octNormals: false } })), ['--no-oct-normals']);
  assert.deepEqual(opts(base({ meshing: plain })), ['--no-oct-normals']);
  assert.deepEqual(opts(base({ meshing: plain, read: { ...read, octNormals: false } })), ['--no-oct-normals']);
  assert.deepEqual(opts(base({ read: { ...read, octNormals: false } })), ['--no-oct-normals']);
  // (A mesh file isn't meshed: the export's meshing alone says nothing of its normals.)
  assert.deepEqual(opts(base({ file: 'm.glb', meshing: plain })), []);
  // STEP's meshes: asked for with B-rep input; from mesh input written whatever (kerne-cli's default there).
  const step = { ...DEFAULT_EXPORT, format: 'step' as const, stepMeshes: true, meshRecords: true };
  assert.deepEqual(opts(base({ output: 'm.stp', request: step, meshing: exportMeshingOf(settings, 'step') })),
    ['--step-meshes', '--mesh-records']);
  assert.deepEqual(opts(base({ file: 'm.glb', output: 'm.stp', request: step,
    meshing: exportMeshingOf(settings, 'step') })), ['--mesh-records']);
  assert.deepEqual(opts(base({ appearance: 'm.appearance.json', request: { ...DEFAULT_EXPORT, subtree: 'a/b c' } })),
    ['--subtree', 'a/b c', '--appearance', 'm.appearance.json']);
});

test('shellLine: safe words as they are, the rest single-quoted, a quote within as a shell reads it', () => {
  assert.equal(shellLine(['kerne-cli', 'convert', 'a b.stp', '-o', "it's.glb", '--subtree', 'x/y:2', '#5']),
    "kerne-cli convert 'a b.stp' -o 'it'\\''s.glb' --subtree x/y:2 '#5'");
});
