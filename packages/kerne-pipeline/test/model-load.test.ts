import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import v8 from 'node:v8';
import vm from 'node:vm';
import '../../cad-scene/test/host-modules.ts';
import type { Mesh, MeshedBy as FacesMeshedBy, Scene, TessellationRequest, TessellationResult, Tessellator }
  from '@ncotb/cad-scene';
import { cacheRunOf, chooseExportMeshes, countingFaces, defectsInError, edgeJobs, edgesOf, facesOf, fileBuffers,
  handOver, healIn, healingOfPart, isLent, LentError, loadModelIn, meshable, meshBuffers, meshModelIn,
  needModels, needsEdges, ownBuffers, postable, remeshModelIn, takeBack, type ModelEvent, type ModelInput }
  from '../src/model-load.ts';
import { importModel } from '@ncotb/importers';
import { OpenError } from '../src/open-error.ts';
import { isLentMesh, lendMesh } from '../src/mesh-lending.ts';
import type { PartModel } from '../src/part-model.ts';
import { CHECK, exportView, type FaceRecords, healFix, leafParts, NO_MESH_JUDGE, pruneView, setMeshJudge,
  viewDifferences }
  from '@ncotb/cad-scene';
import { threemf } from '@ncotb/3mf-export';
import { glb, gltfJson } from '@ncotb/gltf-export';
import { scene as fixture, plate, wire } from './fixtures.ts';
import { hasCode, MESH_PROFILES, PoolError } from '@ncotb/cad-scene';
import { defaultSettings, healingOf } from '../src/settings.ts';
import { analysisFor, BrepBuilder, openBrep, rowCount } from '@ncotb/cad-brep';
import { faceOutlines } from '@ncotb/cad-scene';

// (The fake pools' results come without records, so this thread records them, as the model worker does with
// cad-oracle as its judge: model-worker.ts. No test here reads a face's verdict, so no judge.)
setMeshJudge(NO_MESH_JUDGE);

const DEFAULT_SETTINGS = defaultSettings('coarse');

const step = path.resolve(import.meta.dirname,
  '../../../test_corpus/third_party/gkv311-opencascade-dataset/step/as1-oc-214-mat.stp');
const skip = fs.existsSync(step) ? false : 'corpus not fetched';
const stepInput = (): ModelInput => ({ format: 'step', bytes: new Uint8Array(fs.readFileSync(step)) });

/** The models a run's mesh and held events handed over, by part (the page's side of model-load.ts's handOver). */
const handed = (events: readonly ModelEvent[]): [number, PartModel][] => events.flatMap((e) =>
  e.type === 'mesh' || e.type === 'held' ? [[e.part, { model: e.model, ...(e.analysis ? { analysis: e.analysis }
    : {}) }] as [number, PartModel]] : []);

const firstFace = (data: Uint8Array) => {
  const d = openBrep(data);
  return rowCount(d, 'face') ? d.face.id[0]! : null;
};

/** A FallbackTessellator's backends, and its results' meshedBy: the fallback's whole, or some faces of it. */
const TWO = { primary: 'tess-kerne', fallback: 'smlib' };
const whole = (faces: number[]): FacesMeshedBy => ({ ...TWO, faces, whole: true });
const some = (faces: number[]): FacesMeshedBy => ({ ...TWO, faces });

/**
 * A stand-in tessellator: a triangle per request, its face the model's first, after `delay` ms; its pool's jobs (the
 * healing) run here, counted.
 */
function fake(delay = 0, name = 'fake', meshedBy: (FacesMeshedBy | undefined)[] = [],
  backends?: { primary: string; fallback: string }) {
  const requests: TessellationRequest[] = [];
  const runs: string[] = [];
  // (Each healed model's size, in the order the jobs went out.)
  const healed: number[] = [];
  // (Its jobs from the module each names: cad-heal's healing, cad-scene's tidying.)
  const pool = { run: async <T>(job: { module: string; export: string }, input: unknown,
    o: { onProgress?: (m: string) => void } = {}): Promise<T> => {
    runs.push(job.export);
    const model = (input as { model?: { buffer: ArrayBuffer } }).model;
    if (model && job.export === 'healJob') healed.push(model.buffer.byteLength);
    const mod = await import(job.module);
    return (mod as Record<string, (i: unknown, p: (m: string) => void) => Promise<T>>)[job.export]!(
      input, o.onProgress ?? (() => {}));
  } };
  const tess: Tessellator = {
    info: { name, ...(backends ? { backends } : {}), version: '1', license: 'MIT', formats: ['cad-brep'],
      supportsFaceIds: true, supportsEdges: true, supportsCurves: false },
    init: async () => {},
    dispose: () => {},
    tessellate: async (req): Promise<TessellationResult> => {
      const by = meshedBy[requests.length];
      requests.push(req);
      await new Promise((r) => setTimeout(r, delay));
      return { origin: req.origin ?? [0, 0, 0], positions: Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0),
        indices: Uint32Array.of(0, 1, 2), faces: [{ entityId: firstFace(req.data), start: 0, count: 3 }],
        splitOfBy: 'position', diagnostics: [], ...(by ? { meshedBy: by } : {}) };
    },
  };
  return { requests, runs, healed, tessellation: { get: async () => ({ tess, workers: 2, pool }),
    describe: () => ({ backend: 'fake 1', pools: 1 }) } };
}

test('postable: the B-rep\'s model and functions gone, the rest as it was; a structured clone takes it', () => {
  const model = new BrepBuilder().finish();
  const part = { name: 'p', brep: { model, outline: () => ({}) } };
  const mesh = { name: 'm' };
  const scene = { parts: [part, mesh], components: [], roots: [] } as unknown as Scene;
  const p = postable(scene);
  // (A brep part stays one: the page tells them by the brep's presence.)
  assert.deepEqual(Object.keys(p.parts[0]!.brep!).filter((k) => p.parts[0]!.brep![k as 'model'] !== undefined), []);
  assert.deepEqual(p.parts[1], mesh);
  assert.equal(scene.parts[0]!.brep!.model, model);
  assert.doesNotThrow(() => structuredClone(p));
  assert.throws(() => structuredClone(scene));
});

test('postable: a lent file mesh goes with its arrays, once, its slot the same mesh; the worker\'s keeps its '
  + 'stand-ins', () => {
  const [a, b] = [plate(), plate()];
  const s = fixture();
  s.parts[0] = { ...s.parts[0]!, brep: undefined, meshesFromFile: [a, b], meshForRendering: b };
  const arrays = lendMesh(b);
  const p = postable(s, new Map([[b, arrays]]));
  const q = p.parts[0]!;
  // (The worker's mesh as it was: lent; the posted one has the arrays, the slot that same object.)
  assert.ok(isLentMesh(b) && q.meshesFromFile![1] !== b);
  assert.equal(q.meshesFromFile![1]!.positions, arrays.positions);
  assert.equal(q.meshForRendering, q.meshesFromFile![1]);
  assert.equal(q.meshesFromFile![0], a);
  // A structured clone keeps the two one object.
  const c = structuredClone(p).parts[0]!;
  assert.equal(c.meshForRendering, c.meshesFromFile![1]);
  assert.throws(() => structuredClone(s));
});

test('loadModelIn: the input taken and its bytes collected before meshing; a source already taken refused',
  { skip }, async () => {
    v8.setFlagsFromString('--expose-gc');
    const gc = vm.runInNewContext('gc') as () => void;
    const source: { input?: ModelInput } = { input: stepInput() };
    const bytes = new WeakRef(source.input!.bytes);
    const { tessellation } = fake();
    const inner = (await tessellation.get()).tess;
    let freed: boolean | undefined;
    const tess = { ...inner, tessellate: async (req: TessellationRequest) => {
      if (freed === undefined) {
        for (let i = 0; i < 3 && bytes.deref(); i++) { await new Promise((r) => setTimeout(r, 0)); gc(); }
        freed = bytes.deref() === undefined;
      }
      return inner.tessellate(req);
    } };
    await loadModelIn(source, DEFAULT_SETTINGS, 2, { ...tessellation, get: async () => ({ tess, workers: 2,
      pool: { run: () => Promise.reject(new Error('no healing here')) } }) },
      () => {}, () => false);
    assert.equal(source.input, undefined);
    assert.equal(freed, true);
    await assert.rejects(loadModelIn(source, DEFAULT_SETTINGS, 2, tessellation, () => {}, () => false),
      /already taken/);
  });

test('meshable: placed brep parts only', () => {
  const s = fixture();
  assert.deepEqual(meshable(s), [0, 1]);
  // A third part, placed nowhere; a mesh part, placed.
  s.parts.push({ ...s.parts[0]!, name: 'spare' });
  // (No levels, the empty list the library reads while parts have them: cast, so this holds once they're gone.)
  s.parts.push({ name: 'tri', sources: [], properties: {}, origin: [0, 0, 0], lods: [] } as unknown as
    Scene['parts'][number]);
  s.components[1]!.parts.push({ part: 3, transform: s.components[1]!.parts[1]!.transform });
  assert.deepEqual(meshable(s), [0, 1]);
});

