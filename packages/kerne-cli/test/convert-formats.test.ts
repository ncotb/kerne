// convert with mesh input (glTF, GLB, 3MF, STL, OBJ: @ncotb/importers') and to STL and OBJ: needs no backend, as
// nothing is meshed.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { exportView } from '@ncotb/cad-scene';
import { threemf } from '@ncotb/3mf-export';
import { glb, gltfJson } from '@ncotb/gltf-export';
import { importModel, type InputFormat } from '@ncotb/importers';
import { obj } from '@ncotb/obj-export';
import { stl } from '@ncotb/stl-export';
import { placedTriangles, scene } from '../../importers/test/placed.ts';
import { nestedFile } from '../../step-import/test/nested.ts';
import { refusal, run, saidWith, tmp } from './convert-helpers.ts';

const join = (chunks: Iterable<Uint8Array>) => new Uint8Array(Buffer.concat([...chunks]));
const dir = path.join(tmp, 'formats');
fs.mkdirSync(dir);
const at = (name: string) => path.join(dir, name);

/** The fixture scene (a red tetrahedron placed at (10, 0, 0)) in every mesh format, each file's beside it. */
async function inputs(): Promise<Record<Exclude<InputFormat, 'step'>, string>> {
  const s = scene(), view = exportView(s);
  fs.writeFileSync(at('in.glb'), (await glb(s, view, { compression: 'none' })).bytes);
  const g = await gltfJson(s, view, 'in data.bin', { compression: 'none' });
  // (Its URI percent-encoded, "in%20data.bin": convert decodes it to find the file.)
  fs.writeFileSync(at('in.gltf'), g.json);
  fs.writeFileSync(at('in data.bin'), g.bin!);
  fs.writeFileSync(at('in.3mf'), join(threemf(s, view).chunks));
  fs.writeFileSync(at('in.stl'), join(stl(s, view).chunks));
  const o = obj(s, view, { mtl: 'in.mtl' });
  fs.writeFileSync(at('in.obj'), join(o.chunks));
  fs.writeFileSync(at('in.mtl'), o.mtl!);
  return { glb: at('in.glb'), gltf: at('in.gltf'), '3mf': at('in.3mf'), stl: at('in.stl'), obj: at('in.obj') };
}

const OUTPUTS: [string, InputFormat][] = [['.glb', 'glb'], ['.gltf', 'gltf'], ['.3mf', '3mf'], ['.stl', 'stl'],
  ['.obj', 'obj'], ['.stp', 'step']];

/** The file convert wrote, read back as its format's importer reads it, with the files it wrote beside it. */
async function readBack(file: string, format: InputFormat) {
  const resources: Record<string, Uint8Array> = {};
  if (format === 'obj') resources[`${path.basename(file, '.obj')}.mtl`] = fs.readFileSync(file.replace(/obj$/, 'mtl'));
  return importModel({ format, bytes: new Uint8Array(fs.readFileSync(file)), resources });
}

test('convert: each mesh format into each format, the same placed triangles; nothing meshed or healed', async () => {
  const want = placedTriangles(scene());
  const files = await inputs();
  for (const [from, input] of Object.entries(files)) {
    for (const [ext, format] of OUTPUTS) {
      const out = at(`out-${from}${ext}`);
      const r = await run([input, '-o', out, '-q']);
      assert.equal(r.code, 0, `${from} -> ${ext}: ${r.stderr}`);
      assert.equal(r.summary!.parts.brep, 0);
      assert.equal(r.summary!.healed, false);
      // (No backend started: no pool, so no time per part.)
      assert.equal(r.summary!.timeoutMs, undefined);
      assert.ok(!r.summary!.parts.tessellated, `${from} -> ${ext}`);
      const back = await readBack(out, format);
      assert.deepEqual(placedTriangles(back), want, `${from} -> ${ext}`);
      // The material's colour kept where both formats hold one (STL holds none).
      if (from !== 'stl' && format !== 'stl') {
        assert.deepEqual(back.materials.map((m) => m.color.map((c) => Math.round(c * 1e6) / 1e6)), [[1, 0, 0]],
          `${from} -> ${ext}`);
      }
    }
  }
});

