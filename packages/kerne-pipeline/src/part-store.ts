// The part store: every imported part's geometry (its B-rep model and analysis, its file meshes, the origin they're
// about, whether it's closed), keyed by its content, so parts of equal geometry (a part in two imports, or in the
// same file imported again under other options that leave it as it was) hold one copy of it. A scene's parts point
// into it: put() gives back the part with its geometry the stored one. In memory; an entry's bytes (entryBytes) are
// what a file saves under its key. Wall times (Part.work, Brep.healMs) are never part of an entry or a key.

import { sha256, type Brep, type Mesh, type Part, type Vec3 } from '@ncotb/cad-scene';
import { encodeBlob } from './blobs.ts';
import { SLOTS } from './mesh-lending.ts';

/** A stored part's geometry. */
export interface StoredGeometry {
  /** What its positions are about (Part.origin). */
  origin: Vec3;
  /** Part.closed. */
  closed?: boolean;
  /** Its B-rep, without healMs. */
  brep?: Omit<Brep, 'healMs'>;
  /** Its file meshes (Part.meshesFromFile). */
  meshesFromFile?: Mesh[];
}

/** A part's geometry as the store holds it: its own objects, the wall times left out. */
export function geometryOf(part: Part): StoredGeometry {
  let brep: StoredGeometry['brep'];
  if (part.brep) {
    const { healMs: _, ...rest } = part.brep;
    brep = rest;
  }
  return { origin: part.origin, ...(part.closed !== undefined ? { closed: part.closed } : {}),
    ...(brep ? { brep } : {}), ...(part.meshesFromFile ? { meshesFromFile: part.meshesFromFile } : {}) };
}

/**
 * A geometry's bytes: one blob (blobs.ts) of its fields, the B-rep model's and analysis's buffers as bytes. The same
 * geometry gives the same bytes, however it was built; its key is their SHA-256.
 */
export function entryBytes(g: StoredGeometry): Uint8Array {
  const { brep, ...rest } = g;
  return encodeBlob({ ...rest, ...(brep ? { brep: { ...brep, model: new Uint8Array(brep.model.buffer),
    ...(brep.analysis ? { analysis: new Uint8Array(brep.analysis.buffer) } : {}) } } : {}) });
}

const hex = (b: Uint8Array) => {
  let s = '';
  for (const x of b) s += x.toString(16).padStart(2, '0');
  return s;
};

/** A geometry's key: SHA-256 in hex of entryBytes. */
export async function geometryKey(g: StoredGeometry): Promise<string> {
  return hex(await sha256(entryBytes(g) as BufferSource));
}

/** Every imported part's geometry, by its content. */
export class PartStore {
  private entries = new Map<string, { geometry: StoredGeometry; bytes: number }>();
  private total = 0;

  /** How many geometries it holds. */
  get size(): number {
    return this.entries.size;
  }

  /** Their bytes, as entryBytes counts them. */
  get bytes(): number {
    return this.total;
  }

  /**
   * The part with its geometry the stored one of equal content (put there first where there's none), and that
   * geometry's key. Its other fields (name, material, sources, ...) are its own; its wall times dropped.
   */
  async put(part: Part): Promise<{ part: Part; key: string }> {
    const g = geometryOf(part), bytes = entryBytes(g);
    const key = hex(await sha256(bytes as BufferSource));
    let e = this.entries.get(key);
    if (!e) {
      e = { geometry: g, bytes: bytes.length };
      this.entries.set(key, e);
      this.total += bytes.length;
    }
    const { work: _, brep: __, meshesFromFile: ___, ...rest } = part;
    const s = e.geometry;
    const out: Part = { ...rest, origin: s.origin, ...(s.closed !== undefined ? { closed: s.closed } : {}),
      ...(s.brep ? { brep: s.brep as Brep } : {}), ...(s.meshesFromFile ? { meshesFromFile: s.meshesFromFile } : {}) };
    // (A slot holding one of the file's meshes holds the stored one at its place.)
    for (const k of SLOTS) {
      const m = part[k], i = m ? part.meshesFromFile?.indexOf(m) ?? -1 : -1;
      if (i >= 0) out[k] = s.meshesFromFile![i]!;
    }
    return { key, part: out };
  }

  /** The geometry stored under a key. */
  get(key: string): StoredGeometry | undefined {
    return this.entries.get(key)?.geometry;
  }

  /** The keys, in the order they were first put. */
  keys(): IterableIterator<string> {
    return this.entries.keys();
  }
}
