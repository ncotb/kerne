// A part's meshes by purpose beside its levels: tessellateScene's mesh fields (provenance, tessParams, records, whose
// faces, withheld) and its target's slot, cleared where the part fails; sceneProblems' slot invariants; a part's
// meshes scaled with the slots still referring to them. Expected parameters written from the profiles' and targets'
// definitions in degrees and millimetres (the package's README.md), not read from the code.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cube } from '../../cad-brep/test/models.ts';
import { quads } from './meshes.ts';
import { coded, FallbackTessellator, type Mesh, NO_MESH_JUDGE, oracleMeasures, type Part, rigidPlacements,
  type Scene, sceneProblems, scalePart, setAreaOracle, setMeshJudge, TARGET_SLOTS, tessellateScene,
  tessellationParameters, type TessellationResult, type Tessellator } from '../src/index.ts';
import { areaOracle as cadOracle, init as initOracle } from '@ncotb/cad-oracle';
import './geom-module.ts';

setMeshJudge(NO_MESH_JUDGE);
setAreaOracle(cadOracle(await initOracle()));

const model = cube().finish();
const FACES = [21, 22, 23, 24, 25, 26];

/** The cube's sound result, every face measured at its true area 1 and perimeter 4. */
const sound = (): TessellationResult => ({ ...quads(model),
  measures: FACES.map((entityId) => ({ entityId, area: 1, perimeter: 4, valid: true })),
  oracle: oracleMeasures(model) });
/** The sound result with face 23 meshed to nothing. */
const holed = (): TessellationResult => {
  const r = sound();
  return { ...r, faces: r.faces.map((f) => (f.entityId === 23 ? { ...f, count: 0 } : f)) };
};
const failed = (): TessellationResult => ({ origin: [0, 0, 0], positions: new Float32Array(),
  indices: new Uint32Array(), faces: [], splitOfBy: 'position', diagnostics: [
    coded('error', 'mesh.partFailed', { backend: 'x', kind: 'readFailed', reason: 'it broke' })] });

/** A backend `name`, version `version`, answering every request with `answer()`. */
function fake(name: string, version: string, answer: () => TessellationResult): Tessellator {
  return { info: { name, version, license: 'A', formats: ['cad-brep'], supportsFaceIds: true, supportsEdges: true,
    supportsCurves: false }, timeoutMs: 1000, init: async () => {}, tessellate: async () => answer(),
  dispose: () => {} };
}

const sceneOf = (): Scene => ({ unit: 'millimetre', components: [], roots: [], materials: [], layers: [],
  overrides: [], properties: {}, diagnostics: [], parts: [{ name: 'p', sources: [{ format: 'step', id: 7 }],
    properties: {}, origin: [0, 0, 0], lods: [], brep: { model } }] });

test('tessellateScene: the mesh tessellated, its parameters, records and slot; its level the same mesh', async () => {
  const scene = sceneOf();
  await tessellateScene(scene, fake('k', '2', sound), { target: 'manufacturing' });
  const p = scene.parts[0]!, m = p.meshForManufacturing!;
  assert.equal(m, p.lods[0]!.mesh);
  assert.equal(m.provenance, 'tessellated');
  // The medium profile: 0.1 mm, 15 and 7.5 degrees; manufacturing's smallest angle 10 degrees.
  assert.deepEqual(m.tessParams, { primaryBackend: 'k', primaryBackendVersion: '2', target: 'manufacturing',
    deflectionLimitMillimeters: 0.1, surfaceAngleLimitDegrees: 15, edgeAngleLimitDegrees: 7.5,
    minTriCornerLimitDegrees: 10, keepFailingFaces: false });
  assert.equal(m.faceTriageRecords, p.lods[0]!.records);
  assert.ok(m.faceTriageRecords);
  assert.deepEqual([m.facesFromFallback, m.withheldFaces, p.meshForRendering, p.meshForAnalysis, p.meshForExport],
    [undefined, undefined, undefined, undefined, undefined]);
  assert.deepEqual(sceneProblems(scene), []);
  // Another target fills its own slot; the first stays.
  await tessellateScene(scene, fake('k', '2', sound), { target: 'rendering', profile: 'fine', forExport: true,
    keepFailingFaces: true });
  assert.equal(p.meshForManufacturing, m);
  assert.equal(p.meshForRendering, p.meshForExport);
  assert.deepEqual(p.meshForRendering!.tessParams, { primaryBackend: 'k', primaryBackendVersion: '2',
    target: 'rendering', deflectionLimitMillimeters: 0.05, surfaceAngleLimitDegrees: 7.5, edgeAngleLimitDegrees: 3.75,
    minTriCornerLimitDegrees: 10, keepFailingFaces: true });
  // Angles given in radians: degrees as a setting gives them.
  await tessellateScene(scene, fake('k', '2', sound), { target: 'analysis', angularDeflection: 20 * Math.PI / 180,
    edgeAngularDeflection: 0.3 * Math.PI / 180, linearDeflection: 0.02 });
  assert.deepEqual([p.meshForAnalysis!.tessParams!.surfaceAngleLimitDegrees,
    p.meshForAnalysis!.tessParams!.edgeAngleLimitDegrees, p.meshForAnalysis!.tessParams!.deflectionLimitMillimeters],
  [20, 0.3, 0.02]);
});

