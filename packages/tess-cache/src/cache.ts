// Caching tessellation results per part: a Tessellator that answers from a store when it has seen the request, keyed
// by a hash of the payload and its analysis, the backend's name and version, and the request's meshing options (not
// edges or measures, which don't change the triangles: an entry records whether its request asked for them; nor triage
// records, kept with the version of their measuring). The limits a backend meshes under (TessellatorInfo.limits) are
// its entries' standing parameters instead: where they change, its entries are deleted. Failures aren't cached.

import { edgeAngle, failedPart, RECORDS_VERSION, recordsFromJson, recordsJson, sha256 as digest,
  type TessellationProgress, type TessellationRequest, type TessellationResult, type Tessellator,
  type TessellatorInfo, type TriageCounts, type TriageRequest } from '@ncotb/cad-scene';

/**
 * Where cached results live: bytes by key, evicted beyond `maxBytes` by GreedyDual-Size-Frequency (evict.ts): the
 * entries that cost least per byte and were used least first.
 */
export interface CacheStore {
  /** The most bytes the store holds; 0 disables it. */
  readonly maxBytes: number;
  /** The entry's bytes, or undefined where there's none; marks it used. */
  get(key: string): Promise<Uint8Array | undefined>;
  /** Whether it holds `key`, without reading the entry or marking it used (another writer's entries included). */
  has(key: string): Promise<boolean>;
  /**
   * Stores nothing if the value alone is larger than `maxBytes`. `cost`: what making it took (milliseconds of
   * meshing), which keeps it the longer; default its size.
   */
  set(key: string, value: Uint8Array, cost?: number): Promise<void>;
  /** Deletes the entry, if there's one. */
  delete(key: string): Promise<void>;
  /** Deletes every entry whose key `drop` accepts, including those other processes or pages wrote. */
  deleteWhere(drop: (key: string) => boolean): Promise<void>;
  /** Deletes every entry. */
  clear(): Promise<void>;
  /** The bytes held. */
  size(): Promise<number>;
}

/**
 * Changes whenever the key's contents, the encoding or what a result holds change, so old entries are never read; and
 * whenever what a request asks for changes for the same scene and options (cad-scene's targets: rendering's deflection
 * floor, its factor included).
 */
const FORMAT = 15;
const MAGIC = 0x38524354; // "TCR8", little-endian
/**
 * The start of every key of this format. Keys of earlier formats never start so (those before 4 are lower case), so a
 * store holding any key without it holds old entries, and is cleared (CachedTessellator).
 */
export const FORMAT_TAG = `F${FORMAT}_`;

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const sha256 = async (b: Uint8Array<ArrayBuffer>) => hex(await digest(b));

/**
 * The start of a backend's keys: the format's tag (`FORMAT_TAG`), then `<name>_` for every version of the backend
 * (its name in lower case, other characters than letters and digits as `-`, at most 32), then `<version>_` for this
 * version (12 hex digits of a hash of the cache format, the name, the version and, where given, the builds its results
 * are made by, sorted by module: TessellatorInfo.builds, since a native build's results and WebAssembly's differ in
 * their last bits though their version is the same; so another build is another version, its entries deleted as
 * another version's are unless keepOtherVersions). An entry's key goes on with 64 hex
 * digits (`cacheKey`); the backend's limits record is `<name>_` then `limits` (`limitsKey`).
 */
export async function keyPrefix(info: TessellatorInfo): Promise<{ backend: string; version: string }> {
  const backend = `${FORMAT_TAG}${info.name.toLowerCase().replace(/[^0-9a-z]+/g, '-').slice(0, 32) || '-'}_`;
  // (Builds only where given: a backend naming none keys its version as before.)
  const builds = info.builds && Object.keys(info.builds).length
    ? [Object.keys(info.builds).sort().map((k) => [k, info.builds![k]])] : [];
  const version = (await sha256(
    new TextEncoder().encode(JSON.stringify([FORMAT, info.name, info.version, ...builds])))).slice(0, 12);
  return { backend, version: `${backend}${version}_` };
}

/**
 * The key of the record of the limits a backend's entries, of every version, were made under (`limitsOf`): its
 * prefix (`keyPrefix`'s `backend`), then `limits`, which no version's prefix (hex digits) starts with.
 */
