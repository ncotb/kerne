import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { editTable, findSources, sourcePlan, toPublished, withUpdates } from '../scripts/mcad-sync.ts';
import { parseTable, type Row } from '../scripts/mcad-step.ts';

/** A STEP file's text: its data line `body`, with our comment after HEADER; where `ours` is given. */
const step = (body: string, ours?: string) => `ISO-10303-21;\nHEADER;\n${ours ? `/* mcad-step: ${ours}\n */\n` : ''
  }FILE_DESCRIPTION((''),'2;1');\nENDSEC;\nDATA;\n#1=${body};\nENDSEC;\nEND-ISO-10303-21;\n`;

const row = (name: string, files: string, more: Row = {}): Row => ({ name, files, title: 'T', author_name: 'A',
  source_url: 's', license: 'L', license_file: 'L.txt', checked_at: 'c', include: 'yes', ...more });

/** The files' STEP by path; a path not given isn't there. */
const reader = (files: Record<string, string>) => (f: string) => {
  if (!(f in files)) throw new Error(`no ${f}`);
  return new Uint8Array(Buffer.from(files[f]!, 'latin1'));
};

test("sourcePlan: a file the dataset has by its name is an update where its STEP differs but for our comment, else " +
  'the same; one it has not is a new model, its APs one row', () => {
  const rows = [row('ohmm', 'test_corpus/demos/ohmm.stpZ'), row('sit-stand', 'test_corpus/demos/sit-stand-ap203.stpZ ' +
    'test_corpus/demos/sit-stand-ap242.stpZ'), row('cnc-box', 'test_corpus/demos/cnc-box.stpZ')];
  const read = reader({
    'test_corpus/demos/ohmm.stpZ': step('A', 'old'), 'test_corpus/demos/ohmm.step': step('B'),
    'test_corpus/demos/sit-stand-ap203.stpZ': step('C', 'old'), 'test_corpus/demos/sit-stand-ap203.step': step('C'),
    'test_corpus/demos/sit-stand-ap242.stpZ': step('D', 'old'), 'test_corpus/demos/sit-stand-ap242.stp': step('E'),
    'test_corpus/demos/stepper.step': step('F'),
    'test_corpus/demos/arm-ap214.step': step('G'), 'test_corpus/demos/arm-ap242.step': step('H') });
  const p = sourcePlan(rows, ['test_corpus/demos/arm-ap214.step', 'test_corpus/demos/arm-ap242.step',
    'test_corpus/demos/ohmm.step', 'test_corpus/demos/sit-stand-ap203.step', 'test_corpus/demos/sit-stand-ap242.stp',
    'test_corpus/demos/stepper.step'], read);
  assert.deepEqual(p.updated, [
    { name: 'ohmm', file: 'test_corpus/demos/ohmm.stpZ', source: 'test_corpus/demos/ohmm.step' },
    { name: 'sit-stand', file: 'test_corpus/demos/sit-stand-ap242.stpZ',
      source: 'test_corpus/demos/sit-stand-ap242.stp' }]);
  assert.deepEqual(p.same, ['test_corpus/demos/sit-stand-ap203.step']);
  assert.deepEqual(p.added, [
    { name: 'arm', files: ['test_corpus/demos/arm-ap214.step', 'test_corpus/demos/arm-ap242.step'] },
    { name: 'stepper', files: ['test_corpus/demos/stepper.step'] }]);
  assert.deepEqual(p.refused, []);
});

