// A session's work events decoded for a client (client-events.ts): a GLB and a corpus STEP file opened by a pipeline
// in this thread, its events decoded from its blob store, against loadModelIn's own events (each copied as it was
// said, before the worker side lends anything back); Mesh again against a fresh load at the new settings; a client
// joining mid-load; the order kept whatever order the fetches end in; refusals; and an export's own overrides.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import '../../cad-scene/test/host-modules.ts';
import { BrepFormatError } from '@ncotb/cad-brep';
import { exportView, NO_MESH_JUDGE, partInstances, type Scene, setMeshJudge, TreePaths } from '@ncotb/cad-scene';
import { glb } from '@ncotb/gltf-export';
import { importModel } from '@ncotb/importers';
import type { SessionEvent, WorkEvent } from '@ncotb/kerne-session';
import { decodeMesh, encodeBlob, encodeMesh } from '../src/blobs.ts';
import { type ClientEvent, DecodeError, decodeWorkEvent, EventDecoder, type FetchBlob, fetchPartModel }
  from '../src/client-events.ts';
import { loadModelIn, type ModelEvent } from '../src/model-load.ts';
import { defaultSettings, type TessellationSettings } from '../src/settings.ts';
import { plate, scene as fixture, wire } from './fixtures.ts';
import { fake, server } from './session-server.ts';

setMeshJudge(NO_MESH_JUDGE);

const step = path.resolve(import.meta.dirname,
  '../../../test_corpus/third_party/gkv311-opencascade-dataset/step/as1-oc-214-mat.stp');
const skip = fs.existsSync(step) ? false : 'corpus not fetched';

/** The fixture as GLB: meshes, a hidden placement, our extras. */
async function fixtureGlb(): Promise<Uint8Array> {
  const s = fixture();
  s.parts = s.parts.map(({ brep: _, ...p }, i) => ({ ...p, meshForExport: i === 0 ? plate() : wire() }));
  return (await glb(s, exportView(s, { edges: true, curves: true }), { extras: true, hidden: 'extension' })).bytes;
}

/** loadModelIn's events for a file, each copied as it's said (what's handed over is lent back later). */
async function direct(name: string, bytes: Uint8Array, settings: TessellationSettings): Promise<ModelEvent[]> {
  const out: ModelEvent[] = [];
  const format = name.endsWith('.glb') ? 'glb' : 'step';
  await loadModelIn({ input: { format, bytes } }, settings, 2, fake().tessellation, (e) => {
    out.push(structuredClone(e));
  }, () => false);
  return out;
}

/** A fetch from a server's store, copying (as a network would), and counting what it was asked. */
function storeFetch(kept: Map<string, { bytes: Uint8Array }>) {
  const asked: string[] = [];
  const fetch: FetchBlob = async (hash) => {
    asked.push(hash);
    const b = kept.get(hash);
    if (!b) throw new Error(`no blob ${hash}`);
    return b.bytes.slice();
  };
  return { fetch, asked };
}

/** Work events decoded in order by an EventDecoder; throws its failure. */
async function decodeAll(evs: readonly WorkEvent[], fetch: FetchBlob): Promise<ClientEvent[]> {
  const out: ClientEvent[] = [];
  let failed: unknown;
  const d = new EventDecoder(fetch, (e) => { out.push(e); }, (e) => { failed = e; });
  for (const e of evs) d.push(e);
  await d.idle();
  if (failed) throw failed;
  return out;
}

/**
 * A model worker's event as a client gets it: its model and analysis gone (the model compared by fetchPartModel),
 * a scene's parts' models absent (as postable's) and no part held (a load keeps nothing from before), import progress
 * left out (its throttle is by time).
 */
function asClient(e: ModelEvent): unknown {
  if (e.type === 'mesh' || e.type === 'held') {
    const { model: _m, analysis: _a, ...rest } = e;
    return rest;
  }
  if (e.type === 'files') {
    const { back: _, ...rest } = e;
    return rest;
  }
  if (e.type === 'scene') {
    return { ...e, scene: { ...e.scene, parts: e.scene.parts.map((p) => (p.brep ? { ...p,
      brep: { model: undefined } } : p)) }, held: new Map() };
  }
  return e;
}

/** Wall times (a load's meshing and healing): they differ between any two loads. */
const TIMES = new Set(['meshMs', 'healMs']);