export const limitsKey = (backendPrefix: string): string => `${backendPrefix}limits`;

/**
 * The limits a request is meshed under, as its entries' record holds them: the backend's cap ceiling and memory
 * budget (TessellatorInfo.limits, as its init resolved them), the request's own memory budget in place of the
 * backend's; null where the backend says none.
 */
export function limitsOf(info: TessellatorInfo, req: TessellationRequest): string {
  return JSON.stringify({ capCeiling: info.limits?.capCeiling ?? null,
    memoryBudget: req.memoryBudget ?? info.limits?.memoryBudget ?? null });
}

/**
 * The key for a request to a backend: the backend's prefix (`keyPrefix`), then SHA-256 (hex) over the cache format, the
 * backend's name and version, the request's deflections (both angles: the edges' as edgeAngle resolves it, so a request
 * without one keys as one naming its default), its options (its minAngle, maxEdge, elementaryStretchCap,
 * elementaryWidthSize, freeFormStretchCap, the stretch budgets, flipShape and thinTilt where given; not its target,
 * which no backend reads, nor its memory budget, the backend's cap ceiling (its limits, `limitsOf`, whose change
 * deletes the backend's entries instead) or the counts a budget is judged by, expectedTriangles: the package's README
 * says why), the options the backend's init was given that change meshes (TessellatorInfo.meshOptions), its payload,
 * and its analysis where given to a backend that reads it (TessellatorInfo.readsAnalysis; another's meshes don't
 * change). The builds its results were made by are in the prefix (TessellatorInfo.builds: keyPrefix). Not whether it
 * asks for edges or measures: a backend's triangles don't depend on them (`Tessellator`), so one entry serves requests
 * with and without.
 */
export async function cacheKey(info: TessellatorInfo, req: TessellationRequest): Promise<string> {
  const head = new TextEncoder().encode(JSON.stringify([
    FORMAT, info.name, info.version, req.format, req.rootId ?? null, req.origin ?? [0, 0, 0],
    req.linearDeflection, req.angularDeflection, edgeAngle(req),
    // (Only where given: a request without one keys as before, its backend's default.)
    ...(req.minAngle !== undefined ? [req.minAngle] : []),
    // (Named, so one can't be read as another when the ones before it are absent.)
    ...(req.maxEdge !== undefined ? [['maxEdge', req.maxEdge]] : []),
    ...(req.elementaryStretchCap !== undefined ? [['elementaryStretchCap', req.elementaryStretchCap]] : []),
    ...(req.elementaryWidthSize !== undefined ? [['elementaryWidthSize', req.elementaryWidthSize]] : []),
    ...(req.freeFormStretchCap !== undefined ? [['freeFormStretchCap', req.freeFormStretchCap]] : []),
    ...(req.elementaryStretchBudget !== undefined ? [['elementaryStretchBudget', req.elementaryStretchBudget]] : []),
    ...(req.freeFormStretchBudget !== undefined ? [['freeFormStretchBudget', req.freeFormStretchBudget]] : []),
    ...(req.flipShape !== undefined ? [['flipShape', req.flipShape]] : []),
    ...(req.thinTilt !== undefined ? [['thinTilt', req.thinTilt]] : []),
    // (The options the backend's init was given that change meshes, sorted by name: TessellatorInfo.meshOptions.)
    ...(info.meshOptions && Object.keys(info.meshOptions).length
      ? [['meshOptions', Object.keys(info.meshOptions).sort().map((k) => [k, info.meshOptions![k]])]] : []),
  ]));
  // (After the payload, as a key without one ends there: unchanged without it.)
  const an = info.readsAnalysis && req.analysis?.length ? req.analysis : undefined;
  const all = new Uint8Array(head.length + 1 + req.data.length + (an ? 1 + an.length : 0));
  all.set(head);
  all.set(req.data, head.length + 1);
  if (an) all.set(an, head.length + 2 + req.data.length);
  return `${(await keyPrefix(info)).version}${await sha256(all)}`;
}

/**
 * What a cache holds for a request, and when (milliseconds since the epoch): the backend's result, with what the
 * request asked for besides the triangles (`edges`, `measures`: the result has what the backend could give of
 * them; `records`, the version of the triage records' measuring, records.ts's RECORDS_VERSION, 0 where not asked).
 */
