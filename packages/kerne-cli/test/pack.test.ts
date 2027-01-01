// kerne-cli pack and unpack: the files they write against the container written directly and against fflate's
// reading of them; usage errors and failures by exit code, with nothing written.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { unzipSync } from 'fflate';
import { type Blob, FILE_PROBLEM_MESSAGES, writeContainer } from '@ncotb/kerne-file';
import { kerneCli } from '../src/cli.ts';
import { pack, unpack } from '../src/pack.ts';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kerne-pack-'));
const at = (name: string) => path.join(tmp, name);

/** A stream that keeps what's written to it. */
function sink() {
  const stream = new PassThrough();
  let text = '';
  stream.on('data', (d: Buffer) => { text += d.toString(); });
  return { stream, text: () => text };
}

type Run = (argv: string[], io: never) => Promise<number>;

/** A run's exit code and both streams' text. */
async function run(f: Run, argv: string[]) {
  const out = sink(), err = sink();
  const code = await f(argv, { stdout: out.stream, stderr: err.stream, stdin: new PassThrough() } as never);
  return { code, stdout: out.text(), stderr: err.text() };
}

/** Every piece as one array. */
function whole(pieces: Iterable<Uint8Array> | object): Uint8Array {
  assert.ok(Symbol.iterator in pieces);
  return Buffer.concat([...pieces as Iterable<Uint8Array>]);
}

const TEXT = new TextEncoder().encode('kerne 1 next=3\na1 import name="b.step" hash=00\na2 rename a1.4 "Base"\n');
/** One blob that deflates, one that doesn't, one of a kind nothing knows. */
const blobs = (): Blob[] => [
  { kind: 'fragment', key: 'k1', bytes: new Uint8Array(5000).fill(7) },
  { kind: 'part', key: 'p.2', bytes: Uint8Array.from({ length: 300 }, (_, i) => (i * 2654435761) >>> 24) },
  { kind: 'x-later', key: 'z', bytes: new Uint8Array([1, 2, 3]) },
];
const PACKED = whole(writeContainer(TEXT, blobs()));
const BINARY = whole(writeContainer(undefined, blobs()));
fs.writeFileSync(at('m.txt'), TEXT);
fs.writeFileSync(at('m.bin'), BINARY);
fs.writeFileSync(at('m.kerne'), PACKED);

test('pack: the pair as the packed file, what writing it directly gives, every entry readable', async () => {
  const r = await run(pack as Run, ['-o', at('out.kerne'), at('m.txt'), at('m.bin')]);
  assert.deepEqual(r, { code: 0, stdout: '', stderr: '' });
  const out = fs.readFileSync(at('out.kerne'));
  assert.deepEqual(new Uint8Array(out), new Uint8Array(PACKED));
  const entries = unzipSync(new Uint8Array(out));
  assert.deepEqual(Object.keys(entries), ['optree.txt', 'fragment/k1', 'part/p.2', 'x-later/z']);
  assert.deepEqual(entries['optree.txt'], new Uint8Array(TEXT));
  for (const b of blobs()) assert.deepEqual(entries[`${b.kind}/${b.key}`], b.bytes);
  // The text comes first of the positionals whatever the option's place.
  assert.equal((await run(pack as Run, [at('m.txt'), at('m.bin'), '--output', at('out2.kerne')])).code, 0);
  assert.deepEqual(fs.readFileSync(at('out2.kerne')), out);
});

test('unpack: the packed file as its pair, the text its own bytes and the binary what writing it directly gives',
  async () => {
    const r = await run(unpack as Run, [at('m.kerne'), '-o', at('u.txt'), '-b', at('u.bin')]);
    assert.deepEqual(r, { code: 0, stdout: '', stderr: '' });
    assert.deepEqual(new Uint8Array(fs.readFileSync(at('u.txt'))), new Uint8Array(TEXT));
    const binary = new Uint8Array(fs.readFileSync(at('u.bin')));
    assert.deepEqual(binary, new Uint8Array(BINARY));
    assert.deepEqual(Object.keys(unzipSync(binary)), ['fragment/k1', 'part/p.2', 'x-later/z']);
    assert.equal((await run(unpack as Run, ['--output', at('u2.txt'), '--binary', at('u2.bin'), at('m.kerne')])).code,
      0);
    assert.deepEqual(fs.readFileSync(at('u2.bin')), fs.readFileSync(at('u.bin')));
    assert.deepEqual(fs.readFileSync(at('u2.txt')), fs.readFileSync(at('u.txt')));
  });

