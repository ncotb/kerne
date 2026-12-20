// The graph digest (digest.ts): SHA-256 against Node's, fed in any pieces; a graph's digest the same whatever the
// file's instance ids and order, different for any change reached and the same for one not reached, the same for the
// instances written and read back; linear work.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { graphDigest, type GraphDigestWork, type Instance, makeHeader, parseStep, Sha256, writeStep }
  from '../src/index.ts';

const enc = new TextEncoder();

test('Sha256: Node\'s digest, for messages of every length about the block\'s, fed whole or in pieces', () => {
  const bytes = Uint8Array.from({ length: 300 }, (_, i) => (i * 131 + 7) & 0xff);
  for (const n of [0, 1, 3, 55, 56, 57, 63, 64, 65, 119, 120, 127, 128, 129, 300]) {
    const m = bytes.subarray(0, n), want = createHash('sha256').update(m).digest('hex');
    const whole = new Sha256();
    whole.update(m);
    assert.equal(whole.hex(), want, `${n}`);
    for (const step of [1, 7, 63, 64, 65]) {
      const s = new Sha256();
      for (let i = 0; i < n; i += step) s.update(m.subarray(i, i + step));
      assert.equal(s.hex(), want, `${n} by ${step}`);
    }
  }
  // (FIPS 180-4's "abc".)
  const abc = new Sha256();
  abc.update(enc.encode('abc'));
  assert.equal(abc.hex(), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

const file = (data: string) => parseStep(enc.encode(`ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\n`
  + `FILE_NAME('','',(''),(''),'','','');\nFILE_SCHEMA(('X'));\nENDSEC;\nDATA;\n${data}\nENDSEC;\n`
  + 'END-ISO-10303-21;\n'));
const digestOf = (data: string, roots: number[]) => {
  const f = file(data);
  return graphDigest((id) => f.instance(id), roots);
};

// A shell of two faces sharing a point, with a list of 20 reals (a typed array) and one of 3 (a plain one), a complex
// instance, a string with an escape, and an instance no root reaches.
const BASE = [
  "#10=SHELL('s',(#20,#30));",
  "#20=FACE('a',#40,(1.5,-0.,2.E-3),.T.,$,*);",
  "#30=FACE('b\\X2\\00E9\\X0\\',#40,(" + Array.from({ length: 20 }, (_, i) => `${i}.5`).join(',') + '),.F.,5,#50);',
  '#40=POINT(LENGTH_MEASURE(1.),(1,2,3));',
  '#50=(A(1.)B(#40,"0F"));',
  "#60=FACE('unreached',#40,(0.),.T.,$,*);",
].join('\n');

test('graphDigest: the same with other ids in another order; different for a change reached, the same for one not',
  () => {
  const d = digestOf(BASE, [10]);
  assert.match(d, /^[0-9a-f]{64}$/);
  // (Renumbered and reordered: the same graph.)
  const renumbered = BASE.replace(/#(\d+)/g, (_, n) => `#${1000 - Number(n)}`).split('\n').reverse().join('\n');
  assert.equal(digestOf(renumbered, [990]), d);
  // (Minus zero written as zero: Part 21 text doesn't keep the sign.)
  assert.equal(digestOf(BASE.replace('-0.', '0.'), [10]), d);
  // (An instance no root reaches changed, or gone.)
  assert.equal(digestOf(BASE.replace("'unreached'", "'other'"), [10]), d);
  assert.equal(digestOf(BASE.split('\n').slice(0, 5).join('\n'), [10]), d);
  // Each change reached: a real, a list's real, an int, a string, an enumeration, a reference's target, an unset
  // value set, a type, a complex instance's part, a list's length, the roots, a reference to an instance not there.
  const changed = [
    BASE.replace('1.5,-0.', '1.25,-0.'), BASE.replace('19.5', '19.25'), BASE.replace('(1,2,3)', '(1,2,4)'),
    BASE.replace("'a'", "'A'"), BASE.replace('.T.,$', '.F.,$'), BASE.replace("'a',#40", "'a',#50"),
    BASE.replace(',$,*', ',1,*'), BASE.replace('#40=POINT', '#40=VERTEX'), BASE.replace('B(#40', 'C(#40'),
    BASE.replace('(1,2,3)', '(1,2)'), BASE.replace('LENGTH_MEASURE(1.)', 'PLANE_ANGLE_MEASURE(1.)'),
    BASE.replace('"0F"', '"1F"'), BASE.replace('(#20,#30)', '(#30,#20)'), BASE.replace("#40,(1.5", '#70,(1.5'),
  ];
  for (const [k, data] of changed.entries()) {
    assert.notEqual(data, BASE, `${k}`);
    assert.notEqual(digestOf(data, [10]), d, `${k}`);
  }
  assert.notEqual(digestOf(BASE, [20]), d);
  assert.notEqual(digestOf(BASE, [10, 60]), d);
  // (Where a list ends, and which reached instance is missing: not only the values in order.)
  assert.notEqual(digestOf('#5=P(((1,2),3));', [5]), digestOf('#5=P(((1,2,3)));', [5]));
  assert.notEqual(digestOf("#5=P(((1,'a'),2));", [5]), digestOf("#5=P(((1,'a',2)));", [5]));
  assert.notEqual(digestOf('#5=P((#9,#8));\n#8=Q();', [5]), digestOf('#5=P((#9,#8));\n#9=Q();', [5]));
  // (A reference to an instance the file lacks: counted, by its number, so the same either way it's numbered.)
  assert.equal(digestOf(BASE.replace("'a',#40", "'a',#70"), [10]),
    digestOf(BASE.replace("'a',#40", "'a',#71"), [10]));
});

// The bytes hashed, as the doc comment says, built here by hand: a simple instance 'S', its type and attributes; a real
// 'r' and its double, a list 'L' and its length, a reference 'R' and its target's number; counts and numbers as
// big-endian 32-bit words, strings by their length in UTF-8 bytes.
test('graphDigest: the bytes its doc comment says', () => {
  const b: number[] = [];
  const u32 = (x: number) => b.push(x >>> 24, (x >>> 16) & 0xff, (x >>> 8) & 0xff, x & 0xff);
  const str = (s: string) => { const e = enc.encode(s); u32(e.length); for (const x of e) b.push(x); };
  const f64 = (x: number) => { const v = new DataView(new ArrayBuffer(8)); v.setFloat64(0, x);
    for (let i = 0; i < 8; i++) b.push(v.getUint8(i)); };
  // #5=P(1.5,(#9)); #9=Q('x');
  b.push(0x53), str('P'), u32(2), b.push(0x72), f64(1.5), b.push(0x4c), u32(1), b.push(0x52), u32(1);
  b.push(0x53), str('Q'), u32(1), b.push(0x73), str('x');
  assert.equal(digestOf("#5=P(1.5,(#9));\n#9=Q('x');", [5]), createHash('sha256').update(Uint8Array.from(b))
    .digest('hex'));
});

test('graphDigest: the instances written, then read back, digest the same', () => {
  const reals = Array.from({ length: 40 }, (_, i) => Math.sqrt(i + 0.1) * 1e-7 * (i % 2 ? -1 : 1));
  const insts: Instance[] = [
    { id: 3, type: 'SHELL', attrs: [{ k: 'str', v: 'caf\u00e9 \u4e2d' }, { k: 'refs', v: [7, 9] }] },
    { id: 7, type: 'FACE', attrs: [{ k: 'reals', v: Float64Array.from(reals) }, { k: 'int', v: 2n ** 70n },
      { k: 'real', v: -0 }, { k: 'real', v: 0.1 + 0.2 }] },
    { id: 9, parts: [{ type: 'A', attrs: [{ k: 'ref', v: 7 }] }, { type: 'B', attrs: [{ k: 'enum', v: 'T' }] }] },
  ];
  const bytes = writeStep({ header: makeHeader({ schemas: ['X'], timeStamp: '' }),
    data: [{ instances: insts }] });
  const f = parseStep(bytes), byId = new Map(insts.map((i) => [i.id, i]));
  assert.equal(graphDigest((id) => f.instance(id), [3]), graphDigest((id) => byId.get(id), [3]));
});

test('graphDigest: work linear in the instances reached (a chain twice as long, twice the work)', () => {
  const work = (n: number) => {
    const insts = new Map<number, Instance>();
    // (Ids spread wide and out of order, as a large file's are.)
    const id = (k: number) => 7 + ((k * 2654435761) % 2 ** 31);
    for (let k = 0; k < n; k++) {
      insts.set(id(k), { id: id(k), type: 'NODE', attrs: [{ k: 'real', v: k },
        { k: 'refs', v: k + 1 < n ? [id(k + 1), id(0)] : [id(0)] }] });
    }
    const w: GraphDigestWork = { instances: 0, values: 0, probes: 0, bytes: 0 };
    graphDigest((x) => insts.get(x), [id(0)], w);
    return w;
  };
  // (Sizes just under a power of two, where a table let fill up would show it.)
  const a = work(30_000), b = work(60_000);
  assert.deepEqual([a.instances, b.instances], [30_000, 60_000]);
  // (Each reference looked up in a table kept at most half full: a probe or two each, two references an instance.)
  assert.ok(b.probes <= 3 * b.instances, `${b.probes}`);
  for (const k of ['values', 'probes', 'bytes'] as const) {
    assert.ok(b[k] >= 1.9 * a[k] && b[k] <= 2.2 * a[k], `${k}: ${a[k]} then ${b[k]}`);
  }
});