export interface CacheEntry {
  /** When it was stored, milliseconds since the epoch. */
  at: number;
  /** The backend's result. */
  result: TessellationResult;
  /** Whether its request asked for edges. */
  edges: boolean;
  /** Whether its request asked for measures. */
  measures: boolean;
  /** The version of its triage records' measuring (RECORDS_VERSION); absent: not asked. */
  records?: number;
}

type Header = Partial<Pick<TessellationResult, 'origin' | 'faces' | 'edges' | 'curves' | 'pointIds'
  | 'outlines' | 'measures' | 'oracle' | 'defects' | 'backend' | 'reported' | 'diagnostics' | 'smlib' | 'kerne'
  | 'splitOfBy' | 'ranAs' | 'sourceBrepHash'>> & {
  at: number;
  /** What a result's request asked for. */
  asked?: { edges: boolean; measures: boolean; records?: number };
  /** The result's triage records (cad-scene's recordsJson). */
  records?: Record<string, unknown>;
  /**
   * Lengths of positions, normals, indices, edgePositions, curvePositions, points, outlinePositions, splitOf (-1:
   * absent).
   */
  n: [number, number, number, number, number, number, number, number];
};

/**
 * An entry as bytes: the magic number, the JSON header's length, the header, then the result's arrays (positions,
 * normals, indices, edge positions, curve positions, points, outline positions, classes) 4-byte aligned, in the
 * platform's byte order (a store is local to its machine).
 */
export function encodeEntry(e: CacheEntry): Uint8Array {
  const r = e.result;
  const arrays = [r.positions, r.normals, r.indices, r.edgePositions, r.curvePositions, r.points,
    r.outlinePositions, r.splitOf];
  const header: Header = { at: e.at, n: arrays.map((a) => a?.length ?? -1) as Header['n'],
    asked: { edges: e.edges, measures: e.measures, ...(e.records ? { records: e.records } : {}) } };
  Object.assign(header, { origin: r.origin, faces: r.faces, diagnostics: r.diagnostics, splitOfBy: r.splitOfBy },
    r.edges ? { edges: r.edges } : {});
  Object.assign(header, r.curves ? { curves: r.curves } : {}, r.pointIds ? { pointIds: r.pointIds } : {},
    r.outlines ? { outlines: r.outlines } : {}, r.measures ? { measures: r.measures } : {},
    r.oracle ? { oracle: r.oracle } : {}, r.defects ? { defects: r.defects } : {},
    r.backend !== undefined ? { backend: r.backend } : {}, r.ranAs ? { ranAs: r.ranAs } : {},
    r.reported ? { reported: r.reported } : {},
    r.kerne ? { kerne: r.kerne } : {}, r.smlib ? { smlib: r.smlib } : {},
    r.records ? { records: recordsJson(r.records) } : {},
    r.sourceBrepHash !== undefined ? { sourceBrepHash: r.sourceBrepHash } : {});
  const json = new TextEncoder().encode(JSON.stringify(header));
  let offset = align(8 + json.length);
  const out = new Uint8Array(offset + arrays.reduce((n, a) => n + (a?.byteLength ?? 0), 0));
  const view = new DataView(out.buffer);
  view.setUint32(0, MAGIC, true);
  view.setUint32(4, json.length, true);
  out.set(json, 8);
  for (const a of arrays) {
    if (!a) continue;
    out.set(new Uint8Array(a.buffer, a.byteOffset, a.byteLength), offset);
    offset += a.byteLength;
  }
  return out;
}

/**
 * An entry as a store keeps it: `encodeEntry`'s bytes compressed (deflate-raw, CompressionStream: lossless). Meshes'
 * float and index arrays compress about 1.9 x (LMP1's entries 451 -> 240 MiB, sit-stand's 2.3 x), so a store holds
 * about twice the parts; compressing costs about 1 % of their meshing time, and reading back 0.1 %.
 */
export async function packEntry(e: CacheEntry): Promise<Uint8Array> {
  return through(encodeEntry(e), new CompressionStream('deflate-raw'));
}

/** The entry `packEntry` made. Throws (or rejects) if the bytes aren't one. */
export async function unpackEntry(bytes: Uint8Array): Promise<CacheEntry> {
  return decodeEntry(await through(bytes, new DecompressionStream('deflate-raw')));
}

