// The import operation's line (import-op.ts): read, written back, its defaults left out, its fragment key.
// Expectations by hand from the plan's line.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isProblem, parseOptree, printOptree, type Operation } from '@ncotb/kerne-optree';
import { decodeImport, encodeImport, fragmentKey, IMPORT_DEFAULTS, IMPORT_KEY_ORDER, type ImportParams }
  from '../src/index.ts';

const HASH = 'ab'.repeat(32);
const op = (line: string): Operation => {
  const r = parseOptree(`kerne 1 next=10\n${line}\n`);
  assert.deepEqual(r.problems, []);
  return r.optree.nodes[0] as Operation;
};
const params = (line: string): ImportParams => {
  const p = decodeImport(op(line), 1);
  if (isProblem(p)) assert.fail(`${p.code}: ${JSON.stringify(p.data)}`);
  return p;
};
const fault = (line: string) => {
  const p = decodeImport(op(line), 1);
  assert.ok(isProblem(p, 'optree.badOperation'), line);
  return [p.data.at, p.data.fault];
};

test('the least line: every default, the source as given', () => {
  assert.deepEqual(params(`import a1 "b.step" size=12 sha256=${HASH}`), {
    source: { name: 'b.step', size: 12, sha256: HASH }, take: { kind: 'all' }, under: 'root',
    placement: { t: [0, 0, 0] },
    heal: { on: true, off: ['pcurveMissingOnPlane', 'pcurveMissingOnElementary', 'pcurveMissingOnFreeForm',
      'shortEdgeCollapse', 'cornerSplit'], fit: 0.0025 },
    reading: { dropDegenerate: true, repairNestedEdges: true, creaseAngle: 30 },
    edges: { angle: 30, grid: 0.001 }, keep: false });
});

test('every key read', () => {
  const p = params(`import a1 "b.step" url="https://x/b.step" size=12 sha256=${HASH} subtree="top/asm:2" under=a3.4 `
    + 't=(1 2 3) r=(0 0 1 90) heal=off heal-off=(segmentJoin) heal-fit=0.01 drop-degenerate=no '
    + 'repair-nested-edges=no crease=45 encoding=gbk edges=(20 0.01) keep=yes');
  assert.deepEqual(p, { source: { name: 'b.step', url: 'https://x/b.step', size: 12, sha256: HASH },
    take: { kind: 'subtree', path: 'top/asm:2' }, under: { operation: 'a3', number: 4 },
    placement: { t: [1, 2, 3], r: [0, 0, 1, 90] }, heal: { on: false, off: ['segmentJoin'], fit: 0.01 },
    reading: { dropDegenerate: false, repairNestedEdges: false, creaseAngle: 45, encoding: 'gbk' },
    edges: { angle: 20, grid: 0.01 }, keep: true });
  assert.deepEqual(params(`import a1 "b" size=1 sha256=${HASH} take=parts`).take, { kind: 'parts' });
  assert.deepEqual(params(`import a1 "b" size=1 sha256=${HASH} take=definitions`).take, { kind: 'definitions' });
  assert.deepEqual(params(`import a1 "b" size=1 sha256=${HASH} only=("x" "y z")`).take,
    { kind: 'only', names: ['x', 'y z'] });
  assert.equal(params(`import a1 "b" size=1 sha256=${HASH} edges=off`).edges, 'off');
  assert.equal(params(`import a1 "b" size=1 sha256=${HASH} heal=on`).heal.on, true);
});

