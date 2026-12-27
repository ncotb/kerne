import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import '../../cad-scene/test/host-modules.ts';
import { openBrep } from '@ncotb/cad-brep';
import { exportView, floatPositions, hasCode, type Diagnostic, type Mesh, NO_MESH_JUDGE, partInstances,
  type Scene, setMeshJudge, sha256, type TessellationResult, type Tessellator, TreePaths } from '@ncotb/cad-scene';
import { glb, gltfJson } from '@ncotb/gltf-export';
import { importModel, withImportChoices, type ModelInput } from '@ncotb/importers';
import { isRefused, Session, type Command, type Json, type SessionEvent, type WorkEvent, type WorkHost }
  from '@ncotb/kerne-session';
import { decodeBlob, decodeMesh } from '../src/blobs.ts';
import { findEdges } from '../src/edges.ts';
import { loadModelIn, type ModelEvent } from '../src/model-load.ts';
import { createPipeline } from '../src/pipeline.ts';
import { defaultSettings, importChoicesOf, type TessellationSettings } from '../src/settings.ts';
import { plate, scene as fixture, wire } from './fixtures.ts';

// (The fake pools' results come without records, so this thread records them, as the model worker does: no test here
// reads a face's verdict, so no judge.)
setMeshJudge(NO_MESH_JUDGE);

const step = path.resolve(import.meta.dirname,
  '../../../test_corpus/third_party/gkv311-opencascade-dataset/step/as1-oc-214-mat.stp');
const skip = fs.existsSync(step) ? false : 'corpus not fetched';

/**
 * A stand-in tessellation: a triangle per request, after `delay` ms, with an edge along it where `edges`; its pool's
 * jobs run here; disposals counted.
 */
function fake(delay = 0, edges = false) {
  const disposed = { count: 0 };
  const pool = { run: async <T>(job: { module: string; export: string }, input: unknown,
    o: { onProgress?: (m: string) => void } = {}): Promise<T> => {
    const mod = await import(job.module);
    return (mod as Record<string, (i: unknown, p: (m: string) => void) => Promise<T>>)[job.export]!(
      input, o.onProgress ?? (() => {}));
  } };
  const tess: Tessellator = {
    info: { name: 'fake', version: '1', license: 'MIT', formats: ['cad-brep'], supportsFaceIds: true,
      supportsEdges: true, supportsCurves: false },
    init: async () => {},
    dispose: () => {},
    tessellate: async (req): Promise<TessellationResult> => {
      await new Promise((r) => setTimeout(r, delay));
      const d = openBrep(req.data);
      return { origin: req.origin ?? [0, 0, 0], positions: Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0),
        indices: Uint32Array.of(0, 1, 2), faces: [{ entityId: d.face.id.length ? d.face.id[0]! : null, start: 0,
          count: 3 }], splitOfBy: 'position', diagnostics: [],
        ...edges ? { edgePositions: Float32Array.of(0, 0, 0, 1, 0, 0),
          edges: [{ entityId: null, start: 0, count: 2, kind: 'free' as const }] } : {} };
    },
  };
  return { disposed, tessellation: { get: async () => ({ tess, workers: 2, pool }),
    describe: () => ({ backend: 'fake 1', pools: 1 }), dispose: () => { disposed.count++; } } };
}

/** A BlobStore in memory, by SHA-256. */
function memoryBlobs() {
  const kept = new Map<string, { bytes: Uint8Array; kind: string }>();
  return { kept, put: async (bytes: Uint8Array, kind: string) => {
    const hash = Buffer.from(await sha256(new Uint8Array(bytes))).toString('hex');
    if (!kept.has(hash)) kept.set(hash, { bytes: bytes.slice(), kind });
    return hash;
  } };
}

