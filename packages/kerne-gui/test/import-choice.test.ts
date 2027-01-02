// Import...'s choices and the line they make: expectations written from the import line's format (kerne-pipeline's
// import-op.ts's comment), read back by the pipeline's own reader.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HEAL_FIXES } from '@ncotb/cad-heal/options';
import { OPTREE_VERSION, parseOptree } from '@ncotb/kerne-optree/text';
import { decodeImport, type ImportParams } from '@ncotb/kerne-pipeline/import-op';
import { choiceOf, defaultImportChoice, importLine, keptChoice, ownOf, OWN_KEYS, type ImportChoice }
  from '../src/import-choice.ts';

const V = OPTREE_VERSION;
const HASH = 'ab'.repeat(32), OTHER = 'cd'.repeat(32);
const source = { name: 'a b.step', size: 12, sha256: HASH };
const lineOf = (c: ImportChoice, s: ImportParams['source'] = source): string => {
  const r = importLine(s, c, V);
  assert.ok('line' in r, JSON.stringify(r));
  return r.line;
};
/** The line as a file's reader takes it: its operation's parameters. */
const read = (line: string): ImportParams => {
  const parsed = parseOptree(`kerne ${V} next=2\n${line.replace(/^import a /, 'import a1 ')}\n`);
  assert.deepEqual(parsed.problems, []);
  const op = parsed.optree.nodes[0]!;
  assert.equal(op.kind, 'operation');
  const p = decodeImport(op as never, V);
  assert.ok('source' in p, JSON.stringify(p));
  return p;
};

test('the defaults make a line of the source alone', () => {
  assert.equal(lineOf(defaultImportChoice(V)), `import a "a b.step" size=12 sha256=${HASH}`);
  assert.equal(lineOf(defaultImportChoice(V), { ...source, url: 'https://x/a b.step',
    resources: [{ name: 'b.bin', sha256: OTHER }] }),
  `import a "a b.step" url="https://x/a b.step" size=12 sha256=${HASH} resources=(("b.bin" ${OTHER}))`);
  assert.throws(() => defaultImportChoice(0), RangeError);
});

test('each choice is written, and read back as chosen', () => {
  const d = defaultImportChoice(V);
  const c: ImportChoice = { ...d, take: 'subtree', subtree: ' asm/part#2 ', under: ' a1.3 ', x: 1, y: -2, z: 3.5,
    axisX: 1, axisY: 0, axisZ: 0, angle: 90, heal: false, healFit: 0.01,
    fixes: { ...d.fixes, cornerSplit: true, orientShells: false }, dropDegenerate: false, repairNestedEdges: false,
    creaseAngle: 45, encoding: 'gbk', edgeAngle: 20, edgeGrid: 0.5, keep: true };
  const line = lineOf(c);
  assert.equal(line, `import a "a b.step" size=12 sha256=${HASH} subtree="asm/part#2" under=a1.3 t=(1 -2 3.5) `
    + 'r=(1 0 0 90) heal=off heal-off=(' + HEAL_FIXES.filter((f) => !c.fixes[f]).join(' ') + ') heal-fit=0.01 '
    + 'drop-degenerate=no repair-nested-edges=no crease=45 encoding=gbk edges=(20 0.5) keep=yes');
  const p = read(line);
  assert.deepEqual(p.take, { kind: 'subtree', path: 'asm/part#2' });
  assert.deepEqual(p.under, { operation: 'a1', number: 3 });
  assert.deepEqual(p.placement, { t: [1, -2, 3.5], r: [1, 0, 0, 90] });
  assert.equal(p.heal.on, false);
  assert.equal(p.heal.fit, 0.01);
  assert.ok(!p.heal.off.includes('cornerSplit') && p.heal.off.includes('orientShells'));
  assert.deepEqual(p.reading, { dropDegenerate: false, repairNestedEdges: false, creaseAngle: 45, encoding: 'gbk' });
  assert.deepEqual(p.edges, { angle: 20, grid: 0.5 });
  assert.equal(p.keep, true);
});

test('what to take, detection off, and a turn of no angle', () => {
  const d = defaultImportChoice(V);
  assert.match(lineOf({ ...d, take: 'parts' }), / take=parts$/);
  assert.match(lineOf({ ...d, take: 'definitions' }), / take=definitions$/);
  // (A path typed is kept out of the line unless a sub-tree is what's taken.)
  assert.equal(lineOf({ ...d, take: 'all', subtree: 'x' }), lineOf(d));
  assert.match(lineOf({ ...d, edges: false, edgeAngle: 5 }), / edges=off$/);
  assert.equal(lineOf({ ...d, axisX: 1, axisY: 2, axisZ: 3, angle: 0 }), lineOf(d));
  assert.deepEqual(read(lineOf({ ...d, z: 2 })).placement, { t: [0, 0, 2] });
});

