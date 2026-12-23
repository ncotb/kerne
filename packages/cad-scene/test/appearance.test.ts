// Appearance overrides (appearance.ts): the file read and written, keys resolved, and the export's edits.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appearanceEdits, type AppearanceEntry, type AppearanceFile, AppearanceKeys, DEFAULT_PART_COLOR, otherModel,
  readAppearance, type Scene, writeAppearance } from '../src/index.ts';

const I = () => Float64Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1);
const mesh = (faces: number[]) => ({ origin: [0, 0, 0], positions: new Float32Array(9 * faces.length),
  indices: new Uint32Array(3 * faces.length), faces: faces.map((source, i) => ({ source, start: 3 * i, count: 3 })) });

/**
 * asm (root occurrence id 10, component id 200): sub and sub:2 (occurrences 30 and 31 of component sub, id 201), each
 * placing bolt (part reference id 50) and bolt:2 (part 0, id 100: red, its face 5 blue; faces 5, 6, 7); and plate
 * (part 1, id 101: no material; faces 1 and 2) placed in asm.
 */
function scene(overrides: Scene['overrides'] = []): Scene {
  return {
    materials: [{ name: 'red', color: [1, 0, 0], sources: [] }, { name: 'blue', color: [0, 0, 1], sources: [] }],
    layers: [],
    parts: [
      { id: 100, name: 'bolt', properties: {}, origin: [0, 0, 0], sources: [], material: 0,
        faceMaterials: [{ face: 5, material: 1 }], meshForRendering: mesh([5, 6, 7]) },
      { id: 101, name: 'plate', properties: {}, origin: [0, 0, 0], sources: [], meshForRendering: mesh([1, 2]) },
    ],
    components: [
      { id: 200, name: 'asm', children: [{ id: 30, component: 1, transform: I() },
        { id: 31, component: 1, transform: I() }], parts: [{ part: 1, transform: I() }] },
      { id: 201, name: 'sub', children: [], parts: [{ id: 50, part: 0, transform: I() }, { part: 0, transform: I() }] },
    ],
    roots: [{ id: 10, component: 0, transform: I() }],
    overrides,
  } as unknown as Scene;
}

test('AppearanceKeys: paths, ids (each tree node a placement, part or component places), details below parts', () => {
  const k = new AppearanceKeys(scene());
  assert.deepEqual(k.resolve('asm/sub:2/bolt'), { nodes: [{ path: [0, 1], ref: 0 }] });
  assert.deepEqual(k.resolve('asm/sub'), { nodes: [{ path: [0, 0] }] });
  assert.deepEqual(k.resolve('#50'), { nodes: [{ path: [0, 0], ref: 0 }, { path: [0, 1], ref: 0 }] });
  assert.deepEqual(k.resolve('#100')?.nodes, [{ path: [0, 0], ref: 0 }, { path: [0, 0], ref: 1 },
    { path: [0, 1], ref: 0 }, { path: [0, 1], ref: 1 }]);
  assert.deepEqual(k.resolve('#201'), { nodes: [{ path: [0, 0] }, { path: [0, 1] }] });
  assert.deepEqual(k.resolve('#31'), { nodes: [{ path: [0, 1] }] });
  assert.deepEqual(k.resolve('#10'), { nodes: [{ path: [0] }] });
  assert.deepEqual(k.resolve('asm/plate/faces/face#2'), { nodes: [{ path: [0], ref: 0 }], detail: 'faces/face#2' });
  assert.deepEqual(k.resolve('#101/faces'), { nodes: [{ path: [0], ref: 0 }], detail: 'faces' });
  // Nothing: no such node, a detail below what isn't a part, a detail that isn't one, an id no node has.
  for (const key of ['asm/nothing', '#30/faces', 'asm/sub/faces', 'asm/plate/wrong', '#999', 'asm/plate/faces/x']) {
    assert.equal(k.resolve(key), undefined, key);
  }
  assert.deepEqual(k.firstOfSeveral('asm/sub/bolt'), [{ segment: 'sub', count: 2 }, { segment: 'bolt', count: 2 }]);
  assert.deepEqual(k.firstOfSeveral('asm/sub:2/bolt:2'), []);
  assert.deepEqual(k.firstOfSeveral('#50'), []);
});