/** A session and its pipeline, as a server joins them: each command's events kept, its work run to its end. */
function server(settings: TessellationSettings, files: Record<string, Uint8Array>, delay = 0,
  oracle?: Promise<string | undefined>, edges = false) {
  const json = settings as unknown as Record<string, Json>;
  const session = new Session({ settings: json, digestEvery: 1 });
  session.join({ client: 'c', user: 'u' });
  const blobs = memoryBlobs();
  const { tessellation, disposed } = fake(delay, edges);
  const pipeline = createPipeline({ tessellation, workers: 2, defaults: settings, ...(oracle ? { oracle } : {}) });
  const events: SessionEvent[] = [];
  const said = new Map<number, WorkEvent[]>();
  const host = (work: number): WorkHost => ({
    say: (ev) => {
      said.get(work)!.push(ev);
      for (const e of session.report(work, ev)) events.push(e);
    },
    blobs,
    read: async (f) => {
      const name = (f as { name: string }).name;
      if (!(name in files)) throw new Error(`no file ${name}`);
      return { name, bytes: files[name]! };
    },
    shared: session.shared,
  });
  /** A command sent; its work's ends, in order: [work, outcome, detail]. */
  const send = async (cmd: Command) => {
    const r = session.command('c', cmd);
    assert.ok(!isRefused(r), `${cmd.type} refused`);
    const ends: { work: number; outcome: string; detail?: Json }[] = [];
    for (const e of r.events) events.push(e);
    for (const fx of r.effects) {
      if (!('start' in fx)) {
        pipeline.stop(fx.stop);
        continue;
      }
      said.set(fx.start, []);
      const end = await pipeline.start(fx, host(fx.start));
      for (const e of session.end(fx.start, end.outcome, end.detail)) events.push(e);
      ends.push({ work: fx.start, ...end });
    }
    return ends;
  };
  return { session, blobs, pipeline, events, said, send, host, disposed };
}

/** Every hash an event names, wherever (its fields' string values the store holds). */
function named(ev: WorkEvent, kept: Map<string, unknown>): string[] {
  return Object.entries(ev).flatMap(([k, v]) => (k !== 'blobs' && typeof v === 'string' && kept.has(v) ? [v] : []));
}

/** Each of a mesh's typed arrays compared byte for byte. */
function sameArrays(a: Mesh, b: Mesh, what: string): void {
  for (const k of ['positions', 'quantizedPositions', 'normals', 'octNormals', 'indices', 'edgePositions'] as const) {
    const x = a[k], y = b[k];
    assert.equal(!!x, !!y, `${what}: ${k}`);
    if (x && y) {
      assert.deepEqual(new Uint8Array(y.buffer, y.byteOffset, y.byteLength),
        new Uint8Array(x.buffer, x.byteOffset, x.byteLength), `${what}: ${k}`);
    }
  }
}

/** The fixture as GLB: meshes, a hidden placement, our extras. */
async function fixtureGlb(): Promise<Uint8Array> {
  const s = fixture();
  s.parts = s.parts.map(({ brep: _, ...p }, i) => ({ ...p, meshForExport: i === 0 ? plate() : wire() }));
  return (await glb(s, exportView(s, { edges: true, curves: true }), { extras: true, hidden: 'extension' })).bytes;
}

const typesOf = (evs: readonly { type: string }[]) => evs.filter((e) => e.type !== 'importing').map((e) => e.type);

