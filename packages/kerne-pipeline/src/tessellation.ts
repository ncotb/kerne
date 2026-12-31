// Tessellation for the pipeline: a pool of workers running OCCT, SMLib or our own tessellator (tess-kerne), behind
// the mesh cache by default (never for tess-kerne's debugging switch, whose meshes the cache can't tell apart). The
// host gives the pool (kerne-workers' browser or Node build, with its worker entry: the viewer's tess-worker.ts, so
// Vite bundles the backends; Node's KernePool, which finds them by name) and the cache's store (tess-cache's IndexedDB
// or file store): nothing here names a browser or Node API. With a fallback backend, a second pool and cache, for the
// parts the first fails (cad-scene's FallbackTessellator), each face's mesh chosen and judged by the settings' target
// (rendering by default: cad-scene's targets.ts), a face in error withheld. The pools are made when first needed and
// kept for later files; changing a backend, the cache, the workers' count, the timeout, tess-kerne's switch or cap, or
// the device's class makes new ones. Cancelling (a new file while one is meshing) terminates the workers, which fails
// the requests still pending.

import { FallbackTessellator, poolTidier, type Tessellator } from '@ncotb/cad-scene';
import { KEEP_FAILING } from '@ncotb/tess-kerne/options';
import { CachedTessellator, type CacheStats, type CacheStore } from '@ncotb/tess-cache';
import { type KernePoolBase, type KernePoolOptions, PooledTessellator, poolTriage } from '@ncotb/kerne-workers';
import { StepTessellator } from '@ncotb/step-export';
import { type Backend, DEFAULT_TIMEOUT, fallbackOf, KEPT_FAILING, keepsFailing, TIDY_MODULE, TRIAGE_MODULE,
  type TessellationSettings } from './settings.ts';

const BACKENDS: Record<Backend, { module: string; export: string }> = {
  occt: { module: '@ncotb/kerne-occt', export: 'OcctTessellator' },
  smlib: { module: '@ncotb/kerne-smlib', export: 'SmlibTessellator' },
  kerne: { module: '@ncotb/tess-kerne', export: 'KerneTessellator' },
};

/** A cache store with its limit in bytes, as tess-cache's stores have it. */
export type SizedStore = CacheStore & { readonly maxBytes?: number };

/** What the host gives Tessellation. */
export interface TessellationHost {
  /** A pool for a backend (its workers the host's to start), with the options given. */
  pool(opts: KernePoolOptions): KernePoolBase;
  /**
   * The mesh cache's store, for a handheld device or not (its limit the host's to choose); none, no cache whatever the
   * settings say.
   */
  store?(handheld: boolean): Promise<SizedStore>;
}

/** What Tessellation.get gives: the tessellator, its workers, and the pool its workers also heal and judge in. */
export interface Tessellating {
  /** The tessellator (the fallback's, with one). */
  tess: Tessellator;
  /** The primary pool's workers. */
  workers: number;
  /** The primary pool. */
  pool: Pick<KernePoolBase, 'run'>;
}

/**
 * The backend's name and version (and the fallback's), the cache's counts (if it's on: both backends' summed, and
 * each's) and its limit in bytes, the times new pools were made and tess-kerne's cap in effect.
 */
export interface TessellationFacts {
  /** The backend's name and version, and the fallback's. */
  backend: string;
  /** Both caches' counts, summed. */
  cache?: CacheStats;
  /** Each backend's cache's counts, the primary's first. */
  caches?: { backend: string; stats: CacheStats }[];
  /** The cache's limit in bytes. */
  cacheLimit?: number;
  /** Pools made so far. */
  pools: number;
  /** tess-kerne's most triangles a face, as its init resolved it. */
  capCeiling?: number;
}

/** The pools and cache meshing takes, made as the settings ask and kept while they ask the same. */
export class Tessellation {
  private readonly host: TessellationHost;
  private current?: { key: string; tess: Tessellator; pool: KernePoolBase; caches: CachedTessellator[];
    debug: boolean; limit?: number; kerne?: Tessellator };
  /** Pools made so far. */
  private pools = 0;

