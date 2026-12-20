// Typed stand-ins for Maps and Sets that a large mesh would take past their 2^24 entries: keys numbered densely
// (KeyIndex; pointKey for a point's), a mesh's vertices by position (Coincident) and by face (facesByVertex).

/** The bits that key a coordinate: -0 as 0, every NaN as one. */
const scratch = new Float32Array(1), scratchBits = new Uint32Array(scratch.buffer);
const bitsOf = (x: number) => {
  if (x !== x) return 0x7fc00000;
  scratch[0] = x === 0 ? 0 : x;
  return scratchBits[0]!;
};

/**
 * Keys of up to six 32-bit words (`words` of them, fixed) numbered densely in the order they first came: 0, 1, ...
 * A Map's stand-in, its values in arrays by number; iterating the numbers in order goes as a Map's keys would.
 */
export class KeyIndex {
  /** How many 32-bit words each key has (one to six), fixed at construction. */
  readonly words: number;
  /** Per slot its key's number, -1 if empty. */
  private table = new Int32Array(16).fill(-1);
  private keys: Uint32Array;
  private count = 0;
  /** The empty slot the last miss found. */
  private miss = 0;
  /** Slots probed past the first (for tests of the hash's spread). */
  probes = 0;

  constructor(words: number) {
    this.words = words;
    this.keys = new Uint32Array(8 * words);
  }

  /** How many keys. */
  get size(): number { return this.count; }

  /** Word `j` of key number `k`. */
  word(k: number, j: number): number { return this.keys[this.words * k + j]!; }

  /** The key's number, -1 if it isn't here (words past `words` ignored). */
  get(a: number, b = 0, c = 0, d = 0, e = 0, f = 0): number {
    let h = Math.imul(a, 0x9e3779b1) ^ Math.imul(b, 0x85ebca77) ^ Math.imul(c, 0xc2b2ae3d) ^ Math.imul(d, 0x27d4eb2f)
      ^ Math.imul(e, 0x165667b1) ^ Math.imul(f, 0xd3a2646d);
    h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
    h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
    const mask = this.table.length - 1, ks = this.keys, W = this.words;
    for (let slot = (h ^ (h >>> 16)) & mask; ; slot = (slot + 1) & mask, this.probes++) {
      const k = this.table[slot]!;
      if (k < 0) { this.miss = slot; return -1; }
      const w = W * k;
      if (ks[w] === a >>> 0 && (W < 2 || ks[w + 1] === b >>> 0) && (W < 3 || ks[w + 2] === c >>> 0)
        && (W < 4 || ks[w + 3] === d >>> 0) && (W < 5 || ks[w + 4] === e >>> 0) && (W < 6 || ks[w + 5] === f >>> 0)) {
        return k;
      }
    }
  }

  /** The key's number, the next if it's new. */
  add(a: number, b = 0, c = 0, d = 0, e = 0, f = 0): number {
    const at = this.get(a, b, c, d, e, f);
    if (at >= 0) return at;
    const W = this.words;
    if (W * (this.count + 1) > this.keys.length) {
      const ks = new Uint32Array(2 * this.keys.length); ks.set(this.keys); this.keys = ks;
    }
    const n = this.count++, w = W * n, key = [a, b, c, d, e, f];
    for (let j = 0; j < W; j++) this.keys[w + j] = key[j]!;
    if (2 * this.count > this.table.length) {
      // (Rehashed: every key's slot found again in a table twice the size.)
      this.table = new Int32Array(2 * this.table.length).fill(-1);
      const ks = this.keys;
      for (let k = 0; k < this.count; k++) {
        const v = W * k;
        this.get(ks[v]!, W > 1 ? ks[v + 1]! : 0, W > 2 ? ks[v + 2]! : 0, W > 3 ? ks[v + 3]! : 0,
          W > 4 ? ks[v + 4]! : 0, W > 5 ? ks[v + 5]! : 0);
        this.table[this.miss] = k;
      }
    } else this.table[this.miss] = n;
    return n;
  }
}

/**
 * A Map from 32-bit keys (point numbers, vertex indices) to values, in typed storage past a Map's 2^24 entries:
 * iterated in the order keys first came, a key set again keeping its place.
 */
export class IdMap<V> {
  private readonly ids = new KeyIndex(1);
  private readonly vals: V[] = [];

  /** How many keys it holds. */
  get size(): number { return this.ids.size; }
  /** Whether `k` has a value. */
  has(k: number): boolean { return this.ids.get(k) >= 0; }
  /** The value at `k`, undefined if none. */
  get(k: number): V | undefined { const n = this.ids.get(k); return n < 0 ? undefined : this.vals[n]; }
  /** Sets the value at `k`; a new key goes last in the iteration order. */
  set(k: number, v: V): this { this.vals[this.ids.add(k)] = v; return this; }
  /** The value at `k`, `make()`'s set there if none. */
  getOr(k: number, make: () => V): V {
    const n = this.ids.get(k);
    return n >= 0 ? this.vals[n]! : (this.vals[this.ids.add(k)] = make());
  }
  /** The keys, in the order they were first set. */
  *keys(): IterableIterator<number> { for (let n = 0; n < this.ids.size; n++) yield this.ids.word(n, 0); }
  /** The values, in their keys' order. */
  values(): IterableIterator<V> { return this.vals.values(); }
  /** The keys and their values, in the order the keys were first set. */
  *entries(): IterableIterator<[number, V]> {
    for (let n = 0; n < this.ids.size; n++) yield [this.ids.word(n, 0), this.vals[n]!];
  }
  /** As `entries`. */
  [Symbol.iterator](): IterableIterator<[number, V]> { return this.entries(); }
  /** A copy (its values the same objects). */
  copy(): IdMap<V> {
    const out = new IdMap<V>();
    for (const [k, v] of this) out.set(k, v);
    return out;
  }
}

