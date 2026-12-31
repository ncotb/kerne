// The container, checked with fflate's own zip reader and writer, which share nothing with ours but deflate.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { unzipSync, zipSync } from 'fflate';
import { crc32, fileProblem, isFileProblem, pack, readContainer, TEXT_NAME, unpack, writeContainer }
  from '../src/index.ts';
import type { Blob, Container, FileProblem, WriteOptions } from '../src/index.ts';

const utf8 = (s: string) => new TextEncoder().encode(s);
function join(pieces: Generator<Uint8Array> | FileProblem): Uint8Array {
  assert.ok(!isFileProblem(pieces), JSON.stringify(pieces));
  const list = [...(pieces as Generator<Uint8Array>)];
  const out = new Uint8Array(list.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of list) { out.set(p, at); at += p.length; }
  return out;
}
const container = (bytes: Uint8Array): Container => {
  const c = readContainer(bytes);
  assert.ok(!isFileProblem(c), JSON.stringify(c));
  return c as Container;
};
/** Bytes that deflate can't shrink: a fixed pseudo-random run. */
function noise(length: number, seed = 1): Uint8Array {
  const out = new Uint8Array(length);
  let x = seed >>> 0;
  for (let i = 0; i < length; i++) {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    out[i] = x >>> 24;
  }
  return out;
}
const TEXT = utf8('kerne 1 next=3\nimport a1 "bracket.step" size=10 sha256=ab\nrename a2 a1.4 "B"\n');
const BLOBS: Blob[] = [
  { kind: 'part', key: 'ffee', bytes: new Uint8Array(5000).fill(7) },
  { kind: 'fragment', key: '00ab', bytes: utf8('a fragment, a fragment, a fragment, a fragment, a fragment') },
  { kind: 'source', key: 'Bracket-1_v2.step', bytes: noise(3000) },
  { kind: 'part', key: '0001', bytes: new Uint8Array(0) },
];
const NAMES = [TEXT_NAME, 'fragment/00ab', 'part/0001', 'part/ffee', 'source/Bracket-1_v2.step'];
const write = (text: Uint8Array | undefined, blobs: Blob[], options?: WriteOptions) =>
  join(writeContainer(text, blobs, options));

test('crc32: the standard check value, and in pieces', () => {
  assert.equal(crc32(utf8('123456789')), 0xcbf43926);
  assert.equal(crc32(utf8('6789'), crc32(utf8('12345'))), 0xcbf43926);
  assert.equal(crc32(new Uint8Array(0)), 0);
});

test('a packed file: any zip reader finds the text and each blob; ours reads them back', () => {
  const bytes = write(TEXT, BLOBS);
  const other = unzipSync(bytes);
  assert.deepEqual(Object.keys(other), NAMES);
  assert.deepEqual(other[TEXT_NAME], TEXT);
  for (const b of BLOBS) assert.deepEqual(other[`${b.kind}/${b.key}`], b.bytes);
  const c = container(bytes);
  assert.deepEqual(c.text, TEXT);
  assert.deepEqual(c.blobs, [{ kind: 'fragment', key: '00ab', size: 58 }, { kind: 'part', key: '0001', size: 0 },
    { kind: 'part', key: 'ffee', size: 5000 }, { kind: 'source', key: 'Bracket-1_v2.step', size: 3000 }]);
  for (const b of BLOBS) assert.deepEqual(c.blob(b.kind, b.key), b.bytes);
  assert.equal(c.blob('part', 'nope'), undefined);
  assert.equal(c.blob('optree.txt', ''), undefined);
  assert.equal(c.blob('', 'optree.txt'), undefined);
});

test('the text is in the file as it is, first: its bytes follow the first header', () => {
  const bytes = write(TEXT, BLOBS);
  assert.deepEqual(bytes.subarray(0, 4), Uint8Array.of(0x50, 0x4b, 3, 4));
  assert.deepEqual(bytes.subarray(30, 40), utf8(TEXT_NAME));
  assert.deepEqual(bytes.subarray(40, 40 + TEXT.length), TEXT);
});