  /** Pools and caches as `host` makes them. */
  constructor(host: TessellationHost) {
    this.host = host;
  }

  /**
   * A tessellator for the settings, ready (its workers started), with `workers` workers; `pool` the backend's, whose
   * workers also heal.
   */
  async get(s: TessellationSettings, workers: number): Promise<Tessellating> {
    // (A new pool for another timeout too: a pool's is fixed.)
    const timeout = s.timeout ?? DEFAULT_TIMEOUT;
    const fallback = fallbackOf(s);
    const debug = keepsFailing(s);
    const key = `${s.backend}:${fallback ?? 'none'}:${s.cache}:${workers}:${timeout}:${debug}:${s.capCeiling ?? ''}:`
      + `${!!s.handheld}`;
    if (this.current?.key !== key) {
      this.dispose();
      const store = s.cache && this.host.store ? await this.host.store(!!s.handheld) : undefined;
      const caches: CachedTessellator[] = [];
      let kerne: Tessellator | undefined;
      const make = (b: Backend) => {
        const kept = debug && b === 'kerne';
        const options = b !== 'kerne' ? undefined : { ...(kept ? KEEP_FAILING : {}),
          ...(s.capCeiling !== undefined ? { capCeiling: s.capCeiling } : {}) };
        const pool = this.host.pool({
          backend: { ...BACKENDS[b], ...(options && Object.keys(options).length ? { options } : {}) }, workers,
          timeoutMs: Math.max(0, timeout) * 1000 });
        // (Every backend here takes models, which StepTessellator passes through, adding the open-edge error and the
        // oracle's areas; OCCT's STEP route would get them written as STEP. After the cache, which keys on the model.)
        const step = new StepTessellator(new PooledTessellator(pool));
        const cached = store && !kept ? new CachedTessellator(step, store) : undefined;
        if (cached) caches.push(cached);
        if (b === 'kerne') kerne = step;
        return { pool, tess: cached ?? step };
      };
      const first = make(s.backend);
      // (The fallback's tidying of a part (join, zip, fill, orient: seconds for some) and its triage in the primary's
      // pool, not this thread, which would stop handing out parts meanwhile.)
      const tess = fallback ? new FallbackTessellator(first.tess, make(fallback).tess,
        { tidier: poolTidier(first.pool, TIDY_MODULE), triage: poolTriage(first.pool, TRIAGE_MODULE) })
        : first.tess;
      this.current = { key, tess, pool: first.pool, caches, debug,
        ...(store?.maxBytes !== undefined ? { limit: store.maxBytes } : {}), ...(kerne ? { kerne } : {}) };
      this.pools++;
      try {
        await tess.init();
      } catch (e) {
        this.dispose();
        throw e;
      }
    }
    return { tess: this.current!.tess, workers: this.current!.pool.workers, pool: this.current!.pool };
  }

  /** What meshes, once a pool exists (TessellationFacts). */
  describe(): TessellationFacts | undefined {
    const c = this.current;
    if (!c) return undefined;
    const backend = `${c.tess.info.name} ${c.tess.info.version}${c.debug ? ` ${KEPT_FAILING}` : ''}`;
    // (tess-kerne's cap in effect, as its init resolved it, where it meshes.)
    const cap = c.kerne?.info.limits?.capCeiling;
    const capped = cap !== undefined ? { capCeiling: cap } : {};
    if (!c.caches.length) return { backend, pools: this.pools, ...capped };
    // (Each backend's cache's, the primary's first: counted since the pool was made.)
    const caches = c.caches.map((t) => ({ backend: t.info.name, stats: t.stats() }));
    const sum = (k: keyof CacheStats) => caches.reduce((n, x) => n + x.stats[k], 0);
    const cache: CacheStats = { hits: sum('hits'), misses: sum('misses'), errors: sum('errors') };
    return { backend, cache, caches, ...(c.limit !== undefined ? { cacheLimit: c.limit } : {}), pools: this.pools,
      ...capped };
  }

  /** Stops the workers; pending requests fail. */
  dispose(): void {
    this.current?.tess.dispose();
    this.current = undefined;
  }
}
