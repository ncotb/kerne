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