test('the same content gives the same bytes, in whatever order the blobs come', () => {
  const a = write(TEXT, BLOBS), b = write(TEXT, BLOBS.slice().reverse());
  assert.deepEqual(a, b);
  assert.notDeepEqual(a, write(TEXT, BLOBS.slice(1)));
  assert.notDeepEqual(a, write(utf8('kerne 1\n'), BLOBS));
});

test('blobs are deflated where that shrinks them, stored otherwise or when asked', () => {
  const zeros: Blob = { kind: 'part', key: 'z', bytes: new Uint8Array(100000) };
  const random: Blob = { kind: 'part', key: 'r', bytes: noise(100000) };
  const methods = (bytes: Uint8Array) => {
    // (Each local header's method, by the entry's name, read straight from the bytes.)
    const out: Record<string, number> = {};
    for (let at = 0; bytes[at] === 0x50 && bytes[at + 2] === 3;) {
      const view = new DataView(bytes.buffer, bytes.byteOffset + at);
      const name = new TextDecoder().decode(bytes.subarray(at + 30, at + 30 + view.getUint16(26, true)));
      out[name] = view.getUint16(8, true);
      at += 30 + view.getUint16(26, true) + view.getUint16(28, true) + view.getUint32(18, true);
    }
    return out;
  };
  const both = write(undefined, [zeros, random]);
  assert.deepEqual(methods(both), { 'part/r': 0, 'part/z': 8 });
  assert.ok(both.length < 101000 && both.length > 100000);
  const stored = write(undefined, [zeros, random], { level: 0 });
  assert.deepEqual(methods(stored), { 'part/r': 0, 'part/z': 0 });
  assert.ok(stored.length > 200000);
  for (const bytes of [both, stored]) {
    const c = container(bytes);
    assert.equal(c.text, undefined);
    assert.deepEqual(c.blob('part', 'z'), zeros.bytes);
    assert.deepEqual(c.blob('part', 'r'), random.bytes);
    assert.deepEqual(unzipSync(bytes)['part/z'], zeros.bytes);
  }
  assert.ok(write(undefined, [zeros], { level: 9 }).length <= write(undefined, [zeros], { level: 1 }).length);
});

test('zip64: sizes, offsets and counts past the limit are read back, by fflate too', () => {
  for (const zip64At of [3, 100, 4000, 6000]) {
    const bytes = write(TEXT, BLOBS, { zip64At, level: 0 });
    assert.notDeepEqual(bytes, write(TEXT, BLOBS, { level: 0 }), String(zip64At));
    const c = container(bytes);
    assert.deepEqual(c.text, TEXT);
    assert.equal(c.blobs.length, 4);
    for (const b of BLOBS) assert.deepEqual(c.blob(b.kind, b.key), b.bytes, `${zip64At} ${b.key}`);
    const other = unzipSync(bytes);
    assert.deepEqual(Object.keys(other), NAMES);
    for (const b of BLOBS) assert.deepEqual(other[`${b.kind}/${b.key}`], b.bytes);
  }
  // Nothing at the limit: the plain form, to the byte.
  assert.deepEqual(write(TEXT, BLOBS, { zip64At: 100000 }), write(TEXT, BLOBS));
});

test('an empty container, and one of the text alone', () => {
  const empty = container(write(undefined, []));
  assert.equal(empty.text, undefined);
  assert.deepEqual(empty.blobs, []);
  assert.equal(write(undefined, []).length, 22);
  const alone = container(write(TEXT, []));
  assert.deepEqual(alone.text, TEXT);
  assert.deepEqual(alone.blobs, []);
});