test("meshBuffers: each array's buffer once", () => {
  const shared = new ArrayBuffer(48);
  const m = { origin: [0, 0, 0] as [number, number, number], positions: new Float32Array(shared, 0, 6),
    normals: new Float32Array(shared, 24, 6), indices: Uint32Array.of(0, 1, 2), faces: [],
    points: Float32Array.of(1, 2, 3), defectEdgePositions: Float32Array.of(0, 0, 0, 1, 1, 1) };
  assert.deepEqual(meshBuffers(m), [shared, m.indices.buffer, m.points.buffer, m.defectEdgePositions.buffer]);
  assert.deepEqual(meshBuffers(undefined), []);
});

test("defectsInError: a mesh's defects dropped under a target that only warns of them (rendering), kept under the "
  + 'others and without one', () => {
  const m = { origin: [0, 0, 0] as [number, number, number], positions: new Float32Array(9),
    normals: new Float32Array(9), indices: Uint32Array.of(0, 1, 2), faces: [], defectFaces: [4],
    defectEdgePositions: Float32Array.of(0, 0, 0, 1, 0, 0) };
  const warned = defectsInError(m, 'rendering');
  assert.ok(!('defectFaces' in warned) && !('defectEdgePositions' in warned));
  assert.equal(warned.positions, m.positions);
  assert.deepEqual(m.defectFaces, [4], 'the mesh itself as it was');
  for (const t of ['manufacturing', 'analysis'] as const) assert.equal(defectsInError(m, t), m, String(t));
  const none = { ...m, defectFaces: undefined, defectEdgePositions: undefined };
  assert.equal(defectsInError(none, 'rendering'), none);
});

test('the order parts go out in: healed largest first, meshed largest first after the cached (none held by the fake)',
  { skip }, async () => {
    const { importStep } = await import('@ncotb/step-import');
    const { scene } = await importStep(fs.readFileSync(step));
    const fileOrder = meshable(scene).map((i) => scene.parts[i]!.brep!.model.buffer.byteLength);
    const largest = (sizes: number[]) => [...sizes].sort((a, b) => b - a);
    // (The file's order isn't already the largest first: the check would pass either way.)
    assert.notDeepEqual(fileOrder, largest(fileOrder));
    const meshed = fake();
    await loadModelIn({ input: stepInput() }, { ...DEFAULT_SETTINGS, heal: false }, 3, meshed.tessellation, () => {},
      () => false);
    const sizes = meshed.requests.map((r) => (r.data as { buffer: ArrayBuffer }).buffer.byteLength);
    assert.deepEqual(sizes, largest(fileOrder));
    // A part the tessellator holds (the cache would answer it) first, the smallest here, then the rest largest first.
    const held = fake(), small = Math.min(...fileOrder);
    const holding = { ...held.tessellation, get: async () => {
      const g = await held.tessellation.get();
      return { ...g, tess: { ...g.tess, holds: async (r: TessellationRequest) =>
        (r.data as { buffer: ArrayBuffer }).buffer.byteLength === small } };
    } };
    await loadModelIn({ input: stepInput() }, { ...DEFAULT_SETTINGS, heal: false }, 3, holding, () => {}, () => false);
    const heldSizes = held.requests.map((r) => (r.data as { buffer: ArrayBuffer }).buffer.byteLength);
    const smalls = fileOrder.filter((x) => x === small).length;
    assert.deepEqual(heldSizes, [...fileOrder.filter((x) => x === small), ...largest(fileOrder).slice(0, -smalls)]);
    const heals = fake();
    await loadModelIn({ input: stepInput() }, { ...DEFAULT_SETTINGS, heal: true }, 3, heals.tessellation, () => {},
      () => false);
    assert.deepEqual(heals.healed, largest(heals.healed));
    assert.equal(heals.healed.length, fileOrder.length);
  });

test("cacheRunOf: each cache's counts between two readings, by its place and backend; a cache new since, all its own",
  () => {
    const st = (hits: number, misses: number) => ({ hits, misses, errors: 0 });
    const run = (backend: string, hits: number, misses: number) => ({ backend, hits, misses });
    assert.deepEqual(cacheRunOf([{ backend: 'tess-kerne', stats: st(3, 1) }, { backend: 'smlib',
      stats: st(1, 0) }], [{ backend: 'tess-kerne', stats: st(5, 4) }, { backend: 'smlib', stats: st(1, 2) }]),
    [run('tess-kerne', 2, 3), run('smlib', 0, 2)]);
    assert.deepEqual(cacheRunOf([{ backend: 'occt', stats: st(3, 1) }], [{ backend: 'tess-kerne',
      stats: st(2, 7) }, { backend: 'smlib', stats: st(1, 1) }]),
    [run('tess-kerne', 2, 7), run('smlib', 1, 1)]);
  });

test("meshModelIn: the end's meshing has the caches' counts over this run alone (none without caches)", { skip },
  async () => {
    const st = (hits: number, misses: number) => ({ hits, misses, errors: 0 });
    let readings = 0;
    const base = fake().tessellation;
    const tessellation = { ...base, describe: () => ({ backend: 'fake 1', pools: 1, cache: st(0, 0),
      caches: [{ backend: 'fake', stats: readings++ === 0 ? st(7, 2) : st(9, 5) }] }) };
    const events: ModelEvent[] = [];
    await loadModelIn({ input: stepInput() }, DEFAULT_SETTINGS, 3, tessellation, (e) => { events.push(e); },
      () => false);
    const done = events.at(-1) as Extract<ModelEvent, { type: 'done' }>;
    assert.equal(readings, 2);
    assert.deepEqual(done.meshing?.cacheRun, [{ backend: 'fake', hits: 2, misses: 3 }]);
    assert.ok(!('caches' in done.meshing!), 'the readings themselves not sent');
  });

test('loadModelIn: the scene (postable), a mesh per placed brep part, then the end with what meshed it',
  { skip }, async () => {
    const { requests, tessellation } = fake();
    const events: ModelEvent[] = [];
    const transfers: ArrayBuffer[][] = [];
    const told: string[] = [];
    const order: string[] = [], healing: Extract<ModelEvent, { type: 'healing' | 'healed' }>[] = [];
    await loadModelIn({ input: stepInput() }, DEFAULT_SETTINGS, 3, tessellation, (e, t) => {
      if (e.type !== 'importing') order.push(e.type);
      if (e.type === 'importing') told.push(e.progress.phase);
      else if (e.type === 'healing' || e.type === 'healed') healing.push(e);
      else {
        // (The scene as the page gets it: a copy, as posting it makes one then.)
        events.push(e.type === 'scene' ? structuredClone(e) : e);
        transfers.push(t ?? []);
      }
    }, () => false);
    // The import's phases first, in order, before the scene (each told as it begins, and again only after
    // PROGRESS_MS within it: how often depends on the machine's speed); healing's told by its own events.
    assert.deepEqual([...new Set(told)], ['reading', 'structure', 'parts', 'assembly']);
    assert.deepEqual(events.map((e) => e.type), ['scene', ...requests.map(() => 'mesh'), 'done']);
    assert.equal(requests.length, 5);
    const scene = (events[0] as { scene: Scene }).scene;
    // Each mesh with its facts (tessellateScene's onPart sets them first): what made it, its records, its model.
    assert.ok(events.every((e) => e.type !== 'mesh' || (e.mesh?.provenance === 'tessellated'
      && e.mesh.tessParams?.target === 'rendering' && !!e.mesh.faceTriageRecords && !!e.mesh.sourceBrepHash)));
    // Healing's parts, every part with a model, as it begins; each healed (once), and meshed after it's healed; none
    // left as it ends.
    const brep = scene.parts.flatMap((p, i) => (p.brep ? [i] : []));
    assert.deepEqual(order.slice(0, 2), ['scene', 'healing']);
    assert.equal(order.at(-1), 'done');
    assert.deepEqual([...order.slice(2, -1)].sort(), [...brep.map(() => 'healed'), 'healing',
      ...requests.map(() => 'mesh')].sort());
    const healedAt = (part: number) => healing.findIndex((h) => h.type === 'healed' && h.part === part);
    assert.ok(brep.every((i) => healedAt(i) > 0));
    assert.deepEqual(healing[0], { type: 'healing', parts: brep });
    assert.deepEqual(healing.slice(1, -1).map((e) => (e as { part: number }).part).sort((a, b) => a - b), brep);
    assert.deepEqual(healing.at(-1), { type: 'healing', parts: [] });
    assert.doesNotThrow(() => structuredClone(scene));
    // Meshes with their buffers to transfer: positions, indices, and the faces' outlines (the fake's one face is the
    // representation's id, not one of the file's faces, so every face of the file counts as failed: outlined from
    // the file); a profile's deflections exactly (not through degrees).
    // (And the edges found from their triangles, as the fake backend gives none: its buffer too.)
    // (And each part's B-rep model's buffer, handed over to the page with its mesh: its own, to transfer; and its
    // analysis's, healing on by default.)
    assert.ok(transfers.slice(1, -2).every((t) => t.length === 6));
    const meshes = events.filter((e) => e.type === 'mesh') as Extract<ModelEvent, { type: 'mesh' }>[];
    assert.ok(meshes.every((e, k) => e.model.byteLength > 0 && transfers[k + 1]!.includes(e.model)));
    assert.equal(new Set(meshes.map((e) => e.model)).size, meshes.length);
    assert.ok(meshes.every((e) => e.foundEdges && e.foundEdges.length > 0));
    assert.ok(meshes.every((e) => e.mesh!.faceOutlines!.length > 0 && e.mesh!.faces.length > 1));
    assert.equal(requests[0]!.angularDeflection, MESH_PROFILES.coarse.angularDeflection);
    assert.equal(requests[0]!.edgeAngularDeflection, MESH_PROFILES.coarse.edgeAngularDeflection);
    // Custom: the settings' deflections, degrees to radians.
    const custom = fake();
    await loadModelIn({ input: stepInput() }, { ...DEFAULT_SETTINGS, profile: 'custom', angularDeflection: 10 }, 3,
      custom.tessellation, () => {}, () => false);
    assert.equal(custom.requests[0]!.angularDeflection, 10 * Math.PI / 180);
    // The edges' angle the settings' own, whatever the faces': not the default profile's, nor half the faces'.
    const edges = fake();
    await loadModelIn({ input: stepInput() }, { ...DEFAULT_SETTINGS, profile: 'custom', angularDeflection: 10,
      edgeAngularDeflection: 2 }, 3, edges.tessellation, () => {}, () => false);
    assert.equal(edges.requests[0]!.angularDeflection, 10 * Math.PI / 180);
    assert.equal(edges.requests[0]!.edgeAngularDeflection, 2 * Math.PI / 180);
    // The edges found as the source says: a weld tolerance past the parts' size makes every triangle one point.
    const welded: ModelEvent[] = [];
    await loadModelIn({ input: stepInput(), edges: { angle: 10, grid: 1e6 } }, DEFAULT_SETTINGS, 3, fake().tessellation,
      (e) => { welded.push(e); }, () => false);
    const weldedMeshes = welded.filter((e) => e.type === 'mesh') as Extract<ModelEvent, { type: 'mesh' }>[];
    assert.ok(weldedMeshes.length === 5 && weldedMeshes.every((e) => e.foundEdges?.length === 0));
    const done = events.at(-1) as Extract<ModelEvent, { type: 'done' }>;
    // (Healing's and meshing's times, and the faces: one a part here, none the fallback's, there being none.)
    const { healMs, meshMs, ...rest } = done.meshing!;
    assert.ok(healMs! >= 0 && meshMs! > 0, `${healMs} ${meshMs}`);
    assert.deepEqual(rest, { backend: 'fake 1', pools: 1, workers: 2, meshedBy: { primary: 'fake',
      parts: { primary: 5, fallback: 0, mixed: 0 } }, faces: 5, fallbackFaces: 0 });
    // A primary and a fallback: each part's by its level's meshedBy (the fallback's whole, some faces, none).
    const both: ModelEvent[] = [];
    await loadModelIn({ input: stepInput() }, DEFAULT_SETTINGS, 3, fake(0, 'tess-kerne+smlib', [whole([1]),
      some([1, 2]), some([3]), undefined, whole([4])], TWO).tessellation, (e) => { both.push(e); }, () => false);
    const bothDone = (both.at(-1) as Extract<ModelEvent, { type: 'done' }>).meshing;
    assert.deepEqual(bothDone?.meshedBy, { primary: 'tess-kerne', fallback: 'smlib',
      parts: { primary: 1, fallback: 2, mixed: 2 } });
    // (The fallback's faces: meshedBy's, 1 + 2 + 1 + 0 + 1.)
    assert.deepEqual([bothDone?.faces, bothDone?.fallbackFaces], [5, 5]);
    // The model's sphere: estimated in the scene event, made again from the meshes in the end's.
    assert.equal(scene.bounds?.from, 'estimated');
    assert.equal(done.bounds?.from, 'meshes');
  });

