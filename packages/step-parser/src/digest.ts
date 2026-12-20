// A digest of what a file holds from some instances on: the graph they reach, in reference order, each instance by its
// content with references as the order their targets were first reached, so a file written again with other instance
// ids reads the same, and any change to a value or a link reached reads different. Our STEP export writes its records
// of a mesh with this digest of the mesh and its model (cad-scene's mesh-records.ts), and a reader compares it with
// the file's own.

import type { EntityRecord, Instance, Value } from './model.ts';

const K = Uint32Array.of(
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
);

const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

/**
 * SHA-256 (FIPS 180-4) fed in pieces, for data too large to hold as one buffer; Web Crypto has no incremental form.
 */
export class Sha256 {
  private readonly h = Uint32Array.of(0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c,
    0x1f83d9ab, 0x5be0cd19);
  private readonly w = new Uint32Array(64);
  private readonly block = new Uint8Array(64);
  private readonly view = new DataView(this.block.buffer);
  private filled = 0;
  private length = 0;

  /** Adds bytes to the message. */
  update(bytes: Uint8Array): void {
    this.length += bytes.length;
    let i = 0;
    if (this.filled) {
      const take = Math.min(64 - this.filled, bytes.length);
      this.block.set(bytes.subarray(0, take), this.filled);
      this.filled += take, i = take;
      if (this.filled < 64) return;
      this.compress(this.view, 0);
      this.filled = 0;
    }
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (; i + 64 <= bytes.length; i += 64) this.compress(v, i);
    this.block.set(bytes.subarray(i), 0);
    this.filled = bytes.length - i;
  }

  /** The digest of everything added, as lowercase hex; the hasher is spent after. */
  hex(): string {
    const bits = this.length * 8;
    this.block[this.filled++] = 0x80;
    if (this.filled > 56) {
      this.block.fill(0, this.filled);
      this.compress(this.view, 0);
      this.filled = 0;
    }
    this.block.fill(0, this.filled);
    this.view.setUint32(56, Math.floor(bits / 2 ** 32));
    this.view.setUint32(60, bits >>> 0);
    this.compress(this.view, 0);
    let out = '';
    for (const x of this.h) out += x.toString(16).padStart(8, '0');
    return out;
  }

  private compress(v: DataView, at: number): void {
    const w = this.w, h = this.h;
    for (let i = 0; i < 16; i++) w[i] = v.getUint32(at + 4 * i);
    for (let i = 16; i < 64; i++) {
      const a = w[i - 15]!, b = w[i - 2]!;
      w[i] = (rotr(b, 17) ^ rotr(b, 19) ^ (b >>> 10)) + w[i - 7]! + (rotr(a, 7) ^ rotr(a, 18) ^ (a >>> 3)) + w[i - 16]!;
    }
    let a = h[0]!, b = h[1]!, c = h[2]!, d = h[3]!, e = h[4]!, f = h[5]!, g = h[6]!, k = h[7]!;
    for (let i = 0; i < 64; i++) {
      const t1 = (k + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K[i]! + w[i]!) >>> 0;
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      k = g, g = f, f = e, e = (d + t1) >>> 0, d = c, c = b, b = a, a = (t1 + t2) >>> 0;
    }
    h[0]! += a, h[1]! += b, h[2]! += c, h[3]! += d, h[4]! += e, h[5]! += f, h[6]! += g, h[7]! += k;
  }
}

/**
 * Instance ids numbered in the order they're added, in typed arrays (open addressing): a file's ids reach past what
 * a Map holds.
 */
class IdNumbers {
  private keys = new Float64Array(1024).fill(-1);
  private values = new Uint32Array(1024);
  /** How many ids are numbered. */
  size = 0;
  /** Slots probed, for tests of growth. */
  probes = 0;

  /** The id's number: its old one, or the next one where it's new (`fresh` then true). */
  number(id: number): { n: number; fresh: boolean } {
    if (2 * (this.size + 1) > this.keys.length) this.grow();
    const mask = this.keys.length - 1;
    for (let s = this.slot(id) & mask; ; s = (s + 1) & mask) {
      this.probes++;
      const k = this.keys[s]!;
      if (k === id) return { n: this.values[s]!, fresh: false };
      if (k === -1) {
        this.keys[s] = id, this.values[s] = this.size;
        return { n: this.size++, fresh: true };
      }
    }
  }

  private slot(id: number): number {
    return Math.imul((id >>> 0) ^ Math.floor(id / 2 ** 32), 0x9e3779b1) >>> 0;
  }

  private grow(): void {
    const keys = this.keys, values = this.values;
    this.keys = new Float64Array(keys.length * 2).fill(-1), this.values = new Uint32Array(keys.length * 2);
    const mask = this.keys.length - 1;
    for (let i = 0; i < keys.length; i++) {
      if (keys[i] === -1) continue;
      let s = this.slot(keys[i]!) & mask;
      while (this.keys[s] !== -1) s = (s + 1) & mask, this.probes++;
      this.keys[s] = keys[i]!, this.values[s] = values[i]!;
    }
  }
}

