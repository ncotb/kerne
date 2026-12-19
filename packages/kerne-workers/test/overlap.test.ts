import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { healFix, partFeed, type Scene, tessellateScene, type TessellationRequest, type Tessellator, type WorkMeter,
  workTimes } from '../../cad-scene/src/index.ts';
import { healScene, type PartHealer, poolHealer } from '../../cad-heal/src/index.ts';
import { healTestScene } from '../../cad-heal/test/scene.ts';
import { KernePool, PooledTessellator } from '../src/node.ts';
import { init as initGeom } from '@ncotb/cad-geom';

// (cad-geom on this thread, as every host that meshes loads it: tessellateScene measures here the records of a result
// that comes without them, taking the part's size from it; each test may run alone.)
await initGeom();

const healModule = new URL('../../cad-heal/src/index.ts', import.meta.url).href;
const kerne = { module: new URL('../../tess-kerne/src/index.ts', import.meta.url).href, export: 'KerneTessellator' };
const fake = { module: new URL('./fake-backend.ts', import.meta.url).href, export: 'FakeTessellator' };
const digest = (b: ArrayBufferView | ArrayBuffer | undefined) => b && createHash('sha256')
  .update(b instanceof ArrayBuffer ? new Uint8Array(b) : new Uint8Array(b.buffer, b.byteOffset, b.byteLength))
  .digest('hex');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const D = { target: 'rendering' as const, linearDeflection: 0.05, angularDeflection: 0.3, concurrency: 3 };

/** Everything a run leaves in the scene and returns that must not depend on timing (times aside). */
function outcome(s: Scene, r: Awaited<ReturnType<typeof tessellateScene>>) {
  return {
    parts: s.parts.map((p) => ({ model: digest(p.brep!.model.buffer), analysis: digest(p.brep!.analysis?.buffer),
      measures: p.measures && { by: p.measures.by, faces: [...p.measures.faces] },
      mesh: p.meshForRendering && (({ positions, indices, normals, ...m }) => ({ ...m, positions: digest(positions),
        indices: digest(indices), normals: digest(normals) }))(p.meshForRendering) })),
    scene: s.diagnostics, meshes: [...r.meshes.keys()], diagnostics: r.diagnostics,
  };
}

test('healing and meshing overlapped in one pool (each part meshed once healed, random delays on both sides) give '
  + 'what healing all, then meshing, gives, byte for byte', async () => {
  const pool = new KernePool({ backend: kerne, workers: 3 }), pooled = new PooledTessellator(pool);
  await pool.init();
  try {
    const serial = healTestScene();
    await healScene(serial);
    const expected = outcome(serial, await tessellateScene(serial, pooled, D));
    assert.equal(expected.meshes.length, 4);
    assert.ok(expected.scene.some((d) => healFix(d) === 'strayPole'));
    for (const seed of [1, 2, 3]) {
      let x = seed;
      const delay = () => sleep((x = (x * 1103515245 + 12345) % 2 ** 31) % 40);
      const heal = poolHealer(pool, healModule);
      const healer: PartHealer = async (req, progress, meter) => { await delay(); return heal(req, progress, meter); };
      const tess: Tessellator = Object.assign(Object.create(pooled) as Tessellator, {
        tessellate: async (req: TessellationRequest) => { await delay(); return pool.tessellate(req); } });
      const s = healTestScene(), feed = partFeed();
      const healing = healScene(s, { healer, concurrency: 3, onReady: feed.push, order: 'largest' })
        .then(feed.end, (e) => { feed.fail(e); throw e; });
      const [, r] = await Promise.all([healing, tessellateScene(s, tess, { ...D, ready: feed })]);
      assert.deepEqual(outcome(s, r), expected, `seed ${seed}`);
    }
  } finally {
    pool.dispose();
  }
});