test('pack: an edited text with the same binary packs to a file holding the edit', async () => {
  const edited = new TextEncoder().encode('kerne 1 next=3\na1 import name="b.step" hash=00\n');
  fs.writeFileSync(at('e.txt'), edited);
  assert.equal((await run(pack as Run, ['-o', at('e.kerne'), at('e.txt'), at('m.bin')])).code, 0);
  assert.deepEqual(new Uint8Array(fs.readFileSync(at('e.kerne'))), new Uint8Array(whole(writeContainer(edited,
    blobs()))));
});

test('pack and unpack: a file larger than the streams buffer, whole through both', async () => {
  // Bytes that don't deflate, so the archive is as long as they are.
  const big = new Uint8Array(3 << 20);
  let x = 1;
  for (let i = 0; i < big.length; i++) { x = (Math.imul(x, 1103515245) + 12345) >>> 0; big[i] = x >>> 16; }
  const many: Blob[] = [0, 1, 2, 3].map((i) => ({ kind: 'part', key: `b${i}`, bytes: big.subarray(i << 18) }));
  fs.writeFileSync(at('big.kerne'), whole(writeContainer(TEXT, many)));
  assert.ok(fs.statSync(at('big.kerne')).size > 8 << 20);
  assert.equal((await run(unpack as Run, [at('big.kerne'), '-o', at('big.txt'), '-b', at('big.bin')])).code, 0);
  assert.ok(fs.readFileSync(at('big.bin')).equals(whole(writeContainer(undefined, many))));
  assert.equal((await run(pack as Run, ['-o', at('big2.kerne'), at('big.txt'), at('big.bin')])).code, 0);
  assert.ok(fs.readFileSync(at('big2.kerne')).equals(fs.readFileSync(at('big.kerne'))));
});

