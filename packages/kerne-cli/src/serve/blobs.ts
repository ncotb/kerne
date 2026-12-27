// serve's blobs: large data the session's work puts (meshes, models, exports), kept in memory by its SHA-256 and
// fetched by that name (GET /blob/<hash>). Under a budget of bytes, the least recently put or fetched goes first,
// never one the session's state still names (the host says which: `pinned`).

import type { BlobStore } from '@ncotb/kerne-session';
import { sha256 } from '@ncotb/cad-scene';

/** A blob kept: its bytes and what they are (`mesh`, `model`, `export`, ...). */
export interface Blob {
  /** The bytes. */
  bytes: Uint8Array;
  /** What they are, as `put` was told. */
  kind: string;
}

const hex = (b: Uint8Array) => {
  let s = '';
  for (let i = 0; i < b.length; i++) s += b[i]!.toString(16).padStart(2, '0');
  return s;
};

/** Whether a string is a blob's name as this store makes them: 64 lowercase hex digits. */
export const isBlobName = (s: string): boolean => /^[0-9a-f]{64}$/.test(s);

/** Blobs in memory, by hash, under a budget. */
export class MemoryBlobStore implements BlobStore {
  // (A Map iterates in the order of insertion: deleting and setting again on use keeps it least recent first. One
  // entry a blob, a few per part: far below a Map's limit.)
  private readonly blobs = new Map<string, Blob>();
  private held = 0;
  private readonly budget: number;
  private readonly pinned: () => ReadonlySet<string>;

  /**
   * `budget`: the most bytes kept, past which the least recently used go (a blob larger than the budget is kept
   * alone until the next put); `pinned`: the hashes that may not go (the session's current state names them).
   */
  constructor(budget: number, pinned: () => ReadonlySet<string> = () => new Set()) {
    this.budget = budget;
    this.pinned = pinned;
  }

  /** The bytes kept, in all. */
  get bytes(): number {
    return this.held;
  }

  /** How many blobs are kept. */
  get size(): number {
    return this.blobs.size;
  }

  /** Bytes kept under their hash (SHA-256, hex), which it returns; the same bytes kept once. */
  async put(bytes: Uint8Array, kind: string): Promise<string> {
    const hash = hex(await sha256(bytes as Uint8Array<ArrayBuffer>));
    const had = this.blobs.get(hash);
    if (had) {
      this.blobs.delete(hash);
      this.blobs.set(hash, had);
      return hash;
    }
    this.blobs.set(hash, { bytes, kind });
    this.held += bytes.length;
    this.evict(hash);
    return hash;
  }

  /** A blob by its hash, counted as used; undefined where none is kept. */
  get(hash: string): Blob | undefined {
    const b = this.blobs.get(hash);
    if (!b) return undefined;
    this.blobs.delete(hash);
    this.blobs.set(hash, b);
    return b;
  }

  /** Whether a blob is kept (not counted as used). */
  has(hash: string): boolean {
    return this.blobs.has(hash);
  }

  /** The least recently used first, until the budget holds; never `keep`, nor a pinned one. */
  private evict(keep: string): void {
    if (this.held <= this.budget) return;
    const pinned = this.pinned();
    for (const [hash, b] of this.blobs) {
      if (this.held <= this.budget) break;
      if (hash === keep || pinned.has(hash)) continue;
      this.blobs.delete(hash);
      this.held -= b.bytes.length;
    }
  }
}
