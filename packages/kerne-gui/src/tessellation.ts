// The viewer's tessellation: kerne-pipeline's Tessellation over a pool of Web Workers on the viewer's own worker entry
// (tess-worker.ts, so Vite bundles the backends), in the model worker (its workers nested in it), behind the IndexedDB
// cache (its limit a share of the browser's storage quota, a handheld's smaller: tess-cache's storageLimit). The
// settings and their readers are kerne-pipeline's (its settings.ts), re-exported here; what only a page knows (its
// device, its cores, its storage) stays here.

import { IndexedDbStore, storageLimit } from '@ncotb/tess-cache/browser';
import { KernePoolBase, webWorkerHandle } from '@ncotb/kerne-workers/browser';
import { Tessellation as PipelineTessellation } from '@ncotb/kerne-pipeline/tessellation';
import type { DeviceClass } from './device.ts';

export * from '@ncotb/kerne-pipeline/settings';

/** The mesh cache's IndexedDB database. */
export const CACHE_NAME = 'kerne-gui';

/** The pipeline's Tessellation with the viewer's workers and cache. */
export class Tessellation extends PipelineTessellation {
  constructor() {
    super({
      // (The base, spawn required: KernePool's default spawn would put kerne-workers' own worker entry in the build, a
      // chunk without the dispose symbols' shim.)
      pool: (opts) => new KernePoolBase(() => webWorkerHandle(new Worker(new URL('./tess-worker.ts', import.meta.url),
        { type: 'module' })), opts),
      store: async (handheld) => new IndexedDbStore({ name: CACHE_NAME, maxBytes: await storageLimit(handheld) }),
    });
  }
}

/**
 * Workers: one less than the cores, as kerne-cli convert's; at most 3 on phones and tablets (device.ts: they have less
 * memory, and each worker holds its own backend heap).
 */
export function workerCount(device: DeviceClass, cores = navigator.hardwareConcurrency || 2): number {
  return Math.max(1, device === 'desktop' ? cores - 1 : Math.min(cores - 1, 3));
}

/** tess-kerne's ceiling on a face's triangles on phones and tablets (they have less memory); desktops its own. */
export const MOBILE_CAP_CEILING = 2e6;

/** The capCeiling the device asks, or none for tess-kerne's default. */
export function capCeilingOf(device: DeviceClass): number | undefined {
  return device === 'desktop' ? undefined : MOBILE_CAP_CEILING;
}

/** Empties the IndexedDB cache. */
export async function clearCache(): Promise<void> {
  await new IndexedDbStore({ name: CACHE_NAME }).clear();
}

/** Where the page remembers the build that last used the mesh cache (clearCacheForBuild). */
export const CACHE_BUILD_KEY = 'kerne-gui.cache-build';

/**
 * Empties the mesh cache the first time a build runs (`version`, the running one's: a new build has taken over),
 * before anything is meshed (Viewer.waitBeforeMeshing), as a safety net against entries an older build stored wrongly
 * (a timeout once kept a part on the fallback in every later load); remembered in `storage` once emptied. Whether it
 * emptied it. No version (tests, a page without one): nothing. Storage that can't be read or written: emptied each
 * time; a cache that can't be emptied: left, and tried again next time.
 */
export async function clearCacheForBuild(version: string, storage: Pick<Storage, 'getItem' | 'setItem'> | undefined,
  clear: () => Promise<void> = clearCache): Promise<boolean> {
  if (!version) return false;
  let last: string | null = null;
  try {
    last = storage?.getItem(CACHE_BUILD_KEY) ?? null;
  } catch { /* unknown: emptied */ }
  if (last === version) return false;
  try {
    await clear();
  } catch {
    return false;
  }
  try {
    storage?.setItem(CACHE_BUILD_KEY, version);
  } catch { /* not remembered: emptied again next time */ }
  return true;
}