test('convert: --input-format for standard input and over the extension; else the extension, else STEP', async () => {
  const files = await inputs();
  const want = placedTriangles(scene());
  const out = at('stdin.stl');
  // (Run where its MTL is: from standard input it isn't looked for, there or anywhere.)
  const cwd = process.cwd();
  process.chdir(dir);
  const r = await run(['-', '-i', 'obj', '-o', out, '-q'], Readable.from([fs.readFileSync(files.obj)])).finally(
    () => process.chdir(cwd));
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(placedTriangles(await readBack(out, 'stl')), want);
  // From standard input, the MTL isn't read: said by the importer, and the part written uncoloured.
  assert.ok(r.summary!.diagnostics.list.some((d) => d.code === 'import.filesMissing'));
  // A name without the format's extension, read as --input-format says.
  fs.copyFileSync(files.stl, at('mesh.dat'));
  const named = await run([at('mesh.dat'), '--input-format', 'stl', '-o', out, '-q']);
  assert.equal(named.code, 0, named.stderr);
  assert.deepEqual(placedTriangles(await readBack(out, 'stl')), want);
  // Without it, read as STEP: nothing read, STEP's errors said.
  const asStep = await run([at('mesh.dat'), '-o', at('x.stp'), '-q']);
  assert.equal(asStep.summary!.parts.total, 0);
  assert.ok(asStep.summary!.diagnostics.list.some((d) => d.severity === 'error' && d.code === 'import.step'));
  // A format that isn't one.
  assert.deepEqual(refusal(await run([files.stl, '-i', 'iges', '-o', out])), [1, 'notAllowed',
    { option: 'input-format', given: 'iges', allowed: ['step', 'glb', 'gltf', '3mf', 'stl', 'obj'] }]);
  // (The .gltf's buffer, found beside it by its URI decoded, in the first test.)
  assert.match(fs.readFileSync(files.gltf, 'utf8'), /"in%20data\.bin"/);
});

test('convert: the B-rep options refused with mesh input; STL\'s and OBJ\'s options and refusals', async () => {
  const files = await inputs();
  const out = at('r.glb');
  for (const [args, option] of [[['-d', '0.1'], 'deflection'], [['--heal'], 'heal'], [['--no-heal'], 'no-heal'],
    [['-b', 'kerne'], 'backend'], [['--fine'], 'fine'], [['--cache', dir], 'cache'], [['--with-edges'], 'with-edges'],
    [['--encoding', 'gbk'], 'encoding'], [['--timeout', '3'], 'timeout'],
    [['--no-repair-nested-edges'], 'no-repair-nested-edges'],
    [['--no-quantize-positions'], 'no-quantize-positions']] as [string[], string][]) {
    assert.deepEqual(refusal(await run([files['3mf'], '-o', out, ...args])),
      [1, 'needsBrep', { option, format: '3mf' }], option);
  }
  // A target applies to the file's meshes: allowed.
  assert.equal((await run([files['3mf'], '-o', out, '-q', '--target', 'manufacturing'])).code, 0);
  // STL: binary, or ASCII with --stl-ascii; no lines.
  const s = at('a.stl');
  assert.equal((await run([files.obj, '-o', s, '-q', '--stl-ascii'])).code, 0);
  assert.match(fs.readFileSync(s, 'utf8'), /^solid in\n/);
  assert.deepEqual(refusal(await run([files.obj, '-o', out, '--stl-ascii'])), [1, 'onlyFor',
    { option: 'stl-ascii', format: 'stl' }]);
  for (const f of ['--with-curves', '--double-sided', '--extras']) {
    assert.deepEqual(refusal(await run([files.obj, '-o', s, f])), [1, 'notFor', { option: f.slice(2), format: 'stl' }]);
  }
  // OBJ: its MTL beside it, named after it; so not to standard output, and no --gltf-separate-bin.
  const o = at('b.obj');
  assert.equal((await run([files.stl, '-o', o, '-q'])).code, 0);
  assert.match(fs.readFileSync(o, 'utf8'), /^mtllib b\.mtl$/m);
  assert.ok(fs.existsSync(at('b.mtl')));
  assert.deepEqual(refusal(await run([files.stl, '-o', '-', '-f', 'obj'])), [1, 'sidecarToStdout',
    { format: 'obj', sidecar: '.mtl' }]);
  assert.deepEqual(refusal(await run([files.stl, '-o', o, '--gltf-separate-bin'])), [1, 'onlyFor',
    { option: 'gltf-separate-bin', format: 'gltf' }]);
  assert.deepEqual(refusal(await run([files.stl, '-o', o, '--unlit-lines'])), [1, 'notFor',
    { option: 'unlit-lines', format: 'obj' }]);
  // --obj-up z: the model's Z up written, read back as Z up the same placed triangles; Y (the default) otherwise.
  const zUp = at('z.obj');
  assert.equal((await run([files.stl, '-o', zUp, '-q', '--obj-up', 'z'])).code, 0);
  const objBack = async (f: string, up: 'y' | 'z') => placedTriangles(await importModel({ format: 'obj',
    bytes: new Uint8Array(fs.readFileSync(f)) }, { obj: { up, unit: 1000 } }));
  assert.deepEqual(await objBack(zUp, 'z'), await objBack(o, 'y'));
  assert.notDeepEqual(await objBack(zUp, 'y'), await objBack(o, 'y'));
  assert.deepEqual(refusal(await run([files.stl, '-o', zUp, '--obj-up', 'x'])), [1, 'notAllowed',
    { option: 'obj-up', given: 'x', allowed: ['y', 'z'] }]);
  assert.deepEqual(refusal(await run([files.stl, '-o', at('z.stl'), '--obj-up', 'z'])), [1, 'onlyFor',
    { option: 'obj-up', format: 'obj' }]);
  // STEP from mesh input: its meshes, without --step-meshes; so not AP214.
  assert.deepEqual(refusal(await run([files.stl, '-o', at('c.stp'), '--step-schema', 'ap214'])), [1, 'needs',
    { option: 'step-schema', needs: 'ap242' }]);
  // --unit: OBJ in metres by default, millimetres asked.
  const mm = at('mm.obj');
  assert.equal((await run([files.stl, '-o', mm, '-q', '--unit', 'mm'])).code, 0);
  const coords = (f: string) => fs.readFileSync(f, 'utf8').split('\n').filter((l) => l.startsWith('v '))
    .map((l) => l.split(' ').slice(1).map(Number));
  const ratio = coords(mm).flat().reduce((a, b) => Math.max(a, Math.abs(b)), 0)
    / coords(o).flat().reduce((a, b) => Math.max(a, Math.abs(b)), 0);
  assert.equal(Math.round(ratio), 1000);
});