test('loadModelIn: cancelled, it stops: after the scene, or before meshing', { skip }, async () => {
  const bytes = stepInput();
  const { tessellation } = fake(20);
  const events: ModelEvent[] = [];
  let stop = false;
  const run = loadModelIn({ input: bytes }, DEFAULT_SETTINGS, 2, tessellation, (e) => {
    if (e.type !== 'importing' && e.type !== 'healing' && e.type !== 'healed') events.push(e);
    if (e.type === 'mesh') stop = true;
  }, () => stop);
  await run;
  assert.deepEqual(events.map((e) => e.type), ['scene', 'mesh']);
  const none: ModelEvent[] = [];
  await loadModelIn({ input: bytes }, DEFAULT_SETTINGS, 2, fake().tessellation, (e) => none.push(e), () => true);
  assert.deepEqual(none, []);
});

test('loadModelIn: a file with nothing to mesh ends at once', async () => {
  const bytes = { format: 'step' as const, bytes: new TextEncoder().encode('ISO-10303-21;\nHEADER;\n' +
    "FILE_DESCRIPTION((''),'2;1');\n" +
    "FILE_NAME('','',(''),(''),'','','');\nFILE_SCHEMA(('AUTOMOTIVE_DESIGN'));\nENDSEC;\nDATA;\nENDSEC;\n" +
    'END-ISO-10303-21;\n') };
  const events: ModelEvent[] = [];
  await loadModelIn({ input: bytes }, DEFAULT_SETTINGS, 2, fake().tessellation,
    (e) => e.type !== 'importing' && events.push(e), () => false);
  assert.deepEqual(events.map((e) => e.type), ['scene', 'done']);
});

test("loadModelIn: STEP's tessellated geometry read and shown, nothing meshed", async () => {
  // A triangle in a tessellated shell, the product's only representation.
  const text = `ISO-10303-21;HEADER;FILE_NAME('','',(''),(''),'','','');FILE_SCHEMA((
'AP242_MANAGED_MODEL_BASED_3D_ENGINEERING_MIM_LF { 1 0 10303 442 1 1 4 }'));ENDSEC;DATA;
#10=(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.));
#16=(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNIT_ASSIGNED_CONTEXT((#10))REPRESENTATION_CONTEXT('',''));
#1=APPLICATION_CONTEXT('');
#2=PRODUCT_CONTEXT('',#1,'mechanical');
#3=PRODUCT_DEFINITION_CONTEXT('part definition',#1,'design');
#200=PRODUCT('P','P','',(#2));
#201=PRODUCT_DEFINITION_FORMATION('','',#200);
#202=PRODUCT_DEFINITION('','',#201,#3);
#203=PRODUCT_DEFINITION_SHAPE('','',#202);
#100=COORDINATES_LIST('',3,((0.,0.,0.),(1.,0.,0.),(0.,1.,0.)));
#101=TRIANGULATED_FACE('',#100,3,(),$,(),((1,2,3)));
#102=TESSELLATED_SHELL('',(#101),$);
#103=TESSELLATED_SHAPE_REPRESENTATION('t',(#102),#16);
#205=SHAPE_DEFINITION_REPRESENTATION(#203,#103);
ENDSEC;END-ISO-10303-21;`;
  const input = { format: 'step' as const, bytes: new TextEncoder().encode(text) };
  const events: ModelEvent[] = [];
  const transfers: ArrayBuffer[][] = [];
  const { requests, tessellation } = fake();
  await loadModelIn({ input }, DEFAULT_SETTINGS, 2, tessellation, (e, t) => {
    if (e.type === 'importing') return;
    events.push(e);
    transfers.push(t ?? []);
  }, () => false);
  // The scene, the part drawing the file's mesh at once (no B-rep); then the mesh judged (its records told), the end.
  assert.deepEqual(events.map((e) => e.type), ['scene', 'files', 'done']);
  const scene = (events[0] as { scene: Scene }).scene;
  assert.deepEqual(scene.parts[0]!.meshForRendering!.faces.map((f) => f.source), [101]);
  assert.equal(scene.parts[0]!.meshForRendering, scene.parts[0]!.meshesFromFile![0]);
  // (Judged here first: copied to the page, not transferred.)
  assert.deepEqual(transfers[0], []);
  const files = events[1] as Extract<ModelEvent, { type: 'files' }>;
  assert.deepEqual([files.part, files.drawn], [0, 0]);
  assert.deepEqual([...files.meshes[0]!.faceTriageRecords!.entityId], [101]);
  assert.equal(requests.length, 0);
});

/** A scene read back, each part's export mesh its first file mesh: the export view draws export meshes only. */
function exportable(s: Scene): Scene {
  for (const p of s.parts) if (p.meshesFromFile?.[0]) p.meshForExport = p.meshesFromFile[0];
  return s;
}

