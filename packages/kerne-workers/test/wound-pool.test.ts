// crit-manifold across faces on real parts, tess-kerne's meshes tidied in a pool's workers: faces wound against their
// neighbours over a closed shell counted on each (FaceRecords.misorientedAcrossEdges) and withheld under
// manufacturing. Both parts' cause is in the B-rep, not the meshing: PRO7071 #403's faces #370 and #382 face against
// their loops (healing flips their senses, and the healed part's mesh is sound); trj9_ap209-mp #462's face #304 is
// shared by two solids, so faces one of them the wrong way whatever its sense (healing leaves it).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { hasCode, poolTidier, type Scene, tessellateScene } from '@ncotb/cad-scene';
import { importStep } from '@ncotb/step-import';
import { KernePool, PooledTessellator } from '../src/node.ts';

const root = path.join(import.meta.dirname, '..', '..', '..');
const corpus = path.join(root, 'test_corpus/third_party/gkv311-opencascade-dataset/step');
const skip = !fs.existsSync(path.join(root, 'packages/tess-kerne/dist/tess_kerne.wasm')) ? 'tess-kerne not built'
  : !fs.existsSync(corpus) ? 'no corpus (test_corpus/third_party/pull.sh)' : false;
const module = new URL('../../cad-scene/src/index.ts', import.meta.url).href;

/** Part `id` of `file` imported (healed or not) and meshed by tess-kerne under `target`, tidied in the pool. */
async function meshed(pool: KernePool, file: string, id: number, heal: boolean, target: 'manufacturing' | 'rendering') {
  const { scene } = await importStep(new Uint8Array(fs.readFileSync(path.join(corpus, file))),
    heal ? {} : { heal: { heal: false } });
  const k = scene.parts.findIndex((p) => p.sources[0]?.id === id);
  const out = await tessellateScene(scene as Scene, new PooledTessellator(pool), { target, parts: [k],
    linearDeflection: 0.1, angularDeflection: 0.2617993877991494, tidier: poolTidier(pool, module) });
  const mesh = (target === 'manufacturing' ? scene.parts[k]!.meshForManufacturing : scene.parts[k]!.meshForRendering)!;
  const records = mesh.faceTriageRecords!;
  const across = new Map<number, number>();
  records.entityId.forEach((f, r) => { if (records.misorientedAcrossEdges[r]) across.set(f,
    records.misorientedAcrossEdges[r]!); });
  // The faces in error by crit-manifold (face.verdict's findings), and those withheld.
  const manifold = out.diagnostics.filter((d) => hasCode(d, 'face.verdict') && d.data.error
    && d.data.findings.some((x) => x.criterion === 'crit-manifold')).map((d) => hasCode(d, 'face.verdict') ? d.data.face
    : 0).sort((x, y) => x - y);
  return { scene, out, mesh, across, manifold, withheld: [...(mesh.withheldFaces ?? [])].sort((x, y) => x - y) };
}

test('real parts with faces wound against their neighbours: counted per face, withheld under manufacturing (kept '
  + 'under rendering); healing, where it can, flips the faces and none are', { skip, timeout: 300_000 }, async () => {
  const pool = new KernePool({ backend: { module: '@ncotb/tess-kerne', export: 'KerneTessellator',
    options: { develop: false } }, workers: 2 });
  await pool.init();
  try {
    // PRO7071 #403 unhealed: #370 and #382 each meet #349 along one model edge, every mesh edge there wound as #349's.
    const raw = await meshed(pool, 'PRO7071.stp', 403, false, 'manufacturing');
    assert.deepEqual([...raw.across.keys()].sort((x, y) => x - y), [349, 370, 382]);
    assert.equal(raw.across.get(349), raw.across.get(370)! + raw.across.get(382)!);
    assert.ok(raw.across.get(370)! > 0 && raw.across.get(382)! > 0);
    assert.deepEqual(raw.manifold, [349, 370, 382]);
    for (const f of raw.manifold) assert.ok(raw.withheld.includes(f), `#${f} withheld: ${raw.withheld}`);
    // Under rendering (its own meshing limits, so its own counts) the same faces, none in error for them: #349, sound
    // but for its neighbours, kept. (#370 and #382 fail crit-angle by tess-kerne's samples, healed or not, under
    // either target: not this.)
    const shown = await meshed(pool, 'PRO7071.stp', 403, false, 'rendering');
    assert.deepEqual([...shown.across.keys()].sort((x, y) => x - y), [349, 370, 382]);
    assert.deepEqual(shown.manifold, []);
    assert.ok(!shown.withheld.includes(349), String(shown.withheld));
    // Healed (the default): the senses flipped are those two faces', and nothing is wound against anything.
    const healed = await meshed(pool, 'PRO7071.stp', 403, true, 'manufacturing');
    const flipped = healed.scene.diagnostics.filter((d) => hasCode(d, 'heal.sensesFlipped'))
      .flatMap((d) => hasCode(d, 'heal.sensesFlipped') ? d.data.faces.map((f) => f.id) : []);
    assert.deepEqual(flipped.sort((x, y) => x - y), [370, 382]);
    assert.equal(healed.across.size, 0);
    assert.deepEqual(healed.manifold, []);
    assert.ok(!healed.withheld.includes(349), String(healed.withheld));
    // ap209 #462 (healed): #304, shared by the part's two solids, against each of its four neighbours in one.
    const shared = await meshed(pool, 'trj9_ap209-mp.stp', 462, true, 'manufacturing');
    assert.deepEqual([...shared.across].sort((x, y) => x[0] - y[0]), [[304, 4], [402, 1], [420, 1], [438, 1],
      [450, 1]]);
    assert.deepEqual(shared.manifold, [304, 402, 420, 438, 450]);
    for (const f of shared.manifold) assert.ok(shared.withheld.includes(f), `#${f} withheld: ${shared.withheld}`);
  } finally {
    pool.dispose();
  }
});