test('blobs that cannot be written: a name that is no entry\'s, two of one name', () => {
  for (const [kind, key] of [['Part', 'a'], ['', 'a'], ['part', ''], ['part', 'a/b'], ['part', '..'], ['part', '.'],
    ['pa rt', 'a'], ['part', 'a b'], ['-part', 'a']] as const) {
    assert.deepEqual(writeContainer(TEXT, [{ kind, key, bytes: new Uint8Array(1) }]),
      fileProblem('file.badName', { kind, key }));
  }
  const one = { kind: 'part', key: 'a', bytes: new Uint8Array(1) };
  assert.deepEqual(writeContainer(TEXT, [one, { ...one }]),
    fileProblem('file.repeatedBlob', { kind: 'part', key: 'a' }));
});

test('bytes that are not a container, and entries that cannot be read, each with its code', () => {
  assert.deepEqual(readContainer(utf8('kerne 1\n')), fileProblem('file.archive', { fault: 'noEnd' }));
  assert.deepEqual(readContainer(new Uint8Array(0)), fileProblem('file.archive', { fault: 'noEnd' }));
  const good = write(TEXT, BLOBS, { level: 0 });
  // The directory's start moved: no entry where the end record says.
  const moved = good.slice();
  moved[good.length - 6] = moved[good.length - 6]! ^ 1;
  assert.deepEqual(readContainer(moved), fileProblem('file.archive', { fault: 'directory' }));
  // A byte of the text changed: its checksum fails, so the container is refused.
  const text = good.slice();
  text[45] = text[45]! ^ 1;
  assert.deepEqual(readContainer(text), fileProblem('file.entry', { name: TEXT_NAME, fault: 'crc' }));
  // A byte of a blob changed: the container opens, that blob fails, the others read.
  const at = good.length - 22 - 3000 - 400;
  const blob = good.slice();
  blob[at] = blob[at]! ^ 1;
  const c = container(blob);
  const failed = BLOBS.filter((b) => isFileProblem(c.blob(b.kind, b.key), 'file.entry'));
  assert.equal(failed.length, 1);
  assert.deepEqual(c.blob(failed[0]!.kind, failed[0]!.key),
    fileProblem('file.entry', { name: `${failed[0]!.kind}/${failed[0]!.key}`, fault: 'crc' }));
  // The first local header's signature spoiled.
  const header = good.slice();
  header[0] = 0;
  assert.deepEqual(readContainer(header), fileProblem('file.entry', { name: TEXT_NAME, fault: 'noLocalHeader' }));
  // A zip64 end record's locator spoiled.
  const big = write(TEXT, BLOBS, { zip64At: 3 });
  const locator = big.slice();
  locator[big.length - 42] = 0;
  assert.deepEqual(readContainer(locator), fileProblem('file.archive', { fault: 'noZip64Locator' }));
  const record = big.slice();
  record[big.length - 42 - 56] = 0;
  assert.deepEqual(readContainer(record), fileProblem('file.archive', { fault: 'noZip64End' }));
});

/** `good`'s central entry for `name` with two bytes at `field` (from the entry's start) set to `value`. */
function patched(good: Uint8Array, name: string, field: number, value: number): Uint8Array {
  const out = good.slice(), wanted = utf8(name);
  for (let at = 0; at + 46 < out.length; at++) {
    if (out[at] !== 0x50 || out[at + 1] !== 0x4b || out[at + 2] !== 1 || out[at + 3] !== 2) continue;
    if (!wanted.every((b, i) => out[at + 46 + i] === b)) continue;
    out[at + field] = value & 0xff;
    out[at + field + 1] = value >> 8;
    return out;
  }
  throw new Error('no such entry');
}

