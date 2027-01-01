// The container: a zip archive of the operation tree's text (`optree.txt`, stored as it is, first) and blobs, each
// named `<kind>/<key>`. A packed file holds both; the pair is the text as a file of its own and the same archive
// without it. So packing and unpacking move entries without reading them, a blob of a kind a build doesn't know is
// carried like any other, and any zip tool lists a file. The same content gives the same bytes: entries in the
// order of their names, one fixed date, no extra fields but zip64's where sizes or offsets need them.

import { deflateSync, Inflate } from 'fflate';
import { fileProblem, type FileProblem } from './codes.ts';

/** The text's entry. */
export const TEXT_NAME = 'optree.txt';

/** The extension of a packed file's name. */
export const PACKED_EXTENSION = '.kzip';
/** The extension of a pair's text file's name. */
export const TEXT_EXTENSION = '.kops';
/** The extension of a pair's binary file's name. */
export const BINARY_EXTENSION = '.kscn';

/** A blob: what it is and which one. */
export interface Blob {
  /** Its kind: lower-case letters, digits and `-`. */
  kind: string;
  /** Its key within its kind (a hash, mostly): letters, digits, `.`, `_` and `-`. */
  key: string;
  /** Its bytes. */
  bytes: Uint8Array;
}

/** How a container is written. */
export interface WriteOptions {
  /** Deflate's level for blobs, 0 (stored) to 9; a blob deflate doesn't shrink is stored. */
  level?: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;
  /** Sizes, offsets and counts at or above this are written as zip64's (for tests: the format's own limit). */
  zip64At?: number;
}

const KIND = /^[a-z0-9][a-z0-9-]*$/, KEY = /^[A-Za-z0-9._-]+$/;

/** Whether a kind and key can name a blob. */
export const isBlobName = (kind: string, key: string): boolean => KIND.test(kind) && KEY.test(key)
  && key !== '.' && key !== '..';

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

/** A zip's CRC-32 of some bytes. */
export function crc32(bytes: Uint8Array, crc = 0): number {
  let c = ~crc >>> 0;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  return ~c >>> 0;
}

/** An entry as the archive holds it: its data as stored, not inflated. */
interface Stored {
  name: string;
  method: 0 | 8;
  crc: number;
  size: number;
  data: Uint8Array;
}

class Out {
  private view: DataView;
  private at = 0;
  readonly bytes: Uint8Array;
  constructor(length: number) {
    this.bytes = new Uint8Array(length);
    this.view = new DataView(this.bytes.buffer);
  }
  u16(v: number): this { this.view.setUint16(this.at, v, true); this.at += 2; return this; }
  u32(v: number): this { this.view.setUint32(this.at, v, true); this.at += 4; return this; }
  u64(v: number): this { return this.u32(v % 2 ** 32).u32(Math.floor(v / 2 ** 32)); }
  put(b: Uint8Array): this { this.bytes.set(b, this.at); this.at += b.length; return this; }
}

/** 1980-01-01 00:00, the date of every entry. */
const DOS_TIME = 0, DOS_DATE = 0x21;
/** Bit 11: names are UTF-8. */
const FLAGS = 0x800;