/** A value without its wall times, wherever in plain objects and arrays (typed arrays and Maps as they are). */
function untimed(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(untimed);
  if (v === null || typeof v !== 'object' || ArrayBuffer.isView(v) || v instanceof Map || v instanceof Set) return v;
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v)) if (!TIMES.has(k)) out[k] = untimed(x);
  return out;
}

/** A part's mesh or held event's part. */
const partOf = (e: ModelEvent | ClientEvent): number => (e as { part: number }).part;
const meshOrHeld = (e: ModelEvent | ClientEvent): boolean => e.type === 'mesh' || e.type === 'held';

/**
 * Events to compare: import progress left out, wall times dropped; the parts' mesh and held events in the order of
 * their parts, each in the place the run gave that kind. (tessellateScene says each part's as it ends, several
 * meshing at once: their order follows the host's speed, not the load's.)
 */
const comparable = (evs: readonly (ModelEvent | ClientEvent)[]) => {
  const kept = evs.filter((e) => e.type !== 'importing');
  const parts = kept.filter(meshOrHeld).sort((a, b) => partOf(a) - partOf(b));
  let next = 0;
  return kept.map((e) => {
    if (!meshOrHeld(e)) return untimed(e);
    const { modelBlob: _, ...rest } = parts[next++] as ClientEvent & { modelBlob: string };
    return untimed(rest);
  });
};

/** A decoded load against the direct one: every event but import progress equal, models as asked for equal. */
async function sameLoad(decoded: ClientEvent[], said: ModelEvent[], fetch: FetchBlob): Promise<void> {
  assert.deepStrictEqual(comparable(decoded), comparable(said.map(asClient) as ModelEvent[]));
  const models = decoded.filter(meshOrHeld).sort((a, b) => partOf(a) - partOf(b));
  const theirs = said.filter(meshOrHeld).sort((a, b) => partOf(a) - partOf(b));
  assert.equal(models.length, theirs.length);
  for (let i = 0; i < models.length; i++) {
    const got = await fetchPartModel((models[i] as { modelBlob: string }).modelBlob, fetch);
    const their = theirs[i] as ModelEvent & { model: ArrayBuffer; part: number };
    assert.deepEqual(new Uint8Array(got.model), new Uint8Array(their.model), `part ${their.part}'s model`);
    assert.equal(got.analysis, undefined);
  }
}

test('client events: a GLB\'s load decoded, the model worker\'s events', async () => {
  const settings = defaultSettings('coarse');
  const bytes = await fixtureGlb();
  const sv = server(settings, { 'model.glb': bytes });
  const [opened] = await sv.send({ type: 'open', source: { files: [{ name: 'model.glb' }] } });
  assert.equal(opened!.outcome, 'done');
  const { fetch } = storeFetch(sv.blobs.kept);
  const decoded = await decodeAll(sv.said.get(opened!.work)!, fetch);
  const said = await direct('model.glb', bytes, settings);
  assert.ok(said.some((e) => e.type === 'files'));
  await sameLoad(decoded, said, fetch);
  // (A slot and the file mesh it is: one mesh in the scene, as the model worker's.)
  const scene = (decoded.find((e) => e.type === 'scene') as { scene: Scene }).scene;
  const theirs = (said.find((e) => e.type === 'scene') as { scene: Scene }).scene;
  scene.parts.forEach((p, i) => {
    const q = theirs.parts[i]!;
    if (q.meshForRendering && q.meshesFromFile?.includes(q.meshForRendering)) {
      assert.ok(p.meshesFromFile!.includes(p.meshForRendering!), `part ${i}`);
    }
  });
  // Edges found, decoded as the model worker says them.
  const [found] = await sv.send({ type: 'detect', request: { on: 'all' } });
  const edges = await decodeAll(sv.said.get(found!.work)!, fetch);
  assert.ok(edges.length > 0);
  for (const e of edges) {
    assert.equal(e.type, 'edges');
    assert.ok((e as { positions: Float32Array }).positions instanceof Float32Array);
  }
});