test('the parts\' times: each phase\'s, by part, its jobs\' from a worker taking them, not their wait in the queue; '
  + 'meshing begins before healing ends', async () => {
  // (One worker: every job waits for the others. Checked by the order of events, not by how long anything took, which
  // a loaded host stretches: the spans the pool tells, recorded here, and the parts' times made from them.)
  const pool = new KernePool({ backend: fake, workers: 1 });
  await pool.init();
  const heals = [60, 30, 90, 40], meshes = [50, 20, 70, 30];
  type Told = { part: number; phase: 'heal' | 'mesh'; start: number; end: number };
  const told: Told[] = [];
  // (The meter given, wrapped to record each span the pool tells it.)
  const recording = (meter: WorkMeter | undefined, part: number, phase: Told['phase']): WorkMeter => ({
    add: (start, end) => { told.push({ part, phase, start, end }); meter?.add(start, end); } });
  try {
    const s = healTestScene(), feed = partFeed();
    const healer: PartHealer = async (req, _p, meter) => {
      const k = req.source!.id - 100;
      await pool.run({ ...fake, export: 'fakeJob' }, { mode: 'wait', ms: heals[k] },
        { meter: recording(meter, k, 'heal') });
      return { model: req.model, changed: false, state: 'healed', diagnostics: [], ms: 0 };
    };
    // (A backend in the pool that waits a part's delay, its request's meter told by the pool.)
    const tess: Tessellator = {
      info: { ...pool.info, formats: ['cad-brep' as const] }, init: async () => {}, dispose: () => {},
      tessellate: (req: TessellationRequest) => {
        const k = s.parts.findIndex((p) => p.brep!.model.buffer.byteLength === req.data.byteLength
          && digest(p.brep!.model.buffer) === digest(req.data));
        return pool.tessellate({ ...req, format: 'step', data: new Uint8Array([4, meshes[k]! / 10]),
          meter: recording(req.meter, k, 'mesh') });
      } };
    const t0 = performance.now();
    const healing = healScene(s, { healer, concurrency: 2, onReady: feed.push }).then(feed.end);
    await Promise.all([healing, tessellateScene(s, tess, { ...D, concurrency: 2, ready: feed, join: false,
      fill: false, orient: false, manifold: false, measures: false })]);
    // One span a job, each at least its delay (a wait never ends early); one worker, so no two overlap: a span that
    // counted a job's wait in the queue would overlap the job the worker ran meanwhile.
    assert.equal(told.length, 2 * s.parts.length);
    for (const t of told) {
      const delay = (t.phase === 'heal' ? heals : meshes)[t.part]!;
      assert.ok(t.end - t.start >= delay - 1, `part ${t.part} ${t.phase} ${t.end - t.start}`);
    }
    const inOrder = [...told].sort((a, b) => a.start - b.start);
    for (let i = 1; i < inOrder.length; i++) {
      assert.ok(inOrder[i]!.start >= inOrder[i - 1]!.end, `${inOrder[i - 1]!.phase} ${inOrder[i - 1]!.part} overlaps `
        + `${inOrder[i]!.phase} ${inOrder[i]!.part}`);
    }
    s.parts.forEach((p, k) => {
      const w = p.work!, h = told.find((t) => t.part === k && t.phase === 'heal')!;
      const m = told.find((t) => t.part === k && t.phase === 'mesh')!;
      // Healing's time its job's span alone; meshing's its job's from the worker taking it, plus this thread's work
      // on the result after it, never the time before the worker took it.
      assert.deepEqual([w.heal!.startMs, w.heal!.ms], [h.start, h.end - h.start], `part ${k} healing`);
      assert.equal(w.mesh!.startMs, m.start, `part ${k} meshing's start`);
      assert.ok(w.mesh!.ms >= m.end - m.start && w.mesh!.ms <= w.mesh!.endMs - m.start + 1e-9,
        `part ${k} meshing ${w.mesh!.ms}`);
      assert.ok(m.start >= h.end, `part ${k} meshed before it was healed`);
    });
    const w = workTimes(s, t0), sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
    assert.equal(w.healMs, sum(s.parts.map((p) => p.work!.heal!.ms)));
    assert.equal(w.meshMs, sum(s.parts.map((p) => p.work!.mesh!.ms)));
    assert.ok(Math.abs(w.healShare - w.healMs / (w.healMs + w.meshMs)) < 1e-12);
    const ends = s.parts.flatMap((p) => [p.work!.heal!.endMs, p.work!.mesh!.endMs]);
    assert.equal(w.wallMs, ends.reduce((a, b) => Math.max(a, b), t0) - t0);
    // (One worker, the spans apart: the wall time at least their sum.)
    assert.ok(w.wallMs >= sum(told.map((t) => t.end - t.start)), `${w.wallMs}`);
    const lastHealed = Math.max(...s.parts.map((p) => p.work!.heal!.endMs));
    assert.ok(s.parts.some((p) => p.work!.mesh!.startMs < lastHealed), 'no part meshed while others healed');
  } finally {
    pool.dispose();
  }
});