test('importModel and loadModelIn: GLB, .gltf with its .bin, 3MF, the scene they were written from',
  async () => {
    // The fixture with meshes instead of B-rep (as the exporters take it), written with our extras.
    const s = fixture();
    s.parts = s.parts.map(({ brep: _, ...p }, i) => ({ ...p, meshForExport: i === 0 ? plate() : wire() }));
    const lines = { edges: true, curves: true };
    const view = exportView(s, lines);
    const sidecar = await gltfJson(s, view, 'model.bin', { extras: true, compression: 'none', hidden: 'extension' });
    const inputs: ModelInput[] = [
      { format: 'glb', bytes: (await glb(s, view, { extras: true, hidden: 'extension' })).bytes },
      { format: 'gltf', bytes: new TextEncoder().encode(sidecar.json), resources: { 'model.bin': sidecar.bin! } }];
    for (const input of inputs) {
      const back = await importModel(input);
      assert.deepEqual(viewDifferences({ scene: s, view: pruneView(view) }, { scene: back,
        view: exportView(exportable(back), lines) }, { tolerance: 1e-3 }), [], input.format);
      // Nothing to mesh: the scene, each part drawing its file's mesh at once; each mesh judged (the file has no
      // records: its buffers copied to the page, not transferred, as they're judged here), each part told; the end;
      // no tessellation asked for. The worker's meshes lent once judged.
      const { requests, runs, tessellation } = fake();
      const events: ModelEvent[] = [];
      const transfers: ArrayBuffer[][] = [];
      let worker: Scene | undefined;
      await loadModelIn({ input }, DEFAULT_SETTINGS, 2, tessellation, (e, t) => {
        events.push(e.type === 'scene' ? structuredClone(e) : e);
        transfers.push(t ?? []);
      }, () => false, {}, (k) => { worker = k; });
      // (Our files carry the plate's B-rep edges: none to find.)
      assert.deepEqual(events.map((e) => e.type), ['scene', 'files', 'files', 'done'], input.format);
      assert.equal(requests.length, 0);
      assert.deepEqual(runs.filter((r) => r === 'judgeMeshJob').length, 2);
      const scene = (events[0] as { scene: Scene }).scene;
      assert.ok(scene.parts.every((p) => p.meshesFromFile?.length === 1 && !p.brep
        && p.meshForRendering === p.meshesFromFile[0]), input.format);
      assert.deepEqual(transfers[0], []);
      assert.ok(fileBuffers(scene).length >= 2);
      const files = events.filter((e) => e.type === 'files') as Extract<ModelEvent, { type: 'files' }>[];
      assert.deepEqual(files.map((f) => [f.part, f.drawn, f.meshes.length]), [[0, 0, 1], [1, 0, 1]]);
      assert.ok(files.every((f) => f.meshes[0]!.faceTriageRecords && !f.foundEdges));
      assert.ok(worker!.parts.every((p) => isLentMesh(p.meshesFromFile![0]!)
        && p.meshesFromFile![0]!.faceTriageRecords), input.format);
    }
    // 3MF with our extras: the plate's triangles with their faces and colours (3MF has no lines, so not the wire),
    // nothing to mesh.
    const tm = threemf(s, view, { extras: true, nonManifold: 'surface', hidden: 'keep' }).chunks;
    const bytes = new Uint8Array(tm.reduce((n, c) => n + c.length, 0));
    tm.reduce((at, c) => { bytes.set(c, at); return at + c.length; }, 0);
    const back = await importModel({ format: '3mf', bytes });
    // (Without the wire, the subassembly holds the plate alone: a leaf, read as the plate placed, leafParts.)
    const held = { ...s, components: s.components.map((c) => ({ ...c, parts: c.parts.filter((r) =>
      s.parts[r.part]!.meshForExport!.indices.length > 0) })), overrides: [...s.overrides] };
    leafParts(held);
    const heldView = exportView(held, lines);
    assert.deepEqual(viewDifferences({ scene: held, view: pruneView(heldView) },
      { scene: back, view: exportView(exportable(back), lines) }, { lines: false }), []);
    const { requests, tessellation } = fake();
    const events: ModelEvent[] = [];
    const sent: ArrayBuffer[][] = [];
    let worker: Scene | undefined;
    await loadModelIn({ input: { format: '3mf', bytes } }, DEFAULT_SETTINGS, 2, tessellation, (e, t) => {
      // (The scene as the page gets it: a copy, as posting it makes one; its levels aren't transferred here.)
      events.push(e.type === 'scene' ? structuredClone(e) : e);
      sent.push(t ?? []);
    }, () => false, {}, (s) => { worker = s; });
    // 3MF has no lines: the plate's edges found from its triangles, after the scene, before the end, as its mesh is
    // judged; its buffers kept here for both (copied to the page, not transferred).
    const types = events.map((e) => e.type);
    assert.deepEqual([types[0], types.at(-1), types.slice(1, -1).sort()], ['scene', 'done', ['edges', 'files']]);
    assert.equal(requests.length, 0);
    const at = types.indexOf('edges');
    const found = events[at] as Extract<ModelEvent, { type: 'edges' }>;
    const sc = (events[0] as { scene: Scene }).scene;
    assert.ok(found.positions.length > 0 && sc.parts[found.part]!.meshForRendering!.indices.length > 0);
    assert.deepEqual(sent[0], []);
    assert.deepEqual(sent[at], [found.positions.buffer]);
    // Its edges found and its mesh judged, the worker's lent (its arrays the page's: their lengths kept), the
    // page's whole.
    const mine = worker!.parts[found.part]!.meshForRendering!;
    assert.ok(isLentMesh(mine) && mine.indices.length === sc.parts[found.part]!.meshForRendering!.indices.length);
    assert.throws(() => mine.indices[0]);
    assert.ok(sc.parts[found.part]!.meshForRendering!.indices[0]! >= 0);
    // A .gltf whose .bin isn't given: the importer says so.
    const missing = await importModel({ format: 'gltf', bytes: new TextEncoder().encode(sidecar.json) });
    assert.equal(missing.diagnostics[0]?.severity, 'error');
  });

test('edgesOf: on 1 um; edgeJobs: placed parts drawing a file mesh without edges', () => {
  // The two triangles of edges.test.ts, the shared edge's ends apart by d (mm): 0.4 um apart one vertex (4 segments),
  // 4 um apart two (6).
  const mesh = (d: number): Mesh => ({ origin: [0, 0, 0], faces: [], indices: Uint32Array.of(0, 1, 2, 3, 4, 5),
    positions: Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0, 1 + d, 0, 0, 1, 1, 0, d, 1, 0) });
  assert.equal(edgesOf(mesh(0.0004)).length / 6, 4);
  assert.equal(edgesOf(mesh(0.004)).length / 6, 6);
  assert.equal(needsEdges(mesh(0)), true);
  assert.equal(needsEdges({ ...mesh(0), edges: [{ source: 1, start: 0, count: 2, kind: 'shared' }] }), false);
  // The plate and a copy of it drawing file meshes without edges, the copy unplaced; the wire (no triangles); a B-rep
  // part drawing a file mesh; a part drawing a tessellated mesh (not the file's); one drawing under another target.
  const s = fixture();
  const file = (m: Mesh) => ({ meshesFromFile: [m], meshForRendering: m });
  const t = mesh(0);
  s.parts = [{ ...s.parts[0]!, brep: undefined, ...file(mesh(0)) }, { ...s.parts[1]!, brep: undefined,
    ...file(wire()) }, { ...s.parts[0]!, brep: undefined, ...file(mesh(0)) }, { ...s.parts[0]!, ...file(mesh(0)) },
  { ...s.parts[0]!, meshesFromFile: [mesh(0)], meshForRendering: t }, { ...s.parts[0]!, brep: undefined,
    meshesFromFile: [t], meshForAnalysis: t }];
  for (const part of [3, 4, 5]) s.components[1]!.parts.push({ part, transform: s.components[1]!.parts[0]!.transform });
  assert.deepEqual(edgeJobs(s, 'meshForRendering').map((j) => j.part), [0, 3]);
  assert.deepEqual(edgeJobs(s, 'meshForAnalysis').map((j) => j.part), [5]);
  assert.deepEqual(edgeJobs(s, 'meshForRendering', [3, 4]).map((j) => j.part), [3]);
  // With edges of its own: none.
  s.parts[0]!.meshForRendering = s.parts[0]!.meshesFromFile![0] = { ...mesh(0), edges: [{ source: 1, start: 0,
    count: 2, kind: 'shared' }] };
  assert.deepEqual(edgeJobs(s, 'meshForRendering').map((j) => j.part), [3]);
});

test('loadModelIn: keep has the scene, its meshes in its parts\' slots once meshed (to export), lent', { skip },
  async () => {
  const { tessellation } = fake();
  let kept: Scene | undefined;
  await loadModelIn({ input: stepInput() }, DEFAULT_SETTINGS, 2, tessellation, () => {}, () => false, {},
    (s) => { kept = s; });
  assert.ok(kept);
  const meshed = kept!.parts.filter((p) => p.brep && p.meshForRendering?.provenance === 'tessellated'
    && isLentMesh(p.meshForRendering));
  assert.equal(meshed.length, kept!.parts.filter((p) => p.brep).length);
});

