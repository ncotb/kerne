// serve's own pipeline, where its host gives none: kerne-pipeline's work in one worker thread (workerPipeline), so
// serve's thread only passes messages and keeps its connections, its pools and mesh cache made there
// (pipeline-setup.ts). Its settings are the session's defaults (SessionOptions.settings), so a setting no client set
// is the same here and on every client.

import { defaultSettings, type TessellationSettings } from '@ncotb/kerne-pipeline/settings';
import { workerPipeline, type WorkerPipeline } from '@ncotb/kerne-pipeline/worker-pipeline';
import { SERVE_HOST_SETTINGS, type ServeSetupData } from './pipeline-setup.ts';

/** What serve's pipeline is made with: as `kerne-cli convert` names them. */
export type ServePipelineOptions = ServeSetupData;

/** A pipeline, the settings it and the session start from, and what ends its worker. */
export interface ServePipeline {
  /** The session's work. */
  pipeline: WorkerPipeline;
  /** The settings a session's lay over: give the session the same (SessionOptions.settings). */
  defaults: TessellationSettings;
  /** The backends it meshes with, primary first, as /session.json says. */
  backends: string[];
  /** The settings it owns (pipeline-setup.ts' SERVE_HOST_SETTINGS): give the server the same (its hostSettings). */
  hostSettings: readonly string[];
  /** Ends its worker and the pools in it. */
  close(): Promise<void>;
}

/** serve's pipeline (above), at the medium profile, the session's defaults. */
export function servePipeline(o: ServePipelineOptions): ServePipeline {
  const defaults = defaultSettings('medium');
  const pipeline = workerPipeline({ defaults, workers: o.workers, setup: new URL('./pipeline-setup.ts',
    import.meta.url), setupData: o });
  const backends = [defaults.backend, ...(defaults.fallback !== 'none' ? [defaults.fallback] : [])];
  return { pipeline, defaults, backends, hostSettings: SERVE_HOST_SETTINGS, close: () => pipeline.close() };
}