test('sourcePlan: a file a row names is the row\'s; what it cannot compare or place is left alone, and why', () => {
  const rows = [row('stepper', 'test_corpus/demos/stepper.step', { include: '' }), row('ohmm', 'x/ohmm.stpZ'),
    row('arm', 'test_corpus/demos/arm.stpZ')];
  const p = sourcePlan(rows, ['test_corpus/demos/stepper.step', 'test_corpus/demos/ohmm.step',
    'test_corpus/demos/arm-ap242.step', 'test_corpus/demos/mix.step', 'test_corpus/demos/mix-ap242.step'],
  reader({ 'test_corpus/demos/stepper.step': step('A'), 'test_corpus/demos/ohmm.step': step('B'),
    'test_corpus/demos/arm-ap242.step': step('C'), 'test_corpus/demos/mix.step': step('D'),
    'test_corpus/demos/mix-ap242.step': step('E') }));
  assert.deepEqual([p.updated, p.same, p.added], [[], [], []]);
  assert.deepEqual(p.refused.map((r) => r.source), ['test_corpus/demos/ohmm.step', 'test_corpus/demos/arm-ap242.step',
    'test_corpus/demos/mix.step', 'test_corpus/demos/mix-ap242.step']);
  assert.match(p.refused[0]!.why, /x\/ohmm\.stpZ isn't here/);
  assert.match(p.refused[1]!.why, /row arm that doesn't name it/);
  assert.match(p.refused[2]!.why, /both with and without an AP/);
});

test('editTable: rows\' files replaced by name, rows added in the header\'s order, quoting and line endings kept',
  () => {
  const text = 'name\tfiles\ttitle\r\na\tx.stpZ\t"A, with ""quotes"""\r\n"b"\ty.stpZ\tB\r\n';
  const out = editTable(text, new Map([['b', 'y.step z.step']]), [{ title: 'a "C"', name: 'c', files: 'c.step' }]);
  assert.equal(out, 'name\tfiles\ttitle\r\na\tx.stpZ\t"A, with ""quotes"""\r\n"b"\ty.step z.step\tB\r\n' +
    'c\tc.step\t"a ""C"""\r\n');
  assert.deepEqual(parseTable(out).map((r) => [r.name, r.files, r.title]), [['a', 'x.stpZ', 'A, with "quotes"'],
    ['b', 'y.step z.step', 'B'], ['c', 'c.step', 'a "C"']]);
  assert.throws(() => editTable(text, new Map(), [{ name: 'd', title: 'a\ttab' }]), /a tab or line break/);
  assert.equal(parseTable(editTable(text, new Map([['a', '"x"']])))[0]!.files, '"x"');
  assert.equal(editTable('name\tfiles\na\tx\n', new Map()), 'name\tfiles\na\tx\n');
  assert.throws(() => editTable('name\ttitle\n', new Map([['a', 'x']])), /no files column/);
});

test('withUpdates: each update\'s file in place of the one it updates, the row\'s others kept', () => {
  const text = 'name\tfiles\ns\td/s-ap203.stpZ d/s-ap242.stpZ\no\td/o.stpZ\n';
  assert.equal(withUpdates(text, [{ name: 's', file: 'd/s-ap242.stpZ', source: 'd/s-ap242.step' },
    { name: 's', file: 'd/s-ap203.stpZ', source: 'd/s-ap203.step' }]),
  'name\tfiles\ns\td/s-ap203.step d/s-ap242.step\no\td/o.stpZ\n');
});

test('toPublished: a published row\'s STEP in the demos\' directory gives way to the dataset\'s .stpZ', () => {
  assert.deepEqual(toPublished([row('s', 'test_corpus/demos/s-ap203.step test_corpus/demos/s-ap242.stpZ'),
    row('o', 'test_corpus/demos/o.step'), row('n', 'test_corpus/demos/n.step', { include: '' }),
    row('e', 'elsewhere/e.step')]), [
    { name: 's', source: 'test_corpus/demos/s-ap203.step', out: 's-ap203.stpZ' },
    { name: 'o', source: 'test_corpus/demos/o.step', out: 'o.stpZ' }]);
});

test('findSources: the STEP files in the directory, not .stpZ or others', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mcad-sync-'));
  try {
    fs.mkdirSync(path.join(root, 'd', 'sub.step'), { recursive: true });
    for (const f of ['b.STEP', 'a.stp', 'c.p21', 'd.stpZ', 'pull.sh', 'e.step.gz']) {
      fs.writeFileSync(path.join(root, 'd', f), '');
    }
    assert.deepEqual(findSources('d', root), ['d/a.stp', 'd/b.STEP', 'd/c.p21']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
