// A pipeline's optree work (pipeline.ts: run, mesh as a run, save, load, a fresh run) through a session, over the
// stand-in tessellation: what each work says, what the keep spares, what a file carries back. The sources: an STL
// tetrahedron (a part with no B-rep) and a STEP cube (a B-rep part), found by the host by their SHA-256.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import '../../cad-scene/test/host-modules.ts';
import { identity, NO_MESH_JUDGE, RECORDS_VERSION, type Scene, setMeshJudge, sha256, type TessellatorInfo }
  from '@ncotb/cad-scene';
import { readContainer, writeContainer } from '@ncotb/kerne-file';
import { anchorsOf, type DetailReport, type LedgerReport, type Outcome, parseOptree } from '@ncotb/kerne-optree';
import { isRefused, type WorkEvent, type WorkHost } from '@ncotb/kerne-session';
import { cube } from '../../cad-brep/test/models.ts';
import { decodeBlob } from '../src/blobs.ts';
import { DecodeError, decodeWorkEvent } from '../src/client-events.ts';
import type { DetailEvidence, DetailEvidenceOutput } from '@ncotb/cad-scene';
import type { FragmentDetails, HeldDetail, PartEvidence } from '../src/details.ts';
import { DEFAULT_EXPORT } from '../src/export-formats.ts';
import { exportModel } from '../src/export-model.ts';
import { buildOf } from '../src/pipeline.ts';
import { defaultSettings } from '../src/settings.ts';
import { server } from './session-server.ts';

setMeshJudge(NO_MESH_JUDGE);

const hex = async (b: Uint8Array) => Buffer.from(await sha256(new Uint8Array(b))).toString('hex');

const TET = new TextEncoder().encode(['solid t',
  ...[[[0, 0, 0], [0, 1, 0], [1, 0, 0]], [[0, 0, 0], [1, 0, 0], [0, 0, 1]], [[0, 0, 0], [0, 0, 1], [0, 1, 0]],
    [[1, 0, 0], [0, 1, 0], [0, 0, 1]]].flatMap((t) => ['facet normal 0 0 0', 'outer loop',
    ...t.map((v) => `vertex ${v.join(' ')}`), 'endloop', 'endfacet']), 'endsolid t', ''].join('\n'));

