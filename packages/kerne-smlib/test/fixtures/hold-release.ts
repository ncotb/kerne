// A process whose worker thread loads the native binding first, then ends; the main thread then loads it: printed as
// JSON, what each ran, for runas.test.ts (a thread that ended gives the binding up).
import { Worker } from 'node:worker_threads';
import { MESH_PROFILES, TARGETS } from '@ncotb/cad-scene';
import { MODELS } from '../../../cad-brep/test/models.ts';
import { SmlibTessellator } from '../../src/index.ts';

const worker = new Worker(new URL('./hold-worker.ts', import.meta.url));
// Both listeners before the first wait: a worker that ended can have 'message' and 'exit' emitted in one callback.
const exited = new Promise((resolve) => worker.once('exit', resolve));
const first = await new Promise((resolve) => worker.once('message', resolve));
await exited;
const t = new SmlibTessellator();
await t.init();
const r = await t.tessellate({ target: TARGETS.rendering, format: 'cad-brep',
  data: new Uint8Array(MODELS.cube().finish().buffer), ...MESH_PROFILES.medium });
console.log(JSON.stringify({ worker: first, main: { ranAs: r.ranAs, triangles: r.indices.length / 3 } }));