const f64 = new Float64Array(1), f64Words = new Uint32Array(f64.buffer);
/** The two words that key a double: -0 as 0, every NaN as one (as a string of it would). */
const doubleWords = (x: number): [number, number] => {
  f64[0] = x !== x ? NaN : x === 0 ? 0 : x;
  return [f64Words[0]!, f64Words[1]!];
};

/** A point's key in `index` (six words: its coordinates' doubles), numbered there; -1 from `get` if not added. */
export function pointKey(index: KeyIndex, p: readonly [number, number, number], add = true): number {
  const [a, b] = doubleWords(p[0]), [c, d] = doubleWords(p[1]), [e, f] = doubleWords(p[2]);
  return add ? index.add(a, b, c, d, e, f) : index.get(a, b, c, d, e, f);
}

/**
 * The vertices at each position (one where their numbers are the same: single precision, -0 and 0 one, every NaN
 * one), growable: `add` puts a vertex at a position, `at` lists the vertices at a vertex's position in the order they
 * came there, `clear` takes every vertex at a vertex's position away.
 */
export class Coincident {
  /** The positions, by their coordinates' bits. */
  private readonly positions = new KeyIndex(3);
  /** Per position: its first and last vertex (-1 for none). */
  private head = new Int32Array(16);
  private tail = new Int32Array(16);
  /** Per vertex: its position's row, the next vertex there (-1 at the end). */
  private row = new Int32Array(16).fill(-1);
  private next = new Int32Array(16);

  /** Slots probed past the first (for tests of the hash's spread). */
  get probes(): number { return this.positions.probes; }

  /** The row of the position (x, y, z), made if new. */
  private rowAt(x: number, y: number, z: number): number {
    const n = this.positions.size, r = this.positions.add(bitsOf(x), bitsOf(y), bitsOf(z));
    if (r === n) {
      if (r >= this.head.length) {
        const h = new Int32Array(2 * this.head.length); h.set(this.head); this.head = h;
        const t = new Int32Array(2 * this.tail.length); t.set(this.tail); this.tail = t;
      }
      this.head[r] = this.tail[r] = -1;
    }
    return r;
  }

  /** Puts vertex `v` (not yet here) at (x, y, z), after the vertices there. */
  add(v: number, x: number, y: number, z: number): void {
    if (v >= this.row.length) {
      const size = Math.max(v + 1, 2 * this.row.length);
      const r = new Int32Array(size).fill(-1); r.set(this.row); this.row = r;
      const n = new Int32Array(size); n.set(this.next); this.next = n;
    }
    const r = this.rowAt(x, y, z);
    this.row[v] = r;
    this.next[v] = -1;
    if (this.tail[r]! < 0) this.head[r] = v; else this.next[this.tail[r]!] = v;
    this.tail[r] = v;
  }

  /** The vertices at vertex `v`'s position (none if `v` isn't here), in the order they came there. */
  at(v: number): number[] {
    const out: number[] = [];
    const r = v < this.row.length ? this.row[v]! : -1;
    if (r >= 0) for (let w = this.head[r]!; w >= 0; w = this.next[w]!) out.push(w);
    return out;
  }

  /** Takes vertex `v` and every other at its position away (they're nowhere until added again). */
  clear(v: number): void {
    const r = v < this.row.length ? this.row[v]! : -1;
    if (r < 0) return;
    for (let w = this.head[r]!; w >= 0; w = this.next[w]!) this.row[w] = -1;
    this.head[r] = this.tail[r] = -1;
  }
}

/**
 * Each vertex's faces (`tris`' keys whose vertex lists have it, in their order there) at `from[v]` to `from[v + 1]`
 * in `list`, for the vertices below `n`.
 */
export function facesByVertex(tris: ReadonlyMap<number, readonly number[]>, n: number):
  { from: Uint32Array; list: Float64Array } {
  // (A face's vertex counted once: marked with the face's place.)
  const from = new Uint32Array(n + 1), mark = new Int32Array(n).fill(-1);
  let s = 0;
  for (const t of tris.values()) {
    for (const v of t) if (mark[v] !== s) mark[v] = s, from[v + 1]!++;
    s++;
  }
  for (let v = 0; v < n; v++) from[v + 1]! += from[v]!;
  const list = new Float64Array(from[n]!), put = from.slice(0, n);
  mark.fill(-1), s = 0;
  for (const [f, t] of tris) {
    for (const v of t) if (mark[v] !== s) mark[v] = s, list[put[v]!++] = f;
    s++;
  }
  return { from, list };
}