test('client events: a STEP file\'s load decoded, models fetched only when asked; Mesh again as a fresh load', { skip },
  async () => {
    const settings = { ...defaultSettings('coarse'), heal: false };
    const bytes = new Uint8Array(fs.readFileSync(step));
    const sv = server(settings, { 'as1.stp': bytes });
    const [opened] = await sv.send({ type: 'open', source: { files: [{ name: 'as1.stp' }] } });
    assert.equal(opened!.outcome, 'done');
    const { fetch, asked } = storeFetch(sv.blobs.kept);
    const decoded = await decodeAll(sv.said.get(opened!.work)!, fetch);
    // No model fetched with its event.
    const kinds = new Set(asked.map((h) => sv.blobs.kept.get(h)!.kind));
    assert.ok(!kinds.has('model'), [...kinds].join());
    assert.ok(decoded.some((e) => e.type === 'mesh'));
    await sameLoad(decoded, await direct('as1.stp', bytes, settings), fetch);
    // Meshed again at medium: the slots first, each part's mesh as a fresh load at medium meshes it, the end.
    const [again] = await sv.send({ type: 'settings', changes: { profile: 'medium' }, mesh: true });
    assert.equal(again!.outcome, 'done');
    const remeshed = await decodeAll(sv.said.get(again!.work)!, fetch);
    assert.equal(remeshed[0]!.type, 'slots');
    assert.equal(remeshed.at(-1)!.type, 'done');
    const fresh = await direct('as1.stp', bytes, { ...settings, profile: 'medium' });
    const meshes = (evs: readonly (ModelEvent | ClientEvent)[]) => comparable(evs.filter((e) => e.type === 'mesh')
      .map((e) => asClient(e as ModelEvent) as ModelEvent));
    assert.deepStrictEqual(meshes(remeshed), meshes(fresh));
  });

test('client events: a client joining mid-load decodes the parts so far, then the rest, to the whole load', { skip },
  async () => {
    const settings = { ...defaultSettings('coarse'), heal: false };
    const bytes = new Uint8Array(fs.readFileSync(step));
    const sv = server(settings, { 'as1.stp': bytes }, 5);
    // (The join once the scene and a part's mesh have been said, the rest still to come.)
    let joined: { seq: number; events: { type: string; event?: WorkEvent }[] } | undefined;
    const said = () => [...sv.said.values()].flat();
    const watch = setInterval(() => {
      if (joined || !said().some((e) => e.type === 'mesh')) return;
      const r = sv.session.join({ client: 'late', user: 'u' });
      assert.ok('joiner' in r);
      joined = r.joiner as unknown as typeof joined;
    }, 1);
    const [opened] = await sv.send({ type: 'open', source: { files: [{ name: 'as1.stp' }] } });
    clearInterval(watch);
    assert.equal(opened!.outcome, 'done');
    assert.ok(joined, 'joined before the end');
    const live = sv.events.filter((e: SessionEvent) => e.seq > joined!.seq);
    const work = [...joined.events, ...live].flatMap((e) => (e.type === 'work' ? [e.event!] : []));
    const meshedBefore = joined.events.filter((e) => e.type === 'work' && e.event!.type === 'mesh').length;
    const all = sv.said.get(opened!.work)!.filter((e) => e.type === 'mesh').length;
    assert.ok(meshedBefore > 0 && meshedBefore < all, `${meshedBefore} of ${all} before the join`);
    const { fetch } = storeFetch(sv.blobs.kept);
    const decoded = await decodeAll(work, fetch);
    // The scene and every part's mesh, each once, as the whole load said them.
    const theirs = await direct('as1.stp', bytes, settings);
    const byPart = (evs: readonly (ModelEvent | ClientEvent)[]) => comparable(evs.filter((e) => e.type === 'mesh')
      .map((e) => asClient(e as ModelEvent) as ModelEvent));
    assert.deepStrictEqual(byPart(decoded), byPart(theirs));
    assert.deepStrictEqual(comparable(decoded.filter((e) => e.type === 'scene')),
      comparable(theirs.filter((e) => e.type === 'scene').map(asClient) as ModelEvent[]));
    assert.equal(decoded.at(-1)!.type, 'done');
  });

