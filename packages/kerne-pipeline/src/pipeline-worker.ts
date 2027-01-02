// The worker thread workerPipeline starts (worker-pipeline.ts): createPipeline here, served to the host's thread by
// pipeline-serve.ts's servePipeline over the thread's port.

import { parentPort, workerData } from 'node:worker_threads';
import { defaultWorkers, KernePool, oracleHere } from '@ncotb/kerne-workers';
import { createPipeline, type PipelineOptions } from './pipeline.ts';
import { crossed, type FromWorker, type ToWorker } from './pipeline-port.ts';
import { servePipeline } from './pipeline-serve.ts';
import type { TessellationSettings } from './settings.ts';
import { Tessellation } from './tessellation.ts';

const port = parentPort!;
const data = workerData as { defaults: TessellationSettings; workers?: number; setup?: string; setupData?: unknown };
const send = (m: FromWorker, transfer: ArrayBuffer[] = []) => port.postMessage(m, transfer);

async function options(): Promise<PipelineOptions> {
  if (data.setup) {
    const made = await (await import(data.setup)).default(data.setupData, data.defaults);
    return { ...made, defaults: data.defaults };
  }
  const workers = data.workers ?? defaultWorkers();
  return { tessellation: new Tessellation({ pool: (o) => new KernePool(o) }), workers, defaults: data.defaults,
    oracle: oracleHere() };
}

try {
  port.on('message', servePipeline(createPipeline(await options()), send) as (m: ToWorker) => void);
  send({ t: 'ready' });
} catch (e) {
  send({ t: 'setupFailed', error: crossed(e).message });
}