/** The bytes the hash is fed: written into a buffer, handed to the hasher as it fills. */
class Feed {
  private readonly buf = new Uint8Array(1 << 16);
  private readonly view = new DataView(this.buf.buffer);
  private at = 0;
  private readonly text = new TextEncoder();
  /** Bytes fed, for tests of growth. */
  bytes = 0;

  private readonly sha: Sha256;

  constructor(sha: Sha256) {
    this.sha = sha;
  }

  private room(n: number): void {
    if (this.at + n > this.buf.length) this.flush();
  }

  flush(): void {
    this.sha.update(this.buf.subarray(0, this.at));
    this.bytes += this.at;
    this.at = 0;
  }

  byte(x: number): void {
    this.room(1);
    this.buf[this.at++] = x;
  }

  u32(x: number): void {
    this.room(4);
    this.view.setUint32(this.at, x);
    this.at += 4;
  }

  f64(x: number): void {
    this.room(8);
    // (Minus zero as zero: Part 21 text writes both as 0.)
    this.view.setFloat64(this.at, x === 0 ? 0 : x);
    this.at += 8;
  }

  /** A string as its length in UTF-8 bytes, then those bytes. */
  str(s: string): void {
    const b = this.text.encode(s);
    this.u32(b.length);
    if (b.length > this.buf.length) {
      this.flush();
      this.sha.update(b);
      this.bytes += b.length;
      return;
    }
    this.room(b.length);
    this.buf.set(b, this.at);
    this.at += b.length;
  }
}

/** What graphDigest did, for tests of growth. */
export interface GraphDigestWork {
  /** Instances reached. */
  instances: number;
  /** Values encoded, list elements each counted. */
  values: number;
  /** Slots probed numbering ids. */
  probes: number;
  /** Bytes hashed. */
  bytes: number;
}

/**
 * The SHA-256, as lowercase hex, of the instances reached from `roots` (each root, then each reference in the order
 * written, breadth first): each instance's records, types and values in the order written, a reference as its
 * target's number in the order first reached (roots first), a real as its double (minus zero as zero), an int,
 * enumeration, binary or string as its text, a list's elements one by one whatever list kind holds them. A reference
 * to an instance `get` doesn't have counts as such, by its number. Linear in the instances and values reached; reads
 * each instance once through `get`. `work` (optional) is told what it did.
 */
export function graphDigest(get: (id: number) => Instance | undefined, roots: readonly number[],
  work?: GraphDigestWork): string {
  const sha = new Sha256(), feed = new Feed(sha), ids = new IdNumbers();
  // (The reach order: ids in the order numbered, read back one by one.)
  let order = new Float64Array(1024);
  let values = 0;
  const reach = (id: number) => {
    const { n, fresh } = ids.number(id);
    if (fresh) {
      if (n >= order.length) {
        const o = new Float64Array(order.length * 2);
        o.set(order);
        order = o;
      }
      order[n] = id;
    }
    return n;
  };
  const scalar = (k: 'real' | 'int' | 'ref', x: number) => {
    values++;
    if (k === 'real') feed.byte(0x72), feed.f64(x);
    else if (k === 'int') feed.byte(0x69), feed.str(String(x));
    else feed.byte(0x52), feed.u32(reach(x));
  };
  const value = (v: Value): void => {
    switch (v.k) {
      case 'int': values++, feed.byte(0x69), feed.str(String(v.v)); return;
      case 'real': scalar('real', v.v); return;
      case 'ref': scalar('ref', v.v); return;
      case 'str': values++, feed.byte(0x73), feed.str(v.v); return;
      case 'enum': values++, feed.byte(0x65), feed.str(v.v); return;
      case 'bin': values++, feed.byte(0x62), feed.str(v.v); return;
      case 'unset': values++, feed.byte(0x24); return;
      case 'derived': values++, feed.byte(0x2a); return;
      case 'typed': values++, feed.byte(0x74), feed.str(v.type), value(v.v); return;
      case 'list': feed.byte(0x4c), feed.u32(v.v.length); for (const e of v.v) value(e); return;
      default: {
        const k = v.k === 'reals' ? 'real' : v.k === 'ints' ? 'int' : 'ref';
        const a = v.v as ArrayLike<number>;
        feed.byte(0x4c), feed.u32(a.length);
        for (let i = 0; i < a.length; i++) scalar(k, a[i]!);
      }
    }
  };
  const record = (r: EntityRecord) => {
    feed.str(r.type), feed.u32(r.attrs.length);
    for (const a of r.attrs) value(a);
  };
  for (const r of roots) reach(r);
  for (let n = 0; n < ids.size; n++) {
    const inst = get(order[n]!);
    if (!inst) { feed.byte(0x44); continue; }
    if ('parts' in inst) {
      feed.byte(0x43), feed.u32(inst.parts.length);
      for (const p of inst.parts) record(p);
    } else {
      feed.byte(0x53);
      record(inst);
    }
  }
  feed.flush();
  if (work) Object.assign(work, { instances: ids.size, values, probes: ids.probes, bytes: feed.bytes });
  return sha.hex();
}
