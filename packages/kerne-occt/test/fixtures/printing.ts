// A process meshing STEP text OCCT prints about (argv[2], a file) natively twice: in a kerne-workers pool (its worker
// a child process, which owns its output, so the binding captures OCCT's printing onto the part) and on this thread
// (not a pool's child, so nothing is captured and OCCT prints to this process's output). Printed last as one line of
// JSON, what each ran and said (its diagnostics' codes and data), for runas.test.ts, which reads the rest of this
// process's output as what OCCT printed.
import fs from 'node:fs';
import { TARGETS, type TessellationResult } from '@ncotb/cad-scene';
import { KernePool, PooledTessellator } from '@ncotb/kerne-workers';
import { OcctTessellator } from '../../src/index.ts';

const req = { target: TARGETS.rendering, format: 'step' as const,
  data: new Uint8Array(fs.readFileSync(process.argv[2]!)), linearDeflection: 1, angularDeflection: 0.5 };
const said = (r: TessellationResult) => ({ ranAs: r.ranAs, said: r.diagnostics.map((d) => [d.code, d.data]) });
const pool = new PooledTessellator(new KernePool({ backend: { module: import.meta.resolve('../../src/index.ts'),
  export: 'OcctTessellator', options: { runAs: 'native' } }, workers: 1, isolation: 'process' }));
await pool.init();
let inPool;
try { inPool = said(await pool.tessellate(req)); } finally { pool.dispose(); }
const t = new OcctTessellator();
await t.init({ runAs: 'native' });
const here = said(await t.tessellate(req));
console.log(JSON.stringify({ pool: inPool, here }));