test('client events: said in the order pushed, whatever order the fetches end in; each blob fetched once an event',
  async () => {
    const settings = defaultSettings('coarse');
    const sv = server(settings, { 'model.glb': await fixtureGlb() });
    const [opened] = await sv.send({ type: 'open', source: { files: [{ name: 'model.glb' }] } });
    const evs = sv.said.get(opened!.work)!;
    const { fetch } = storeFetch(sv.blobs.kept);
    const inOrder = await decodeAll(evs, fetch);
    // The first event's blobs slowest, the last's fastest.
    const n = evs.length;
    const rank = new Map<string, number>();
    evs.forEach((e, i) => { for (const h of e.blobs ?? []) if (!rank.has(h)) rank.set(h, i); });
    const counts = new Map<string, number>();
    const slow: FetchBlob = async (h) => {
      counts.set(h, (counts.get(h) ?? 0) + 1);
      await new Promise((r) => setTimeout(r, 2 * (n - (rank.get(h) ?? 0))));
      return fetch(h);
    };
    const order: string[] = [];
    const d = new EventDecoder(slow, (e) => { order.push(e.type); }, (e) => { throw e; });
    for (const e of evs) d.push(e);
    await d.idle();
    assert.deepEqual(order, inOrder.map((e) => e.type));
    // (Per event, each hash once: a scene names its meshes' blobs in its own and again in `blobs`.)
    const perEvent = new Map<string, number>();
    for (const e of evs) for (const h of new Set(e.blobs ?? [])) perEvent.set(h, (perEvent.get(h) ?? 0) + 1);
    for (const [h, k] of counts) assert.ok(k <= (perEvent.get(h) ?? 0), `${h} fetched ${k} times`);
  });

test('client events: a mesh blob two parts name is a Mesh each, on the same bytes; a slot and its part\'s file mesh '
  + 'one Mesh', async () => {
  const mesh = encodeMesh(plate()), other = encodeMesh(wire());
  const blobs = new Map([['m', mesh], ['w', other]]);
  const value = { parts: [{ meshesFromFile: [{ blob: 'm' }, { blob: 'w' }], meshForRendering: { blob: 'm' } },
    { meshesFromFile: [{ blob: 'm' }], meshForRendering: { blob: 'm' } }] };
  blobs.set('s', encodeBlob(value));
  const asked = new Map<string, number>();
  const fetch: FetchBlob = async (h) => {
    asked.set(h, (asked.get(h) ?? 0) + 1);
    return blobs.get(h)!;
  };
  const ev = await decodeWorkEvent({ type: 'scene', scene: 's', edgeParts: 0, blobs: ['s', 'm', 'w'] }, fetch);
  const [p, q] = (ev as { scene: Scene }).scene.parts as Scene['parts'];
  // Within a part, one object; across parts, two, their arrays on one buffer.
  assert.equal(p!.meshForRendering, p!.meshesFromFile![0]);
  assert.equal(q!.meshForRendering, q!.meshesFromFile![0]);
  assert.notEqual(p!.meshForRendering, q!.meshForRendering);
  assert.notEqual(p!.meshesFromFile![1], p!.meshesFromFile![0]);
  assert.equal(p!.meshForRendering!.positions!.buffer, q!.meshForRendering!.positions!.buffer);
  assert.equal(p!.meshForRendering!.indices.buffer, q!.meshForRendering!.indices.buffer);
  assert.deepEqual(p!.meshForRendering, decodeMesh(mesh));
  // Each blob fetched once.
  assert.deepEqual([...asked].sort(), [['m', 1], ['s', 1], ['w', 1]]);
});

test('client events: refusals by code; after one, nothing more is said', async () => {
  const fetch: FetchBlob = async () => { throw new Error('gone'); };
  const code = async (ev: WorkEvent) => {
    try {
      await decodeWorkEvent(ev, fetch);
    } catch (e) {
      assert.ok(e instanceof DecodeError);
      return [e.code, e.event, e.field];
    }
    return undefined;
  };
  assert.deepEqual(await code({ type: 'nonsense' }), ['unknownEvent', 'nonsense', undefined]);
  assert.deepEqual(await code({ type: 'mesh', part: 0, mesh: null }), ['field', 'mesh', 'model']);
  assert.deepEqual(await code({ type: 'mesh', part: 0, mesh: 3, model: 'h' }), ['field', 'mesh', 'mesh']);
  assert.deepEqual(await code({ type: 'healed' }), ['field', 'healed', 'part']);
  assert.deepEqual(await code({ type: 'scene', scene: 'h' }), ['field', 'scene', 'edgeParts']);
  assert.deepEqual(await code({ type: 'edges', part: 1, positions: 'h' }), ['fetch', 'edges', 'positions']);
  // Blobs not needed: none fetched.
  assert.deepEqual(await decodeWorkEvent({ type: 'mesh', part: 2, mesh: null, model: 'm' }, fetch),
    { type: 'mesh', part: 2, mesh: undefined, modelBlob: 'm' });
  assert.deepEqual(await decodeWorkEvent({ type: 'export-progress', done: 1, total: 3 }, fetch),
    { type: 'export-progress', done: 1, total: 3 });
  // A decoder: the events before the failure said, the failure once, none after.
  const said: string[] = [], failures: unknown[] = [];
  const d = new EventDecoder(fetch, (e) => { said.push(e.type); }, (e) => { failures.push(e); });
  d.push({ type: 'healing', parts: [0] });
  d.push({ type: 'edges', part: 0, positions: 'h' });
  d.push({ type: 'healed', part: 0 });
  d.push({ type: 'nonsense' });
  await d.idle();
  assert.deepEqual(said, ['healing']);
  assert.equal(failures.length, 1);
  assert.equal((failures[0] as DecodeError).code, 'fetch');
  // A model: not fetched, not a model.
  await assert.rejects(fetchPartModel('m', fetch), (e: unknown) => e instanceof DecodeError && e.code === 'fetch');
  await assert.rejects(fetchPartModel('m', async () => new Uint8Array(64)), BrepFormatError);
});