test('tessellateScene: a mesh\'s facts set when onPart sees it; tessellationParameters gives its tessParams without '
  + 'a run; each target\'s slot', async () => {
  const scene = sceneOf();
  const t = new FallbackTessellator(fake('a', '3', failed), fake('b', '4', holed));
  await t.init();
  const seen: unknown[] = [];
  const opts = { target: 'manufacturing', linearDeflection: 0.02, angularDeflection: 20 * Math.PI / 180,
    edgeAngularDeflection: 0.3 * Math.PI / 180 } as const;
  await tessellateScene(scene, t, { ...opts, onPart: (_i, m) => seen.push(m && { provenance: m.provenance,
    tessParams: m.tessParams, records: !!m.faceTriageRecords, facesFromFallback: m.facesFromFallback,
    withheldFaces: m.withheldFaces, hashed: typeof m.sourceBrepHash, expectedFrom: m.expectedFrom }) });
  // The fallback's whole result, face 23 without triangles withheld under manufacturing, triaged without counts.
  const params = { primaryBackend: 'a', primaryBackendVersion: '3', fallbackBackend: 'b', fallbackBackendVersion: '4',
    target: 'manufacturing', deflectionLimitMillimeters: 0.02, surfaceAngleLimitDegrees: 20, edgeAngleLimitDegrees: 0.3,
    minTriCornerLimitDegrees: 10, keepFailingFaces: false };
  assert.deepEqual(seen, [{ provenance: 'tessellated', tessParams: params, records: true, facesFromFallback: 'all',
    withheldFaces: [23], hashed: 'string', expectedFrom: 'none' }]);
  assert.deepEqual(scene.parts[0]!.meshForManufacturing!.tessParams, params);
  // The fallback meshing only the face the primary left without triangles: that face named when onPart sees it.
  const some = new FallbackTessellator(fake('a', '3', holed), fake('b', '4', sound));
  await some.init();
  const faces: unknown[] = [];
  await tessellateScene(sceneOf(), some, { ...opts, onPart: (_i, m) => faces.push(m?.facesFromFallback) });
  assert.deepEqual(faces, [[23]]);
  assert.deepEqual(tessellationParameters(t.info, opts), params);
  // Without deflections, the medium profile's (0.1 mm, 15 and 7.5 degrees); one backend's, without a fallback.
  assert.deepEqual(tessellationParameters(fake('k', '2', sound).info, { target: 'rendering', keepFailingFaces: true }),
    { primaryBackend: 'k', primaryBackendVersion: '2', target: 'rendering', deflectionLimitMillimeters: 0.1,
      surfaceAngleLimitDegrees: 15, edgeAngleLimitDegrees: 7.5, minTriCornerLimitDegrees: 10, keepFailingFaces: true });
  assert.deepEqual(TARGET_SLOTS, { rendering: 'meshForRendering', manufacturing: 'meshForManufacturing',
    analysis: 'meshForAnalysis' });
});

test('tessellateScene: the fallback\'s backends and faces; a face withheld; a failed part\'s slot cleared',
  async () => {
  const scene = sceneOf();
  const t = new FallbackTessellator(fake('a', '3', failed), fake('b', '4', sound));
  await t.init();
  await tessellateScene(scene, t, { target: 'rendering', forExport: true });
  const p = scene.parts[0]!, m = p.meshForRendering!;
  assert.deepEqual([m.tessParams!.primaryBackend, m.tessParams!.primaryBackendVersion, m.tessParams!.fallbackBackend,
    m.tessParams!.fallbackBackendVersion, m.facesFromFallback], ['a', '3', 'b', '4', 'all']);
  // A face in error under manufacturing (no triangles): withheld, said on the mesh.
  await tessellateScene(scene, fake('k', '1', holed), { target: 'manufacturing' });
  assert.deepEqual(p.meshForManufacturing!.withheldFaces, [23]);
  assert.equal('fallbackBackend' in p.meshForManufacturing!.tessParams!, false);
  // The part fails: its rendering slot and export slot cleared, its manufacturing one kept.
  const kept = p.meshForManufacturing;
  await tessellateScene(scene, fake('k', '1', failed), { target: 'rendering', forExport: true });
  assert.deepEqual([p.meshForRendering, p.meshForExport, p.meshForManufacturing === kept], [undefined, undefined,
    true]);
  // Without forExport, a failure leaves the export slot as it was.
  await tessellateScene(scene, fake('k', '1', sound), { target: 'rendering', forExport: true });
  const exported = p.meshForExport;
  await tessellateScene(scene, fake('k', '1', failed), { target: 'rendering' });
  assert.deepEqual([p.meshForRendering, p.meshForExport === exported], [undefined, true]);
});

