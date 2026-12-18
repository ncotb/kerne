// RecordedHere: a backend run on the calling thread with its results' records measured as a pool's worker measures
// them, the part's size by tess-kerne included, so a part's faces are judged alike with and without a pool.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { TARGETS, type TessellationRequest, type Tessellator } from '@ncotb/cad-scene';
import { KerneTessellator } from '@ncotb/tess-kerne';
import { cube } from '../../cad-brep/test/models.ts';
import { KernePool, oracleHere, PooledTessellator, RecordedHere } from '../src/node.ts';
import { QuadsTessellator } from './quads-backend.ts';

const skip = fs.existsSync(path.join(import.meta.dirname, '..', '..', 'tess-kerne', 'dist', 'tess_kerne.wasm')) ? false
  : 'tess-kerne\'s module not built';
const req: TessellationRequest = { format: 'cad-brep', target: TARGETS.analysis,
  data: new Uint8Array(cube().finish().buffer), linearDeflection: 0.01, angularDeflection: 0.26, measures: true,
  records: true };

/** A backend wrapped as kerne-cli convert wraps one given init options: its partSize and the rest hidden. */
class Wrapped implements Tessellator {
  readonly inner: Tessellator;
  constructor(inner: Tessellator) { this.inner = inner; }
  get info() { return this.inner.info; }
  init() { return this.inner.init({ develop: false }); }
  tessellate(r: TessellationRequest) { return this.inner.tessellate(r); }
  dispose() { this.inner.dispose(); }
}

test('RecordedHere records a result as a pool\'s worker does: the part\'s size by tess-kerne, for a foreign backend '
  + 'and for tess-kerne behind a wrapper', { skip }, async () => {
  assert.equal(await oracleHere(), undefined);
  const size = await (async () => {
    const k = new KerneTessellator();
    await k.init();
    return k.partSize(req.data);
  })();
  assert.ok(size > 0);
  for (const [module, name, make] of [[new URL('./quads-backend.ts', import.meta.url).href, 'QuadsTessellator',
    () => { const q = new QuadsTessellator(); return new RecordedHere(q); }],
  ['@ncotb/tess-kerne', 'KerneTessellator', () => {
    const k = new KerneTessellator();
    return new RecordedHere(new Wrapped(k), k);
  }]] as const) {
    const pool = new PooledTessellator(new KernePool({ backend: { module, export: name,
      ...(name === 'KerneTessellator' ? { options: { develop: false } } : {}) }, workers: 1 }));
    await pool.init();
    const here = make();
    await here.init();
    try {
      const a = await pool.tessellate(req), b = await here.tessellate(req);
      assert.equal(b.records!.partSize, size, name);
      assert.deepEqual(b.records, a.records, name);
      // With tess-kerne's first meshing asked: a foreign backend's counted by tess-kerne, tess-kerne's its own (its
      // reported counts), as in a worker, where the backend is tess-kerne itself.
      const counted = { ...req, recordExpected: true };
      assert.deepEqual((await here.tessellate(counted)).records, (await pool.tessellate(counted)).records, name);
      // Not asked for, none measured.
      const { records: _r, ...rest } = req;
      assert.equal((await here.tessellate(rest)).records, undefined);
    } finally {
      pool.dispose();
      here.dispose();
    }
  }
});