test('convert: the importers\' choices: a degenerate facet kept, a fold smooth, normals as floats, nested edges as '
  + 'they are', async () => {
  // Two facets folded 90 degrees (sharing (0,0,0) and (1,0,0)), and one with two corners at one position.
  const facet = (a: number[], b: number[], c: number[]) => `facet normal 0 0 0\nouter loop\n${
    [a, b, c].map((p) => `vertex ${p.join(' ')}\n`).join('')}endloop\nendfacet\n`;
  const input = at('fold.stl');
  fs.writeFileSync(input, `solid s\n${facet([0, 0, 0], [1, 0, 0], [0, 1, 0])}${facet([1, 0, 0], [0, 0, 0], [0, 0, 1])}${
    facet([2, 0, 0], [2, 0, 0], [3, 1, 0])}endsolid s\n`);
  // Each run's GLB read back: its triangles, and the vertices they use (a sharp fold's shared corners one each side).
  const written = async (...args: string[]) => {
    const out = at('fold.glb');
    const r = await run([input, '-o', out, '-q', '--gltf-compression', 'none', ...args]);
    assert.equal(r.code, 0, r.stderr);
    // (Read back keeping every triangle the file has: the default drops the degenerate one again.)
    const back = await importModel({ format: 'glb', bytes: new Uint8Array(fs.readFileSync(out)) },
      { gltf: { dropDegenerate: false } });
    const m = back.parts.map((p) => p.meshesFromFile![0]!);
    return [m.reduce((n, x) => n + x.indices.length / 3, 0), m.reduce((n, x) => n + new Set(x.indices).size, 0)];
  };
  assert.deepEqual(await written(), [2, 6]);
  assert.deepEqual(await written('--crease-angle', '100'), [2, 4]);
  assert.equal((await written('--no-drop-degenerate'))[0], 3);
  // The file's normals oct16 as read (the default) or floats: one facet tilted so its normal, (0, -2, 1) / sqrt(5),
  // isn't one oct16 holds exactly, written to a GLB as floats (Y up: its components' magnitudes the same).
  fs.writeFileSync(at('tilt.stl'), `solid s\n${facet([0, 0, 0], [1, 0, 0], [0, 1, 2])}endsolid s\n`);
  const normalsOff = async (...args: string[]) => {
    const out = at('tilt.glb');
    const r = await run([at('tilt.stl'), '-o', out, '-q', '--gltf-compression', 'none', ...args]);
    assert.equal(r.code, 0, r.stderr);
    const back = await importModel({ format: 'glb', bytes: new Uint8Array(fs.readFileSync(out)) },
      { gltf: { octNormals: false } });
    const n = back.parts[0]!.meshesFromFile![0]!.normals!, want = [0, 1, 2].map((c) => c / Math.sqrt(5));
    let worst = 0;
    for (let i = 0; i < n.length; i += 3) {
      const got = [Math.abs(n[i]!), Math.abs(n[i + 1]!), Math.abs(n[i + 2]!)].sort((a, b) => a - b);
      for (let c = 0; c < 3; c++) worst = Math.max(worst, Math.abs(got[c]! - want[c]!));
    }
    return worst;
  };
  assert.ok(await normalsOff('--no-oct-normals') < 1e-6);
  const oct = await normalsOff();
  assert.ok(oct > 1e-5 && oct < 0.012, String(oct));
  // The angle's range; with input whose file has its own normals, refused.
  assert.deepEqual(refusal(await run([input, '-o', at('x.glb'), '--crease-angle', '181'])), [1, 'badNumber',
    { option: 'crease-angle', rule: 'atMost', max: 180 }]);
  assert.deepEqual(refusal(await run([input, '-o', at('x.glb'), '--crease-angle=-1'])), [1, 'badNumber',
    { option: 'crease-angle', rule: 'nonNegative' }]);
  const files = await inputs();
  assert.deepEqual(refusal(await run([files.glb, '-o', at('x.stl'), '--crease-angle', '10'])), [1, 'needsCreases',
    { option: 'crease-angle', format: 'glb', formats: ['3mf', 'stl', 'obj'] }]);
  // STEP: the nested oriented edges repaired (a warning each), or read as they are; no meshing (STEP out, no meshes).
  const step = at('nested.stp');
  fs.writeFileSync(step, nestedFile());
  const repaired = async (...args: string[]) => saidWith(await run([step, '-o', at('n.stp'), '-q', '--no-heal',
    '--summary-json', at('n.json'), ...args]), 'import.brep').filter((d) => 'nestedRepaired' in d.data).length;
  assert.equal(await repaired(), 2);
  assert.equal(await repaired('--no-repair-nested-edges'), 0);
});