test('meshModelIn: the scene kept by a load meshed again (Mesh again): a mesh per placed brep part and the end, '
  + 'no scene or import', { skip }, async () => {
  let kept: Scene | undefined;
  const loaded: ModelEvent[] = [];
  await loadModelIn({ input: stepInput() }, DEFAULT_SETTINGS, 3, fake().tessellation, (e) => loaded.push(e),
    () => false, {}, (scene) => { kept = scene; });
  // Every placed part's model with the page once meshed: meshing again needs them back first.
  assert.ok(meshable(kept!).every((i) => isLent(kept!, i)));
  await assert.rejects(remeshModelIn(kept!, DEFAULT_SETTINGS, 3, fake().tessellation, () => {}, () => false),
    /B-rep models are with the page/);
  takeBack(kept!, handed(loaded));
  assert.ok(meshable(kept!).every((i) => !isLent(kept!, i)));
  // (This time each part's the fallback's: told by this meshing's level, not the first's.)
  const { requests, tessellation } = fake(0, 'tess-kerne+smlib', Array.from({ length: 5 }, () => whole([1])), TWO);
  const events: ModelEvent[] = [];
  const settings = { ...DEFAULT_SETTINGS, profile: 'custom' as const, angularDeflection: 10 };
  await remeshModelIn(kept!, settings, 3, tessellation, (e) => events.push(e), () => false);
  takeBack(kept!, handed(events));
  assert.deepEqual((events.at(-1) as Extract<ModelEvent, { type: 'done' }>).meshing?.meshedBy?.parts,
    { primary: 0, fallback: 5, mixed: 0 });
  // The slots each part keeps told first (a B-rep part's, none: meshed again), then the meshes.
  assert.deepEqual(events.map((e) => e.type), ['slots', ...requests.map(() => 'mesh'), 'done']);
  assert.ok((events[0] as Extract<ModelEvent, { type: 'slots' }>).slots.every(([, k]) => k.length === 0));
  assert.equal(requests.length, 5);
  assert.equal(requests[0]!.angularDeflection, 10 * Math.PI / 180);
  // Each part's slot this meshing's mesh (lent), the first's gone.
  assert.ok(meshable(kept!).every((i) => kept!.parts[i]!.meshForRendering?.tessParams?.surfaceAngleLimitDegrees
    === 10 && isLentMesh(kept!.parts[i]!.meshForRendering!)));
  // The end only after `before`: here done 50 ms after the last mesh (meshModelIn, the slots emptied first).
  for (const i of meshable(kept!)) delete kept!.parts[i]!.meshForRendering;
  let release!: () => void;
  const order: string[] = [];
  const more: ModelEvent[] = [];
  await meshModelIn(kept!, settings, 3, fake().tessellation, (e) => {
    more.push(e);
    order.push(e.type);
    if (order.filter((t) => t === 'mesh').length === 5 && e.type === 'mesh') setTimeout(release, 50);
  }, () => false, new Promise<void>((r) => { release = () => { order.push('before'); r(); }; }));
  assert.deepEqual(order.slice(-2), ['before', 'done']);
  takeBack(kept!, handed(more));
  // Cancelled at once: nothing, the models kept here.
  const none: ModelEvent[] = [];
  await remeshModelIn(kept!, settings, 3, fake().tessellation, (e) => none.push(e), () => true);
  assert.deepEqual(none, []);
  assert.ok(meshable(kept!).every((i) => !isLent(kept!, i)));
});

test('handOver and takeBack: one copy, moved; the stand-in throws on any use; the model taken back readable; parts '
  + 'sharing a buffer given their own', { skip }, async () => {
  const scene = await importModel(stepInput(), { step: { heal: { heal: false } } });
  const part = meshable(scene)[0]!, brep = scene.parts[part]!.brep!;
  const before = [...new Uint8Array(brep.model.buffer)].join();
  const o = { linearDeflection: 0.5, angularDeflection: 0.5 };
  const outlined = (s: Scene, i = part) => faceOutlines(s.parts[i]!.brep!.model, s.parts[i]!.origin, o);
  const want = outlined(scene).outlines.length;
  assert.ok(want > 0);
  const held = handOver(scene, part);
  // (As imported, not healed: no analysis.)
  assert.deepEqual(Object.keys(held), ['model']);
  assert.ok(isLent(scene, part));
  assert.throws(() => brep.model.face, (e) => e instanceof LentError && e.code === 'lent' && e.parts[0] === part
    && e.key === 'face');
  assert.throws(() => handOver(scene, part), (e) => e instanceof LentError && e.code === 'alreadyLent'
    && e.parts[0] === part);
  assert.throws(() => needModels(scene, meshable(scene)), (e) => e instanceof LentError && e.code === 'modelsLent'
    && e.parts.join() === `${part}`);
  assert.doesNotThrow(() => needModels(scene, meshable(scene).filter((i) => i !== part)));
  // Back: the same bytes, readable (outlined) again.
  // (An analysis it didn't lend refused, nothing taken back.)
  assert.throws(() => takeBack(scene, [[part, { ...held, analysis: new ArrayBuffer(8) }]]),
    (e) => e instanceof LentError && e.code === 'analysisNotLent' && e.parts[0] === part);
  assert.ok(isLent(scene, part));
  takeBack(scene, [[part, held]]);
  assert.ok(!isLent(scene, part));
  assert.equal([...new Uint8Array(scene.parts[part]!.brep!.model.buffer)].join(), before);
  assert.equal(outlined(scene).outlines.length, want);
  assert.throws(() => takeBack(scene, [[part, held]]), (e) => e instanceof LentError && e.code === 'notLent');
  // Two parts on one buffer: the second given a copy (a transfer would detach both), readable.
  const other = scene.parts.findIndex((p, i) => i !== part && p.brep);
  scene.parts[other]!.brep!.model = scene.parts[part]!.brep!.model;
  ownBuffers(scene);
  const [a, b] = [part, other].map((i) => scene.parts[i]!.brep!.model.buffer);
  assert.notEqual(a, b);
  assert.equal([...new Uint8Array(b!)].join(), before);
  assert.ok(outlined(scene, other).outlines.length > 0);
});

const healInput = async (): Promise<ModelInput> => {
  const { healTestScene, stepOf } = await import('../../cad-heal/test/scene.ts');
  return { format: 'step', bytes: stepOf(healTestScene()) };
};
// (Healing's diagnostics: the fix each is said by, else its code.)
const healingSaid = (d: { code?: string; data?: unknown }[]) =>
  d.flatMap((x) => x.code?.startsWith('heal.') ? [healFix(x) ?? x.code] : []);

test('loadModelIn with heal on: the scene first, then healing in the pool (its phase told), the healed models meshed '
  + 'and kept, healing\'s diagnostics with the end', async () => {
  const { requests, runs, tessellation } = fake();
  const events: ModelEvent[] = [];
  // (Each mesh event's transfer list.)
  const transfers: ArrayBuffer[][] = [];
  let kept: Scene | undefined;
  await loadModelIn({ input: await healInput() }, { ...DEFAULT_SETTINGS, heal: true }, 3, tessellation,
    (e, t) => {
      events.push(e);
      if (e.type === 'mesh') transfers.push(t ?? []);
    }, () => false, {}, (s) => { kept = s; });
  // (Each part meshed once it's healed, while others may still heal.)
  const types = events.map((e) => e.type === 'importing' ? e.progress.phase : e.type);
  const scene = types.indexOf('scene');
  assert.ok(scene >= 0 && scene < types.indexOf('healing') && types.indexOf('healing') < types.indexOf('mesh'),
    types.join());
  for (const e of events) {
    if (e.type !== 'mesh') continue;
    const at = events.indexOf(e);
    assert.ok(events.findIndex((h) => h.type === 'healed' && h.part === e.part) < at, `part ${e.part} healed first`);
  }
  assert.equal(events.filter((e) => e.type === 'healed').length, 4);
  assert.deepEqual(runs.filter((r) => r === 'healJob'), ['healJob', 'healJob', 'healJob', 'healJob']);
  // The scene event's diagnostics have none of healing's; the end's do.
  assert.deepEqual(healingSaid((events[types.indexOf('scene')] as { scene: Scene }).scene.diagnostics), []);
  const done = events.at(-1) as Extract<ModelEvent, { type: 'done' }>;
  assert.ok(healingSaid(done.diagnostics).includes('strayPole'));
  // What's meshed and kept is healed: every part with an analysis, the meshes from the healed models' bytes.
  assert.ok(kept!.parts.every((p) => p.brep!.analysis));
  const data = new Set(requests.map((r) => r.data.length));
  // Each analysis handed over with its model, both transferred; stand-ins left for both.
  const meshes = events.filter((e) => e.type === 'mesh') as Extract<ModelEvent, { type: 'mesh' }>[];
  assert.equal(meshes.length, 4);
  assert.ok(meshes.every((e, k) => e.analysis && transfers[k]!.includes(e.analysis)
    && transfers[k]!.includes(e.model)));
  const analyses = meshes.map((e) => [...new Uint8Array(e.analysis!)].join());
  for (const p of kept!.parts) {
    assert.throws(() => p.brep!.analysis!.edge, (e) => e instanceof LentError && e.code === 'lent' && e.key === 'edge');
  }
  // An analysis that doesn't come back with its model refused, nothing taken back.
  const back = handed(events);
  assert.throws(() => takeBack(kept!, [...back.slice(0, -1), [back.at(-1)![0], { model: back.at(-1)![1].model }]]),
    (e) => e instanceof LentError && e.code === 'analysisMissing');
  assert.ok(meshable(kept!).every((i) => isLent(kept!, i)));
  takeBack(kept!, back);
  for (const p of kept!.parts) assert.ok(data.has(new Uint8Array(p.brep!.model.buffer).length));
  // Back: the same bytes, each still its model's (by its hash).
  for (const [k, [part]] of back.entries()) {
    const brep = kept!.parts[part]!.brep!;
    assert.equal([...new Uint8Array(brep.analysis!.buffer)].join(), analyses[k]);
    await analysisFor(brep.model, brep.analysis!);
  }
});