test('an entry encrypted, compressed another way, of another size, or not deflate at all', () => {
  const good = write(undefined, BLOBS);
  const entry = (bytes: Uint8Array, kind = 'part', key = 'ffee') => container(bytes).blob(kind, key);
  assert.deepEqual(entry(patched(good, 'part/ffee', 8, 0x801)),
    fileProblem('file.entry', { name: 'part/ffee', fault: 'encrypted' }));
  assert.deepEqual(entry(patched(good, 'part/ffee', 10, 12)),
    fileProblem('file.entry', { name: 'part/ffee', fault: 'method' }));
  assert.deepEqual(entry(patched(good, 'part/ffee', 24, 4999)),
    fileProblem('file.entry', { name: 'part/ffee', fault: 'size' }));
  assert.deepEqual(entry(patched(good, 'part/ffee', 24, 5001)),
    fileProblem('file.entry', { name: 'part/ffee', fault: 'size' }));
  assert.deepEqual(entry(patched(good, 'source/Bracket-1_v2.step', 24, 2999), 'source', 'Bracket-1_v2.step'),
    fileProblem('file.entry', { name: 'source/Bracket-1_v2.step', fault: 'size' }));
  assert.deepEqual(entry(patched(good, 'source/Bracket-1_v2.step', 10, 8), 'source', 'Bracket-1_v2.step'),
    fileProblem('file.entry', { name: 'source/Bracket-1_v2.step', fault: 'inflate' }));
  assert.deepEqual(entry(patched(good, 'source/Bracket-1_v2.step', 20, 60000), 'source', 'Bracket-1_v2.step'),
    fileProblem('file.entry', { name: 'source/Bracket-1_v2.step', fault: 'cutShort' }));
  assert.deepEqual(entry(good), BLOBS[0]!.bytes);
});

test('pack and unpack: the pair and the packed file made from each other are the ones written directly', () => {
  for (const options of [{}, { zip64At: 100 }]) {
    const packed = write(TEXT, BLOBS, options), binary = write(undefined, BLOBS, options);
    assert.deepEqual(join(pack(TEXT, binary, options)), packed);
    const pair = unpack(packed, options);
    assert.ok(!isFileProblem(pair));
    assert.deepEqual(pair.text, TEXT);
    assert.deepEqual(join(pair.binary), binary);
  }
  assert.deepEqual(unpack(write(undefined, BLOBS)), fileProblem('file.noText', {}));
  assert.deepEqual(pack(TEXT, utf8('no zip')), fileProblem('file.archive', { fault: 'noEnd' }));
  assert.deepEqual(unpack(utf8('no zip')), fileProblem('file.archive', { fault: 'noEnd' }));
  // Another text packed over a packed file: the text replaced, the blobs as they were.
  const other = utf8('kerne 1 next=1\n');
  assert.deepEqual(join(pack(other, write(TEXT, BLOBS))), write(other, BLOBS));
});

test('entries that name no blob are carried by pack and unpack, and not listed as blobs', () => {
  const foreign = zipSync({ 'notes.txt': utf8('hello'), 'part/ab': utf8('a part'), 'a/b/c': utf8('deep') },
    { mtime: new Date(1980, 0, 1) });
  const c = container(foreign);
  assert.deepEqual(c.blobs, [{ kind: 'part', key: 'ab', size: 6 }]);
  const packed = join(pack(TEXT, foreign));
  assert.deepEqual(Object.keys(unzipSync(packed)), [TEXT_NAME, 'a/b/c', 'notes.txt', 'part/ab']);
  assert.deepEqual(unzipSync(packed)['notes.txt'], utf8('hello'));
  const pair = unpack(packed);
  assert.ok(!isFileProblem(pair));
  assert.deepEqual(Object.keys(unzipSync(join(pair.binary))), ['a/b/c', 'notes.txt', 'part/ab']);
  // Two entries of one name: refused.
  const twice = zipSync({ 'part/ab': utf8('x'), 'part/aB': utf8('y') });
  const at = twice.lastIndexOf(0x42);
  twice[at] = 0x62;
  twice[twice.indexOf(0x42)] = 0x62;
  assert.deepEqual(readContainer(twice), fileProblem('file.archive', { fault: 'repeatedName' }));
});

