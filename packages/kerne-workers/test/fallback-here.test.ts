// FallbackTessellator on the calling thread (kerne-cli convert's --workers 0): a backend that gives no records has
// them measured there as a pool's worker measures them, the part's size by cad-geom included, so a part's faces are
// judged alike with and without a pool.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { FallbackTessellator, TARGETS, type TessellationRequest, type Tessellator } from '@ncotb/cad-scene';
import { Geometry } from '@ncotb/cad-geom';
import { KerneTessellator } from '@ncotb/tess-kerne';
import { cube } from '../../cad-brep/test/models.ts';
import { KernePool, oracleHere, PooledTessellator } from '../src/node.ts';
import { QuadsTessellator } from './quads-backend.ts';

const skip = fs.existsSync(path.join(import.meta.dirname, '..', '..', 'tess-kerne', 'dist', 'tess_kerne.wasm')) ? false
  : 'tess-kerne\'s module not built';
const req: TessellationRequest = { format: 'cad-brep', target: TARGETS.analysis,
  data: new Uint8Array(cube().finish().buffer), linearDeflection: 0.01, angularDeflection: 0.26, measures: true,
  records: true };

/** A backend wrapped as kerne-cli convert wraps one given init options: its own records hidden. */
class Wrapped implements Tessellator {
  readonly inner: Tessellator;
  constructor(inner: Tessellator) { this.inner = inner; }
  get info() { return this.inner.info; }
  init() { return this.inner.init({ develop: false }); }
  tessellate(r: TessellationRequest) { return this.inner.tessellate(r); }
  dispose() { this.inner.dispose(); }
}

test('FallbackTessellator here records a result as with a pool: the part\'s size by cad-geom, for a foreign backend '
  + 'and for tess-kerne', { skip }, async () => {
  assert.equal(await oracleHere(), undefined);
  using g = await Geometry.open(req.data);
  const want = g.partSize();
  assert.ok(want > 0);
  const backends = [[new URL('./quads-backend.ts', import.meta.url).href, 'QuadsTessellator',
    () => new QuadsTessellator()], ['@ncotb/tess-kerne', 'KerneTessellator',
    () => new Wrapped(new KerneTessellator())]] as const;
  for (const [module, name, make] of backends) {
    const pool = (): Tessellator => new PooledTessellator(new KernePool({ backend: { module, export: name,
      ...(name === 'KerneTessellator' ? { options: { develop: false } } : {}) }, workers: 1 }));
    const pooled = new FallbackTessellator(pool(), pool());
    const here = new FallbackTessellator(make(), make());
    await pooled.init();
    await here.init();
    try {
      const a = await pooled.tessellate(req), b = await here.tessellate(req);
      assert.equal(b.records!.partSize, want, name);
      assert.deepEqual(b.records, a.records, name);
    } finally {
      pooled.dispose();
      here.dispose();
    }
  }
});
