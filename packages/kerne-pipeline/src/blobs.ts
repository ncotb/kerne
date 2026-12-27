// The pipeline's blobs: what its events name by hash (pipeline.ts), the data too large or too fine-grained to travel
// as JSON in an event (anything that grows with a part: a mesh, a scene's parts, per-face records and measures,
// diagnostics). One format for all of them, readable in a browser and in Node (no API of either):
//
//   'KMB1' (4 bytes), the header's length in bytes (u32, little-endian), the header (UTF-8 JSON), zeros to a multiple
//   of 8, then each array's bytes, each followed by zeros to a multiple of 8.
//
// The header is `{ arrays: [{ key, type, length }], value }`: each typed array met anywhere in the value, in the order
// met (`key` its path, `type` its constructor's name, `length` its elements), and the value as JSON with each typed
// array replaced by `{ $array: <its index> }`, each Map by `{ $map: [[key, value], ...] }`, each Set by
// `{ $set: [...] }`, and each number JSON can't hold (NaN, the infinities, -0) by `{ $num: 'NaN' | ... }`; objects'
// keys sorted and undefined members left out, so the same value gives the same bytes however it was built (blobs are
// named by their hash). Arrays are written in the host's byte order, which must be little-endian (every platform
// kerne runs on): a big-endian host is refused. A B-rep model's blob is not this: it's the model's buffer itself
// (cad-brep's format).

import type { Mesh } from '@ncotb/cad-scene';

/** The first four bytes of every blob of this format. */
export const BLOB_MAGIC = 'KMB1';

/** Why a blob couldn't be made or read. */
export type BlobErrorCode = 'magic' | 'truncated' | 'header' | 'arrayType' | 'reservedKey' | 'bigEndian';

/**
 * A blob refused: `magic` not this format, `truncated` shorter than its header says, `header` a header that isn't
 * what encodeBlob writes, `arrayType` an array of a type this format doesn't hold, `reservedKey` a value with an
 * object whose own key is one of the format's markers ($array, $map, $set, $num), `bigEndian` a big-endian host.
 */
export class BlobError extends Error {
  /** What was wrong. */
  readonly code: BlobErrorCode;
  constructor(code: BlobErrorCode, message: string) {
    super(message);
    this.name = 'BlobError';
    this.code = code;
  }
}

/** The typed arrays a blob holds, by constructor name. */
const ARRAY_TYPES = {
  Float64Array, Float32Array, Int32Array, Uint32Array, Int16Array, Uint16Array, Int8Array, Uint8Array,
} as const;
type ArrayType = keyof typeof ARRAY_TYPES;
type Typed = InstanceType<(typeof ARRAY_TYPES)[ArrayType]>;

const MARKERS = ['$array', '$map', '$set', '$num'];

const littleEndian = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

function needLittleEndian(): void {
  if (!littleEndian) throw new BlobError('bigEndian', 'blobs are little-endian; this host is big-endian');
}

const typeOf = (v: unknown): ArrayType | undefined => {
  if (!ArrayBuffer.isView(v) || v instanceof DataView) return undefined;
  const name = (v as object).constructor.name;
  if (!(name in ARRAY_TYPES)) throw new BlobError('arrayType', `a ${name} can't go in a blob`);
  return name as ArrayType;
};

const pad8 = (n: number) => (n + 7) & ~7;