test('values not an import\'s: which, and what is wrong', () => {
  const base = `import a1 "b" size=1 sha256=${HASH}`;
  assert.deepEqual(fault('import a1 "b" sha256=' + HASH), ['size', 'missing']);
  assert.deepEqual(fault('import a1 "b" size=1'), ['sha256', 'missing']);
  assert.deepEqual(fault('import a1 "b" size=1 sha256=abc'), ['sha256', 'unknown']);
  assert.deepEqual(fault('import a1 "b" size=-1 sha256=' + HASH), ['size', 'notNumber']);
  assert.deepEqual(fault('import a1 size=1 sha256=' + HASH), ['source', 'missing']);
  assert.deepEqual(fault(`${base} take=parts only=("x")`), ['take', 'conflict']);
  assert.deepEqual(fault(`${base} take=all`), ['take', 'unknown']);
  assert.deepEqual(fault(`${base} heal-off=(nofix)`), ['heal-off', 'unknown']);
  assert.deepEqual(fault(`${base} crease=200`), ['crease', 'notNumber']);
  assert.deepEqual(fault(`${base} edges=(200 1)`), ['edges', 'notNumber']);
  assert.deepEqual(fault(`${base} edges=(20 0)`), ['edges', 'notNumber']);
  assert.deepEqual(fault(`${base} encoding=klingon`), ['encoding', 'unknown']);
  assert.deepEqual(fault(`${base} keep=maybe`), ['keep', 'unknown']);
  assert.deepEqual(fault(`${base} r=(0 0 0 9)`), ['r', 'zeroAxis']);
  assert.deepEqual(fault(`${base} under="x"`), ['under', 'notName']);
  assert.deepEqual(fault(`${base} colour=red`), ['colour', 'unknown']);
  assert.throws(() => decodeImport(op(base), 2), RangeError);
});

test('written back: the defaults left out, keys in order, read back the same', () => {
  const least = `import a1 "b.step" size=12 sha256=${HASH}`;
  const p = params(least);
  assert.deepEqual(encodeImport('a1', p, 1), op(least));
  const full = params(`import a1 "b.step" url="u" size=12 sha256=${HASH} only=("x") under=a3.4 t=(1 2 3) `
    + 'r=(0 0 1 90) heal=off heal-off=(segmentJoin) heal-fit=0.01 drop-degenerate=no repair-nested-edges=no '
    + 'crease=45 encoding=gbk edges=(20 0.01) keep=yes');
  const e = encodeImport('a1', full, 1);
  assert.deepEqual(e.named.map(([k]) => k), ['url', 'size', 'sha256', 'only', 'under', 't', 'r', 'heal', 'heal-off',
    'heal-fit', 'drop-degenerate', 'repair-nested-edges', 'crease', 'encoding', 'edges', 'keep']);
  assert.deepEqual(decodeImport(e, 1), full);
  // The default fixes in another order: still the default, left out.
  const shuffled = { ...p, heal: { ...p.heal, off: [...IMPORT_DEFAULTS[1]!.heal.off].reverse() } };
  assert.deepEqual(encodeImport('a1', shuffled, 1).named.map(([k]) => k), ['size', 'sha256']);
  // printOptree with the key order: the keys as listed.
  const text = printOptree({ version: 1, nextId: 2, nodes: [e], records: [] },
    { order: (t) => (t === 'import' ? IMPORT_KEY_ORDER : []) });
  assert.deepEqual(parseOptree(text).optree.nodes[0], e);
});