test('meshModelIn (Mesh again) with other healing: as imported, healed as asked; healed the same again: kept; off: '
  + 'kept as healed, its healing\'s diagnostics; healed otherwise, or cancelled partway: healed again in place as '
  + 'it is',
  async () => {
  const off = { ...DEFAULT_SETTINGS, heal: false };
  // (Each run's models taken back after it, as the page lends them for the next.)
  const load = async () => {
    let kept: Scene | undefined;
    const events: ModelEvent[] = [];
    await loadModelIn({ input: await healInput() }, off, 3, fake().tessellation, (e) => events.push(e), () => false,
      {}, (s) => { kept = s; });
    takeBack(kept!, handed(events));
    return kept!;
  };
  // (Healing's events, the last run's: the parts still to heal as it begins, each healed, none as it ends.)
  let heals: string[] = [];
  const again = async (scene: Scene, settings: typeof off, cancelled = () => false,
    told: (e: ModelEvent) => void = () => {}) => {
    const f = fake(), events: ModelEvent[] = [];
    await remeshModelIn(scene, settings, 3, f.tessellation, (e) => (events.push(e), told(e)), cancelled);
    heals = events.flatMap((e) => e.type === 'healing' ? [`healing ${e.parts.length}`]
      : e.type === 'healed' ? ['healed'] : []);
    takeBack(scene, handed(events));
    const done = events.find((e) => e.type === 'done') as Extract<ModelEvent, { type: 'done' }> | undefined;
    return { runs: f.runs.filter((r) => r === 'healJob').length, said: done ? healingSaid(done.diagnostics)
      : undefined };
  };
  const on = { ...off, heal: true };
  const bytes = (m: { buffer: ArrayBuffer }) => [...new Uint8Array(m.buffer)].join();
  const kept = await load();
  const imported = kept.parts.map((p) => bytes(p.brep!.model));
  // As imported again: nothing healed, nothing run.
  assert.deepEqual(await again(kept, off), { runs: 0, said: [] });
  assert.deepEqual(heals, [], 'nothing healed, nothing said');
  const a = await again(kept, on);
  assert.equal(a.runs, 4);
  assert.deepEqual(heals, ['healing 4', 'healed', 'healed', 'healed', 'healed', 'healing 0']);
  assert.ok(a.said!.includes('strayPole'));
  const stray = kept.parts.findIndex((p) => p.name === 'stray'), healed = bytes(kept.parts[stray]!.brep!.model);
  assert.notEqual(healed, imported[stray]);
  // The same healing again: kept, the same diagnostics, nothing run.
  assert.deepEqual(await again(kept, on), { runs: 0, said: a.said });
  assert.deepEqual(heals, []);
  assert.equal(bytes(kept.parts[stray]!.brep!.model), healed);
  const healedBytes = kept.parts.map((p) => bytes(p.brep!.model));
  // Off: nothing run, each part as healed, the healing it had still said.
  assert.deepEqual(await again(kept, off), { runs: 0, said: a.said });
  assert.deepEqual(heals, []);
  assert.deepEqual(kept.parts.map((p) => bytes(p.brep!.model)), healedBytes, 'off: as healed');
  // On again as it was: kept, nothing run.
  assert.deepEqual(await again(kept, on), { runs: 0, said: a.said });
  assert.deepEqual(kept.parts.map((p) => bytes(p.brep!.model)), healedBytes, 'on again: as healed');
  // A fix off: the healed models healed again as they are, the pole the first healing moved not found again.
  const noPole = await again(kept, { ...on, healFixes: { ...on.healFixes, pcurveReplace: false } });
  assert.equal(noPole.runs, 4);
  assert.deepEqual(heals, ['healing 4', 'healed', 'healed', 'healed', 'healed', 'healing 0']);
  assert.ok(!noPole.said!.includes('strayPole'), noPole.said!.join());
  assert.notEqual(bytes(kept.parts[stray]!.brep!.model), imported[stray]!, 'the pole still moved');
  // On again: healed again as it is (nothing restored), the pole still not found.
  const back = await again(kept, on);
  assert.equal(back.runs, 4);
  assert.ok(!back.said!.includes('strayPole'), back.said!.join());
  assert.notEqual(bytes(kept.parts[stray]!.brep!.model), imported[stray]!, 'the pole still moved');
  // Cancelled while healing (once a part is healed): part healed; healed again as asked from there, in place.
  const fresh = await load();
  let cut = false;
  assert.deepEqual(await again(fresh, on, () => cut, (e) => { if (e.type === 'healed') cut = true; }),
    { runs: 4, said: undefined });
  await again(fresh, on);
  assert.deepEqual(fresh.parts.map((p) => bytes(p.brep!.model)), healedBytes, 'healed as asked after the cancel');
});

/** Records like `r` (a tessellation's, every face of its model), every face meshed and measured, well within. */
function qualifying(r: FaceRecords): FaceRecords {
  const c = Object.fromEntries(Object.entries(r).map(([k, v]) => [k, ArrayBuffer.isView(v)
    ? (v as unknown as Uint8Array).slice() : v])) as unknown as FaceRecords;
  c.triangles.fill(1);
  c.deflectionCheck.fill(CHECK.measured);
  c.surfaceAngleCheck.fill(CHECK.measured);
  c.maxSurfaceDeflectionMillimeters.fill(0.001);
  c.maxSurfaceAngleDeviationDegrees.fill(1);
  return c;
}

test('meshModelIn: every B-rep part healed first; then a part\'s file meshes judged against its healed model where '
  + 'they\'ve no records, and its mesh chosen (files): one chosen measured and handed back (held), not meshed; one '
  + 'whose meshes don\'t qualify meshed with the parts without file meshes', async () => {
  let kept: Scene | undefined;
  const loaded: ModelEvent[] = [];
  await loadModelIn({ input: await healInput() }, { ...DEFAULT_SETTINGS, heal: false }, 3, fake().tessellation,
    (e) => loaded.push(e), () => false, {}, (sc) => { kept = sc; });
  takeBack(kept!, handed(loaded));
  const s = kept!, box = s.parts.findIndex((p) => p.name === 'box'), cyl = s.parts.findIndex((p) => p.name
    === 'cylinder');
  // The box with a file mesh whose records (the file's) qualify; the cylinder with one without records (the fake
  // judge measures nothing: it won't qualify).
  const good: Mesh = { ...plate(), provenance: 'file', faceTriageRecords: qualifying(
    s.parts[box]!.meshForRendering!.faceTriageRecords!) };
  const bad: Mesh = { ...plate(), provenance: 'file' };
  s.parts[box]!.meshesFromFile = [good];
  s.parts[cyl]!.meshesFromFile = [bad];
  delete s.parts[box]!.measures;
  for (const p of s.parts) delete p.meshForRendering;
  const f = fake(), events: ModelEvent[] = [];
  await meshModelIn(s, { ...DEFAULT_SETTINGS, heal: true }, 3, f.tessellation, (e) => events.push(e), () => false);
  // Every part healed, the box too.
  const healing = events.find((e) => e.type === 'healing') as Extract<ModelEvent, { type: 'healing' }>;
  assert.equal(healing.parts.length, s.parts.length);
  assert.equal(f.runs.filter((r) => r === 'healJob').length, s.parts.length);
  // Each told once healed: the box's chosen, the cylinder's (judged now) not; only it judged.
  const files = events.filter((e) => e.type === 'files') as Extract<ModelEvent, { type: 'files' }>[];
  assert.deepEqual(files.map((e) => [e.part, e.drawn]).sort(), [[box, 0], [cyl, undefined]].sort());
  assert.ok(files.every((e) => events.findIndex((h) => h.type === 'healed' && h.part === e.part) < events.indexOf(e)));
  assert.equal(f.runs.filter((r) => r === 'judgeMeshJob').length, 1);
  assert.ok(bad.faceTriageRecords);
  // The box measured and held; every other part meshed, the cylinder included.
  const held = events.filter((e) => e.type === 'held') as Extract<ModelEvent, { type: 'held' }>[];
  assert.deepEqual(held.map((e) => e.part), [box]);
  assert.ok(held[0]!.measures?.sourceBrepHash);
  assert.equal(f.runs.filter((r) => r === 'measureJob').length, 1);
  assert.deepEqual(events.filter((e) => e.type === 'mesh').map((e) => (e as { part: number }).part).sort(),
    s.parts.flatMap((_, i) => (i === box ? [] : [i])));
  assert.equal(s.parts[box]!.meshForRendering, good);
  assert.equal(s.parts[cyl]!.meshForRendering?.provenance, 'tessellated');
  // Mesh again at another deflection, the cylinder's file mesh borrowed: judged again (its deflection's changed) and
  // given back with its files event (lent here again); the box's (the file's records) not.
  takeBack(s, handed(events));
  const g = fake(), more: ModelEvent[] = [];
  const other = { ...DEFAULT_SETTINGS, heal: true, profile: 'custom' as const, linearDeflection: 0.02 };
  await remeshModelIn(s, other, 3, g.tessellation, (e) => more.push(e), () => false, undefined, new Set([bad]));
  assert.equal(g.runs.filter((r) => r === 'judgeMeshJob').length, 1);
  const back = (more.find((e) => e.type === 'files' && e.part === cyl) as Extract<ModelEvent, { type: 'files' }>)
    .back!;
  assert.deepEqual(back.map(([p, k]) => [p, k]), [[cyl, 'f0']]);
  assert.ok(isLentMesh(bad) && back[0]![2].positions!.length > 0);
  // (Not judged again for the healing: it's the one it was judged under.)
  assert.ok(!more.some((e) => e.type === 'healing' && e.parts.length));
  // Again elsewhere, its arrays not borrowed: its records kept, not judged.
  takeBack(s, handed(more));
  const h = fake(), last: ModelEvent[] = [];
  await remeshModelIn(s, { ...other, linearDeflection: 0.03 }, 3, h.tessellation, (e) => last.push(e), () => false);
  assert.equal(h.runs.filter((r) => r === 'judgeMeshJob').length, 0);
  assert.equal(h.runs.filter((r) => r === 'measureJob').length, 0);
  // Healed otherwise: the box (its file mesh chosen again) measured again, on its model healed now.
  takeBack(s, handed(last));
  const k = fake(), relit: ModelEvent[] = [];
  await remeshModelIn(s, { ...other, healFixes: { ...other.healFixes, pcurveReplace: !other.healFixes.pcurveReplace } },
    3, k.tessellation, (e) => relit.push(e), () => false);
  assert.equal(s.parts[box]!.meshForRendering, good);
  assert.equal(k.runs.filter((r) => r === 'measureJob').length, 1);
});

