// A fresh process meshing everyKind at 0.01 times its size natively, printing the mesh as JSON: runas.test.ts compares
// it with the same part meshed after a large one in its own process.
import { transformBrep } from '@ncotb/cad-brep';
import { TARGETS } from '@ncotb/cad-scene';
import { MODELS } from '../../../cad-brep/test/models.ts';
import { SmlibTessellator } from '../../src/index.ts';

const t = new SmlibTessellator();
await t.init({ runAs: 'native' });
const d = transformBrep(MODELS.everyKind().finish(), [0.01, 0, 0, 0, 0.01, 0, 0, 0, 0.01, 0, 0, 0]).data;
const r = await t.tessellate({ target: TARGETS.rendering, format: 'cad-brep', data: new Uint8Array(d.buffer),
  origin: [0, 0, 0], linearDeflection: 0.0005, angularDeflection: 0.26, edgeAngularDeflection: 0.26, edges: true });
if (r.ranAs !== 'native') throw new Error('history.ts: the native binding didn\'t load');
console.log(JSON.stringify({ positions: Array.from(r.positions), indices: Array.from(r.indices) }));