/** An edit's override for a placement, by its path and part reference. */
const at = (e: ReturnType<typeof appearanceEdits>, path: number[], ref: number) =>
  e.overrides.find((o) => o.path.join() === path.join() && o.ref === ref);
/** A material added or the scene's, by index. */
const material = (s: Scene, e: ReturnType<typeof appearanceEdits>, i: number | undefined) =>
  i === undefined ? undefined : i < s.materials.length ? s.materials[i] : e.materials[i - s.materials.length];
const codes = (e: ReturnType<typeof appearanceEdits>) => e.diagnostics.map((d) => [d.code, d.data]);

test('appearanceEdits: hidden through an ancestor; transparent copies of the materials, faces\' too; no edits', () => {
  const s = scene();
  assert.deepEqual(appearanceEdits(s, []), { materials: [], overrides: [], diagnostics: [] });
  const hidden = appearanceEdits(s, [{ node: 'asm/sub', hidden: true }]);
  assert.deepEqual(hidden.overrides, [{ path: [0, 0], ref: 0, sources: [], visible: false },
    { path: [0, 0], ref: 1, sources: [], visible: false }]);
  // A part without a material: the default colour at the alpha.
  const plate = appearanceEdits(s, [{ node: 'asm/plate', transparent: true, alpha: 0.5 }]);
  const p = at(plate, [0], 0)!;
  assert.deepEqual([material(s, plate, p.material), p.faceMaterials], [{ color: [...DEFAULT_PART_COLOR],
    opacity: 0.5, sources: [] }, undefined]);
  // A bolt: its red at the alpha, its blue face too; inherited by both bolts of sub:2 from it.
  const bolt = appearanceEdits(s, [{ node: 'asm/sub:2', transparent: true, alpha: 0.4 }]);
  assert.equal(bolt.overrides.length, 2);
  for (const r of [0, 1]) {
    const o = at(bolt, [0, 1], r)!;
    assert.deepEqual(material(s, bolt, o.material), { name: 'red', color: [1, 0, 0], opacity: 0.4, sources: [] });
    assert.deepEqual(o.faceMaterials?.map((f) => [f.part, f.face, material(s, bolt, f.material)]), [[0, 5,
      { name: 'blue', color: [0, 0, 1], opacity: 0.4, sources: [] }]]);
  }
  // (Each material made once.)
  assert.equal(bolt.materials.length, 2);
  // A nearer node's own over an ancestor's: bolt:2 of sub:2 opaque again (the file's opacity).
  const nearer = appearanceEdits(s, [{ node: 'asm/sub:2', transparent: true, alpha: 0.4 },
    { node: 'asm/sub:2/bolt:2', transparent: false }]);
  assert.deepEqual(nearer.overrides.map((o) => [o.path, o.ref]), [[[0, 1], 0]]);
});

test('appearanceEdits: a face\'s own opacity, faces hidden (written shown, said), the faces group hidden', () => {
  const s = scene();
  const face = appearanceEdits(s, [{ node: 'asm/plate/faces/face#2', transparent: true, alpha: 0.5 }]);
  const o = at(face, [0], 0)!;
  assert.equal(o.material, undefined);
  assert.deepEqual(o.faceMaterials?.map((f) => [f.part, f.face, material(s, face, f.material)?.opacity]), [[1, 2,
    0.5]]);
  const one = appearanceEdits(s, [{ node: 'asm/plate/faces/face#1', hidden: true }]);
  assert.deepEqual([one.overrides, codes(one)], [[], [['appearance.unwritable', { what: 'faceHidden', count: 1 }]]]);
  // The faces group hidden: the placement hidden; with one face shown again, written shown, the other face said.
  assert.deepEqual(appearanceEdits(s, [{ node: 'asm/plate/faces', hidden: true }]).overrides, [{ path: [0], ref: 0,
    sources: [], visible: false }]);
  const back = appearanceEdits(s, [{ node: 'asm/plate/faces', hidden: true },
    { node: 'asm/plate/faces/face#2', hidden: false }]);
  assert.deepEqual([back.overrides, codes(back)], [[], [['appearance.unwritable', { what: 'faceHidden', count: 1 }]]]);
});