/** Stored entries as an archive's bytes, in pieces: each entry's header and its data, then the directory. */
function* archive(entries: Stored[], limit: number): Generator<Uint8Array> {
  const encoder = new TextEncoder();
  const directory: Uint8Array[] = [];
  let offset = 0, directorySize = 0;
  for (const e of entries) {
    const name = encoder.encode(e.name);
    const bigSize = e.size >= limit || e.data.length >= limit, bigOffset = offset >= limit;
    const version = bigSize || bigOffset ? 45 : 20;
    const local = new Out(30 + name.length + (bigSize ? 20 : 0));
    local.u32(0x04034b50).u16(version).u16(FLAGS).u16(e.method).u16(DOS_TIME).u16(DOS_DATE).u32(e.crc)
      .u32(bigSize ? 0xffffffff : e.data.length).u32(bigSize ? 0xffffffff : e.size).u16(name.length)
      .u16(bigSize ? 20 : 0).put(name);
    if (bigSize) local.u16(1).u16(16).u64(e.size).u64(e.data.length);
    const extra = (bigSize ? 16 : 0) + (bigOffset ? 8 : 0);
    const central = new Out(46 + name.length + (extra ? 4 + extra : 0));
    central.u32(0x02014b50).u16(version).u16(version).u16(FLAGS).u16(e.method).u16(DOS_TIME).u16(DOS_DATE)
      .u32(e.crc).u32(bigSize ? 0xffffffff : e.data.length).u32(bigSize ? 0xffffffff : e.size).u16(name.length)
      .u16(extra ? 4 + extra : 0).u16(0).u16(0).u16(0).u32(0).u32(bigOffset ? 0xffffffff : offset).put(name);
    if (extra) {
      central.u16(1).u16(extra);
      if (bigSize) central.u64(e.size).u64(e.data.length);
      if (bigOffset) central.u64(offset);
    }
    directory.push(central.bytes);
    directorySize += central.bytes.length;
    yield local.bytes;
    if (e.data.length) yield e.data;
    offset += local.bytes.length + e.data.length;
  }
  for (const c of directory) yield c;
  const count = entries.length;
  if (count >= Math.min(limit, 0xffff) || offset >= limit || directorySize >= limit) {
    yield new Out(56).u32(0x06064b50).u64(44).u16(45).u16(45).u32(0).u32(0).u64(count).u64(count)
      .u64(directorySize).u64(offset).bytes;
    yield new Out(20).u32(0x07064b50).u32(0).u64(offset + directorySize).u32(1).bytes;
    yield new Out(22).u32(0x06054b50).u16(0).u16(0).u16(0xffff).u16(0xffff).u32(0xffffffff).u32(0xffffffff)
      .u16(0).bytes;
  } else {
    yield new Out(22).u32(0x06054b50).u16(0).u16(0).u16(count).u16(count).u32(directorySize).u32(offset).u16(0)
      .bytes;
  }
}

const byName = (a: Stored, b: Stored): number => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

/** The text's entry: stored, so the bytes in the archive are the text file's. */
const textEntry = (text: Uint8Array): Stored => ({ name: TEXT_NAME, method: 0, crc: crc32(text), size: text.length,
  data: text });

/** The text first, then the rest by name. */
function ordered(text: Stored | undefined, rest: Stored[]): Stored[] {
  rest.sort(byName);
  return text ? [text, ...rest] : rest;
}

/**
 * A container's bytes, in pieces: the text where given (a packed file; without it, the binary that goes beside a
 * text file), then the blobs in the order of their names. The same text and blobs give the same bytes in whatever
 * order the blobs come.
 * @returns a problem, before any piece, for a blob that can't be named or two of one name.
 */
export function writeContainer(text: Uint8Array | undefined, blobs: Iterable<Blob>, options: WriteOptions = {}):
  Generator<Uint8Array> | FileProblem {
  const level = options.level ?? 6;
  const stored: Stored[] = [], names = new Set<string>();
  for (const b of blobs) {
    if (!isBlobName(b.kind, b.key)) return fileProblem('file.badName', { kind: b.kind, key: b.key });
    const name = `${b.kind}/${b.key}`;
    if (names.has(name)) return fileProblem('file.repeatedBlob', { kind: b.kind, key: b.key });
    names.add(name);
    const deflated = level > 0 && b.bytes.length ? deflateSync(b.bytes, { level }) : undefined;
    const shrunk = deflated !== undefined && deflated.length < b.bytes.length;
    stored.push({ name, method: shrunk ? 8 : 0, crc: crc32(b.bytes), size: b.bytes.length,
      data: shrunk ? deflated : b.bytes });
  }
  return archive(ordered(text === undefined ? undefined : textEntry(text), stored), options.zip64At ?? 0xffffffff);
}

const u16 = (b: Uint8Array, i: number) => b[i]! | (b[i + 1]! << 8);
const u32 = (b: Uint8Array, i: number) => (b[i]! | (b[i + 1]! << 8) | (b[i + 2]! << 16) | (b[i + 3]! << 24)) >>> 0;
const u64 = (b: Uint8Array, i: number) => u32(b, i) + u32(b, i + 4) * 2 ** 32;

