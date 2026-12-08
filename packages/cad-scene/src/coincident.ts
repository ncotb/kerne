// A mesh's vertices by position and by face in typed storage, for meshes past a Map's 2^24 entries.

/** The bits that key a coordinate: -0 as 0, every NaN as one. */
const scratch = new Float32Array(1), scratchBits = new Uint32Array(scratch.buffer);
const bitsOf = (x: number) => {
  if (x !== x) return 0x7fc00000;
  scratch[0] = x === 0 ? 0 : x;
  return scratchBits[0]!;
};

/**
 * The vertices at each position (one where their numbers are the same: single precision, -0 and 0 one, every NaN
 * one), growable: `add` puts a vertex at a position, `at` lists the vertices at a vertex's position in the order they
 * came there, `clear` takes every vertex at a vertex's position away.
 */
export class Coincident {
  /** Per slot its position's row, -1 if empty. */
  private table = new Int32Array(16).fill(-1);
  /** Per position row: its coordinates' bits, its first and last vertex (-1 for none). */
  private bits = new Uint32Array(48);
  private head = new Int32Array(16);
  private tail = new Int32Array(16);
  private rows = 0;
  /** Per vertex: its position's row, the next vertex there (-1 at the end). */
  private row = new Int32Array(16).fill(-1);
  private next = new Int32Array(16);
  /** Slots probed past the first (for tests of the hash's spread). */
  probes = 0;

  /** The row of the position (x, y, z), made if new. */
  private rowAt(x: number, y: number, z: number): number {
    const bx = bitsOf(x), by = bitsOf(y), bz = bitsOf(z);
    if (2 * (this.rows + 1) > this.table.length) {
      this.table = new Int32Array(2 * this.table.length).fill(-1);
      for (let r = 0; r < this.rows; r++) this.table[this.free(this.bits[3 * r]!, this.bits[3 * r + 1]!,
        this.bits[3 * r + 2]!)] = r;
    }
    const mask = this.table.length - 1;
    for (let slot = this.slot(bx, by, bz) & mask; ; slot = (slot + 1) & mask, this.probes++) {
      const r = this.table[slot]!;
      if (r < 0) {
        if (3 * this.rows + 3 > this.bits.length) {
          const b = new Uint32Array(2 * this.bits.length); b.set(this.bits); this.bits = b;
          const h = new Int32Array(2 * this.head.length); h.set(this.head); this.head = h;
          const t = new Int32Array(2 * this.tail.length); t.set(this.tail); this.tail = t;
        }
        const n = this.rows++;
        this.bits[3 * n] = bx, this.bits[3 * n + 1] = by, this.bits[3 * n + 2] = bz;
        this.head[n] = this.tail[n] = -1;
        this.table[slot] = n;
        return n;
      }
      if (this.bits[3 * r] === bx && this.bits[3 * r + 1] === by && this.bits[3 * r + 2] === bz) return r;
    }
  }

  /** The first empty slot for bits (rehashing: each row's bits are distinct). */
  private free(bx: number, by: number, bz: number): number {
    const mask = this.table.length - 1;
    let slot = this.slot(bx, by, bz) & mask;
    while (this.table[slot]! >= 0) slot = (slot + 1) & mask;
    return slot;
  }

  /** (The high bits mixed into the low ones the slot takes, as weld's: round coordinates' low bits are all zero.) */
  private slot(bx: number, by: number, bz: number): number {
    let h = Math.imul(bx, 0x9e3779b1) ^ Math.imul(by, 0x85ebca77) ^ Math.imul(bz, 0xc2b2ae3d);
    h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
    h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
    return h ^ (h >>> 16);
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