const through = async (bytes: Uint8Array, t: CompressionStream | DecompressionStream) => new Uint8Array(
  await new Response(new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(t)).arrayBuffer());

/**
 * A cache's own error, by `code`: `notEntry`, bytes that aren't an entry; `truncated`, an entry cut short or
 * lengthened; `badKey`, a key a store refuses (FileStore's). Consumers read the code, never the words.
 */
export class CacheError extends Error {
  /** Which kind of error, as the class's comment says. */
  readonly code: 'notEntry' | 'truncated' | 'badKey';

  constructor(message: string, code: 'notEntry' | 'truncated' | 'badKey') {
    super(message);
    this.name = 'CacheError';
    this.code = code;
  }
}

/**
 * The entry `encodeEntry` encoded, its arrays each in a buffer of its own. Throws a CacheError if the bytes aren't
 * one.
 */
export function decodeEntry(bytes: Uint8Array): CacheEntry {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 8 || view.getUint32(0, true) !== MAGIC) throw new CacheError('not a cache entry', 'notEntry');
  const jsonLength = view.getUint32(4, true);
  if (8 + jsonLength > bytes.length) throw new CacheError('truncated cache entry', 'truncated');
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(8, 8 + jsonLength))) as Header;
  let offset = align(8 + jsonLength);
  if (offset + header.n.reduce<number>((s, k) => s + 4 * Math.max(k ?? -1, 0), 0) !== bytes.length) {
    throw new CacheError('truncated cache entry', 'truncated');
  }
  const take = <T>(k: number, C: new (b: ArrayBuffer) => T): T | undefined => {
    if (k < 0) return undefined;
    const a = new C(bytes.slice(offset, offset + 4 * k).buffer);
    offset += 4 * k;
    return a;
  };
  const [np, nn, ni, ne, nc, nq, no, ns] = header.n;
  const positions = take(np, Float32Array)!;
  const normals = take(nn, Float32Array);
  const indices = take(ni, Uint32Array)!;
  const edgePositions = take(ne, Float32Array);
  const curvePositions = take(nc, Float32Array);
  const points = take(nq, Float32Array);
  const outlinePositions = take(no, Float32Array);
  const splitOf = take(ns, Uint32Array);
  const r: TessellationResult = { origin: header.origin!, positions, indices, faces: header.faces!,
    diagnostics: header.diagnostics!, splitOfBy: header.splitOfBy! };
  if (splitOf) r.splitOf = splitOf;
  if (normals) r.normals = normals;
  if (edgePositions) r.edgePositions = edgePositions;
  if (header.edges) r.edges = header.edges;
  if (curvePositions) r.curvePositions = curvePositions;
  if (header.curves) r.curves = header.curves;
  if (points) r.points = points;
  if (header.pointIds) r.pointIds = header.pointIds;
  if (outlinePositions) r.outlinePositions = outlinePositions;
  if (header.outlines) r.outlines = header.outlines;
  if (header.measures) r.measures = header.measures;
  if (header.oracle) r.oracle = header.oracle;
  if (header.defects) r.defects = header.defects;
  if (header.backend !== undefined) r.backend = header.backend;
  if (header.ranAs) r.ranAs = header.ranAs;
  if (header.reported) r.reported = header.reported;
  if (header.smlib) r.smlib = header.smlib;
  if (header.kerne) r.kerne = header.kerne;
  const records = header.records ? recordsFromJson(header.records) : undefined;
  if (records) r.records = records;
  if (header.sourceBrepHash !== undefined) r.sourceBrepHash = header.sourceBrepHash;
  return { at: header.at, result: r, edges: header.asked!.edges, measures: header.asked!.measures,
    ...(header.asked!.records ? { records: header.asked!.records } : {}) };
}

const align = (n: number) => (n + 3) & ~3;

/**
 * The cost a limits record (`limitsKey`) is stored with, so the stores' eviction (by cost per byte) keeps it past
 * any entry: one evicted would delete its backend's entries at the next request (their limits unknown).
 */
const RECORD_COST = 2 ** 40;