test('pipeline: a GLB opened, its events the model worker\'s, every blob there, its meshes the file\'s; edges found; '
  + 'exported with the session\'s hiding', async () => {
  const settings = defaultSettings('coarse');
  const bytes = await fixtureGlb();
  const sv = server(settings, { 'model.glb': bytes });
  const [opened] = await sv.send({ type: 'open', source: { files: [{ name: 'model.glb' }] } });
  assert.equal(opened!.outcome, 'done');
  const said = sv.said.get(opened!.work)!;
  // The same events as loadModelIn says to the model worker, in the same order.
  const direct: ModelEvent[] = [];
  const input: ModelInput = { format: 'glb', bytes };
  await loadModelIn({ input: { ...input } }, settings, 2, fake().tessellation, (e) => { direct.push(e); },
    () => false);
  assert.deepEqual(typesOf(said), typesOf(direct));
  // Every hash an event names is among its blobs, and every blob is in the store.
  for (const ev of said) {
    for (const h of named(ev, sv.blobs.kept)) assert.ok(ev.blobs?.includes(h), `${ev.type} lists ${h}`);
    for (const h of ev.blobs ?? []) assert.ok(sv.blobs.kept.has(h), `${ev.type}'s blob ${h} kept`);
  }
  // The scene's blob: each part's file meshes by their blobs, as the file holds them.
  const sceneEv = said.find((e) => e.type === 'scene')!;
  assert.equal(sv.blobs.kept.get(sceneEv.scene as string)!.kind, 'scene');
  const sent = decodeBlob(sv.blobs.kept.get(sceneEv.scene as string)!.bytes) as Scene;
  const read = await importModel(input, withImportChoices(importChoicesOf(settings), {}));
  assert.equal(sent.parts.length, read.parts.length);
  sent.parts.forEach((p, i) => {
    const files = p.meshesFromFile as unknown as { blob: string }[];
    assert.equal(files.length, read.parts[i]!.meshesFromFile!.length);
    files.forEach((f, k) => {
      const kept = sv.blobs.kept.get(f.blob)!;
      assert.equal(kept.kind, 'mesh');
      sameArrays(read.parts[i]!.meshesFromFile![k]!, decodeMesh(kept.bytes), `part ${i} mesh ${k}`);
    });
  });
  // The file's hidden placements: each an invisible part instance by its path, in the session's overrides.
  const overrides = sceneEv.overrides as [string, { hidden: boolean }][];
  const tree = new TreePaths(read);
  const invisible = [...partInstances(read)].filter((pi) => !pi.visible);
  assert.ok(invisible.length > 0);
  assert.equal(overrides.length, invisible.length);
  for (const [p, o] of overrides) {
    assert.deepEqual(o, { hidden: true });
    const node = tree.find(p);
    assert.ok(node && node.ref !== undefined, p);
    assert.ok(invisible.some((pi) => pi.path.join('/') === node.path.join('/')), p);
    assert.deepEqual(sv.session.shared.overrides.get(p), { hidden: true });
  }
  // Edges found on every placed part with triangles, each the file's mesh's.
  const [found] = await sv.send({ type: 'detect', request: { on: 'all' } });
  assert.equal(found!.outcome, 'done');
  const edges = sv.said.get(found!.work)!;
  const placed = new Set(partInstances(read).map((pi) => pi.part));
  const withTriangles = read.parts.flatMap((p, i) => (placed.has(i) && p.meshesFromFile?.some((m) =>
    m.indices.length) ? [i] : []));
  assert.deepEqual(edges.map((e) => e.part), withTriangles);
  for (const e of edges) {
    assert.equal(e.type, 'edges');
    const m = read.parts[e.part!]!.meshesFromFile!.find((x) => x.indices.length)!;
    assert.deepEqual(decodeBlob(sv.blobs.kept.get(e.positions as string)!.bytes),
      findEdges(floatPositions(m), m.indices, 30, 1000));
  }
  // Exported with the session's overrides: a shown placement hidden too, and a face hidden (which glTF can't say).
  const shown = partInstances(read).find((pi) => pi.visible && read.parts[pi.part]!.meshesFromFile?.some((m) =>
    m.indices.length))!;
  const shownPath = tree.pathOf({ path: shown.path, ref: (shown.path.length ? read.components[
    componentAt(read, shown.path)]!.parts : read.rootParts!).indexOf(shown.ref) })!;
  await sv.send({ type: 'appearance', changes: [[shownPath, { hidden: true }]] });
  // (Another placement: partInstances makes fresh objects each call, so by its path and ref, not identity.)
  const same = (a: typeof shown, b: typeof shown) => a.path.join('/') === b.path.join('/') && a.ref === b.ref;
  const other = partInstances(read).find((pi) => pi.visible && !same(pi, shown)
    && read.parts[pi.part]!.meshesFromFile?.some((m) => m.indices.length))!;
  const otherPath = tree.pathOf({ path: other.path, ref: read.components[componentAt(read, other.path)]!.parts
    .indexOf(other.ref) })!;
  // (A face of the mesh drawn for that placement's part: one its own mesh has.)
  const face = read.parts[other.part]!.meshesFromFile!.find((m) => m.indices.length)!.faces[0]!.source;
  await sv.send({ type: 'appearance', changes: [[`${otherPath}/faces/face#${face}`, { hidden: true }]] });
  const [exported] = await sv.send({ type: 'export', request: { format: 'glb', name: 'out', applyShown: true } });
  assert.equal(exported!.outcome, 'done');
  const detail = exported!.detail as { blob: string; name: string; diagnostics: string };
  assert.equal(detail.name, 'out.glb');
  assert.equal(sv.blobs.kept.get(detail.blob)!.kind, 'export');
  const back = await importModel({ format: 'glb', bytes: sv.blobs.kept.get(detail.blob)!.bytes });
  const drawn = (s: Scene) => [...partInstances(s)].filter((pi) => pi.visible
    && s.parts[pi.part]!.meshesFromFile?.some((m) => m.indices.length)).length;
  // (Hidden placements left out: the file's and the one hidden now.)
  assert.equal(drawn(back), drawn(read) - 1);
  const diagnostics = decodeBlob(sv.blobs.kept.get(detail.diagnostics)!.bytes) as Diagnostic[];
  assert.ok(diagnostics.some((d) => hasCode(d, 'appearance.unwritable') && d.data.what === 'faceHidden'));
  // Without applyShown: the file's own hiding only.
  const [plain] = await sv.send({ type: 'export', request: { format: 'glb', name: 'out' } });
  const plainBack = await importModel({ format: 'glb', bytes: sv.blobs.kept.get((plain!.detail as { blob: string })
    .blob)!.bytes });
  assert.equal(drawn(plainBack), drawn(read));
});

