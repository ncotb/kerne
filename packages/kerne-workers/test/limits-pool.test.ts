// A pool's info carries its backend's limits (TessellatorInfo.limits) as its workers' init resolved them, so a mesh
// cache in front of the pool clears the backend's entries when they change (tess-cache).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { KernePool, PooledTessellator } from '../src/node.ts';

const skip = fs.existsSync(path.join(import.meta.dirname, '..', '..', 'tess-kerne', 'dist', 'tess_kerne.wasm')) ? false
  : 'tess-kerne\'s module not built';

test("a pool's info has its workers' limits: the options given, the cap ceiling out of the mesh options", { skip },
  async () => {
    const pool = new PooledTessellator(new KernePool({ backend: { module: '@ncotb/tess-kerne',
      export: 'KerneTessellator', options: { capCeiling: 2e6, memoryBudget: 123_456, develop: false } }, workers: 1 }));
    await pool.init();
    try {
      assert.deepEqual(pool.info.limits, { capCeiling: 2e6, memoryBudget: 123_456 });
      assert.deepEqual(pool.info.meshOptions, { develop: false });
    } finally {
      pool.dispose();
    }
  });