// The archive's fields read straight from its bytes, by the zip format's own layout.
const le16 = (b: Uint8Array, at: number) => new DataView(b.buffer, b.byteOffset).getUint16(at, true);
const le32 = (b: Uint8Array, at: number) => new DataView(b.buffer, b.byteOffset).getUint32(at, true);
const le64 = (b: Uint8Array, at: number) => le32(b, at) + le32(b, at + 4) * 2 ** 32;
/** Where the header of signature `PK a b` whose name (at `nameAt` from its start) is `name` starts. */
function headerAt(bytes: Uint8Array, a: number, b: number, nameAt: number, name: string): number {
  const wanted = utf8(name);
  for (let at = 0; at + nameAt + wanted.length <= bytes.length; at++) {
    if (bytes[at] !== 0x50 || bytes[at + 1] !== 0x4b || bytes[at + 2] !== a || bytes[at + 3] !== b) continue;
    if (le16(bytes, at + (a === 3 ? 26 : 28)) !== wanted.length) continue;
    if (wanted.every((x, i) => bytes[at + nameAt + i] === x)) return at;
  }
  throw new Error(`no header of ${name}`);
}
const localAt = (bytes: Uint8Array, name: string) => headerAt(bytes, 3, 4, 30, name);
const centralAt = (bytes: Uint8Array, name: string) => headerAt(bytes, 1, 2, 46, name);

test('the plain form\'s fields: sizes, the fixed date, UTF-8 names, version 2.0', () => {
  const bytes = write(TEXT, BLOBS);
  const deflated = unzipSync(bytes)['part/ffee']!.length;
  assert.equal(deflated, 5000);
  for (const [at, base] of [[localAt(bytes, 'part/ffee'), 4], [centralAt(bytes, 'part/ffee'), 6]] as const) {
    assert.equal(le16(bytes, at + base), 20, 'version needed');
    assert.equal(le16(bytes, at + base + 2), 0x800, 'flags');
    assert.equal(le16(bytes, at + base + 4), 8, 'method');
    assert.equal(le16(bytes, at + base + 6), 0, 'time');
    assert.equal(le16(bytes, at + base + 8), 0x21, 'date');
    assert.equal(le32(bytes, at + base + 10), crc32(BLOBS[0]!.bytes), 'crc');
    assert.ok(le32(bytes, at + base + 14) < 100, 'compressed size');
    assert.equal(le32(bytes, at + base + 18), 5000, 'size');
  }
  const local = localAt(bytes, 'part/ffee'), central = centralAt(bytes, 'part/ffee');
  assert.equal(le16(bytes, local + 28), 0);
  assert.equal(le16(bytes, central + 30), 0);
  assert.equal(le32(bytes, central + 42), local);
  assert.equal(le32(bytes, central + 20), le32(bytes, local + 18));
});

