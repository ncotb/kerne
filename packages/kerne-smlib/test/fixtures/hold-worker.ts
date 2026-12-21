// A worker thread meshing the cube with SmlibTessellator's default build, posting what ran and what was said: for
// runas.test.ts's checks that the native binding is held by one thread of a process.
import { parentPort } from 'node:worker_threads';
import { MESH_PROFILES, TARGETS } from '@ncotb/cad-scene';
import { MODELS } from '../../../cad-brep/test/models.ts';
import { SmlibTessellator } from '../../src/index.ts';

const t = new SmlibTessellator();
await t.init();
const r = await t.tessellate({ target: TARGETS.rendering, format: 'cad-brep',
  data: new Uint8Array(MODELS.cube().finish().buffer), ...MESH_PROFILES.medium });
parentPort!.postMessage({ ranAs: r.ranAs, triangles: r.indices.length / 3,
  said: r.diagnostics.map((d) => [d.code, (d.data as { kind?: string }).kind ?? null]) });
