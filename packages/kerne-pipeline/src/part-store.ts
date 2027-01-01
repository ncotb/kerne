// The part store: every imported part's geometry (its B-rep model and analysis, its file meshes, the origin they're
// about, whether it's closed), keyed by its content, so parts of equal geometry (a part in two imports, or in the
// same file imported again under other options that leave it as it was) hold one copy of it. A scene's parts point
// into it: put() gives back the part with its geometry the stored one. In memory; an entry's bytes (entryBytes) are
// what a file saves under its key. Wall times (Part.work, Brep.healMs) are never part of an entry or a key.

import { BrepFormatError, openAnalysis, openBrep } from '@ncotb/cad-brep';
import { sha256, type Brep, type Mesh, type Part, type Vec3 } from '@ncotb/cad-scene';
import { BlobError, decodeBlob, encodeBlob } from './blobs.ts';
import { type FragmentProblem, fragmentProblem, isFragmentProblem } from './fragment-codes.ts';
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

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null
  && !Array.isArray(v) && !ArrayBuffer.isView(v);

/**
 * A geometry from its entry's bytes (entryBytes' inverse: the B-rep's model and analysis opened from their bytes), or
 * what's wrong with them (`fragment.badBytes`). The model and analysis are checked as openBrep and openAnalysis check,
 * by their headers, not their content.
 */
export function decodeEntry(bytes: Uint8Array): StoredGeometry | FragmentProblem {
  const bad = (fault: 'shape' | 'model' | 'analysis' | BlobError['code']) =>
    fragmentProblem('fragment.badBytes', { what: 'entry', fault });
  let v: unknown;
  try {
    v = decodeBlob(bytes);
  } catch (e) {
    if (e instanceof BlobError) return bad(e.code);
    throw e;
  }
  if (!isRecord(v) || !Array.isArray(v.origin) || v.origin.length !== 3
    || (v.meshesFromFile !== undefined && !Array.isArray(v.meshesFromFile))) return bad('shape');
  const g = v as unknown as StoredGeometry;
  if (v.brep === undefined) return g;
  const b = v.brep;
  if (!isRecord(b) || !(b.model instanceof Uint8Array)
    || (b.analysis !== undefined && !(b.analysis instanceof Uint8Array))) return bad('shape');
  const opened = <T>(open: () => T, fault: 'model' | 'analysis'): T | FragmentProblem => {
    try {
      return open();
    } catch (e) {
      if (e instanceof BrepFormatError) return bad(fault);
      throw e;
    }
  };
  const model = opened(() => openBrep(b.model as Uint8Array), 'model');
  if ('code' in model && typeof model.code === 'string') return model as FragmentProblem;
  const analysis = b.analysis === undefined ? undefined : opened(() => openAnalysis(b.analysis as Uint8Array),
    'analysis');
  if (analysis && 'code' in analysis && typeof analysis.code === 'string') return analysis as FragmentProblem;
  return { ...g, brep: { ...(b as unknown as StoredGeometry['brep'])!, model: model as Brep['model'],
    ...(analysis ? { analysis: analysis as NonNullable<Brep['analysis']> } : {}) } };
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

  /** The bytes of the geometry stored under a key (entryBytes), what a file saves under it. */
  entry(key: string): Uint8Array | undefined {
    const e = this.entries.get(key);
    return e ? entryBytes(e.geometry) : undefined;
  }

  /**
   * An entry's bytes, decoded (decodeEntry) and kept under `key`, as a file's are read back; a key held already keeps
   * what it holds. With `verify`, the bytes' SHA-256 must be the key (`fragment.keyMismatch` where it isn't); without,
   * the key is taken as given. Its problem where the bytes aren't an entry's.
   */
  async load(key: string, bytes: Uint8Array, o: { verify?: boolean } = {}): Promise<StoredGeometry | FragmentProblem> {
    if (o.verify) {
      const actual = hex(await sha256(bytes as BufferSource));
      if (actual !== key) return fragmentProblem('fragment.keyMismatch', { key, actual });
    }
    const held = this.entries.get(key);
    if (held) return held.geometry;
    const g = decodeEntry(bytes);
    if (isFragmentProblem(g)) return g;
    this.entries.set(key, { geometry: g, bytes: bytes.length });
    this.total += bytes.length;
    return g;
  }

  /** The keys, in the order they were first put. */
  keys(): IterableIterator<string> {
    return this.entries.keys();
  }
}