test('zip64\'s fields: a size or an offset at the limit is written in its extra field, the plain one all ones', () => {
  // At 5000: only part/ffee's size is at the limit, and only the entry after it starts past it.
  const bytes = write(TEXT, BLOBS, { zip64At: 5000 });
  const compressed = le32(write(TEXT, BLOBS), localAt(write(TEXT, BLOBS), 'part/ffee') + 18);
  const local = localAt(bytes, 'part/ffee'), central = centralAt(bytes, 'part/ffee');
  assert.equal(le16(bytes, local + 4), 45);
  assert.equal(le16(bytes, central + 6), 45);
  assert.deepEqual([le32(bytes, local + 18), le32(bytes, local + 22), le16(bytes, local + 28)],
    [0xffffffff, 0xffffffff, 20]);
  const extra = local + 30 + 9;
  assert.deepEqual([le16(bytes, extra), le16(bytes, extra + 2), le64(bytes, extra + 4), le64(bytes, extra + 12)],
    [1, 16, 5000, compressed]);
  assert.deepEqual([le32(bytes, central + 20), le32(bytes, central + 24), le16(bytes, central + 30),
    le32(bytes, central + 42)], [0xffffffff, 0xffffffff, 20, local]);
  const centralExtra = central + 46 + 9;
  assert.deepEqual([le16(bytes, centralExtra), le16(bytes, centralExtra + 2), le64(bytes, centralExtra + 4),
    le64(bytes, centralExtra + 12)], [1, 16, 5000, compressed]);
  // An entry before it: plain.
  const small = localAt(bytes, 'fragment/00ab');
  assert.deepEqual([le16(bytes, small + 4), le32(bytes, small + 22), le16(bytes, small + 28)], [20, 58, 0]);
  // With the limit at 3000 and nothing deflated, the last entry starts past it and is itself at it.
  const stored = write(TEXT, BLOBS, { zip64At: 3000, level: 0 });
  const last = localAt(stored, 'source/Bracket-1_v2.step');
  const lastCentral = centralAt(stored, 'source/Bracket-1_v2.step');
  assert.ok(last > 5000);
  assert.deepEqual([le32(stored, lastCentral + 24), le32(stored, lastCentral + 42), le16(stored, lastCentral + 30)],
    [0xffffffff, 0xffffffff, 28]);
  const e = lastCentral + 46 + 24;
  assert.deepEqual([le16(stored, e), le16(stored, e + 2), le64(stored, e + 4), le64(stored, e + 12),
    le64(stored, e + 20)], [1, 24, 3000, 3000, last]);
  // An offset alone at the limit: the extra field holds only it.
  const offsetOnly = write(TEXT, BLOBS, { zip64At: 5001, level: 0 });
  const c = centralAt(offsetOnly, 'source/Bracket-1_v2.step');
  assert.deepEqual([le32(offsetOnly, c + 24), le32(offsetOnly, c + 42), le16(offsetOnly, c + 30),
    le16(offsetOnly, c + 46 + 24 + 2), le64(offsetOnly, c + 46 + 24 + 4)],
  [3000, 0xffffffff, 12, 8, localAt(offsetOnly, 'source/Bracket-1_v2.step')]);
  assert.equal(le16(offsetOnly, localAt(offsetOnly, 'source/Bracket-1_v2.step') + 4), 45);
});

test('65535 entries: the count goes to a zip64 end record; one fewer, the plain form', () => {
  const blobs = (n: number): Blob[] => Array.from({ length: n }, (_, i) => ({ kind: 'k', key: String(i),
    bytes: new Uint8Array(0) }));
  const many = write(undefined, blobs(65535));
  assert.equal(le16(many, many.length - 22 + 10), 0xffff);
  assert.equal(le32(many, many.length - 42), 0x07064b50);
  assert.equal(le64(many, le64(many, many.length - 42 + 8) + 32), 65535);
  assert.equal(container(many).blobs.length, 65535);
  assert.equal(Object.keys(unzipSync(many)).length, 65535);
  const fewer = write(undefined, blobs(65534));
  assert.equal(le16(fewer, fewer.length - 22 + 10), 65534);
  assert.notEqual(le32(fewer, fewer.length - 42), 0x07064b50);
  assert.equal(container(fewer).blobs.length, 65534);
});

test('a zip64 end record is read where either the count or the offset says so', () => {
  const big = write(TEXT, BLOBS, { zip64At: 3 });
  const end = big.length - 22;
  assert.deepEqual([le16(big, end + 10), le32(big, end + 16)], [0xffff, 0xffffffff]);
  const record = le64(big, end - 20 + 8);
  const count = big.slice(), offset = big.slice();
  new DataView(count.buffer).setUint16(end + 10, 5, true);
  new DataView(offset.buffer).setUint32(end + 16, le64(big, record + 48), true);
  for (const bytes of [count, offset]) {
    const c = container(bytes);
    assert.equal(c.blobs.length, 4);
    assert.deepEqual(c.blob('part', 'ffee'), BLOBS[0]!.bytes);
  }
});