/** A value as a blob (the file's comment). */
export function encodeBlob(value: unknown): Uint8Array {
  needLittleEndian();
  const arrays: Typed[] = [], heads: { key: string; type: ArrayType; length: number }[] = [];
  const walk = (v: unknown, key: string): unknown => {
    if (typeof v === 'number') {
      if (Number.isNaN(v)) return { $num: 'NaN' };
      if (v === Infinity) return { $num: 'Infinity' };
      if (v === -Infinity) return { $num: '-Infinity' };
      if (Object.is(v, -0)) return { $num: '-0' };
      return v;
    }
    if (v === null || typeof v !== 'object') return v;
    const type = typeOf(v);
    if (type) {
      heads.push({ key, type, length: (v as Typed).length });
      arrays.push(v as Typed);
      return { $array: arrays.length - 1 };
    }
    if (v instanceof Map) {
      const out: unknown[] = [];
      let k = 0;
      for (const [mk, mv] of v) out.push([walk(mk, `${key}<key ${k}>`), walk(mv, `${key}<${k++}>`)]);
      return { $map: out };
    }
    if (v instanceof Set) {
      const out: unknown[] = [];
      let k = 0;
      for (const x of v) out.push(walk(x, `${key}<${k++}>`));
      return { $set: out };
    }
    if (Array.isArray(v)) {
      const out = new Array<unknown>(v.length);
      for (let i = 0; i < v.length; i++) out[i] = v[i] === undefined ? null : walk(v[i], `${key}[${i}]`);
      return out;
    }
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v).sort()) {
      if (MARKERS.includes(k)) throw new BlobError('reservedKey', `an object's key ${k} is one of the blob's markers`);
      const x = (v as Record<string, unknown>)[k];
      if (x !== undefined && typeof x !== 'function') out[k] = walk(x, key ? `${key}.${k}` : k);
    }
    return out;
  };
  const json = walk(value, '');
  const header = new TextEncoder().encode(JSON.stringify({ arrays: heads, value: json }));
  let size = pad8(8 + header.length);
  for (const a of arrays) size += pad8(a.byteLength);
  const out = new Uint8Array(size);
  for (let i = 0; i < 4; i++) out[i] = BLOB_MAGIC.charCodeAt(i);
  new DataView(out.buffer).setUint32(4, header.length, true);
  out.set(header, 8);
  let at = pad8(8 + header.length);
  for (const a of arrays) {
    out.set(new Uint8Array(a.buffer, a.byteOffset, a.byteLength), at);
    at += pad8(a.byteLength);
  }
  return out;
}

/**
 * A blob's value (encodeBlob's inverse). Its arrays are views on `bytes`' buffer where they're aligned there for
 * their type, else copies.
 */
export function decodeBlob(bytes: Uint8Array): unknown {
  needLittleEndian();
  if (bytes.length < 8 || String.fromCharCode(bytes[0]!, bytes[1]!, bytes[2]!, bytes[3]!) !== BLOB_MAGIC) {
    throw new BlobError('magic', 'not a pipeline blob');
  }
  const n = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(4, true);
  if (8 + n > bytes.length) throw new BlobError('truncated', 'the blob is shorter than its header says');
  let header: { arrays: { key: string; type: string; length: number }[]; value: unknown };
  try {
    header = JSON.parse(new TextDecoder().decode(bytes.subarray(8, 8 + n))) as typeof header;
  } catch {
    throw new BlobError('header', 'the blob\'s header isn\'t JSON');
  }
  if (!header || !Array.isArray(header.arrays)) throw new BlobError('header', 'the blob\'s header has no arrays');
  const arrays: Typed[] = [];
  let at = pad8(8 + n);
  for (const h of header.arrays) {
    if (!(h.type in ARRAY_TYPES)) throw new BlobError('arrayType', `a blob's array of type ${h.type}`);
    const T = ARRAY_TYPES[h.type as ArrayType];
    const length = h.length, byteLength = length * T.BYTES_PER_ELEMENT;
    if (!Number.isInteger(length) || length < 0) throw new BlobError('header', 'an array\'s length isn\'t a count');
    if (at + byteLength > bytes.length) throw new BlobError('truncated', 'the blob is shorter than its arrays');
    const offset = bytes.byteOffset + at;
    arrays.push(offset % T.BYTES_PER_ELEMENT === 0 ? new T(bytes.buffer as ArrayBuffer, offset, length)
      : new T(bytes.slice(at, at + byteLength).buffer));
    at += pad8(byteLength);
  }
  const back = (v: unknown): unknown => {
    if (v === null || typeof v !== 'object') return v;
    if (Array.isArray(v)) return v.map(back);
    const o = v as Record<string, unknown>;
    if ('$array' in o) {
      const a = arrays[o.$array as number];
      if (!a) throw new BlobError('header', 'a value names an array the blob hasn\'t');
      return a;
    }
    if ('$num' in o) {
      const s = o.$num;
      if (s === '-0') return -0;
      if (s === 'NaN' || s === 'Infinity' || s === '-Infinity') return Number(s);
      throw new BlobError('header', 'a number the blob\'s format doesn\'t write');
    }
    if ('$map' in o) return new Map((o.$map as [unknown, unknown][]).map(([k, x]) => [back(k), back(x)]));
    if ('$set' in o) return new Set((o.$set as unknown[]).map(back));
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(o)) out[k] = back(o[k]);
    return out;
  };
  return back(header.value);
}

/** A mesh as a blob (encodeBlob: its arrays, then everything else as JSON). */
export const encodeMesh = (mesh: Mesh): Uint8Array => encodeBlob(mesh);

/** A mesh from its blob (decodeBlob). */
export const decodeMesh = (bytes: Uint8Array): Mesh => decodeBlob(bytes) as Mesh;