test('appearanceEdits: reveal makes the rest ghosts at the reveal alpha; triangle edges and keys naming nothing said',
  () => {
  const s = scene();
  const r = appearanceEdits(s, [{ node: 'asm/sub/bolt', reveal: true }], { revealAlpha: 0.3 });
  // Every placement but the one revealed: the three other bolts and the plate.
  assert.deepEqual(r.overrides.map((o) => [o.path, o.ref, material(s, r, o.material)?.opacity]).sort(), [
    [[0], 0, 0.3], [[0, 0], 1, 0.3], [[0, 1], 0, 0.3], [[0, 1], 1, 0.3]]);
  const said = appearanceEdits(s, [{ node: 'asm/nothing', hidden: true }, { node: 'asm/plate', triangleEdges: true },
    { node: 'asm/sub/bolt', triangleEdges: false }]);
  assert.deepEqual(codes(said), [['appearance.noMatch', { key: 'asm/nothing' }],
    ['appearance.firstOfSeveral', { key: 'asm/sub/bolt', segment: 'sub', count: 2 }],
    ['appearance.firstOfSeveral', { key: 'asm/sub/bolt', segment: 'bolt', count: 2 }],
    ['appearance.unwritable', { what: 'triangleEdges', count: 1 }]]);
  // (Edges turned off only: nothing the formats would draw.)
  assert.deepEqual(codes(appearanceEdits(s, [{ node: 'asm/sub:2', triangleEdges: false }])), []);
});

test('appearanceEdits: the scene\'s own hiding kept or replaced (keepScene), its material overrides kept', () => {
  const s = scene([{ path: [0, 0], visible: false, sources: [] }, { path: [0], ref: 0, material: 1, sources: [] }]);
  const hiddenSub = [{ path: [0, 0], ref: 0, sources: [], visible: false },
    { path: [0, 0], ref: 1, sources: [], visible: false }];
  const kept = appearanceEdits(s, [], { keepScene: true });
  assert.deepEqual(kept.overrides, [{ path: [0], ref: 0, material: 1, sources: [] }, ...hiddenSub]);
  // Replaced: a saved appearance is the whole of it (the scene's hidden sub shown where it doesn't say otherwise).
  assert.deepEqual(appearanceEdits(s, []).overrides, [{ path: [0], ref: 0, material: 1, sources: [] }]);
  assert.deepEqual(appearanceEdits(s, [{ node: 'asm/sub', hidden: false }], { keepScene: true }).overrides,
    [{ path: [0], ref: 0, material: 1, sources: [] }]);
  // A part reference the file hides.
  const refHidden = scene();
  refHidden.components[1]!.parts[1]!.visible = false;
  assert.deepEqual(appearanceEdits(refHidden, [], { keepScene: true }).overrides, [
    { path: [0, 0], ref: 1, sources: [], visible: false }, { path: [0, 1], ref: 1, sources: [], visible: false }]);
});

test('appearanceEdits: one node\'s entries merged slot by slot in order, an alpha only while transparent', () => {
  const s = scene();
  const e = appearanceEdits(s, [{ node: 'asm/plate', transparent: true, alpha: 0.5 }, { node: '#101', reveal: true },
    { node: 'asm/plate', transparent: false }]);
  // Revealed, and opaque: nothing for the plate, the bolts ghosts.
  assert.equal(at(e, [0], 0), undefined);
  assert.equal(e.overrides.length, 4);
  const again = appearanceEdits(s, [{ node: 'asm/plate', transparent: true, alpha: 0.5 }, { node: 'asm/plate',
    transparent: false }, { node: 'asm/plate', transparent: true }]);
  // (Transparent again without an alpha: the earlier alpha went with its transparency; copies at alpha 1.)
  assert.equal(material(s, again, at(again, [0], 0)?.material)?.opacity, 1);
});