test('convert: --appearance, --hide and --only: placements hidden, made transparent, a key naming nothing said',
  async () => {
  // The tetrahedron placed twice in asm (asm/tet and asm/tet:2), as a GLB.
  const s = scene();
  s.components[0]!.parts.push({ part: 0, transform: s.components[0]!.parts[0]!.transform.map((v, i) => i === 13 ? 5
    : v) });
  const input = at('twice.glb');
  fs.writeFileSync(input, (await glb(s, exportView(s), { compression: 'none' })).bytes);
  const out = at('twice-out.glb');
  // Each run's output read back: its placed parts' triangles, and its materials' opacities.
  const written = async (...args: string[]) => {
    const r = await run([input, '-o', out, '-q', '--gltf-compression', 'none', ...args]);
    assert.equal(r.code, 0, r.stderr);
    const back = await importModel({ format: 'glb', bytes: new Uint8Array(fs.readFileSync(out)) });
    return { triangles: placedTriangles(back).length, opacities: back.materials.map((m) => m.opacity), r };
  };
  assert.deepEqual((await written()).triangles, 8);
  assert.deepEqual((await written('--hide', 'asm/tet')).triangles, 4);
  assert.deepEqual((await written('--hide', 'asm/tet', '--hide', 'asm/tet:2')).triangles, 0);
  assert.deepEqual((await written('--only', 'asm/tet:2')).triangles, 4);
  // A file: tet at 0.5, the other as it was.
  const file = at('look.json');
  fs.writeFileSync(file, JSON.stringify({ kerne: 'appearance', version: 1, overrides: [{ node: 'asm/tet',
    transparent: true, alpha: 0.5 }] }));
  const t = await written('--appearance', file);
  assert.deepEqual([t.triangles, t.opacities.sort()], [8, [0.5, 1]]);
  // Made on another model (another SHA-256 than the input's): said; on this one, not.
  const sha = createHash('sha256').update(fs.readFileSync(input)).digest('hex');
  for (const [sha256, said] of [['00', [{ name: 'm.glb' }]], [sha, []]] as const) {
    fs.writeFileSync(file, JSON.stringify({ kerne: 'appearance', version: 1, model: { name: 'm.glb', sha256 },
      overrides: [] }));
    assert.deepEqual(saidWith((await written('--appearance', file)).r, 'appearance.otherModel').map((d) => d.data),
      said);
  }
  // A key naming nothing: said, the rest applied; --strict exit 3.
  const none = await written('--hide', 'asm/nothing', '--hide', 'asm/tet');
  assert.deepEqual([none.triangles, saidWith(none.r, 'appearance.noMatch').map((d) => d.data)], [4,
    [{ key: 'asm/nothing' }]]);
  assert.equal((await run([input, '-o', out, '-q', '--hide', 'asm/nothing', '--strict'])).code, 3);
  // A file of another version, or not JSON: refused before anything is read; one that isn't there: unreadable.
  fs.writeFileSync(file, JSON.stringify({ kerne: 'appearance', version: 9, overrides: [] }));
  const v = refusal(await run([input, '-o', out, '--appearance', file]));
  assert.deepEqual([v[0], v[1], (v[2] as { problem: { code: string } }).problem.code], [1, 'appearance',
    'appearance.version']);
  fs.writeFileSync(file, '{');
  const j = refusal(await run([input, '-o', out, '--appearance', file]));
  assert.deepEqual([j[1], (j[2] as { problem: { code: string; data: unknown } }).problem.data], ['appearance',
    { at: '', reason: 'json' }]);
  assert.deepEqual(refusal(await run([input, '-o', out, '--appearance', at('none.json')])).slice(0, 2), [2, 'read']);
});