/** The component of the instance at `path`. */
function componentAt(s: Scene, p: readonly number[]): number {
  let c = s.roots[p[0]!]!.component;
  for (const i of p.slice(1)) c = s.components[c]!.children[i]!.component;
  return c;
}

test('pipeline: a STEP file opened and meshed (its models by blob), meshed again with the models lent back, exported',
  { skip }, async () => {
    const settings = { ...defaultSettings('coarse'), heal: false };
    const bytes = new Uint8Array(fs.readFileSync(step));
    const sv = server(settings, { 'as1.stp': bytes });
    const [opened] = await sv.send({ type: 'open', source: { files: [{ name: 'as1.stp' }] } });
    assert.equal(opened!.outcome, 'done');
    const said = sv.said.get(opened!.work)!;
    const direct: ModelEvent[] = [];
    await loadModelIn({ input: { format: 'step', bytes } }, settings, 2, fake().tessellation,
      (e) => { direct.push(e); }, () => false);
    assert.deepEqual(typesOf(said), typesOf(direct));
    const meshes = said.filter((e) => e.type === 'mesh');
    assert.ok(meshes.length > 0);
    for (const e of meshes) {
      // Its model the B-rep buffer as it is; its mesh the one drawn; no analysis sent.
      const model = sv.blobs.kept.get(e.model as string)!;
      assert.equal(model.kind, 'model');
      assert.ok(openBrep(model.bytes).face.id.length >= 0);
      assert.ok(!('analysis' in e));
      const m = decodeMesh(sv.blobs.kept.get(e.mesh as string)!.bytes);
      assert.deepEqual([...m.indices], [0, 1, 2]);
    }
    const done = said.at(-1)!;
    assert.equal(done.type, 'done');
    assert.equal(sv.blobs.kept.get(done.diagnostics as string)!.kind, 'diagnostics');
    // Meshed again under other settings: the models back from the holder, each part's mesh again, the end.
    const [again] = await sv.send({ type: 'settings', changes: { profile: 'medium' }, mesh: true });
    assert.equal(again!.outcome, 'done', JSON.stringify(again!.detail));
    const remeshed = sv.said.get(again!.work)!;
    assert.equal(remeshed[0]!.type, 'slots');
    assert.equal(remeshed.filter((e) => e.type === 'mesh').length, meshes.length);
    assert.equal(remeshed.at(-1)!.type, 'done');
    // And again (the models back once more: none left with the worker side).
    const [third] = await sv.send({ type: 'mesh' });
    assert.equal(third!.outcome, 'done', JSON.stringify(third!.detail));
    // STEP written from the models; STL from the meshes.
    const [stp] = await sv.send({ type: 'export', request: { format: 'step', name: 'as1' } });
    assert.equal(stp!.outcome, 'done', JSON.stringify(stp!.detail));
    const file = sv.blobs.kept.get((stp!.detail as { blob: string }).blob)!.bytes;
    assert.equal(new TextDecoder().decode(file.subarray(0, 12)), 'ISO-10303-21');
    const [stl] = await sv.send({ type: 'export', request: { format: 'stl', name: 'as1' } });
    assert.equal(stl!.outcome, 'done', JSON.stringify(stl!.detail));
    // And meshing again after the exports: they gave the models back.
    const [fourth] = await sv.send({ type: 'mesh' });
    assert.equal(fourth!.outcome, 'done', JSON.stringify(fourth!.detail));
  });