test('readAppearance and writeAppearance: the file round trip, each malformed part said, another version refused',
  () => {
  const entries: AppearanceEntry[] = [{ node: 'asm/plate', hidden: true }, { node: '#50', transparent: true,
    alpha: 0.25, triangleEdges: undefined }];
  const text = writeAppearance(entries, { name: 'm.stp', sha256: 'ab' });
  assert.deepEqual(JSON.parse(text), { kerne: 'appearance', version: 1, model: { name: 'm.stp', sha256: 'ab' },
    overrides: [{ node: 'asm/plate', hidden: true }, { node: '#50', transparent: true, alpha: 0.25 }] });
  assert.deepEqual(readAppearance(text), { file: JSON.parse(text), diagnostics: [] });
  const read = (o: unknown) => readAppearance(JSON.stringify(o));
  const said = (o: unknown) => read(o).diagnostics.map((d) => [d.severity, d.code, d.data]);
  assert.deepEqual(readAppearance('{').diagnostics.map((d) => d.data), [{ at: '', reason: 'json' }]);
  assert.deepEqual(said({ version: 1, overrides: [] }), [['error', 'appearance.malformed', { at: 'kerne',
    reason: 'notAppearance' }]]);
  assert.deepEqual(said({ kerne: 'appearance', version: 2, overrides: [] }), [['error', 'appearance.version',
    { version: '2', supported: [1] }]]);
  assert.equal(read({ kerne: 'appearance', version: 2, overrides: [] }).file, undefined);
  assert.deepEqual(said({ kerne: 'appearance', version: 1 }), [['error', 'appearance.malformed', { at: 'overrides',
    reason: 'notList' }]]);
  // The reveal alpha: written where it isn't the default, read back; out of range or not a number refused.
  assert.equal(JSON.parse(writeAppearance([], undefined, 0.25)).revealAlpha, undefined);
  const r = writeAppearance([], undefined, 0.4);
  assert.deepEqual([JSON.parse(r).revealAlpha, readAppearance(r).file?.revealAlpha], [0.4, 0.4]);
  assert.deepEqual(said({ kerne: 'appearance', version: 1, revealAlpha: 1.5, overrides: [] }), [['error',
    'appearance.malformed', { at: 'revealAlpha', reason: 'range' }]]);
  assert.deepEqual(said({ kerne: 'appearance', version: 1, revealAlpha: 'x', overrides: [] }), [['error',
    'appearance.malformed', { at: 'revealAlpha', reason: 'type' }]]);
  // Each bad override said and left out, the good ones kept.
  const mixed = read({ kerne: 'appearance', version: 1, overrides: [{ node: 3 }, { node: 'a', hidden: 'yes' },
    { node: 'b', alpha: 2 }, { node: 'c', colour: 'red' }, { node: 'd', reveal: true }] });
  assert.deepEqual(mixed.diagnostics.map((d) => d.data), [{ at: 'overrides[0].node', reason: 'type' },
    { at: 'overrides[1].hidden', reason: 'type' }, { at: 'overrides[2].alpha', reason: 'range' },
    { at: 'overrides[3].colour', reason: 'unknown' }]);
  assert.deepEqual(mixed.file?.overrides, [{ node: 'd', reveal: true }]);
});

test('otherModel: another SHA-256 where both say one, else another name; nothing where they agree or don\'t say',
  () => {
  const file = (model?: AppearanceFile['model']): AppearanceFile => ({ kerne: 'appearance', version: 1,
    ...(model ? { model } : {}), overrides: [] });
  const said = (f: AppearanceFile, m: { name?: string; sha256?: string }) => otherModel(f, m)?.data;
  assert.deepEqual(said(file({ name: 'a.stp', sha256: 'x' }), { name: 'a.stp', sha256: 'y' }), { name: 'a.stp' });
  // (The same bytes renamed: the same model.)
  assert.equal(said(file({ name: 'a.stp', sha256: 'x' }), { name: 'b.stp', sha256: 'x' }), undefined);
  assert.deepEqual(said(file({ name: 'a.stp' }), { name: 'b.stp', sha256: 'x' }), { name: 'a.stp' });
  assert.equal(said(file({ name: 'a.stp' }), { name: 'a.stp' }), undefined);
  assert.equal(said(file(), { name: 'a.stp', sha256: 'x' }), undefined);
  assert.deepEqual(said(file({ sha256: 'x' }), { sha256: 'y' }), {});
});