test('the level asked is deflate\'s', () => {
  // Words drawn at random from a small set: a longer search finds longer matches.
  const words = Array.from({ length: 64 }, (_, i) => noise(24, i + 1)), pick = noise(20000, 99);
  const bytes = new Uint8Array(20000 * 24);
  for (let i = 0; i < pick.length; i++) bytes.set(words[pick[i]! & 63]!, i * 24);
  const sizes = ([1, 6, 9] as const).map((level) => write(undefined, [{ kind: 'p', key: 'w', bytes }], { level })
    .length);
  assert.ok(sizes[0]! > sizes[1]! && sizes[1]! >= sizes[2]!, sizes.join(' '));
});

test('another writer\'s archive: extra fields and comments stepped over, a broken directory entry refused', () => {
  const at1980 = new Date(1980, 0, 1);
  const foreign = zipSync({
    'part/ab': [utf8('a part'), { extra: { 0x7075: utf8('abc'), 0x5455: Uint8Array.of(1, 2, 3, 4, 5) },
      comment: 'the first', mtime: at1980 }],
    'part/cd': [new Uint8Array(4000).fill(3), { extra: { 0x000a: new Uint8Array(7) }, comment: 'second',
      mtime: at1980 }],
    'a/b/c': [utf8('deep'), { mtime: at1980 }],
  });
  const c = container(foreign);
  assert.deepEqual(c.blobs, [{ kind: 'part', key: 'ab', size: 6 }, { kind: 'part', key: 'cd', size: 4000 }]);
  assert.deepEqual(c.blob('part', 'ab'), utf8('a part'));
  assert.deepEqual(c.blob('part', 'cd'), new Uint8Array(4000).fill(3));
  assert.equal(c.blob('a/b', 'c'), undefined);
  assert.equal(c.blob('a', 'b/c'), undefined);
  const broken = foreign.slice();
  broken[centralAt(foreign, 'part/cd') + 3] = 0;
  assert.deepEqual(readContainer(broken), fileProblem('file.archive', { fault: 'directory' }));
  // Two entries of one name are not packed either.
  const twice = zipSync({ 'part/ab': utf8('x'), 'part/aB': utf8('y') });
  twice[twice.lastIndexOf(0x42)] = 0x62;
  twice[twice.indexOf(0x42)] = 0x62;
  assert.deepEqual(pack(TEXT, twice), fileProblem('file.archive', { fault: 'repeatedName' }));
});

test('a zip64 field after another extra field is found', () => {
  // Our own archive with a field of three bytes put before an entry's zip64 field, and every count after it moved:
  // the entry's extra length, the directory's size in the zip64 end record, that record's place in its locator.
  const big = write(TEXT, BLOBS, { zip64At: 5000, level: 0 });
  const central = centralAt(big, 'part/ffee'), at = central + 46 + 9;
  const out = new Uint8Array(big.length + 7);
  out.set(big.subarray(0, at));
  out.set(Uint8Array.of(0x99, 0x99, 3, 0, 1, 2, 3), at);
  out.set(big.subarray(at), at + 7);
  const view = new DataView(out.buffer), end = out.length - 22;
  view.setUint16(central + 30, le16(big, central + 30) + 7, true);
  const record = le64(big, big.length - 42 + 8);
  view.setUint32(end - 20 + 8, record + 7, true);
  view.setUint32(record + 7 + 40, le64(big, record + 40) + 7, true);
  const c = container(out);
  assert.deepEqual(c.blobs.map((b) => b.size), [58, 0, 5000, 3000]);
  for (const b of BLOBS) assert.deepEqual(c.blob(b.kind, b.key), b.bytes);
  assert.deepEqual(Object.keys(unzipSync(out)), NAMES);
});