test('pipeline: edges found only where a mesh has none (bare, the default), on every mesh asked (all); an export '
  + 'with the session\'s hiding reads the B-rep parts\' meshes', { skip }, async () => {
  const settings = { ...defaultSettings('coarse'), heal: false };
  const bytes = new Uint8Array(fs.readFileSync(step));
  const sv = server(settings, { 'as1.stp': bytes }, 0, undefined, true);
  const [opened] = await sv.send({ type: 'open', source: { files: [{ name: 'as1.stp' }] } });
  assert.equal(opened!.outcome, 'done');
  const meshes = sv.said.get(opened!.work)!.filter((e) => e.type === 'mesh');
  assert.ok(meshes.length > 0);
  // (Every mesh has its own edges: none found as it loaded.)
  assert.ok(meshes.every((e) => !('foundEdges' in e)));
  const edgesOf = async (request: Json) => {
    const [end] = await sv.send({ type: 'detect', request } as Command);
    assert.equal(end!.outcome, 'done');
    return sv.said.get(end!.work)!.filter((e) => e.type === 'edges').map((e) => e.part);
  };
  assert.deepEqual(await edgesOf({}), []);
  assert.deepEqual((await edgesOf({ on: 'all' })).sort((a, b) => a! - b!),
    meshes.map((e) => e.part).sort((a, b) => a! - b!));
  // A face of a B-rep part hidden in a placement still shown: said, as glTF can't write it (the mesh drawn read).
  const read = await importModel({ format: 'step', bytes }, withImportChoices(importChoicesOf(settings), {}));
  const pi = [...partInstances(read)].find((x) => x.visible && read.parts[x.part]!.brep?.model
    && meshes.some((e) => e.part === x.part))!;
  const ref = (pi.path.length ? read.components[componentAt(read, pi.path)]!.parts : read.rootParts!)
    .indexOf(pi.ref);
  const at = new TreePaths(read).pathOf({ path: pi.path, ref })!;
  const face = read.parts[pi.part]!.brep!.model!.face.id[0]!;
  await sv.send({ type: 'appearance', changes: [[`${at}/faces/face#${face}`, { hidden: true }]] });
  const [exported] = await sv.send({ type: 'export', request: { format: 'glb', name: 'as1', applyShown: true } });
  assert.equal(exported!.outcome, 'done', JSON.stringify(exported!.detail));
  const diagnostics = decodeBlob(sv.blobs.kept.get((exported!.detail as { diagnostics: string }).diagnostics)!
    .bytes) as Diagnostic[];
  assert.ok(diagnostics.some((d) => hasCode(d, 'appearance.unwritable') && d.data.what === 'faceHidden'));
});

test('pipeline: stopped while an event\'s blobs are being put, nothing more is said, that event included', async () => {
  const settings = defaultSettings('coarse');
  const sv = server(settings, { 'model.glb': await fixtureGlb() });
  const r = sv.session.command('c', { type: 'open', source: { files: [{ name: 'model.glb' }] } });
  assert.ok(!isRefused(r));
  const fx = r.effects.find((e) => 'start' in e)! as Extract<typeof r.effects[number], { start: number }>;
  sv.said.set(fx.start, []);
  const host = sv.host(fx.start);
  // (The stop arrives while the scene's blob is being put.)
  const said = sv.said.get(fx.start)!;
  let stopAt = -1;
  const watched: WorkHost = { ...host, blobs: { put: async (bytes, kind) => {
    if (kind === 'scene' && stopAt < 0) {
      stopAt = said.length;
      sv.pipeline.stop(fx.start);
    }
    return host.blobs.put(bytes, kind);
  } } };
  const end = await sv.pipeline.start(fx, watched);
  assert.equal(end.outcome, 'cancelled');
  assert.ok(stopAt >= 0);
  assert.equal(said.length, stopAt);
});

test('pipeline: stopped, a work says nothing more and ends cancelled; its tessellation stopped; the next work runs',
  { skip }, async () => {
    const settings = { ...defaultSettings('coarse'), heal: false };
    const sv = server(settings, { 'as1.stp': new Uint8Array(fs.readFileSync(step)) }, 30);
    const r = sv.session.command('c', { type: 'open', source: { files: [{ name: 'as1.stp' }] } });
    assert.ok(!isRefused(r));
    const fx = r.effects.find((e) => 'start' in e)! as Extract<typeof r.effects[number], { start: number }>;
    sv.said.set(fx.start, []);
    const host = sv.host(fx.start);
    let stopAt = -1;
    const said = sv.said.get(fx.start)!;
    const watched: WorkHost = { ...host, say: (ev) => {
      host.say(ev);
      if (ev.type === 'mesh' && stopAt < 0) {
        stopAt = said.length;
        sv.pipeline.stop(fx.start);
      }
    } };
    const end = await sv.pipeline.start(fx, watched);
    assert.equal(end.outcome, 'cancelled');
    assert.equal(said.length, stopAt);
    assert.equal(sv.disposed.count, 1);
    sv.session.end(fx.start, end.outcome);
    // (The scene was kept before the stop: meshing it runs.)
    const [again] = await sv.send({ type: 'mesh' });
    assert.equal(again!.outcome, 'done', JSON.stringify(again!.detail));
  });

