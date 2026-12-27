// serve's own pipeline, where its host gives none: kerne-pipeline's work over pools of kerne-workers' Node workers,
// the mesh cache a tess-cache file store where a directory is given. Its settings are the session's defaults
// (SessionOptions.settings), so a setting no client set is the same here and on every client.

import { DEFAULT_FILE_BYTES, FileStore } from '@ncotb/tess-cache';
import { KernePool, oracleHere } from '@ncotb/kerne-workers';
import { createPipeline } from '@ncotb/kerne-pipeline/pipeline';
import { defaultSettings, type TessellationSettings } from '@ncotb/kerne-pipeline/settings';
import { Tessellation } from '@ncotb/kerne-pipeline/tessellation';
import type { Pipeline } from '@ncotb/kerne-session';

/** What serve's pipeline is made with: as `kerne-cli convert` names them. */
export interface ServePipelineOptions {
  /** Parts tessellated (and healed) at once, each in a worker. */
  workers: number;
  /** The mesh cache's directory; none, no cache. */
  cache?: string;
  /** The cache's most bytes (default tess-cache's DEFAULT_FILE_BYTES). */
  cacheBytes?: number;
}

/** A pipeline, the settings it and the session start from, and what disposes its pools. */
export interface ServePipeline {
  /** The session's work. */
  pipeline: Pipeline;
  /** The settings a session's lay over: give the session the same (SessionOptions.settings). */
  defaults: TessellationSettings;
  /** The backends it meshes with, primary first, as /session.json says. */
  backends: string[];
  /** Its pools let go. */
  dispose(): void;
}

/** serve's pipeline (above), at the medium profile, the session's defaults. */
export function servePipeline(o: ServePipelineOptions): ServePipeline {
  const defaults = defaultSettings('medium');
  const store = o.cache === undefined ? undefined
    : new FileStore({ dir: o.cache, maxBytes: o.cacheBytes ?? DEFAULT_FILE_BYTES });
  const tessellation = new Tessellation({ pool: (opts) => new KernePool(opts),
    ...(store ? { store: async () => store } : {}) });
  const pipeline = createPipeline({ tessellation, workers: o.workers, defaults, oracle: oracleHere() });
  const backends = [defaults.backend, ...(defaults.fallback ? [defaults.fallback] : [])];
  return { pipeline, defaults, backends, dispose: () => tessellation.dispose() };
}
