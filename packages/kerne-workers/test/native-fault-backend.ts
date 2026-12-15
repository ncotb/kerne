// A backend for the pool tests whose faults are real native ones: tess-kerne's native binding (build.sh native),
// loaded directly and called through its test-only export, which src/index.ts never calls. The first payload byte
// picks: 0 a segfault, 1 an abort, 2 spin in native code for data[1] x 100 ms of CPU; each first reports the process
// id as a progress's faceId. Only for a worker process: on a worker thread each fault ends the test run.

import type { TessellationProgress, TessellationRequest, TessellationResult, Tessellator } from '@ncotb/cad-scene';

/** The binding's file for this platform, as tess-kerne's build names it. */
export const NATIVE_BINDING = decodeURIComponent(new URL(
  `../../tess-kerne/dist/tess_kerne-${process.platform}-${process.arch}.node`, import.meta.url).pathname);

export class NativeFaultTessellator implements Tessellator {
  readonly info = { name: 'native-fault', version: '1', license: 'AGPL-3.0-only', formats: ['step' as const],
    supportsFaceIds: true, supportsEdges: false, supportsCurves: false };
  private fault: ((kind: number, ms: number) => void) | undefined;

  async init(): Promise<void> {
    const m: { exports: { testOnlyFault?: (kind: number, ms: number) => void } } = { exports: {} };
    process.dlopen(m, NATIVE_BINDING);
    if (typeof m.exports.testOnlyFault !== 'function') throw new Error('the binding has no testOnlyFault');
    this.fault = m.exports.testOnlyFault;
  }

  async tessellate(req: TessellationRequest, onProgress?: (p: TessellationProgress) => void):
    Promise<TessellationResult> {
    const [kind = 0, arg = 0] = req.data;
    onProgress?.({ message: 'faulting', faceId: process.pid });
    this.fault!(kind, arg * 100);
    return { origin: [0, 0, 0], positions: new Float32Array(9), indices: new Uint32Array([0, 1, 2]),
      faces: [{ entityId: null, start: 0, count: 3 }], splitOfBy: 'position', diagnostics: [] };
  }

  dispose(): void {}
}