/** A CachedTessellator's options. */
export interface CachedTessellatorOptions {
  /**
   * Keep the entries of this backend's other versions (another build, TessellatorInfo.builds, being another version).
   * By default they're deleted when the cache first sees a version (once per CachedTessellator), since they'd never be
   * read again; other backends' entries are kept either way. Processes running different builds that share a store
   * (a FileStore's directory) need it, or each deletes the other's entries. (A
   * store holding entries of an older cache format is cleared whatever this says.)
   */
  keepOtherVersions?: boolean;
}

/** A CachedTessellator's counts since construction (`stats()`). */
export interface CacheStats {
  /** Requests answered from the store. */
  hits: number;
  /** Requests the backend answered instead: every request that wasn't a hit. */
  misses: number;
  /**
   * Store failures (a read, a write, an entry that didn't decode, deleting other versions or entries made under other
   * limits), each answered by the backend instead.
   */
  errors: number;
}

/**
 * A Tessellator that caches `inner`'s usable results in `store`, whichever backend made them and however long they
 * took. Failures aren't cached (a failed part's result, cad-scene's failedPart, or a throw): one may be a timeout or a
 * trap on a loaded machine, so the next request tries again. The backend's entries are deleted where the limits it
 * meshes under change (`limitsOf`: its cap ceiling, its or the request's memory budget), as the backend's record in
 * the store says them (`limitsKey`; no record, entries of unknown limits: deleted too). A store holding
 * entries of an older cache format is cleared on first use. The store's failures never fail a request: the backend
 * answers instead. A store can be shared by several backends, each with its own limits; dispose() doesn't close it.
 */
export class CachedTessellator implements Tessellator {
  readonly memoryBytes?: () => number;
  /** `inner`'s countExpected, where it has one: counting reads the part's model, whatever `inner` is sent. */
  readonly countExpected?: (req: TriageRequest) => Promise<TriageCounts>;
  private readonly inner: Tessellator;
  private readonly store: CacheStore;
  private readonly opts: CachedTessellatorOptions;
  private counts: CacheStats = { hits: 0, misses: 0, errors: 0 };
  private pruned = new Map<string, Promise<void>>();
  /** By backend prefix: the limits its record was last made to say, and when that's done. */
  private settled = new Map<string, { limits: string; done: Promise<void> }>();
  private swept?: Promise<void>;

  constructor(inner: Tessellator, store: CacheStore, opts: CachedTessellatorOptions = {}) {
    this.inner = inner;
    this.store = store;
    this.opts = opts;
    if (inner.memoryBytes) this.memoryBytes = () => inner.memoryBytes!();
    if (inner.countExpected) this.countExpected = (req) => inner.countExpected!(req);
  }

  /** `inner`'s: the cache is keyed on it, so a new backend version never reads an old one's entries. */
  get info(): TessellatorInfo {
    return this.inner.info;
  }

  get timeoutMs(): number | undefined {
    return this.inner.timeoutMs;
  }

  init(opts?: Record<string, unknown>): Promise<void> {
    return this.inner.init(opts);
  }

  async tessellate(req: TessellationRequest, onProgress?: (p: TessellationProgress) => void):
    Promise<TessellationResult> {
    if (this.store.maxBytes <= 0) return this.inner.tessellate(req, onProgress);
    const info = this.inner.info;
    await this.sweep();
    const prefix = await keyPrefix(info);
    if (!this.opts.keepOtherVersions) await this.prune(prefix);
    const limits = limitsOf(info, req);
    await this.settle(prefix, limits);
    const key = await cacheKey(info, req);
    let bytes: Uint8Array | undefined;
    try {
      bytes = await this.store.get(key);
    } catch {
      this.counts.errors++;
    }
    let entry: CacheEntry | undefined;
    if (bytes) {
      try {
        entry = await unpackEntry(bytes);
      } catch {
        this.counts.errors++;
        await this.store.delete(key).catch(() => {});
      }
    }
    if (entry && reusable(entry, req)) {
      this.counts.hits++;
      return answer(entry, req);
    }
    this.counts.misses++;
    // (The entry's cost: the request's time here, what a hit saves. A throw isn't caught: nothing is cached.)
    const t0 = performance.now();
    const r = await this.inner.tessellate(req, onProgress);
    // (Not where the limits changed while it meshed: the record says the others now.)
    if (!failedPart(r) && this.settled.get(prefix.backend)?.limits === limits) {
      // (The model's hash kept only where the key covers all it hashes: a backend that doesn't read the analysis is
      // keyed without it, so its entry may answer a request with another analysis.)
      const covered = info.readsAnalysis || !req.analysis?.length;
      const { sourceBrepHash: _, ...unhashed } = r;
      await this.put(key, { at: Date.now(), result: covered ? r : unhashed, edges: req.edges ?? false,
        measures: req.measures ?? false, ...(req.records ? { records: RECORDS_VERSION } : {}) },
        performance.now() - t0);
    }
    return r;
  }