/** A mesh of one triangle, as `provenance` says. */
const tri = (provenance?: Mesh['provenance']): Mesh => ({ origin: [0, 0, 0], positions: new Float32Array(9),
  indices: Uint32Array.of(0, 1, 2), faces: [{ source: null, start: 0, count: 3 }],
  ...(provenance ? { provenance } : {}),
  ...(provenance === 'tessellated' ? { tessParams: { primaryBackend: 'k', primaryBackendVersion: '1',
    target: 'rendering' as const, deflectionLimitMillimeters: 0.1, surfaceAngleLimitDegrees: 15,
    edgeAngleLimitDegrees: 7.5, minTriCornerLimitDegrees: 10, keepFailingFaces: false } } : {}) });

test('sceneProblems: tessParams on every tessellated mesh, maybe on a file mesh, on no other; a slot a tessellated '
  + 'mesh or a file mesh held', () => {
  const kinds = (p: Partial<Part>) => sceneProblems({ ...sceneOf(), parts: [{ ...sceneOf().parts[0]!, ...p }] })
    .map((x) => [x.kind, x.at]);
  const file = tri('file');
  assert.deepEqual(kinds({ meshesFromFile: [file], meshForRendering: file, meshForExport: tri('tessellated') }), []);
  assert.deepEqual(kinds({ meshForRendering: file }), [['slotMesh', 'parts[0].meshForRendering']]);
  assert.deepEqual(kinds({ meshForAnalysis: tri() }), [['slotMesh', 'parts[0].meshForAnalysis']]);
  // (Its parameters agree with its provenance: only the provenance is wrong.)
  assert.deepEqual(kinds({ meshesFromFile: [tri('tessellated')] }), [['fileMeshProvenance',
    'parts[0].meshesFromFile[0]']]);
  // (A file mesh with the parameters its file recorded, held in a slot too.)
  const recorded = { ...file, tessParams: tri('tessellated').tessParams };
  assert.deepEqual(kinds({ meshesFromFile: [recorded], meshForManufacturing: recorded }), []);
  assert.deepEqual(kinds({ meshesFromFile: [file], meshForAnalysis: { ...tri(), tessParams: recorded.tessParams } }),
    [['tessParams', 'parts[0].meshForAnalysis'], ['slotMesh', 'parts[0].meshForAnalysis']]);
  const bare = tri('tessellated');
  delete bare.tessParams;
  assert.deepEqual(kinds({ meshForManufacturing: bare }), [['tessParams', 'parts[0].meshForManufacturing']]);
});

test('scalePart: levels, file meshes and slots scaled, a mesh held in several places scaled once', () => {
  const file = tri('file'), made = tri('tessellated');
  file.positions.set([1, 0, 0, 0, 1, 0, 0, 0, 1]);
  const part: Part = { ...sceneOf().parts[0]!, lods: [{ mesh: made, from: 'tessellated' }, { mesh: file,
    from: 'source' }], meshesFromFile: [file], meshForRendering: made, meshForExport: file };
  scalePart(part, 25.4);
  assert.equal(part.meshForRendering, part.lods[0]!.mesh);
  assert.equal(part.meshForExport, part.lods[1]!.mesh);
  assert.equal(part.meshesFromFile![0], part.meshForExport);
  assert.notEqual(part.meshForExport, file);
  assert.deepEqual([...part.meshForExport!.positions.slice(0, 3)], [Math.fround(25.4), 0, 0]);
  assert.deepEqual(sceneProblems({ ...sceneOf(), parts: [part] }), []);
});

test('rigidPlacements: a mirrored part\'s copy has its levels, file meshes and slots mirrored together', () => {
  const file = tri('file'), made = tri('tessellated');
  file.positions.set([1, 0, 0, 0, 1, 0, 0, 0, 1]);
  const part: Part = { ...sceneOf().parts[0]!, lods: [{ mesh: made, from: 'tessellated' }, { mesh: file,
    from: 'source' }], meshesFromFile: [file], meshForRendering: made, meshForExport: file };
  delete part.brep;
  const mirror = Float64Array.of(-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1);
  const scene: Scene = { ...sceneOf(), parts: [part], rootParts: [{ part: 0, transform: mirror }] };
  rigidPlacements(scene);
  const copy = scene.parts[scene.rootParts![0]!.part]!;
  assert.ok(copy.stretched);
  assert.equal(copy.meshForRendering, copy.lods[0]!.mesh);
  assert.equal(copy.meshForExport, copy.lods[1]!.mesh);
  assert.equal(copy.meshesFromFile![0], copy.meshForExport);
  // (The stretch baked: a mirror, its axis rigidPart's choice, so the positions differ from the file's.)
  assert.notDeepEqual([...copy.meshForExport!.positions], [...file.positions]);
  assert.deepEqual(sceneProblems(scene), []);
});