interface Listed {
  name: string;
  method: number;
  flags: number;
  crc: number;
  compressedSize: number;
  size: number;
  offset: number;
}

/** The archive's entries from its central directory, in its order. */
function list(bytes: Uint8Array): Listed[] | FileProblem {
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 65535); i--) {
    if (u32(bytes, i) === 0x06054b50) { end = i; break; }
  }
  if (end < 0) return fileProblem('file.archive', { fault: 'noEnd' });
  let count = u16(bytes, end + 10), at = u32(bytes, end + 16);
  if (count === 0xffff || at === 0xffffffff) {
    const locator = end - 20;
    if (locator < 0 || u32(bytes, locator) !== 0x07064b50) {
      return fileProblem('file.archive', { fault: 'noZip64Locator' });
    }
    const record = u64(bytes, locator + 8);
    if (record + 56 > bytes.length || u32(bytes, record) !== 0x06064b50) {
      return fileProblem('file.archive', { fault: 'noZip64End' });
    }
    count = u64(bytes, record + 32);
    at = u64(bytes, record + 48);
  }
  const out: Listed[] = [], decoder = new TextDecoder();
  for (let k = 0; k < count; k++) {
    if (at + 46 > bytes.length || u32(bytes, at) !== 0x02014b50) {
      return fileProblem('file.archive', { fault: 'directory' });
    }
    const nameLength = u16(bytes, at + 28), extraLength = u16(bytes, at + 30), commentLength = u16(bytes, at + 32);
    const extras = at + 46 + nameLength;
    if (extras + extraLength > bytes.length) return fileProblem('file.archive', { fault: 'directory' });
    let compressedSize = u32(bytes, at + 20), size = u32(bytes, at + 24), offset = u32(bytes, at + 42);
    // (Zip64's extra field holds, in this order, those of the three that don't fit in 32 bits.)
    for (let e = extras; e + 4 <= extras + extraLength;) {
      const id = u16(bytes, e), length = u16(bytes, e + 2);
      if (id === 1) {
        let f = e + 4;
        if (size === 0xffffffff) { size = u64(bytes, f); f += 8; }
        if (compressedSize === 0xffffffff) { compressedSize = u64(bytes, f); f += 8; }
        if (offset === 0xffffffff) offset = u64(bytes, f);
      }
      e += 4 + length;
    }
    out.push({ name: decoder.decode(bytes.subarray(at + 46, extras)), method: u16(bytes, at + 10),
      flags: u16(bytes, at + 8), crc: u32(bytes, at + 16), compressedSize, size, offset });
    at = extras + extraLength + commentLength;
  }
  return out;
}

/** An entry's data as stored, or why it can't be had. */
function dataOf(bytes: Uint8Array, e: Listed): Uint8Array | FileProblem {
  const bad = (fault: 'encrypted' | 'method' | 'noLocalHeader' | 'cutShort') =>
    fileProblem('file.entry', { name: e.name, fault });
  if (e.flags & 1) return bad('encrypted');
  if (e.method !== 0 && e.method !== 8) return bad('method');
  if (e.offset + 30 > bytes.length || u32(bytes, e.offset) !== 0x04034b50) return bad('noLocalHeader');
  const start = e.offset + 30 + u16(bytes, e.offset + 26) + u16(bytes, e.offset + 28);
  if (start + e.compressedSize > bytes.length) return bad('cutShort');
  return bytes.subarray(start, start + e.compressedSize);
}

/** Compressed bytes are given to the inflater this many at a time. */
const PIECE = 1 << 20;

/** An entry's bytes, inflated and checked against its size and checksum. */
function read(bytes: Uint8Array, e: Listed): Uint8Array | FileProblem {
  const data = dataOf(bytes, e);
  if (!(data instanceof Uint8Array)) return data;
  let out: Uint8Array;
  if (e.method === 0) out = data;
  else {
    out = new Uint8Array(e.size);
    let at = 0, over = false;
    try {
      const inflate = new Inflate((piece) => {
        if (at + piece.length > out.length) over = true;
        else out.set(piece, at);
        at += piece.length;
      });
      if (!data.length) inflate.push(data, true);
      for (let i = 0; i < data.length; i += PIECE) inflate.push(data.subarray(i, i + PIECE), i + PIECE >= data.length);
    } catch {
      return fileProblem('file.entry', { name: e.name, fault: 'inflate' });
    }
    if (over || at !== e.size) return fileProblem('file.entry', { name: e.name, fault: 'size' });
  }
  if (out.length !== e.size) return fileProblem('file.entry', { name: e.name, fault: 'size' });
  if (crc32(out) !== e.crc) return fileProblem('file.entry', { name: e.name, fault: 'crc' });
  return out;
}