test('the fragment key: what shapes the fragment only', async () => {
  const p = params(`import a1 "b.step" size=12 sha256=${HASH}`);
  const k = await fragmentKey(p);
  assert.match(k, /^[0-9a-f]{64}$/);
  // Not the id, where it goes, keep, the name, URL or size.
  for (const line of [`import a7 "other.step" url="https://y" size=99 sha256=${HASH} under=a3.4 t=(1 2 3) `
    + 'r=(1 0 0 30) keep=yes', `import a1 "b.step" size=12 sha256=${HASH} edges=(30 0.001)`]) {
    assert.equal(await fragmentKey(params(line)), k, line);
  }
  // Each thing that shapes it: another key.
  const others = [`sha256=${'cd'.repeat(32)}`, 'take=parts', 'only=("x")', 'subtree="a"', 'heal=off',
    'heal-off=(segmentJoin)', 'heal-fit=0.01', 'drop-degenerate=no', 'repair-nested-edges=no', 'crease=31',
    'encoding=gbk', 'edges=off', 'edges=(31 0.001)', 'edges=(30 0.002)'];
  const keys = new Set([k]);
  for (const o of others) {
    const line = `import a1 "b.step" size=12 ${o.startsWith('sha256') ? '' : `sha256=${HASH} `}${o}`;
    keys.add(await fragmentKey(params(line)));
  }
  assert.equal(keys.size, others.length + 1);
  // The fixes off in any order: one key.
  assert.equal(await fragmentKey(params(`import a1 "b" size=1 sha256=${HASH} heal-off=(segmentJoin cornerSplit)`)),
    await fragmentKey(params(`import a1 "b" size=1 sha256=${HASH} heal-off=(cornerSplit segmentJoin)`)));
  // The names to take in any order, repeated or not: one key; other names, another.
  const only = async (names: string) => fragmentKey(params(`import a1 "b" size=1 sha256=${HASH} only=(${names})`));
  const xy = await only('"x" "y"');
  assert.equal(await only('"y" "x"'), xy);
  assert.equal(await only('"y" "x" "y"'), xy);
  assert.notEqual(await only('"x"'), xy);
  assert.notEqual(await only('"x" "y" "z"'), xy);
  // The versions too.
  assert.notEqual(await fragmentKey(p, { importer: 2, heal: 57 }), await fragmentKey(p, { importer: 1, heal: 57 }));
  assert.notEqual(await fragmentKey(p, { importer: 1, heal: 58 }), await fragmentKey(p, { importer: 1, heal: 57 }));
});

test('resources: the files beside the source, by name and hash, sorted; in the key, where there are any', async () => {
  const [A, B] = ['cd'.repeat(32), 'ef'.repeat(32)];
  const base = `import a1 "m.gltf" size=1 sha256=${HASH}`;
  // Read in any order, held sorted by name; written after sha256, sorted.
  const p = params(`${base} resources=(("z.bin" ${A}) ("a.png" ${B}))`);
  assert.deepEqual(p.source.resources, [{ name: 'a.png', sha256: B }, { name: 'z.bin', sha256: A }]);
  const text = printOptree({ version: 1, nextId: 2, records: [], nodes: [encodeImport('a1', p, 1)] },
    { order: () => IMPORT_KEY_ORDER });
  assert.ok(text.includes(`sha256=${HASH} resources=(("a.png" ${B}) ("z.bin" ${A}))`), text);
  assert.deepEqual(decodeImport(parseOptree(text).optree.nodes[0] as Operation, 1), p);
  // None, or an empty list: left out, read and written.
  assert.equal(params(base).source.resources, undefined);
  assert.equal(params(`${base} resources=()`).source.resources, undefined);
  assert.ok(!encodeImport('a1', params(base), 1).named.some(([k]) => k === 'resources'));
  // What isn't a list of (name hash) pairs, each name once.
  assert.deepEqual(fault(`${base} resources="x"`), ['resources', 'unknown']);
  assert.deepEqual(fault(`${base} resources=((x ${A}))`), ['resources', 'notString']);
  assert.deepEqual(fault(`${base} resources=(("x"))`), ['resources', 'notString']);
  assert.deepEqual(fault(`${base} resources=(("x" abc))`), ['resources', 'unknown']);
  assert.deepEqual(fault(`${base} resources=(("x" ${A}) ("x" ${B}))`), ['resources', 'conflict']);
  // The key: none and an empty list alike; each name and hash shapes it, their order doesn't.
  const k = async (r: string) => fragmentKey(params(`${base}${r}`));
  const none = await k('');
  assert.equal(await k(' resources=()'), none);
  const two = await k(` resources=(("a.png" ${B}) ("z.bin" ${A}))`);
  assert.equal(await k(` resources=(("z.bin" ${A}) ("a.png" ${B}))`), two);
  const keys = new Set([none, two, await k(` resources=(("a.png" ${B}))`),
    await k(` resources=(("a.png" ${A}) ("z.bin" ${A}))`), await k(` resources=(("b.png" ${B}) ("z.bin" ${A}))`)]);
  assert.equal(keys.size, 5);
});