  /**
   * Whether the store holds the request's key (its entry may still not answer it: one made for fewer edges or
   * measures, or a timeout's): tessellateScene's order 'cached' sends such parts first. False where the store is off
   * or fails.
   */
  async holds(req: TessellationRequest): Promise<boolean> {
    if (this.store.maxBytes <= 0) return false;
    try {
      return await this.store.has(await cacheKey(this.inner.info, req));
    } catch {
      this.counts.errors++;
      return false;
    }
  }

  /** Hits, misses and store failures since construction. */
  stats(): CacheStats {
    return { ...this.counts };
  }

  /** Disposes `inner`; the store stays open, as other backends may share it. */
  dispose(): void {
    this.inner.dispose();
  }

  private async put(key: string, e: CacheEntry, cost: number): Promise<void> {
    try {
      await this.store.set(key, await packEntry(e), cost);
    } catch {
      this.counts.errors++;
    }
  }

  /**
   * Clears the store if it holds any entry of an older cache format (a key without `FORMAT_TAG`), once per
   * CachedTessellator: they'd never be read again, and other backends' would never be pruned.
   */
  private sweep(): Promise<void> {
    this.swept ??= (async () => {
      let old = false;
      await this.store.deleteWhere((k) => { if (!k.startsWith(FORMAT_TAG)) old = true; return false; });
      if (old) await this.store.clear();
    })().catch(() => { this.counts.errors++; });
    return this.swept;
  }

  /**
   * Makes the backend's limits record say `limits`, deleting every entry of the backend (all its versions) where it
   * says others or there's none; once per backend and limits, after the backend's previous settle.
   */
  private settle(p: { backend: string; version: string }, limits: string): Promise<void> {
    const was = this.settled.get(p.backend);
    if (was?.limits === limits) return was.done;
    const done = (async () => {
      await was?.done;
      const key = limitsKey(p.backend);
      const held = await this.store.get(key);
      if (held && new TextDecoder().decode(held) === limits) return;
      await this.store.deleteWhere((k) => k.startsWith(p.backend) && k !== key);
      await this.store.set(key, new TextEncoder().encode(limits), RECORD_COST);
    })().catch(() => { this.counts.errors++; });
    this.settled.set(p.backend, { limits, done });
    return done;
  }

  /** Deletes the entries of the backend's other versions (not its limits record), once per version seen. */
  private prune(p: { backend: string; version: string }): Promise<void> {
    let done = this.pruned.get(p.version);
    if (!done) {
      const record = limitsKey(p.backend);
      done = this.store.deleteWhere((k) => k.startsWith(p.backend) && !k.startsWith(p.version) && k !== record)
        .catch(() => { this.counts.errors++; });
      this.pruned.set(p.version, done);
    }
    return done;
  }
}

/**
 * Whether an entry answers a request: a usable result whose request asked for at least the edges and measures this
 * one does, and for records measured as now (RECORDS_VERSION) where this one asks for them (a backend that gave none
 * when asked had none to give: a part without faces, a backend that can't measure); else the part is meshed again and
 * the new entry replaces it.
 */
function reusable(e: CacheEntry, req: TessellationRequest): boolean {
  return !failedPart(e.result) && (!req.edges || e.edges) && (!req.measures || e.measures)
    && (!req.records || e.records === RECORDS_VERSION);
}

/** A cached entry as the backend's answer to the request: its result, without edges if the request didn't ask. */
function answer(e: CacheEntry, req: TessellationRequest): TessellationResult {
  let r = e.result;
  if (!req.edges && (r.edges || r.edgePositions)) {
    const { edges: _e, edgePositions: _p, ...rest } = r;
    r = rest;
  }
  return r;
}