test('a choice that is no import names the key at fault', () => {
  const d = defaultImportChoice(V);
  const at = (c: Partial<ImportChoice>) => importLine(source, { ...d, ...c }, V);
  assert.deepEqual(at({ take: 'subtree', subtree: '  ' }), { at: 'subtree' });
  assert.deepEqual(at({ under: 'nowhere' }), { at: 'under' });
  assert.deepEqual(at({ x: NaN }), { at: 't' });
  assert.deepEqual(at({ angle: Infinity }), { at: 'r' });
  assert.deepEqual(at({ axisX: 0, axisY: 0, axisZ: 0, angle: 10 }), { at: 'r' });
  assert.deepEqual(at({ healFit: 0 }), { at: 'heal-fit' });
  assert.deepEqual(at({ healFit: NaN }), { at: 'heal-fit' });
  assert.deepEqual(at({ creaseAngle: 181 }), { at: 'crease' });
  assert.deepEqual(at({ edgeAngle: -1 }), { at: 'edges' });
  assert.deepEqual(at({ edgeGrid: 0 }), { at: 'edges' });
  // (Detection off: its values aren't the line's.)
  assert.ok('line' in at({ edges: false, edgeGrid: 0 }));
});

test('kept as later imports\' defaults: everything but the source\'s own', () => {
  const d = defaultImportChoice(V);
  const c: ImportChoice = { ...d, take: 'parts', subtree: 'p', under: 'a1.1', x: 1, y: 2, z: 3, axisX: 1, axisZ: 0,
    angle: 5, heal: false, fixes: { ...d.fixes, orientShells: false }, keep: true, creaseAngle: 10 };
  const k = keptChoice(c, V);
  for (const key of OWN_KEYS) assert.deepEqual(k[key], d[key], key);
  assert.equal(k.heal, false);
  assert.equal(k.keep, true);
  assert.equal(k.creaseAngle, 10);
  assert.equal(k.fixes.orientShells, false);
  assert.deepEqual(ownOf(c), { take: 'parts', subtree: 'p', under: 'a1.1', x: 1, y: 2, z: 3, axisX: 1, axisY: 0,
    axisZ: 0, angle: 5 });
  // (A copy: the fixes kept aren't the dialog's own object.)
  assert.notEqual(k.fixes, c.fixes);
});

test('an import\'s parameters as the choice that makes them again, under its own id', () => {
  const d = defaultImportChoice(V);
  // Written by hand as a file might hold it, read by the pipeline's reader.
  const line = `import a "m.obj" size=3 sha256=${HASH} take=parts under=a2.5 t=(0 4 0) r=(0 1 0 -30) heal=off `
    + 'heal-off=(orientShells) heal-fit=0.5 drop-degenerate=no crease=12 encoding=utf-8 edges=off keep=yes';
  const p = read(line), c = choiceOf(p, V)!;
  assert.deepEqual({ ...c, fixes: undefined }, { ...d, fixes: undefined, take: 'parts', under: 'a2.5', y: 4, axisX: 0,
    axisY: 1, axisZ: 0, angle: -30, heal: false, healFit: 0.5, dropDegenerate: false, creaseAngle: 12,
    encoding: 'utf-8', edges: false, keep: true });
  // (Every fix on but the one the line turns off: its list is the whole of what's off.)
  assert.deepEqual(Object.entries(c.fixes).filter(([, on]) => !on).map(([f]) => f), ['orientShells']);
  // The choice makes the parameters again, and the line carries the id given.
  const again = importLine(p.source, c, V, 'a7');
  assert.ok('line' in again);
  assert.match(again.line, /^import a7 "m\.obj" /);
  assert.deepEqual(read(again.line.replace('import a7 ', 'import a ')), p);
  // The defaults' line, a sub-tree and detection's values.
  assert.deepEqual(choiceOf(read(lineOf(d)), V), d);
  const sub = choiceOf(read(lineOf({ ...d, take: 'subtree', subtree: 'x/y', edgeAngle: 11, edgeGrid: 0.25 })), V)!;
  assert.deepEqual([sub.take, sub.subtree, sub.edges, sub.edgeAngle, sub.edgeGrid], ['subtree', 'x/y', true, 11, 0.25]);
  // Names to take alone: no control for them.
  assert.equal(choiceOf(read(`import a "m.step" size=3 sha256=${HASH} only=("p" "q")`), V), undefined);
});