/** A container read: its text where it holds one, and its blobs, each read when asked for. */
export interface Container {
  /** The text's bytes, as the file they were (views of the container's bytes); undefined for a binary alone. */
  text: Uint8Array | undefined;
  /** Every blob's kind, key and size, in the file's order; entries that name no blob are left out. */
  blobs: { kind: string; key: string; size: number }[];
  /** A blob's bytes, checked; undefined where the file has none of that kind and key. */
  blob(kind: string, key: string): Uint8Array | FileProblem | undefined;
}

/** A container's bytes read (a packed file, or the binary of a pair): its directory now, each blob when asked for. */
export function readContainer(bytes: Uint8Array): Container | FileProblem {
  const entries = list(bytes);
  if (!Array.isArray(entries)) return entries;
  const at = new Map<string, Listed>();
  for (const e of entries) {
    if (at.has(e.name)) return fileProblem('file.archive', { fault: 'repeatedName' });
    at.set(e.name, e);
  }
  const textAt = at.get(TEXT_NAME);
  const text = textAt ? read(bytes, textAt) : undefined;
  if (text !== undefined && !(text instanceof Uint8Array)) return text;
  const blobs: Container['blobs'] = [];
  for (const e of entries) {
    const slash = e.name.indexOf('/');
    if (slash < 0) continue;
    const kind = e.name.slice(0, slash), key = e.name.slice(slash + 1);
    if (isBlobName(kind, key)) blobs.push({ kind, key, size: e.size });
  }
  return { text, blobs, blob: (kind, key) => {
    const e = isBlobName(kind, key) ? at.get(`${kind}/${key}`) : undefined;
    return e ? read(bytes, e) : undefined;
  } };
}

/** An archive's entries as stored, every one (blobs or not), or the problem. */
function storedOf(bytes: Uint8Array): Stored[] | FileProblem {
  const entries = list(bytes);
  if (!Array.isArray(entries)) return entries;
  const out: Stored[] = [], names = new Set<string>();
  for (const e of entries) {
    if (names.has(e.name)) return fileProblem('file.archive', { fault: 'repeatedName' });
    names.add(e.name);
    const data = dataOf(bytes, e);
    if (!(data instanceof Uint8Array)) return data;
    out.push({ name: e.name, method: e.method as 0 | 8, crc: e.crc, size: e.size, data });
  }
  return out;
}

/**
 * A pair as one packed file: the text file's bytes and its binary's, the binary's entries moved as they are stored
 * (nothing inflated; an entry `optree.txt` in the binary replaced).
 */
export function pack(text: Uint8Array, binary: Uint8Array, options: Pick<WriteOptions, 'zip64At'> = {}):
  Generator<Uint8Array> | FileProblem {
  const stored = storedOf(binary);
  if (!Array.isArray(stored)) return stored;
  return archive(ordered(textEntry(text), stored.filter((e) => e.name !== TEXT_NAME)),
    options.zip64At ?? 0xffffffff);
}

/** A packed file as its pair: the text file's bytes, and the binary's in pieces, its entries moved as stored. */
export function unpack(packed: Uint8Array, options: Pick<WriteOptions, 'zip64At'> = {}):
  { text: Uint8Array; binary: Generator<Uint8Array> } | FileProblem {
  const c = readContainer(packed);
  if (!('blobs' in c)) return c;
  if (!c.text) return fileProblem('file.noText', {});
  const stored = storedOf(packed);
  if (!Array.isArray(stored)) return stored;
  return { text: c.text, binary: archive(ordered(undefined, stored.filter((e) => e.name !== TEXT_NAME)),
    options.zip64At ?? 0xffffffff) };
}
