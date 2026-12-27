// serve's blobs: large data the session's work puts (meshes, models, exports), kept in memory by its SHA-256 and
// fetched by that name (GET /blob/<hash>). Under a budget of bytes, the least recently put or fetched goes first,
// never a pinned one: the server pins what the session's state names, what work has put and not yet said, and
// exports' files. Only unpinned blobs are in the order eviction walks, so a scene past the budget (every blob
// pinned) costs each put nothing more.

import type { BlobStore } from '@ncotb/kerne-session';
import { sha256 } from '@ncotb/cad-scene';

/** A blob kept: its bytes and what they are (`mesh`, `model`, `export`, ...). */
export interface Blob {
  /** The bytes. */
  bytes: Uint8Array;
  /** What they are, as `put` was told. */
  kind: string;
}

interface Kept extends Blob { pins: number }

const hex = (b: Uint8Array) => {
  let s = '';
  for (let i = 0; i < b.length; i++) s += b[i]!.toString(16).padStart(2, '0');
  return s;
};

/** Whether a string is a blob's name as this store makes them: 64 lowercase hex digits. */
export const isBlobName = (s: string): boolean => /^[0-9a-f]{64}$/.test(s);

/** Blobs in memory, by hash, under a budget; pinned ones never go. */
export class MemoryBlobStore implements BlobStore {
  // (One entry a blob, a few per part: far below a Map's limit. `free` holds the unpinned ones, least recently used
  // first: a Map iterates in the order of insertion, and deleting and setting again on use keeps it so.)
  private readonly blobs = new Map<string, Kept>();
  private readonly free = new Map<string, Kept>();
  private held = 0;
  private readonly budget: number;
  /** Blobs looked at by eviction, in all (for tests of growth). */
  visited = 0;

  /**
   * `budget`: the most bytes kept, past which the least recently used unpinned blobs go (a blob put larger than the
   * budget is kept until the next put).
   */
  constructor(budget: number) {
    this.budget = budget;
  }

  /** The bytes kept, in all. */
  get bytes(): number {
    return this.held;
  }

  /** How many blobs are kept. */
  get size(): number {
    return this.blobs.size;
  }

  /**
   * Bytes kept under their hash (SHA-256, hex), which it returns; the same bytes kept once. `pin`: pinned once
   * (as by `pin`) before anything is evicted, so the put can't evict it, nor a later one before it's unpinned.
   */
  async put(bytes: Uint8Array, kind: string, pin = false): Promise<string> {
    const hash = hex(await sha256(bytes as Uint8Array<ArrayBuffer>));
    let b = this.blobs.get(hash);
    if (b) {
      this.touch(hash, b);
    } else {
      b = { bytes, kind, pins: 0 };
      this.blobs.set(hash, b);
      this.free.set(hash, b);
      this.held += bytes.length;
    }
    if (pin) this.pin(hash);
    this.evict(hash);
    return hash;
  }

  /** A blob by its hash, counted as used; undefined where none is kept. */
  get(hash: string): Blob | undefined {
    const b = this.blobs.get(hash);
    if (b) this.touch(hash, b);
    return b;
  }

  /** Whether a blob is kept (not counted as used). */
  has(hash: string): boolean {
    return this.blobs.has(hash);
  }

  /** Whether a blob is pinned. */
  pinned(hash: string): boolean {
    return (this.blobs.get(hash)?.pins ?? 0) > 0;
  }

  /** One more pin on a blob kept (none kept: nothing). */
  pin(hash: string): void {
    const b = this.blobs.get(hash);
    if (!b) return;
    if (b.pins++ === 0) this.free.delete(hash);
  }

  /** One pin fewer; the last gone, it may be evicted (as the most recently used), and the budget is held again. */
  unpin(hash: string): void {
    const b = this.blobs.get(hash);
    if (!b || b.pins === 0) return;
    if (--b.pins === 0) {
      this.free.set(hash, b);
      this.evict(undefined);
    }
  }

  private touch(hash: string, b: Kept): void {
    if (b.pins) return;
    this.free.delete(hash);
    this.free.set(hash, b);
  }

  /** The least recently used unpinned blobs, until the budget holds; never `keep`. */
  private evict(keep: string | undefined): void {
    for (const [hash, b] of this.free) {
      if (this.held <= this.budget) break;
      this.visited++;
      if (hash === keep) continue;
      this.free.delete(hash);
      this.blobs.delete(hash);
      this.held -= b.bytes.length;
    }
  }
}
