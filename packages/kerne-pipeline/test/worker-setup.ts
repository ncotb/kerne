// workerPipeline's `setup` in the tests, and the same stand-in tessellation in-process: a triangle per request whose
// first corner's x is the request's linear deflection (so a mesh shows the settings it was made with), after `delay`
// ms; `exit`, the worker's thread ends at the first request (`exitWhile`, at one made while a file exists);
// `throws`, setup fails.

import fs from 'node:fs';
import '../../cad-scene/test/host-modules.ts';
import { openBrep } from '@ncotb/cad-brep';
import { NO_MESH_JUDGE, setMeshJudge, type TessellationResult, type Tessellator } from '@ncotb/cad-scene';

// (As on the test's thread: the modules a host loads at startup, and no judge, the stand-in's results having no
// records.)
setMeshJudge(NO_MESH_JUDGE);

/** What the tests give setup. */
export interface FakeData {
  /** Milliseconds each request takes. */
  delay?: number;
  /** The thread ends at the first request. */
  exit?: boolean;
  /** The thread ends at a request while this file exists. */
  exitWhile?: string;
  /** Setup throws. */
  throws?: boolean;
}

/** The stand-in tessellation and its pool (its jobs run on the calling thread). */
export function fakeTessellation(data: FakeData = {}) {
  const pool = { run: async <T>(job: { module: string; export: string }, input: unknown,
    o: { onProgress?: (m: string) => void } = {}): Promise<T> => {
    const mod = await import(job.module);
    return (mod as Record<string, (i: unknown, p: (m: string) => void) => Promise<T>>)[job.export]!(
      input, o.onProgress ?? (() => {}));
  } };
  const tess: Tessellator = {
    info: { name: 'fake', version: '1', license: 'MIT', formats: ['cad-brep'], supportsFaceIds: true,
      supportsEdges: true, supportsCurves: false },
    init: async () => {},
    dispose: () => {},
    tessellate: async (req): Promise<TessellationResult> => {
      if (data.exit || (data.exitWhile && fs.existsSync(data.exitWhile))) process.exit(3);
      await new Promise((r) => setTimeout(r, data.delay ?? 0));
      const d = openBrep(req.data);
      return { origin: req.origin ?? [0, 0, 0],
        positions: Float32Array.of(req.linearDeflection, 0, 0, 1, 0, 0, 0, 1, 0),
        indices: Uint32Array.of(0, 1, 2), faces: [{ entityId: d.face.id.length ? d.face.id[0]! : null, start: 0,
          count: 3 }], splitOfBy: 'position', diagnostics: [] };
    },
  };
  return { get: async () => ({ tess, workers: 2, pool }), describe: () => ({ backend: 'fake 1', pools: 1 }),
    dispose: () => {} };
}

/** The setup: the stand-in tessellation and two workers. */
export default function setup(data: FakeData = {}) {
  if (data.throws) throw new Error('setup refused');
  return { tessellation: fakeTessellation(data), workers: 2 };
}
