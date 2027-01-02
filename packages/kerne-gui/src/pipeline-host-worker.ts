// The pipeline worker of a viewer working alone: kerne-pipeline's createPipeline here, with the viewer's tessellation
// (its pool's workers nested in this one, its IndexedDB cache), served to the local server's thread
// (local-server-worker.ts) by kerne-pipeline's servePipeline. Its first message sets it up (`setup`: the settings a
// session's lay over, and the pool's workers); every other is the pipeline's port's. cad-oracle and cad-geom are
// loaded on this thread as the model worker loads them (kerne-workers' oracleHere): the pipeline waits for them.

import './dispose-symbols.ts';
import dracoWasm from 'draco3dgltf/draco_decoder_gltf.wasm?url';
import dracoEncoderWasm from 'draco3dgltf/draco_encoder.wasm?url';
import { createPipeline } from '@ncotb/kerne-pipeline/pipeline';
import { crossed, type FromWorker, type ToWorker } from '@ncotb/kerne-pipeline/pipeline-port';
import { servePipeline } from '@ncotb/kerne-pipeline/pipeline-serve';
import { oracleHere } from '@ncotb/kerne-workers';
import { Tessellation, type TessellationSettings } from './tessellation.ts';

/** What the local server's thread sends: the setup, once and first, then the pipeline's port's messages. */
export type ToPipelineWorker = { t: 'setup'; defaults: TessellationSettings; workers: number } | ToWorker;

const scope = globalThis as unknown as {
  postMessage(msg: FromWorker, transfer?: Transferable[]): void;
  onmessage: ((e: MessageEvent<ToPipelineWorker>) => void) | null;
};

let take: ((m: ToWorker) => void) | undefined;

scope.onmessage = (e) => {
  const m = e.data;
  if (m.t !== 'setup') {
    take?.(m);
    return;
  }
  try {
    take = servePipeline(createPipeline({ tessellation: new Tessellation(), workers: m.workers, defaults: m.defaults,
      oracle: oracleHere(), gltf: { draco: { locateFile: () => dracoWasm } },
      draco: { locateFile: () => dracoEncoderWasm } }), (msg, transfer) => scope.postMessage(msg, transfer));
    scope.postMessage({ t: 'ready' });
  } catch (err) {
    scope.postMessage({ t: 'setupFailed', error: crossed(err).message });
  }
};
