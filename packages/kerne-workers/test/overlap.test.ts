import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { healFix, partFeed, type Scene, tessellateScene, type TessellationRequest, type Tessellator, workTimes }
  from '../../cad-scene/src/index.ts';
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
      lods: p.lods.map(({ mesh, ...l }) => ({ ...l, positions: digest(mesh.positions), indices: digest(mesh.indices),
        normals: digest(mesh.normals), faces: mesh.faces })) })),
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
  // (One worker: every job waits for the others; a time counting the wait would be far over its delay.)
  const pool = new KernePool({ backend: fake, workers: 1 });
  await pool.init();
  const heals = [60, 30, 90, 40], meshes = [50, 20, 70, 30];
  try {
    const s = healTestScene(), feed = partFeed();
    const healer: PartHealer = async (req, _p, meter) => {
      await pool.run({ ...fake, export: 'fakeJob' }, { mode: 'wait', ms: heals[req.source!.id - 100] }, { meter });
      return { model: req.model, changed: false, state: 'healed', diagnostics: [], ms: 0 };
    };
    // (A backend in the pool that waits a part's delay, its request's meter told by the pool.)
    const tess: Tessellator = {
      info: { ...pool.info, formats: ['cad-brep' as const] }, init: async () => {}, dispose: () => {},
      tessellate: (req: TessellationRequest) => {
        const k = s.parts.findIndex((p) => p.brep!.model.buffer.byteLength === req.data.byteLength
          && digest(p.brep!.model.buffer) === digest(req.data));
        return pool.tessellate({ ...req, format: 'step', data: new Uint8Array([4, meshes[k]! / 10]) });
      } };
    const t0 = performance.now();
    const healing = healScene(s, { healer, concurrency: 2, onReady: feed.push }).then(feed.end);
    await Promise.all([healing, tessellateScene(s, tess, { ...D, concurrency: 2, ready: feed, join: false,
      fill: false, orient: false, manifold: false, measures: false })]);
    const slack = 30;
    s.parts.forEach((p, k) => {
      const w = p.work!;
      assert.ok(w.heal!.ms >= heals[k]! - 1 && w.heal!.ms < heals[k]! + slack, `part ${k} healing ${w.heal!.ms}`);
      assert.ok(w.mesh!.ms >= meshes[k]! - 1 && w.mesh!.ms < meshes[k]! + slack, `part ${k} meshing ${w.mesh!.ms}`);
    });
    const w = workTimes(s, t0), sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
    assert.ok(w.healMs >= sum(heals) - 4 && w.healMs < sum(heals) + 4 * slack, `${w.healMs}`);
    assert.ok(w.meshMs >= sum(meshes) - 4 && w.meshMs < sum(meshes) + 4 * slack, `${w.meshMs}`);
    assert.ok(Math.abs(w.healShare - w.healMs / (w.healMs + w.meshMs)) < 1e-12);
    // (One worker: the wall time at least both sums.)
    assert.ok(w.wallMs >= sum(heals) + sum(meshes) - 8, `${w.wallMs}`);
    const lastHealed = Math.max(...s.parts.map((p) => p.work!.heal!.endMs));
    assert.ok(s.parts.some((p) => p.work!.mesh!.startMs < lastHealed), 'no part meshed while others healed');
  } finally {
    pool.dispose();
  }
});