test('remeshModelIn: the keep rule: each part\'s drawn mesh kept while it was made with exactly the settings\' '
  + 'parameters from the model the part has (held, nothing meshed); other parameters or another healing, meshed again',
{ skip }, async () => {
  let kept: Scene | undefined;
  const loaded: ModelEvent[] = [];
  await loadModelIn({ input: stepInput() }, DEFAULT_SETTINGS, 3, fake().tessellation, (e) => loaded.push(e),
    () => false, {}, (sc) => { kept = sc; });
  takeBack(kept!, handed(loaded));
  const s = kept!, brep = meshable(s), drawn = brep.map((i) => s.parts[i]!.meshForRendering);
  const again = async (settings: typeof DEFAULT_SETTINGS) => {
    const f = fake(), events: ModelEvent[] = [];
    await remeshModelIn(s, settings, 3, f.tessellation, (e) => events.push(e), () => false);
    takeBack(s, handed(events));
    return { f, events };
  };
  const same = await again(DEFAULT_SETTINGS);
  assert.equal(same.f.requests.length, 0);
  assert.deepEqual(same.events.filter((e) => e.type === 'held').map((e) => (e as { part: number }).part).sort(),
    [...brep].sort());
  const slots = (same.events[0] as Extract<ModelEvent, { type: 'slots' }>).slots;
  assert.ok(brep.every((i) => slots.find(([p]) => p === i)?.[1].join() === 'meshForRendering'));
  assert.deepEqual(brep.map((i) => s.parts[i]!.meshForRendering), drawn);
  // Thin meshes by default (the fake's triangle, 1 mm across, on its grid under rendering); positions asked as
  // floats: none kept, made so; asked so again: kept; thin again: none kept.
  assert.ok(drawn.every((m) => m?.quantizedPositions && !m.positions));
  const floats = { ...DEFAULT_SETTINGS, quantizePositions: false };
  assert.equal((await again(floats)).f.requests.length, brep.length);
  assert.ok(brep.every((i) => s.parts[i]!.meshForRendering?.positions && !s.parts[i]!.meshForRendering
    ?.quantizedPositions));
  assert.equal((await again(floats)).f.requests.length, 0);
  assert.equal((await again(DEFAULT_SETTINGS)).f.requests.length, brep.length);
  assert.ok(brep.every((i) => s.parts[i]!.meshForRendering?.quantizedPositions));
  // Another deflection: none kept.
  const finer = await again({ ...DEFAULT_SETTINGS, profile: 'custom', linearDeflection: 0.02 });
  assert.equal(finer.f.requests.length, brep.length);
  assert.ok(brep.every((i) => s.parts[i]!.meshForRendering !== drawn[brep.indexOf(i)]));
  // Another target: its slot drawn, made; the one drawn before dropped (the page keeps only what it draws).
  const made = await again({ ...DEFAULT_SETTINGS, target: 'manufacturing' });
  assert.equal(made.f.requests.length, brep.length);
  assert.ok(brep.every((i) => !s.parts[i]!.meshForRendering && !!s.parts[i]!.meshForManufacturing));
  const told = (made.events[0] as Extract<ModelEvent, { type: 'slots' }>).slots;
  assert.ok(brep.every((i) => told.find(([p]) => p === i)?.[1].length === 0));
  await again({ ...DEFAULT_SETTINGS, profile: 'custom', linearDeflection: 0.02 });
  // Back to those just made: kept; other healing: meshed again (healed first).
  const custom = { ...DEFAULT_SETTINGS, profile: 'custom' as const, linearDeflection: 0.02 };
  assert.equal((await again(custom)).f.requests.length, 0);
  const healed = await again({ ...custom, heal: true, healFixes: { ...custom.healFixes, pcurveReplace:
    !custom.healFixes.pcurveReplace } });
  assert.equal(healed.f.requests.length, brep.length);
});

test('chooseExportMeshes: a slot\'s mesh that meets the export\'s meshing, else one tessellated so for the export '
  + 'alone (the part\'s slot, levels, measures and the scene\'s bounds as they were), progress told', { skip },
async () => {
  let kept: Scene | undefined;
  const loaded: ModelEvent[] = [];
  await loadModelIn({ input: stepInput() }, DEFAULT_SETTINGS, 3, fake().tessellation, (e) => loaded.push(e),
    () => false, {}, (sc) => { kept = sc; });
  takeBack(kept!, handed(loaded));
  const s = kept!, brep = meshable(s);
  // (The worker's meshes' arrays borrowed back, as an export does.)
  const drawn = brep.map((i) => s.parts[i]!.meshForRendering!);
  // (A part's levels, while parts have them.)
  const levels = (p: Scene['parts'][number]) => (p as { lods?: { mesh: unknown }[] }).lods?.map((l) => l.mesh);
  const before = brep.map((i) => ({ lods: levels(s.parts[i]!), measures: s.parts[i]!.measures }));
  const bounds = s.bounds;
  // The fake's records measure nothing (no judge here): no slot's mesh proves it meets a target, so every part is
  // meshed for the export, under its meshing (another target and deflection).
  const f = fake(), told: [number, number][] = [];
  const settings = { ...DEFAULT_SETTINGS, target: 'manufacturing' as const, profile: 'custom' as const,
    linearDeflection: 0.02 };
  const r = await chooseExportMeshes(s, settings, 3, f.tessellation, (d, t) => told.push([d, t]));
  assert.equal(f.requests.length, brep.length);
  assert.ok(f.requests.every((q) => q.linearDeflection === 0.02));
  assert.deepEqual(told.map(([d]) => d), brep.map((_, k) => k + 1));
  assert.ok(told.every(([, t]) => t === brep.length));
  assert.deepEqual([...r.meshes.keys()].sort(), [...brep].sort());
  assert.ok([...r.meshes.values()].every((m) => m.tessParams?.target === 'manufacturing'
    && m.tessParams.deflectionLimitMillimeters === 0.02));
  // (On no grid: positions are quantized under the rendering target alone.)
  assert.ok([...r.meshes.values()].every((m) => m.positions && !m.quantizedPositions));
  // Only the export holds them: each part's slots, levels, measures and the bounds as they were.
  brep.forEach((i, k) => {
    const p = s.parts[i]!;
    assert.equal(p.meshForRendering, drawn[k]);
    assert.ok(!p.meshForManufacturing && !p.meshForExport);
    assert.deepEqual(levels(p), before[k]!.lods);
    assert.equal(p.measures, before[k]!.measures);
  });
  assert.equal(s.bounds, bounds);
  // A slot's mesh whose records prove it meets the meshing (every face meshed and measured, within it), made no
  // looser: taken, nothing meshed.
  for (const m of drawn) {
    const rec = m.faceTriageRecords!;
    // (The fake meshes one face a part: the others' rows as if each had triangles too.)
    rec.triangles.fill(1);
    rec.deflectionCheck.fill(CHECK.measured);
    rec.surfaceAngleCheck.fill(CHECK.measured);
    rec.maxSurfaceDeflectionMillimeters.fill(0.001);
    rec.maxSurfaceAngleDeviationDegrees.fill(1);
  }
  const g = fake();
  const same = await chooseExportMeshes(s, DEFAULT_SETTINGS, 3, g.tessellation);
  assert.equal(g.requests.length, 0);
  assert.deepEqual(brep.map((i) => same.meshes.get(i)), drawn);
  // Floats asked of the export: the slots' meshes, on their grids, not taken; meshed again.
  assert.ok(drawn.every((m) => m.quantizedPositions));
  const floats = fake();
  const plain = await chooseExportMeshes(s, { ...DEFAULT_SETTINGS, quantizePositions: false }, 3, floats.tessellation);
  assert.equal(floats.requests.length, brep.length);
  assert.ok([...plain.meshes.values()].every((m) => m.positions && !m.quantizedPositions));
  // Finer asked than the slot's meshes were made with: meshed again.
  const h = fake();
  await chooseExportMeshes(s, { ...DEFAULT_SETTINGS, profile: 'fine' }, 3, h.tessellation);
  assert.equal(h.requests.length, brep.length);
  // A part without a B-rep has only its file's mesh, thin as it was read: taken whatever the export asks, the
  // others meshed.
  const only = brep[0]!, thin = drawn[0]!;
  assert.ok(thin.quantizedPositions);
  s.parts[only] = { ...s.parts[only]!, brep: undefined, meshesFromFile: [thin], meshForRendering: thin };
  const k = fake();
  const mixed = await chooseExportMeshes(s, { ...DEFAULT_SETTINGS, octNormals: false, quantizePositions: false }, 3,
    k.tessellation);
  assert.equal(mixed.meshes.get(only), thin);
  assert.equal(k.requests.length, brep.length - 1);
});

