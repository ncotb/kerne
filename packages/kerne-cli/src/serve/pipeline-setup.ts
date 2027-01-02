// The setup module serve's pipeline worker imports (worker-pipeline.ts' `setup`): createPipeline's options made in
// the worker, kerne-workers' pools behind a tess-cache file store where a cache directory is given.

import { DEFAULT_FILE_BYTES, FileStore } from '@ncotb/tess-cache';
import { KernePool, oracleHere } from '@ncotb/kerne-workers';
import type { PipelineOptions } from '@ncotb/kerne-pipeline/pipeline';
import { Tessellation } from '@ncotb/kerne-pipeline/tessellation';

/**
 * The settings serve owns (PipelineOptions.hostSettings): its pipeline takes them from its own options, and its server
 * refuses a client's `settings` naming one (serve.hostSetting).
 */
export const SERVE_HOST_SETTINGS = ['workers'] as const;

/** What serve gives its pipeline's worker (structured-cloneable). */
export interface ServeSetupData {
  /** The meshing pool's workers. */
  workers: number;
  /** The mesh cache's directory; none, no cache. */
  cache?: string;
  /** The cache's most bytes (default tess-cache's DEFAULT_FILE_BYTES). */
  cacheBytes?: number;
}

/** createPipeline's options other than its defaults, for `data`. */
export default function setup(data: ServeSetupData): Omit<PipelineOptions, 'defaults'> {
  const store = data.cache === undefined ? undefined
    : new FileStore({ dir: data.cache, maxBytes: data.cacheBytes ?? DEFAULT_FILE_BYTES });
  const tessellation = new Tessellation({ pool: (o) => new KernePool(o),
    ...(store ? { store: async () => store } : {}) });
  return { tessellation, workers: data.workers, hostSettings: SERVE_HOST_SETTINGS, oracle: oracleHere() };
}