test('pipeline: an open with no model, of no format, a file the host can\'t read, and mesh or export before any '
  + 'open fail with their codes', async () => {
  const settings = defaultSettings('coarse');
  const sv = server(settings, { 'notes.txt': new Uint8Array(3), 'a.bin': new Uint8Array(1) });
  const failed = async (cmd: Command) => {
    const [end] = await sv.send(cmd);
    assert.equal(end!.outcome, 'failed');
    return end!.detail as { code?: string };
  };
  // (Asked of the pipeline itself: a session doesn't ask for these with nothing open.)
  const by = { client: 'c', user: 'u' };
  for (const kind of ['mesh', 'export', 'detect'] as const) {
    sv.said.set(90, []);
    const end = await sv.pipeline.start({ start: 90, kind, by, request: {} }, sv.host(90));
    assert.equal(end.outcome, 'failed', kind);
    assert.deepEqual(sv.said.get(90), []);
  }
  assert.equal((await failed({ type: 'open', source: { files: [] } })).code, 'noModel');
  assert.equal((await failed({ type: 'open', source: { files: [{ name: 'notes.txt' }] } })).code, 'unknownFormat');
  assert.equal((await failed({ type: 'open', source: { files: [{ name: 'notes.txt' }, { name: 'a.bin' }] } })).code,
    'noModel');
  assert.equal((await failed({ type: 'open', source: { files: [{ name: 'gone.glb' }] } })).code, undefined);
});

test('pipeline: a work stopped while it waits for the last never starts, and the last isn\'t stopped by it',
  { skip }, async () => {
    const settings = { ...defaultSettings('coarse'), heal: false };
    const sv = server(settings, { 'as1.stp': new Uint8Array(fs.readFileSync(step)) }, 5);
    const by = { client: 'c', user: 'u' };
    sv.said.set(1, []);
    sv.said.set(2, []);
    const first = sv.pipeline.start({ start: 1, kind: 'open', by, source: { files: [{ name: 'as1.stp' }] } },
      sv.host(1));
    const second = sv.pipeline.start({ start: 2, kind: 'detect', by, request: {} }, sv.host(2));
    sv.pipeline.stop(2);
    assert.deepEqual(await second, { outcome: 'cancelled' });
    assert.equal((await first).outcome, 'done');
    assert.equal(sv.disposed.count, 0);
    assert.deepEqual(sv.said.get(2), []);
  });

test('pipeline: where the oracle failed to load, each load\'s end says so', async () => {
  const settings = defaultSettings('coarse');
  const files = { 'model.glb': await fixtureGlb() };
  const codes = async (oracle?: Promise<string | undefined>) => {
    const sv = server(settings, files, 0, oracle);
    const [opened] = await sv.send({ type: 'open', source: { files: [{ name: 'model.glb' }] } });
    const done = sv.said.get(opened!.work)!.at(-1)!;
    return (decodeBlob(sv.blobs.kept.get(done.diagnostics as string)!.bytes) as Diagnostic[]).map((d) => d.code);
  };
  assert.ok(!(await codes()).includes('pool.oracleFailed'));
  assert.ok((await codes(Promise.resolve('no module'))).includes('pool.oracleFailed'));
});

test('pipeline: a .gltf opened with its .bin, the files in either order', async () => {
  const s = fixture();
  s.parts = s.parts.map(({ brep: _, ...p }, i) => ({ ...p, meshForExport: i === 0 ? plate() : wire() }));
  const side = await gltfJson(s, exportView(s, {}), 'model.bin', { compression: 'none' });
  const files = { 'model.gltf': new TextEncoder().encode(side.json), 'model.bin': side.bin! };
  const sv = server(defaultSettings('coarse'), files);
  for (const order of [['model.gltf', 'model.bin'], ['model.bin', 'model.gltf']]) {
    const [end] = await sv.send({ type: 'open', source: { files: order.map((name) => ({ name })) } });
    assert.equal(end!.outcome, 'done', JSON.stringify(end!.detail));
    const sceneEv = sv.said.get(end!.work)!.find((e) => e.type === 'scene')!;
    const sent = decodeBlob(sv.blobs.kept.get(sceneEv.scene as string)!.bytes) as Scene;
    assert.ok(sent.parts.some((p) => p.meshesFromFile?.length));
  }
});