/** A cube's B-rep, placed once, as STEP. */
async function stepCube(): Promise<Uint8Array> {
  const s: Scene = { unit: 'millimetre', components: [], roots: [], materials: [], layers: [], overrides: [],
    properties: {}, diagnostics: [], rootParts: [{ part: 0, transform: identity() }],
    parts: [{ name: 'c', sources: [], properties: {}, origin: [0, 0, 0], brep: { model: cube().finish() } }] };
  const x = await exportModel(s, { ...DEFAULT_EXPORT, format: 'step', name: 'c' });
  const parts = x.chunks.map((c) => (typeof c === 'string' ? new TextEncoder().encode(c) : c));
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** Chunks as one array. */
function joinBytes(chunks: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

const types = (evs: readonly WorkEvent[]) => evs.map((e) => e.type).filter((t) => t !== 'importing');

/**
 * A server whose host finds both sources, and the import lines naming them (`keep` where asked); its stand-in meshes
 * after `delay` ms.
 */
async function setUp(keep = false, delay = 0) {
  const stp = await stepCube(), tet = TET.slice();
  const [hs, ht] = [await hex(stp), await hex(tet)];
  const sources = new Map([[hs, stp], [ht, tet]]);
  const sv = server(defaultSettings('medium'), {}, delay, undefined, false, sources);
  const k = keep ? ' keep=yes' : '';
  const lines = `import a1 "c.stp" size=${stp.length} sha256=${hs}${k}\n`
    + `import a2 "t.stl" size=${tet.length} sha256=${ht}${k}\n`;
  return { sv, lines, hs, ht, sources };
}

/** The scene blob a work's scene event names, decoded. */
const sceneOf = (sv: ReturnType<typeof server>, evs: readonly WorkEvent[]) => {
  const ev = evs.find((e) => e.type === 'scene')!;
  return decodeBlob(sv.blobs.kept.get(ev.scene as string)!.bytes) as { parts: Record<string, unknown>[] };
};

test('run: ran, the scene, each part meshed, the end; mesh again reuses the keep; new settings mesh again',
  async () => {
    const { sv, lines, hs, ht } = await setUp();
    const [run] = await sv.send({ type: 'edit', edits: [{ op: 'insert', text: lines }] });
    assert.equal(run!.outcome, 'done', JSON.stringify(run!.detail));
    const first = sv.said.get(run!.work)!;
    const t1 = types(first);
    assert.equal(t1[0], 'ran');
    assert.equal(t1[1], 'scene');
    assert.equal(t1.at(-1), 'done');
    assert.ok(t1.includes('mesh') && t1.includes('files'), t1.join(' '));
    assert.deepEqual(sv.asked.map((a) => a.sha256).sort(), [hs, ht].sort());
    // The cube's healing, said as its import's progress before the scene: its one part to heal, then healed.
    const healing = first.slice(0, first.findIndex((e) => e.type === 'ran')).flatMap((e) => {
      const p = e.type === 'importing' ? e.progress as { phase?: string; done?: number; total?: number } : undefined;
      return p?.phase === 'healing' ? [[p.done, p.total]] : [];
    });
    assert.deepEqual(healing, [[0, 1], [1, 1]]);
    assert.ok(!first.some((e) => e.type === 'healing' && (e.parts as number[]).length > 0));
    // The scene's sphere, before any mesh of this run: an estimate (the cube is a B-rep), holding the tetrahedron's
    // corners (the file's own numbers).
    const sphere = (sceneOf(sv, first) as unknown as { bounds?: { center: number[]; radius: number; from: string } })
      .bounds!;
    assert.equal(sphere.from, 'estimated');
    for (const v of [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1]]) {
      assert.ok(Math.hypot(v[0]! - sphere.center[0]!, v[1]! - sphere.center[1]!, v[2]! - sphere.center[2]!)
        <= sphere.radius * (1 + 1e-9));
    }
    // ran: both imports ran; the names table a row per import.
    const ran = first.find((e) => e.type === 'ran')!;
    const outcomes = decodeBlob(sv.blobs.kept.get(ran.outcomes as string)!.bytes) as { operation: string;
      status: string }[];
    assert.deepEqual(outcomes.map((o) => [o.operation, o.status]), [['a1', 'ran'], ['a2', 'ran']]);
    const names = decodeBlob(sv.blobs.kept.get(ran.names as string)!.bytes) as [string, number, number][];
    assert.deepEqual(names.map((n) => n[0]), ['a1', 'a2']);
    // As a client decodes it: the same rows, a Names table.
    const ranAs = await decodeWorkEvent(ran, async (h) => sv.blobs.kept.get(h)!.bytes);
    assert.ok(ranAs.type === 'ran');
    assert.deepEqual([...ranAs.names.entries()].map(([op, m]) => [op, m.offset, m.limit]), names);
    assert.ok(names.every((n) => n[1] !== n[2]));
    assert.deepEqual(decodeBlob(sv.blobs.kept.get(ran.notes as string)!.bytes), []);
    // Nothing held the first time.
    assert.ok(sceneOf(sv, first).parts.every((p) => p.held === undefined));

    // Mesh again: the tree run again, every part held, nothing meshed; no source asked again.
    const [again] = await sv.send({ type: 'mesh' });
    assert.equal(again!.outcome, 'done', JSON.stringify(again!.detail));
    const second = sv.said.get(again!.work)!;
    assert.deepEqual(types(second), ['ran', 'scene', 'done']);
    assert.equal(sv.asked.length, 2);
    const parts = sceneOf(sv, second).parts;
    const held = parts.map((p) => p.held as Record<string, unknown> | undefined);
    assert.ok(held.every((h) => h !== undefined));
    const brepAt = parts.findIndex((p) => p.brep !== undefined), plainAt = 1 - brepAt;
    assert.equal(typeof held[brepAt]!.model, 'string');
    assert.equal(typeof held[plainAt]!.facts, 'string');
    assert.equal(held[plainAt]!.drawn, 0);
    assert.ok(parts.every((p) => p.meshForRendering !== undefined));
    // As a client decodes it: the held parts by index, the B-rep part's model a blob.
    const scene = await decodeWorkEvent(second.find((e) => e.type === 'scene')!,
      async (h) => sv.blobs.kept.get(h)!.bytes);
    assert.ok(scene.type === 'scene' && 'held' in scene);
    assert.deepEqual([...scene.held.keys()].sort(), [0, 1]);
    assert.equal(scene.held.get(brepAt)!.modelBlob, held[brepAt]!.model);
    assert.equal(scene.held.get(plainAt)!.drawn, 0);
    assert.ok(Array.isArray(scene.held.get(plainAt)!.facts));

    // Another profile: the keep's set goes, every part meshed again.
    const [fine] = await sv.send({ type: 'settings', changes: { profile: 'fine' }, mesh: true });
    assert.equal(fine!.outcome, 'done', JSON.stringify(fine!.detail));
    const third = types(sv.said.get(fine!.work)!);
    assert.ok(third.includes('mesh') && third.includes('files'), third.join(' '));
    // Healing's settings: no change to the keep.
    const [heal] = await sv.send({ type: 'settings', changes: { healFit: 0.5 }, mesh: true });
    assert.deepEqual(types(sv.said.get(heal!.work)!), ['ran', 'scene', 'done']);
  });

test('save and load: the file carries the tree, the fragments, the parts, the scene; loaded, nothing opened',
  async () => {
    const { sv, lines, hs, ht } = await setUp(true);
    await sv.send({ type: 'edit', edits: [{ op: 'insert', text: lines }] });
    const [saved] = await sv.send({ type: 'save', request: { name: 'm', meshes: true, file: { name: 'm.kzip' } } });
    assert.equal(saved!.outcome, 'done', JSON.stringify(saved!.detail));
    const d = saved!.detail as { blob: string; name: string; notes: string };
    assert.equal(d.name, 'm.kzip');
    assert.deepEqual(decodeBlob(sv.blobs.kept.get(d.notes)!.bytes), []);
    assert.equal(sv.said.get(saved!.work)!.at(-1)!.type, 'saved');
    assert.deepEqual(sv.said.get(saved!.work)!.at(-1)!.file, { name: 'm.kzip' });
    const bytes = sv.blobs.kept.get(d.blob)!.bytes;
    const c = readContainer(bytes);
    assert.ok(!('code' in c));
    const kinds = (k: string) => c.blobs.filter((b) => b.kind === k).map((b) => b.key);
    assert.equal(kinds('fragment').length, 2);
    assert.equal(kinds('part').length, 2);
    assert.deepEqual(kinds('source').sort(), [hs, ht].sort());
    assert.deepEqual(kinds('scene'), ['bar']);
    // A part's kept meshing each: its key, the slot, the parameters' tag (16 hex digits).
    const meshKeys = kinds('mesh').sort();
    assert.equal(meshKeys.length, 2);
    assert.deepEqual(meshKeys.map((k) => k.split('.')[0]).sort(), kinds('part').sort());
    assert.ok(meshKeys.every((k) => /^[0-9a-f]{64}\.meshForRendering\.[0-9a-f]{16}$/.test(k)), meshKeys.join(' '));
    assert.equal(new Set(meshKeys.map((k) => k.split('.')[2])).size, 1);
    // (An import names no node: its line has no comment.)
    const text = new TextDecoder().decode(c.text!);
    assert.doesNotMatch(text, /^import .*#/m);

    // Loaded where no source is found: the tree said first, nothing asked, the run as before.
    const other = server(defaultSettings('medium'), { 'm.kzip': bytes }, 0, undefined, false, new Map());
    const [loaded] = await other.send({ type: 'load', file: { name: 'm.kzip' } });
    assert.equal(loaded!.outcome, 'done', JSON.stringify(loaded!.detail));
    const evs = other.said.get(loaded!.work)!;
    // Its saved meshing used: nothing meshed.
    assert.deepEqual(types(evs), ['tree', 'ran', 'scene', 'done']);
    assert.equal(evs[0]!.text, text);
    assert.deepEqual(other.asked, []);
    // Each part as it was: its held blobs (measures, facts, found edges; the model) the same bytes as a mesh again
    // gave before the save, so the same hashes.
    const [before] = await sv.send({ type: 'mesh' });
    const heldOf = (s: ReturnType<typeof server>, e: readonly WorkEvent[]) => sceneOf(s, e).parts.map((p) => p.held);
    assert.deepEqual(heldOf(other, evs), heldOf(sv, sv.said.get(before!.work)!));
    assert.ok(heldOf(other, evs).every((h) => h !== undefined));
    // Saved again from the loaded: the same sources kept (from the file).
    const [resaved] = await other.send({ type: 'save', request: { name: 'n', form: 'pair' } });
    const r = resaved!.detail as { blob: string; name: string; second: { blob: string; name: string } };
    assert.deepEqual([r.name, r.second.name], ['n.kops', 'n.kscn']);
    const c2 = readContainer(other.blobs.kept.get(r.second.blob)!.bytes);
    assert.ok(!('code' in c2));
    assert.deepEqual(c2.blobs.filter((b) => b.kind === 'source').map((b) => b.key).sort(), [hs, ht].sort());
    // Without meshes asked: none.
    assert.deepEqual(c2.blobs.filter((b) => b.kind === 'mesh'), []);
    // Under other settings, the saved meshing isn't used: every part meshed.
    const fine = server({ ...defaultSettings('fine') }, { 'm.kzip': bytes }, 0, undefined, false, new Map());
    const [l2] = await fine.send({ type: 'load', file: { name: 'm.kzip' } });
    const t2 = types(fine.said.get(l2!.work)!);
    assert.ok(t2.includes('mesh') && t2.includes('files'), t2.join(' '));
    // Nor by another build: the same settings, the tessellator's version another, every part meshed.
    const newer = server(defaultSettings('medium'), { 'm.kzip': bytes }, 0, undefined, false, new Map(), '2');
    const [l3] = await newer.send({ type: 'load', file: { name: 'm.kzip' } });
    assert.equal(l3!.outcome, 'done', JSON.stringify(l3!.detail));
    const t3 = types(newer.said.get(l3!.work)!);
    assert.ok(t3.includes('mesh') && t3.includes('files'), t3.join(' '));
    // A request that isn't a save's: failed, coded.
    const [bad] = await other.send({ type: 'save', request: { form: 'zip' } });
    assert.equal(bad!.outcome, 'failed');
    assert.equal((bad!.detail as { code: string }).code, 'save');
  });

test('a blob of a kind this build doesn\'t know survives a load and a save, byte for byte', async () => {
  const { sv, lines } = await setUp(true);
  await sv.send({ type: 'edit', edits: [{ op: 'insert', text: lines }] });
  const [saved] = await sv.send({ type: 'save', request: { name: 'm' } });
  const c = readContainer(sv.blobs.kept.get((saved!.detail as { blob: string }).blob)!.bytes);
  assert.ok(!('code' in c));
  const extra = Uint8Array.of(1, 2, 3, 250);
  const blobs = c.blobs.map((b) => ({ kind: b.kind, key: b.key, bytes: c.blob(b.kind, b.key) as Uint8Array }));
  const w = writeContainer(c.text, [...blobs, { kind: 'later-kind', key: 'x-1', bytes: extra }]);
  assert.ok(!('code' in w));
  const file = joinBytes([...w]);
  const other = server(defaultSettings('medium'), { 'm.kzip': file }, 0, undefined, false, new Map());
  const [loaded] = await other.send({ type: 'load', file: { name: 'm.kzip' } });
  assert.equal(loaded!.outcome, 'done', JSON.stringify(loaded!.detail));
  const [again] = await other.send({ type: 'save', request: { name: 'n' } });
  const c2 = readContainer(other.blobs.kept.get((again!.detail as { blob: string }).blob)!.bytes);
  assert.ok(!('code' in c2));
  assert.deepEqual(c2.blobs.filter((b) => b.kind === 'later-kind').map((b) => b.key), ['x-1']);
  assert.deepEqual(c2.blob('later-kind', 'x-1'), extra);
  // A known kind is never carried: the scene is this save's own, once.
  assert.equal(c2.blobs.filter((b) => b.kind === 'scene').length, 1);
  // A new tree drops what the file loaded held.
  const [fresh] = await other.send({ type: 'new' });
  assert.equal(fresh!.outcome, 'done');
  const [third] = await other.send({ type: 'save', request: { name: 'o' } });
  const c3 = readContainer(other.blobs.kept.get((third!.detail as { blob: string }).blob)!.bytes);
  assert.ok(!('code' in c3));
  assert.deepEqual(c3.blobs.filter((b) => b.kind === 'later-kind'), []);
});

test('save with meshes: a part with nothing kept (its run stopped before its mesh came) noted by its key',
  async () => {
    const { sv, lines } = await setUp(false, 30);
    const r = sv.session.command('c', { type: 'edit', edits: [{ op: 'insert', text: lines }] });
    assert.ok(!isRefused(r));
    const fx = r.effects.find((e) => 'start' in e)! as Extract<typeof r.effects[number], { start: number }>;
    sv.said.set(fx.start, []);
    const host = sv.host(fx.start);
    // (Stopped once the STL's file mesh is said: the cube's stand-in mesh, 30 ms later, never comes.)
    const watched: WorkHost = { ...host, say: (ev) => {
      host.say(ev);
      if (ev.type === 'files') sv.pipeline.stop(fx.start);
    } };
    const end = await sv.pipeline.start(fx, watched);
    assert.equal(end.outcome, 'cancelled');
    assert.ok(!sv.said.get(fx.start)!.some((e) => e.type === 'mesh'));
    sv.session.end(fx.start, end.outcome);
    const [saved] = await sv.send({ type: 'save', request: { name: 'm', meshes: true } });
    const d = saved!.detail as { blob: string; notes: string };
    const notes = decodeBlob(sv.blobs.kept.get(d.notes)!.bytes) as { code: string; data: { key: string } }[];
    const c = readContainer(sv.blobs.kept.get(d.blob)!.bytes);
    assert.ok(!('code' in c));
    // The STL's file mesh was drawn, so kept; the cube's part has nothing.
    const parts = c.blobs.filter((b) => b.kind === 'part').map((b) => b.key);
    const meshed = c.blobs.filter((b) => b.kind === 'mesh').map((b) => b.key.split('.')[0]!);
    assert.equal(parts.length, 2);
    assert.equal(meshed.length, 1);
    assert.deepEqual(notes.map((n) => [n.code, n.data.key]), [['save.noMesh', parts.find((k) => !meshed.includes(k))]]);
  });

test('save: a line naming a node ends with its first tree path as a comment', async () => {
  const { sv, lines } = await setUp();
  const [run] = await sv.send({ type: 'edit', edits: [{ op: 'insert', text: lines }] });
  const evs = sv.said.get(run!.work)!;
  const ran = evs.find((e) => e.type === 'ran')!;
  const names = decodeBlob(sv.blobs.kept.get(ran.names as string)!.bytes) as [string, number, number][];
  const [, offset] = names.find((n) => n[0] === 'a1')!;
  // The cube's part, by its scene id: its number in a1 the id less a1's offset.
  const parts = sceneOf(sv, evs).parts as { id: number; brep?: unknown }[];
  const n = parts.find((p) => p.brep !== undefined)!.id - offset;
  const [renamed] = await sv.send({ type: 'edit', edits: [{ op: 'insert', text: `rename a3 a1.${n} "box"\n` }] });
  assert.equal(renamed!.outcome, 'done', JSON.stringify(renamed!.detail));
  const [saved] = await sv.send({ type: 'save', request: { name: 'm' } });
  const c = readContainer(sv.blobs.kept.get((saved!.detail as { blob: string }).blob)!.bytes);
  assert.ok(!('code' in c));
  const text = new TextDecoder().decode(c.text!);
  assert.match(text, new RegExp(`^rename a3 a1\\.${n} "box" *# *\\S`, 'm'));
  assert.doesNotMatch(text, /^import .*#/m);
});

test('a fresh run drops what was made; an ordinary empty run keeps it', async () => {
  const { sv, lines } = await setUp();
  await sv.send({ type: 'edit', edits: [{ op: 'insert', text: lines }] });
  assert.equal(sv.asked.length, 2);
  // Every node removed, then undone: the fragments still held, no source asked again, every part held.
  await sv.send({ type: 'edit', edits: [{ op: 'remove', ids: ['a1', 'a2'] }] });
  const [undone] = await sv.send({ type: 'undo' });
  assert.equal(undone!.outcome, 'done', JSON.stringify(undone!.detail));
  assert.equal(sv.asked.length, 2);
  assert.deepEqual(types(sv.said.get(undone!.work)!), ['ran', 'scene', 'done']);
  // New, then the same lines again: made again, their sources asked again, meshed again.
  const [fresh] = await sv.send({ type: 'new' });
  assert.equal(fresh!.outcome, 'done');
  const [made] = await sv.send({ type: 'edit', edits: [{ op: 'insert', text: lines }] });
  assert.equal(made!.outcome, 'done', JSON.stringify(made!.detail));
  assert.equal(sv.asked.length, 4);
  const t = types(sv.said.get(made!.work)!);
  assert.ok(t.includes('mesh') && t.includes('files'), t.join(' '));
});

test('an import whose source isn\'t found: its outcome failed, the rest run', async () => {
  const { sv, lines, hs } = await setUp();
  const missing = lines.replace(hs, 'ef'.repeat(32));
  const [run] = await sv.send({ type: 'edit', edits: [{ op: 'insert', text: missing }] });
  assert.equal(run!.outcome, 'done', JSON.stringify(run!.detail));
  const ran = sv.said.get(run!.work)!.find((e) => e.type === 'ran')!;
  const outcomes = decodeBlob(sv.blobs.kept.get(ran.outcomes as string)!.bytes) as { operation: string;
    status: string; problem?: { code: string } }[];
  assert.deepEqual(outcomes.map((o) => [o.operation, o.status]), [['a1', 'failed'], ['a2', 'ran']]);
});

test('an import\'s resources: each asked of the host by its name and hash, beside the source it goes with',
  async () => {
    const { sv, lines, ht, sources } = await setUp();
    const res = Uint8Array.of(7, 8, 9), hr = await hex(res);
    sources.set(hr, res);
    const withRes = lines.replace(`sha256=${ht}`, `sha256=${ht} resources=(("r.bin" ${hr}))`);
    const [run] = await sv.send({ type: 'edit', edits: [{ op: 'insert', text: withRes }] });
    assert.equal(run!.outcome, 'done', JSON.stringify(run!.detail));
    const ran = sv.said.get(run!.work)!.find((e) => e.type === 'ran')!;
    const outcomes = decodeBlob(sv.blobs.kept.get(ran.outcomes as string)!.bytes) as { operation: string;
      status: string }[];
    assert.deepEqual(outcomes.map((o) => [o.operation, o.status]), [['a1', 'ran'], ['a2', 'ran']]);
    const asks = sv.asked.map((a) => [a.name, a.sha256, a.beside?.name, a.beside?.sha256]);
    assert.deepEqual(asks.filter((a) => a[0] === 'r.bin'), [['r.bin', hr, 't.stl', ht]]);
  });

test('a held part is neither judged nor chosen again: a run adding a part does its pool jobs alone', async () => {
  // (A second STL, the first twice as large: another part (a part's key is its geometry), the same jobs.)
  const t = TET.slice(), u = new TextEncoder().encode(new TextDecoder().decode(TET).replaceAll(' 1', ' 2'));
  const [ht, hu] = [await hex(t), await hex(u)];
  assert.notEqual(ht, hu);
  const sv = server(defaultSettings('medium'), {}, 0, undefined, false, new Map([[ht, t], [hu, u]]));
  const jobsOf = (from: number) => sv.jobs.slice(from).map((j) => `${j.module} ${j.export}`).sort();
  const [first] = await sv.send({ type: 'edit', edits: [{ op: 'insert',
    text: `import a1 "t.stl" size=${t.length} sha256=${ht}\n` }] });
  assert.equal(first!.outcome, 'done', JSON.stringify(first!.detail));
  const alone = jobsOf(0);
  assert.ok(alone.length > 0);
  const at = sv.jobs.length;
  const [second] = await sv.send({ type: 'edit', edits: [{ op: 'insert',
    text: `import a2 "u.stl" size=${u.length} sha256=${hu}\n` }] });
  assert.equal(second!.outcome, 'done', JSON.stringify(second!.detail));
  const said = sv.said.get(second!.work)!;
  assert.deepEqual(said.filter((e) => e.type === 'files').map((e) => e.part), [1]);
  assert.deepEqual(jobsOf(at), alone);
});

test('load: a file whose text has problems fails with the optree\'s codes and data, its text said first, nothing run',
  async () => {
    const { sv, lines } = await setUp(true);
    await sv.send({ type: 'edit', edits: [{ op: 'insert', text: lines }] });
    const [saved] = await sv.send({ type: 'save', request: { name: 'm' } });
    const c = readContainer(sv.blobs.kept.get((saved!.detail as { blob: string }).blob)!.bytes);
    assert.ok(!('code' in c));
    // The first import's line again at the end: its id taken.
    const text = new TextDecoder().decode(c.text!), rows = text.split('\n');
    const first = rows.findIndex((l) => l.startsWith('import a1 '));
    assert.ok(first > 0);
    const bad = text + rows[first] + '\n';
    const at = bad.split('\n').length - 1;
    const blobs = c.blobs.map((b) => ({ kind: b.kind, key: b.key, bytes: c.blob(b.kind, b.key) as Uint8Array }));
    const w = writeContainer(new TextEncoder().encode(bad), blobs);
    assert.ok(!('code' in w));
    const other = server(defaultSettings('medium'), { 'm.kzip': joinBytes([...w]) }, 0, undefined, false, new Map());
    const [loaded] = await other.send({ type: 'load', file: { name: 'm.kzip' } });
    assert.equal(loaded!.outcome, 'failed');
    const d = loaded!.detail as { code: string; problems: { code: string; data: unknown }[] };
    assert.equal(d.code, 'parse');
    assert.deepEqual(d.problems.map((p) => [p.code, p.data]), [['optree.repeatedId', { line: at, id: 'a1' }]]);
    // The text said as the file has it, then nothing: no run, no scene.
    const evs = other.said.get(loaded!.work)!;
    assert.deepEqual(types(evs), ['tree']);
    assert.equal(evs[0]!.text, bad);
  });

test('buildOf: the tessellator\'s name, version and mesh options (in any order), and the records\' version', () => {
  const info: TessellatorInfo = { name: 'kerne+smlib', version: '1; fallback smlib 2', license: 'x', formats: [],
    supportsFaceIds: true, supportsEdges: true, supportsCurves: false };
  const b = buildOf(info);
  assert.notEqual(buildOf({ ...info, version: '1; fallback smlib 3' }), b);
  assert.notEqual(buildOf({ ...info, name: 'kerne+occt' }), b);
  assert.notEqual(buildOf({ ...info, meshOptions: { capCeiling: 5 } }), b);
  assert.notEqual(buildOf({ ...info, meshOptions: { capCeiling: 5 } }),
    buildOf({ ...info, meshOptions: { capCeiling: 6 } }));
  assert.equal(buildOf({ ...info, meshOptions: { a: 1, b: 2 } }), buildOf({ ...info, meshOptions: { b: 2, a: 1 } }));
  assert.ok((JSON.parse(b) as unknown[]).includes(RECORDS_VERSION));
});

/** A run's outcomes, as its `ran` names them. */
const outcomesOf = (sv: ReturnType<typeof server>, evs: readonly WorkEvent[]) => {
  const ran = evs.find((e) => e.type === 'ran')!;
  return decodeBlob(sv.blobs.kept.get(ran.outcomes as string)!.bytes) as Outcome[];
};

/** TET as another solid: its part named `u`, a corner moved (so neither its name nor its geometry matches). */
const TET_U = new TextEncoder().encode(new TextDecoder().decode(TET).replaceAll('solid t', 'solid u')
  .replaceAll('vertex 1 0 0', 'vertex 2 0 0'));

/**
 * A server where a1 imported TET, then was made again from TET_U (renamed, a corner moved: every number lost, fresh
 * ones given), and a2 renames what a1 made last (a1.3, the part u): the ledger of the second make, the names it left.
 */
async function remade(more: Parameters<typeof server>[7] = {}) {
  const tet = TET.slice(), u = TET_U.slice();
  const [ht, hu] = [await hex(tet), await hex(u)];
  const sources = new Map([[ht, tet], [hu, u]]);
  const sv = server(defaultSettings('medium'), {}, 0, undefined, false, sources, '1', more);
  const line = `import a1 "t.stl" size=${tet.length} sha256=${ht}\n`;
  await sv.send({ type: 'edit', edits: [{ op: 'insert', text: line }] });
  return { sv, sources, u, hu };
}

test('an import made again: its ledger in its outcome, kept in its fragment\'s bytes', async () => {
  const { sv, u, hu } = await remade();
  const [changed] = await sv.send({ type: 'edit', edits: [{ op: 'change',
    text: `import a1 "u.stl" size=${u.length} sha256=${hu}` }] });
  assert.equal(changed!.outcome, 'done', JSON.stringify(changed!.detail));
  const ledger = outcomesOf(sv, sv.said.get(changed!.work)!).find((o) => o.operation === 'a1')!.ledger!;
  assert.deepEqual([ledger.carried, ledger.lost], [[], Int32Array.of(1, 2)]);
  // Saved with its fragment: loaded, the same ledger said.
  const [saved] = await sv.send({ type: 'save', request: { name: 'm', file: { name: 'm.kzip' } } });
  const bytes = sv.blobs.kept.get((saved!.detail as { blob: string }).blob)!.bytes;
  const other = server(defaultSettings('medium'), { 'm.kzip': bytes }, 0, undefined, false, new Map());
  const [loaded] = await other.send({ type: 'load', file: { name: 'm.kzip' } });
  assert.equal(loaded!.outcome, 'done', JSON.stringify(loaded!.detail));
  const again = outcomesOf(other, other.said.get(loaded!.work)!).find((o) => o.operation === 'a1')!.ledger;
  assert.deepEqual(again, ledger satisfies LedgerReport);
});

test('a text saved alone gives the names back: anchors written, matched by a load without the binary', async () => {
  const { sv, sources, u, hu } = await remade();
  await sv.send({ type: 'edit', edits: [{ op: 'change', text: `import a1 "u.stl" size=${u.length} sha256=${hu}` }] });
  const [renamed] = await sv.send({ type: 'edit', edits: [{ op: 'insert', text: 'rename a2 a1.3 "renamed"\n' }] });
  assert.deepEqual(outcomesOf(sv, sv.said.get(renamed!.work)!).map((o) => o.status), ['ran', 'ran']);
  const [saved] = await sv.send({ type: 'save', request: { name: 'n', form: 'pair' } });
  const d = saved!.detail as { blob: string };
  const text = sv.blobs.kept.get(d.blob)!.bytes;
  const anchors = anchorsOf(parseOptree(new TextDecoder().decode(text)).optree);
  // The part a2 names (a1.3), by its name and by the source it came from, which the line names.
  assert.deepEqual(anchors.map((a) => [a.names.map((r) => `${r.operation}.${r.number}`), a.at]),
    [[['a1.3'], undefined]]);
  assert.deepEqual(anchors[0]!.values.map(([k, v]) => [k, 'text' in v ? v.text : '']),
    [['kind', 'part'], ['name', 'u'], ['format', 'stl'], ['entity', '0']]);
  // Loaded alone: a1 made afresh (1 and 2 its fresh numbers), its part given 3 by the anchor: a2 runs.
  const alone = server(defaultSettings('medium'), { 'n.kops': text }, 0, undefined, false, sources);
  const [loaded] = await alone.send({ type: 'load', file: { name: 'n.kops' } });
  assert.equal(loaded!.outcome, 'done', JSON.stringify(loaded!.detail));
  const out = outcomesOf(alone, alone.said.get(loaded!.work)!);
  assert.deepEqual(out.map((o) => o.status), ['ran', 'ran']);
  assert.deepEqual(out[0]!.ledger!.carried, [{ tier: 'source', numbers: Int32Array.of(3) }]);
  assert.deepEqual(out[1]!.references, [{ name: 'a1.3', status: 'resolved', tier: 'source' }]);
  // Saved again: the anchor written again, the same.
  const [resaved] = await alone.send({ type: 'save', request: { name: 'n', form: 'pair' } });
  const text2 = alone.blobs.kept.get((resaved!.detail as { blob: string }).blob)!.bytes;
  assert.deepEqual(anchorsOf(parseOptree(new TextDecoder().decode(text2)).optree), anchors);
  // Without the anchor (the control): a1's part is 1, and a2's name never made.
  const bare = new TextDecoder().decode(text).split('\n').filter((l) => !l.startsWith('anchor ')).join('\n');
  const control = server(defaultSettings('medium'), { 'n.kops': new TextEncoder().encode(bare) }, 0, undefined, false,
    sources);
  const [l2] = await control.send({ type: 'load', file: { name: 'n.kops' } });
  const out2 = outcomesOf(control, control.said.get(l2!.work)!);
  assert.deepEqual(out2.map((o) => o.status), ['ran', 'failed']);
  assert.deepEqual(out2[1]!.problem!.data, { operation: 'a2', name: 'a1.3', why: 'never' });
});

test('ran.rewrites: the matcher\'s pairs an override or the selection holds, in order, each once; a swap whole; '
  + 'its reports in the outcome', async () => {
    let calls = 0, asked: readonly HeldDetail[] = [];
    const report: DetailReport = { part: 'a1.9', lost: ['faces/face#7'], candidateAt: Int32Array.of(0, 1),
      candidates: ['faces/face#8'], overlapSkipped: 1, ended: false };
    const matchDetails = async (_op: string, _e: unknown, _n: unknown, held: readonly HeldDetail[]) => {
      calls++;
      asked = held;
      return { moved: [['a1.9', 'faces/face#13', 'faces/face#20'], ['a1.9', 'faces/face#12', 'faces/face#13'],
        ['a1.9', 'faces/face#12', 'faces/face#14'], ['a1.9', 'faces/face#5', 'faces/face#6'],
        ['a1.9', 'faces/face#7', ''], ['a1.9', 'faces/face#15', 'faces/face#15'],
        ['a1.8', 'faces/face#1', 'faces/face#2']] as [string, string, string][], report: [report] };
    };
    const { sv, u, hu } = await remade({ matchDetails });
    assert.equal(calls, 0);
    await sv.send({ type: 'select', mode: 'set', paths: ['a1.9/faces/face#12', 'a1.9/faces/face#7',
      'a1.9/faces/face#15', 'a1.9', 'x/y'] });
    await sv.send({ type: 'appearance', changes: [['a1.9/faces/face#13', { hidden: true }]] });
    const [changed] = await sv.send({ type: 'edit', edits: [{ op: 'change',
      text: `import a1 "u.stl" size=${u.length} sha256=${hu}` }] });
    const ran = sv.said.get(changed!.work)!.find((e) => e.type === 'ran')!;
    assert.deepEqual(ran.rewrites, [['a1.9', 'faces/face#12', 'faces/face#13'],
      ['a1.9', 'faces/face#13', 'faces/face#20']]);
    assert.equal(calls, 1);
    // Asked of the details held below the import's parts only (the appearance's, then the selection's), each once.
    assert.deepEqual(asked.map((h) => [h.part, h.number, h.detail]), [['a1.9', 9, 'faces/face#13'],
      ['a1.9', 9, 'faces/face#12'], ['a1.9', 9, 'faces/face#7'], ['a1.9', 9, 'faces/face#15']]);
    const a1 = outcomesOf(sv, sv.said.get(changed!.work)!).find((o) => o.operation === 'a1')!;
    assert.deepEqual(a1.details, [report]);
    // Decoded for a client as said.
    const fetch = async (h: string) => sv.blobs.kept.get(h)!.bytes.slice();
    const decoded = await decodeWorkEvent(ran, fetch) as { rewrites?: unknown };
    assert.deepEqual(decoded.rewrites, ran.rewrites);
    for (const bad of [[['a1.9', 'faces/face#1']], [['a1.9', 'x', 3]], 'no']) {
      await assert.rejects(decodeWorkEvent({ ...ran, rewrites: bad as never }, fetch),
        (e: unknown) => e instanceof DecodeError && e.code === 'field' && e.field === 'rewrites');
    }
    // A run that made nothing again: no rewrites, the matcher not asked.
    const [again] = await sv.send({ type: 'edit', edits: [{ op: 'insert', text: 'component a5 "c"\n' }] });
    assert.equal('rewrites' in sv.said.get(again!.work)!.find((e) => e.type === 'ran')!, false);
    assert.equal(calls, 1);
  });

test('detail anchors: a save keeps each held detail\'s evidence; a load without the binary whose import is made from '
  + 'other bytes finds the details from it', async () => {
    const evidenceAsked: string[][] = [];
    const detailEvidence = async (_op: string, _f: unknown, held: readonly HeldDetail[]) => {
      evidenceAsked.push(held.map((h) => `${h.part} ${h.detail}`));
      const out = new Map<string, PartEvidence | undefined>();
      for (const h of held) {
        const r = out.get(h.part) as DetailEvidenceOutput | undefined ?? { evidence: [], missing: [], work: 0 };
        if (h.detail === 'faces/face#99') r.missing.push(h.detail);
        else r.evidence.push({ detail: h.detail, tol: 0.001, surf: 'plane', vs: [0, 0.5, 1e-7], sh: 'ab' });
        out.set(h.part, r);
      }
      return out;
    };
    const { sv, sources, u, hu } = await remade({ detailEvidence });
    await sv.send({ type: 'select', mode: 'set', paths: ['a1.9/faces/face#12', 'a1.9/faces/face#99', 'a1.9'] });
    await sv.send({ type: 'appearance', changes: [['a1.6/a1.8/edges/edge#3', { hidden: true }]] });
    const [saved] = await sv.send({ type: 'save', request: { name: 'n', form: 'pair' } });
    assert.equal(saved!.outcome, 'done', JSON.stringify(saved!.detail));
    const text = new TextDecoder().decode(sv.blobs.kept.get((saved!.detail as { blob: string }).blob)!.bytes);
    // Asked of the held details in the keys' order; one anchor each with evidence, under its key's names.
    assert.deepEqual(evidenceAsked, [['a1.8 edges/edge#3', 'a1.9 faces/face#12', 'a1.9 faces/face#99']]);
    const below = anchorsOf(parseOptree(text).optree).filter((a) => a.at !== undefined);
    assert.deepEqual(below.map((a) => [a.names.map((r) => `${r.operation}.${r.number}`), a.at]),
      [[['a1.6', 'a1.8'], 'edges/edge#3'], [['a1.9'], 'faces/face#12']]);
    assert.deepEqual(below[1]!.values.map(([k, v]) => [k, v.kind === 'list' ? v.items.map((x) => 'text' in x
      ? x.text : '') : v.text]), [['tol', '0.001'], ['surf', 'plane'], ['sh', 'ab'], ['vs', ['0', '0.5', '1e-7']]]);
    // Loaded alone where the line's source is gone, then made from other bytes: found from the anchors.
    const anchoredAsked: { held: string[]; evidence: [string, string[]][] }[] = [];
    let said: FragmentDetails = { moved: [['a1.9', 'faces/face#12', 'faces/face#30']], report: [] };
    const matchAnchored = async (_op: string, _n: unknown, held: readonly HeldDetail[],
      evidence: ReadonlyMap<string, readonly DetailEvidence[]>) => {
      anchoredAsked.push({ held: held.map((h) => `${h.part} ${h.detail}`), evidence: [...evidence].map(([p, es]) =>
        [p, es.map((e) => e.detail)]) });
      return said;
    };
    const uOnly = new Map([[hu, u]]);
    const alone = server(defaultSettings('medium'), { 'n.kops': new TextEncoder().encode(text) }, 0, undefined, false,
      uOnly, '1', { matchAnchored, detailEvidence });
    await alone.send({ type: 'load', file: { name: 'n.kops' } });
    await alone.send({ type: 'select', mode: 'set', paths: ['a1.9/faces/face#12'] });
    const [changed] = await alone.send({ type: 'edit', edits: [{ op: 'change',
      text: `import a1 "u.stl" size=${u.length} sha256=${hu}` }] });
    const ran = alone.said.get(changed!.work)!.find((e) => e.type === 'ran')!;
    assert.deepEqual(ran.rewrites, [['a1.9', 'faces/face#12', 'faces/face#30']]);
    // Held: the loaded override's edge and the selection's face.
    assert.deepEqual(anchoredAsked, [{ held: ['a1.8 edges/edge#3', 'a1.9 faces/face#12'], evidence: [['a1.8',
      ['edges/edge#3']],
      ['a1.9', ['faces/face#12']]] }]);
    // The source the line names at hand: no matching from anchors (the ids are that source's).
    const withSource = server(defaultSettings('medium'), { 'n.kops': new TextEncoder().encode(text) }, 0, undefined,
      false, sources, '1', { matchAnchored });
    await withSource.send({ type: 'load', file: { name: 'n.kops' } });
    await withSource.send({ type: 'select', mode: 'set', paths: ['a1.9/faces/face#12'] });
    await withSource.send({ type: 'edit', edits: [{ op: 'insert', text: 'component a5 "c"\n' }] });
    assert.equal(anchoredAsked.length, 1);
    // A bad anchor: said with its key, its detail taken as unanchored (no evidence given for it).
    said = { moved: [], report: [{ part: 'a1.9', lost: ['faces/face#12'], candidateAt: Int32Array.of(0, 1),
      candidates: ['faces/face#31'], overlapSkipped: 0, ended: false, unanchored: 1 }] };
    const bad = text.split('\n').map((l) => (l.includes('at="faces/face#12"') ? l.replace('tol=0.001', 'tol="x"')
      : l)).join('\n');
    assert.notEqual(bad, text);
    const badly = server(defaultSettings('medium'), { 'n.kops': new TextEncoder().encode(bad) }, 0, undefined, false,
      uOnly, '1', { matchAnchored, detailEvidence });
    await badly.send({ type: 'load', file: { name: 'n.kops' } });
    await badly.send({ type: 'select', mode: 'set', paths: ['a1.9/faces/face#12'] });
    const [c2] = await badly.send({ type: 'edit', edits: [{ op: 'change',
      text: `import a1 "u.stl" size=${u.length} sha256=${hu}` }] });
    const a1 = outcomesOf(badly, badly.said.get(c2!.work)!).find((o) => o.operation === 'a1')!;
    const diag = a1.diagnostics.find((d) => d.code === 'import.badAnchor');
    assert.deepEqual(diag?.data, { operation: 'a1', part: 'a1.9', detail: 'faces/face#12', key: 'tol' });
    assert.deepEqual(anchoredAsked[1]!.evidence, [['a1.8', ['edges/edge#3']]]);
    // Found lost since: a save keeps its anchor as the text had it, asking no evidence of it (only of the edge the
    // run didn't find lost).
    evidenceAsked.length = 0;
    const [resaved] = await badly.send({ type: 'save', request: { name: 'n', form: 'pair' } });
    const text2 = new TextDecoder().decode(badly.blobs.kept.get((resaved!.detail as { blob: string }).blob)!.bytes);
    assert.deepEqual(evidenceAsked, [['a1.8 edges/edge#3']]);
    const kept = anchorsOf(parseOptree(text2).optree).filter((a) => a.at === 'faces/face#12');
    assert.deepEqual(kept.map((a) => a.values[0]), [['tol', { kind: 'string', text: 'x' }]]);
  });
