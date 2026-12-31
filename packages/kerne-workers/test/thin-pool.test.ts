// poolThinner: cad-scene's thinJob in a KernePool's workers, against thinMesh on this thread.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Mesh, poolThinner, thinMesh } from '../../cad-scene/src/index.ts';
import { KernePool, PoolError } from '../src/node.ts';

const module = new URL('../../cad-scene/src/index.ts', import.meta.url).href;

/** Two faces of 6 x 6 quads on a wavy surface, each face's vertices its own, triangles in a scrambled order. */
function plain(): Mesh {
  const pos: number[] = [], nrm: number[] = [], ix: number[] = [];
  const faces: Mesh['faces'] = [];
  for (const [f, x0] of [[3, 0], [5, 60]] as const) {
    const base = pos.length / 3, start = ix.length;
    for (let i = 0; i <= 6; i++) for (let j = 0; j <= 6; j++) {
      const x = x0 + 10 * i, y = 10 * j;
      pos.push(x, y, 2 * Math.sin(x / 20) * Math.cos(y / 15));
      const l = Math.hypot(0.1 * Math.cos(x / 20), 0.1, 1);
      nrm.push(-0.1 * Math.cos(x / 20) / l, -0.1 / l, 1 / l);
    }
    const tris: number[][] = [];
    for (let i = 0; i < 6; i++) for (let j = 0; j < 6; j++) {
      const v = (a: number, b: number) => base + 7 * a + b;
      tris.push([v(i, j), v(i + 1, j), v(i + 1, j + 1)], [v(i, j), v(i + 1, j + 1), v(i, j + 1)]);
    }
    for (let k = 0; k < tris.length; k++) {
      const t = tris[(k * 29) % tris.length]!;
      ix.push(t[0]!, t[1]!, t[2]!);
    }
    faces.push({ source: f, start, count: ix.length - start });
  }
  return { origin: [1, 2, 3], positions: Float32Array.from(pos), normals: Float32Array.from(nrm),
    indices: Uint32Array.from(ix), faces, splitOfBy: 'position' };
}

test('poolThinner: thinJob in a pool\'s workers gives what thinMesh gives here (grid and oct16 normals, and '
  + 'neither); a job the workers haven\'t rejects with the pool\'s PoolError, code and job kept', async () => {
  const pool = new KernePool({ workers: 2 });
  await pool.init();
  try {
    const thin = poolThinner(pool, module);
    for (const options of [{ octNormals: true, quantizeWithin: 0.5 }, { octNormals: false }]) {
      const here = thinMesh(plain(), options);
      const there = await thin({ mesh: plain(), options });
      assert.deepEqual(there, here, JSON.stringify(options));
    }
    assert.ok(thinMesh(plain(), { quantizeWithin: 0.5 }).quantizedPositions, 'the grid admitted');
    await assert.rejects(poolThinner({ run: (job, input) => pool.run({ ...job, export: 'noSuchJob' }, input) },
      module)({ mesh: plain(), options: {} }), (e: unknown) => e instanceof PoolError && e.code === 'jobFailed'
      && e.job === 'noSuchJob');
  } finally {
    pool.dispose();
  }
});