test('healIn: each part\'s healing recorded (healingOfPart) by the time it\'s told ready, before the rest end',
  async () => {
  const scene = await importModel(await healInput(), { step: { heal: { heal: false } } });
  const settings = { ...DEFAULT_SETTINGS, heal: true };
  const seen: [number, string][] = [];
  const { tessellation } = fake();
  const { pool } = await tessellation.get();
  await healIn(scene, settings, pool, 1, () => {}, () => false, (i) => seen.push([i, healingOfPart(scene, i)]));
  assert.equal(seen.length, scene.parts.length);
  assert.ok(seen.every(([, k]) => k === healingOf(settings)), JSON.stringify(seen));
});

test('healIn: each part\'s healing diagnostics filed as its own, though two parts share a source and one has none',
  async () => {
  const scene = await importModel(await healInput(), { step: { heal: { heal: false } } });
  scene.parts[1]!.sources = scene.parts[0]!.sources;
  scene.parts[2]!.sources = [];
  const settings = { ...DEFAULT_SETTINGS, heal: true };
  const { pool } = await fake().tessellation.get();
  // (Parts 0 and 2 time out, found by their models; the others heal in the pool.)
  const stuck = [scene.parts[0]!.brep!.model, scene.parts[2]!.brep!.model];
  const timing = { run: <T>(job: { export: string }, req: unknown, o?: object): Promise<T> =>
    stuck.includes((req as { model: (typeof stuck)[number] }).model)
      ? Promise.reject(new PoolError('timed out', 'timeout', { job: job.export, timeoutMs: 9 }))
      : pool.run<T>(job as never, req, o as never) };
  const heal = (parts?: number[]) => healIn(scene, settings, timing, 1, () => {}, () => false, undefined, parts);
  const { diagnostics } = await heal();
  // Each part's own, read back part by part (healed already: as filed), in the parts' order, are all of them.
  const own: (typeof diagnostics)[] = [];
  for (let i = 0; i < scene.parts.length; i++) own.push((await heal([i])).diagnostics);
  assert.deepEqual(own.map((ds) => ds.flatMap((d) => (hasCode(d, 'heal.failed') ? [d.data.part] : []))),
    [[0], [], [2], []]);
  const all = own.flat();
  assert.equal(all.length, diagnostics.length);
  all.forEach((d, j) => assert.equal(d, diagnostics[j]));
});

test('healing keeps no models as imported: once healed, the imported ones are free to be collected', async () => {
  v8.setFlagsFromString('--expose-gc');
  const gc = vm.runInNewContext('gc') as () => void;
  let kept: Scene | undefined;
  const events: ModelEvent[] = [];
  await loadModelIn({ input: await healInput() }, { ...DEFAULT_SETTINGS, heal: false }, 3, fake().tessellation,
    (e) => events.push(e), () => false, {}, (s) => { kept = s; });
  takeBack(kept!, handed(events.splice(0)));
  const stray = kept!.parts.findIndex((p) => p.name === 'stray');
  // (Its buffer: the model's object is made again each time it's taken back.)
  const imported = new WeakRef(kept!.parts[stray]!.brep!.model.buffer);
  await remeshModelIn(kept!, { ...DEFAULT_SETTINGS, heal: true }, 3, fake().tessellation, (e) => events.push(e),
    () => false);
  takeBack(kept!, handed(events.splice(0)));
  assert.notEqual(kept!.parts[stray]!.brep!.model.buffer, imported.deref());
  for (let i = 0; i < 5 && imported.deref(); i++) { await new Promise((r) => setTimeout(r, 0)); gc(); }
  assert.equal(imported.deref(), undefined, 'the stray part\'s model as imported is still held');
});

test('the default settings heal as cad-heal\'s HEAL_BY_DEFAULT says, its fixes as cad-heal has them', async () => {
  const { FIXES_OFF_BY_DEFAULT, HEAL_BY_DEFAULT, HEAL_FIXES } = await import('@ncotb/cad-heal/options');
  assert.equal(DEFAULT_SETTINGS.heal, HEAL_BY_DEFAULT);
  assert.deepEqual(Object.keys(DEFAULT_SETTINGS.healFixes), [...HEAL_FIXES]);
  for (const f of HEAL_FIXES) assert.equal(DEFAULT_SETTINGS.healFixes[f], !FIXES_OFF_BY_DEFAULT.includes(f));
});

test('facesOf: a result\'s faces each once (withheld ones too, null ranges not); the fallback\'s by meshedBy, its '
  + 'backend\'s name not read', () => {
  const faces = [{ entityId: 3, start: 0, count: 3 }, { entityId: 3, start: 3, count: 3 },
    { entityId: 7, start: 6, count: 0 }, { entityId: null, start: 6, count: 3 }, { entityId: 9, start: 9, count: 3 }];
  assert.deepEqual(facesOf({ faces }), { faces: 3, fallback: 0 });
  assert.deepEqual(facesOf({ faces, meshedBy: { primary: 'a', fallback: 'b', faces: [7, 9] } }),
    { faces: 3, fallback: 2 });
  assert.deepEqual(facesOf({ faces, meshedBy: { primary: 'a', fallback: 'b', faces: [] } }), { faces: 3, fallback: 0 });
  assert.deepEqual(facesOf({ faces, meshedBy: { primary: 'a', fallback: 'b', faces: [3, 9], whole: true } }),
    { faces: 3, fallback: 2 });
  // (A name that says the fallback's: not read.)
  assert.deepEqual(facesOf({ faces, backend: 'a 1, with 1 face by b 2' } as Parameters<typeof facesOf>[0]),
    { faces: 3, fallback: 0 });
});

test('countingFaces: the results passed on as they are and summed; the rest of the tessellator its own, this kept',
  async () => {
  class T {
    readonly info = { name: 'a+b', version: '1', license: 'MIT', formats: ['cad-brep'], supportsFaceIds: true,
      supportsEdges: true, supportsCurves: false };
    #calls = 0;
    async init() {}
    dispose() {}
    calls() { return this.#calls; }
    async tessellate(): Promise<TessellationResult> {
      this.#calls++;
      return { origin: [0, 0, 0], positions: new Float32Array(), indices: new Uint32Array(), splitOfBy: 'position',
        diagnostics: [],
        faces: [{ entityId: 1, start: 0, count: 0 }, { entityId: 2, start: 0, count: 0 }],
        meshedBy: this.#calls === 1 ? { primary: 'a', fallback: 'b', faces: [1, 2], whole: true }
          : { primary: 'a', fallback: 'b', faces: [2] } };
    }
  }
  const t = new T(), { tess, tally } = countingFaces(t as unknown as Tessellator);
  const r = await tess.tessellate({} as TessellationRequest);
  await tess.tessellate({} as TessellationRequest);
  assert.deepEqual(r.meshedBy, { primary: 'a', fallback: 'b', faces: [1, 2], whole: true });
  assert.deepEqual(tally, { faces: 4, fallback: 3 });
  assert.equal(tess.info.name, 'a+b');
  assert.equal((tess as unknown as T).calls(), 2);
});

test('meshModelIn: healing\'s time and meshing\'s apart (healing made slow: meshing\'s none of it)', { skip },
  async () => {
  const { tessellation } = fake();
  const slow = { ...tessellation, get: async () => {
    const g = await tessellation.get();
    return { ...g, pool: { run: async <T>(job: { module: string; export: string }, input: unknown, o?: object):
      Promise<T> => {
      if (job.export === 'healJob') await new Promise((r) => setTimeout(r, 1000));
      return g.pool.run<T>(job, input, o);
    } } };
  } };
  const events: ModelEvent[] = [];
  await loadModelIn({ input: stepInput() }, { ...DEFAULT_SETTINGS, heal: true }, 3, slow, (e) => { events.push(e); },
    () => false);
  const { healMs, meshMs } = (events.at(-1) as Extract<ModelEvent, { type: 'done' }>).meshing!;
  assert.ok(healMs! >= 1000 && meshMs! < healMs!, `${healMs} ${meshMs}`);
});

// A sub-tree loaded alone (ModelSource.subtree, Open File Subtree...): the import cut to that node, in its own frame,
// before anything is meshed; a path the file's tree has no node at, an open's failure of its own kind (noSubtree).
test('loadModelIn: a sub-tree alone; one the tree has no node at, noSubtree', async () => {
  const s = fixture();
  s.parts = s.parts.map(({ brep: _, ...p }, i) => ({ ...p, meshForExport: i === 0 ? plate() : wire() }));
  const bytes = () => ({ format: 'glb' as const, bytes: glbOf });
  const glbOf = (await glb(s, exportView(s, { edges: true, curves: true }), { extras: true, hidden: 'extension' }))
    .bytes;
  const events: ModelEvent[] = [];
  await loadModelIn({ input: bytes(), subtree: 'asm/left' }, DEFAULT_SETTINGS, 2, fake().tessellation,
    (e) => events.push(e), () => false);
  const scene = (events.find((e) => e.type === 'scene') as { scene: Scene }).scene;
  assert.deepEqual([scene.roots.length, scene.roots[0]!.name, scene.components.length, scene.parts.length,
    Array.from(scene.roots[0]!.transform)], [1, 'left', 1, 2, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]]);
  await assert.rejects(loadModelIn({ input: bytes(), subtree: 'asm/nowhere' }, DEFAULT_SETTINGS, 2,
    fake().tessellation, () => {}, () => false), (e) => e instanceof OpenError && e.code === 'noSubtree');
});