test('client events: an export\'s own overrides laid over the session\'s for it alone, the client\'s winning',
  async () => {
    const settings = defaultSettings('coarse');
    const sv = server(settings, { 'model.glb': await fixtureGlb() });
    await sv.send({ type: 'open', source: { files: [{ name: 'model.glb' }] } });
    const read = await importModel({ format: 'glb', bytes: await fixtureGlb() });
    const tree = new TreePaths(read);
    // The placements drawn (shown, with triangles), by tree path.
    const shown = [...partInstances(read)].filter((pi) => pi.visible
      && read.parts[pi.part]!.meshesFromFile?.some((m) => m.indices.length));
    assert.ok(shown.length >= 2);
    const pathOf = (pi: (typeof shown)[number]) => tree.pathOf({ path: pi.path, ref: (pi.path.length
      ? read.components[componentAt(read, pi.path)]!.parts : read.rootParts!).indexOf(pi.ref) });
    const [a, b] = [pathOf(shown[0]!)!, pathOf(shown[1]!)!];
    assert.ok(a && b && a !== b);
    const drawnIn = async (request: Record<string, unknown>) => {
      const [x] = await sv.send({ type: 'export', request: { format: 'glb', name: 'out', ...request } as never });
      assert.equal(x!.outcome, 'done', JSON.stringify(x!.detail));
      const back = await importModel({ format: 'glb', bytes: sv.blobs.kept.get((x!.detail as { blob: string })
        .blob)!.bytes });
      return [...partInstances(back)].filter((pi) => pi.visible
        && back.parts[pi.part]!.meshesFromFile?.some((m) => m.indices.length)).length;
    };
    const all = await drawnIn({ applyShown: true });
    assert.equal(all, shown.length);
    // Hidden in the request only: one fewer drawn, the session's overrides untouched.
    assert.equal(await drawnIn({ applyShown: true, overrides: [[a, { hidden: true }]] }), all - 1);
    assert.equal(sv.session.shared.overrides.get(a), undefined);
    assert.equal(await drawnIn({ applyShown: true }), all);
    // Without applyShown, ignored.
    assert.equal(await drawnIn({ overrides: [[a, { hidden: true }]] }), all);
    // The session hides b; the client's own shows it again (its slot wins), and hides a.
    await sv.send({ type: 'appearance', changes: [[b, { hidden: true }]] });
    assert.equal(await drawnIn({ applyShown: true }), all - 1);
    assert.equal(await drawnIn({ applyShown: true, overrides: [[b, { hidden: false }], [a, { hidden: true }]] }),
      all - 1);
    assert.equal(await drawnIn({ applyShown: true, overrides: [[b, { hidden: false }]] }), all);
    // Overrides that aren't pairs of a path and an override: the export fails, by code.
    for (const overrides of [[[a]], [[1, {}]], [[a, null]], { [a]: {} }]) {
      const [x] = await sv.send({ type: 'export', request: { format: 'glb', applyShown: true, overrides } as never });
      assert.equal(x!.outcome, 'failed');
      assert.equal((x!.detail as { code: string }).code, 'overrides');
    }
  });

/** The component of the instance at `path`. */
function componentAt(s: Scene, p: readonly number[]): number {
  let c = s.roots[p[0]!]!.component;
  for (const i of p.slice(1)) c = s.components[c]!.children[i]!.component;
  return c;
}
