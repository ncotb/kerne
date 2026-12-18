// A tessellated mesh names the model and analysis it was made from (Mesh.sourceBrepHash) alike with and without a
// pool: hashed in the pool's worker (the result's sourceBrepHash), else by tessellateScene on its own thread.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { modelHash, writeAnalysis } from '@ncotb/cad-brep';
import { FallbackTessellator, type Scene, TARGETS, tessellateScene, type Tessellator } from '@ncotb/cad-scene';
import { cube } from '../../cad-brep/test/models.ts';
import { KernePool, oracleHere, PooledTessellator } from '../src/node.ts';
import { QuadsTessellator } from './quads-backend.ts';

const sha = (...xs: Uint8Array[]) => {
  const h = createHash('sha256');
  for (const x of xs) h.update(x);
  return h.digest();
};

/** A scene of one cube part, with an analysis of its model. */
async function scene(): Promise<Scene> {
  const model = cube().finish();
  const analysis = writeAnalysis({ analysis: { model: [...await modelHash(model)], uncertainty: [1e-6],
    measureRelTol: [NaN], measureProject: [0] } });
  return { unit: 'millimetre', components: [], roots: [], materials: [], layers: [], overrides: [], properties: {},
    diagnostics: [], parts: [{ name: 'cube', sources: [{ format: 'step', id: 1 }], properties: {}, origin: [0, 0, 0],
      lods: [], brep: { model, analysis } }] };
}

test('the model\'s hash on a tessellated mesh: the pool\'s worker\'s equals tessellateScene\'s here, the fallback '
  + 'over pools too, each the digest of the model\'s and the analysis\'s', async () => {
  assert.equal(await oracleHere(), undefined);
  const opts = { target: 'rendering' as const, linearDeflection: 0.01, angularDeflection: 0.5 };
  const hashOf = async (t: Tessellator) => {
    const s = await scene();
    const r = await tessellateScene(s, t, opts);
    const b = s.parts[0]!.brep!;
    return { got: r.meshes.get(0)!.sourceBrepHash, want: sha(sha(new Uint8Array(b.model.buffer)),
      sha(new Uint8Array(b.analysis!.buffer))).toString('hex') };
  };
  const here = new QuadsTessellator();
  await here.init();
  const h = await hashOf(here);
  assert.equal(h.got, h.want);
  const backend = { module: new URL('./quads-backend.ts', import.meta.url).href, export: 'QuadsTessellator' };
  const pool = new PooledTessellator(new KernePool({ backend, workers: 1 }));
  const other = new PooledTessellator(new KernePool({ backend, workers: 1 }));
  await pool.init();
  await other.init();
  try {
    // (The worker's: a result tessellateScene is given carries it.)
    const s = await scene(), b = s.parts[0]!.brep!;
    const r = await pool.tessellate({ format: 'cad-brep', data: new Uint8Array(b.model.buffer),
      analysis: new Uint8Array(b.analysis!.buffer), linearDeflection: 0.01, angularDeflection: 0.5,
      target: TARGETS.rendering });
    assert.equal(r.sourceBrepHash, h.want);
    assert.deepEqual(await hashOf(pool), h);
    assert.deepEqual(await hashOf(new FallbackTessellator(pool, other)), h);
  } finally {
    pool.dispose();
    other.dispose();
  }
});