test('pack and unpack: the default names, by the extensions; a file there already kept unless forced', async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'names-'));
  const d = (name: string) => path.join(dir, name);
  fs.writeFileSync(d('a.kops'), TEXT);
  fs.writeFileSync(d('a.kscn'), BINARY);
  assert.deepEqual(await run(pack as Run, [d('a.kops')]), { code: 0, stdout: '', stderr: '' });
  assert.ok(fs.readFileSync(d('a.kzip')).equals(PACKED));
  // The packed file is there now: kept, and said by name, until forced. An explicit name is written regardless.
  const edited = new TextEncoder().encode('kerne 1 next=1\n');
  fs.writeFileSync(d('a.kops'), edited);
  const kept = await run(pack as Run, [d('a.kops')]);
  assert.deepEqual([kept.code, kept.stdout], [2, '']);
  assert.ok(kept.stderr.includes(d('a.kzip')));
  assert.ok(fs.readFileSync(d('a.kzip')).equals(PACKED));
  assert.equal((await run(pack as Run, [d('a.kops'), '-o', d('a.kzip')])).code, 0);
  assert.ok(fs.readFileSync(d('a.kzip')).equals(whole(writeContainer(edited, blobs()))));
  fs.writeFileSync(d('a.kops'), TEXT);
  assert.equal((await run(pack as Run, ['--force', d('a.kops')])).code, 0);
  assert.ok(fs.readFileSync(d('a.kzip')).equals(PACKED));
  // A binary named beside a .kops still gives the default output; an upper-case extension is the extension.
  fs.writeFileSync(d('B.KOPS'), TEXT);
  assert.equal((await run(pack as Run, [d('B.KOPS'), d('a.kscn')])).code, 0);
  assert.ok(fs.readFileSync(d('B.kzip')).equals(PACKED));

  // unpack: both default names; each guarded by itself, and only where it is the default.
  fs.writeFileSync(d('c.kzip'), PACKED);
  assert.deepEqual(await run(unpack as Run, [d('c.kzip')]), { code: 0, stdout: '', stderr: '' });
  assert.ok(fs.readFileSync(d('c.kops')).equals(TEXT) && fs.readFileSync(d('c.kscn')).equals(BINARY));
  for (const [there, argv] of [['c.kops', ['-b', d('x.kscn')]], ['c.kscn', ['-o', d('x.kops')]]] as const) {
    fs.writeFileSync(d(there), 'mine');
    const r = await run(unpack as Run, [d('c.kzip'), ...argv]);
    assert.deepEqual([r.code, r.stdout], [2, ''], there);
    assert.ok(r.stderr.includes(d(there)), there);
    assert.equal(fs.readFileSync(d(there), 'utf8'), 'mine');
    assert.ok(!fs.existsSync(d('x.kscn')) && !fs.existsSync(d('x.kops')), there);
    assert.equal((await run(unpack as Run, [d('c.kzip'), '-f'])).code, 0);
    assert.ok(fs.readFileSync(d('c.kops')).equals(TEXT) && fs.readFileSync(d('c.kscn')).equals(BINARY));
  }
  // Both named: neither default is looked at, so the files there are left alone.
  fs.writeFileSync(d('c.kops'), 'mine');
  assert.equal((await run(unpack as Run, [d('c.kzip'), '-o', d('y.kops'), '-b', d('y.kscn')])).code, 0);
  assert.equal(fs.readFileSync(d('c.kops'), 'utf8'), 'mine');
  assert.ok(fs.readFileSync(d('y.kops')).equals(TEXT) && fs.readFileSync(d('y.kscn')).equals(BINARY));
  // Named files that are there are written over, each of the two.
  fs.writeFileSync(d('y.kops'), 'old');
  assert.equal((await run(unpack as Run, [d('c.kzip'), '-o', d('y.kops'), '-b', d('z.kscn')])).code, 0);
  fs.writeFileSync(d('y.kscn'), 'old');
  assert.equal((await run(unpack as Run, [d('c.kzip'), '-o', d('z.kops'), '-b', d('y.kscn')])).code, 0);
  assert.ok(fs.readFileSync(d('y.kops')).equals(TEXT) && fs.readFileSync(d('y.kscn')).equals(BINARY));
});

test('pack and unpack: usage errors exit 1 with the usage on standard error and write nothing', async () => {
  const packHelp = await run(pack as Run, ['--help']), unpackHelp = await run(unpack as Run, ['-h']);
  assert.deepEqual([packHelp.code, packHelp.stderr, unpackHelp.code, unpackHelp.stderr], [0, '', 0, '']);
  assert.notEqual(packHelp.stdout, unpackHelp.stdout);
  const cases: [Run, string, string[]][] = [
    [pack as Run, packHelp.stdout, [at('m.txt'), at('m.bin')]],
    [pack as Run, packHelp.stdout, ['-o', at('no.kerne'), at('m.txt')]],
    [pack as Run, packHelp.stdout, ['-o', at('no.kerne')]],
    [pack as Run, packHelp.stdout, ['-o', at('no.kerne'), at('m.txt'), at('m.bin'), at('m.bin')]],
    [pack as Run, packHelp.stdout, ['-o', at('no.kerne'), at('m.txt'), at('m.bin'), '--frob']],
    [unpack as Run, unpackHelp.stdout, [at('m.kerne'), '-b', at('no.bin')]],
    [unpack as Run, unpackHelp.stdout, [at('m.kerne'), '-o', at('no.txt')]],
    [unpack as Run, unpackHelp.stdout, ['-o', at('no.txt'), '-b', at('no.bin')]],
    [unpack as Run, unpackHelp.stdout, ['-o', at('no.txt'), '-b', at('no.bin'), at('m.kerne'), at('m.kerne')]],
    [unpack as Run, unpackHelp.stdout, ['-o', at('no.txt'), '-b', at('no.bin'), at('m.kerne'), '--frob']],
  ];
  for (const [f, help, argv] of cases) {
    const r = await run(f, argv);
    assert.deepEqual([r.code, r.stdout], [1, ''], argv.join(' '));
    assert.ok(r.stderr.endsWith(help) && r.stderr !== help, argv.join(' '));
  }
  assert.deepEqual(fs.readdirSync(tmp).filter((f) => f.startsWith('no.')), []);
});

test('pack and unpack: a file that can\'t be read, or is no container, exits 2, said by name, nothing written',
  async () => {
    fs.writeFileSync(at('junk'), 'not an archive at all, but long enough to hold an end record if it were one');
    const cases: [Run, string[], string][] = [
      [pack as Run, ['-o', at('no.kerne'), at('absent.txt'), at('m.bin')], at('absent.txt')],
      [pack as Run, ['-o', at('no.kerne'), at('m.txt'), at('absent.bin')], at('absent.bin')],
      [pack as Run, ['-o', at('no.kerne'), at('m.txt'), at('junk')],
        `${at('junk')}: ${FILE_PROBLEM_MESSAGES['file.archive']({ fault: 'noEnd' })}`],
      [unpack as Run, ['-o', at('no.txt'), '-b', at('no.bin'), at('absent.kerne')], at('absent.kerne')],
      [unpack as Run, ['-o', at('no.txt'), '-b', at('no.bin'), at('junk')],
        `${at('junk')}: ${FILE_PROBLEM_MESSAGES['file.archive']({ fault: 'noEnd' })}`],
      // A pair's binary is no packed file: it has no text.
      [unpack as Run, ['-o', at('no.txt'), '-b', at('no.bin'), at('m.bin')],
        `${at('m.bin')}: ${FILE_PROBLEM_MESSAGES['file.noText']({})}`],
    ];
    for (const [f, argv, said] of cases) {
      const r = await run(f, argv);
      assert.deepEqual([r.code, r.stdout], [2, ''], argv.join(' '));
      assert.ok(r.stderr.includes(said), r.stderr);
      assert.equal(r.stderr.split('\n').length, 2, r.stderr);
    }
    assert.deepEqual(fs.readdirSync(tmp).filter((f) => f.startsWith('no.')), []);
  });

test('pack and unpack: an output that can\'t be written exits 2, said by name', async () => {
  const nowhere = path.join(tmp, 'no-such-directory', 'out');
  const p = await run(pack as Run, ['-o', nowhere, at('m.txt'), at('m.bin')]);
  assert.deepEqual([p.code, p.stdout], [2, '']);
  assert.ok(p.stderr.includes(nowhere));
  const t = await run(unpack as Run, ['-o', nowhere, '-b', at('w.bin'), at('m.kerne')]);
  assert.deepEqual([t.code, t.stdout], [2, '']);
  assert.ok(t.stderr.includes(nowhere));
  // The binary is not written once the text has failed.
  assert.ok(!fs.existsSync(at('w.bin')));
  const b = await run(unpack as Run, ['-o', at('w.txt'), '-b', nowhere, at('m.kerne')]);
  assert.deepEqual([b.code, b.stdout], [2, '']);
  assert.ok(b.stderr.includes(nowhere));
});

test('kerne-cli: pack and unpack reached as subcommands, their arguments as given', async () => {
  for (const [name, f] of [['pack', pack], ['unpack', unpack]] as const) {
    assert.deepEqual(await run(kerneCli as Run, [name, '--help']), await run(f as Run, ['--help']), name);
    assert.deepEqual(await run(kerneCli as Run, [name]), await run(f as Run, []), name);
  }
  assert.equal((await run(kerneCli as Run, ['pack', '-o', at('c.kerne'), at('m.txt'), at('m.bin')])).code, 0);
  assert.equal((await run(kerneCli as Run, ['unpack', '-o', at('c.txt'), '-b', at('c.bin'), at('c.kerne')])).code, 0);
  assert.deepEqual(fs.readFileSync(at('c.kerne')), fs.readFileSync(at('m.kerne')));
  assert.deepEqual(fs.readFileSync(at('c.txt')), fs.readFileSync(at('m.txt')));
  assert.deepEqual(fs.readFileSync(at('c.bin')), fs.readFileSync(at('m.bin')));
});
