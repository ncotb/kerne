import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import zlib from 'node:zlib';
import { attributionMd, checkSame, gzip, notReady, onshapeMd, outputNames, parseTable, prepare, provenanceBlock,
  withProvenance, type Row } from '../scripts/mcad-step.ts';

const step = (eol: string, header = 'HEADER;') => [
  'ISO-10303-21;', header,
  "FILE_DESCRIPTION(('a'),'2;1');",
  "FILE_NAME('x','2026-01-01T00:00:00',(''),(''),'p','s','');",
  "FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));", 'ENDSEC;', 'DATA;',
  "#1=CARTESIAN_POINT('',(0.,1.,2.));", "#2=CARTESIAN_POINT('caf\xe9',(3.,4.,5.));", 'ENDSEC;', 'END-ISO-10303-21;', '',
].join(eol);
const bytes = (s: string) => new Uint8Array(Buffer.from(s, 'latin1'));
const text = (b: Uint8Array) => Buffer.from(b).toString('latin1');

const COLS = ['name', 'files', 'title', 'author_name', 'author_onshape_user', 'source_url', 'license_tab', 'license',
  'license_file', 'checked_at', 'include', 'trademark'];
const row = (o: Partial<Row>): Row => ({ name: 'm', files: 'a.step', title: 'A model', author_name: 'Ann',
  author_onshape_user: '', source_url: 'https://example.com/m', license_tab: 'n/a', license: 'MIT',
  license_file: 'MIT.txt', checked_at: '2026-12-05T10:00Z', include: 'yes', trademark: '', ...o });
const tsv = (rows: Row[]) => [COLS.join('\t'), ...rows.map((r) => COLS.map((c) => r[c] ?? '').join('\t'))]
  .join('\n') + '\n';

test('the table is read by its header, a short row an error', () => {
  assert.deepEqual(parseTable('a\tb\n1\t 2 \n'), [{ a: '1', b: '2' }]);
  assert.throws(() => parseTable('a\tb\n1\n'), /row 2: 1 fields/);
  assert.throws(() => parseTable('a\tb\n1\t2\t3\n'), /row 2: 3 fields/);
  assert.throws(() => parseTable('a\tb\ta\n1\t2\t3\n'), /names a twice/);
  // A spreadsheet's quoting, CRLF lines.
  assert.deepEqual(parseTable('a\t"b"\r\n"x, y"\t"say ""hi"""\r\n"\t\r\n'),
    [{ a: 'x, y', b: 'say "hi"' }, { a: '"', b: '' }]);
});

test('a row is published only when included and complete', () => {
  assert.deepEqual(notReady(row({})), []);
  assert.deepEqual(notReady(row({ include: 'yes?' })), ["include is 'yes?'"]);
  assert.deepEqual(notReady(row({ license: '', checked_at: '' })), ['no license', 'no checked_at']);
  assert.deepEqual(notReady(row({ name: '' })), ['no name']);
});

test("one file takes the row's name, several their own", () => {
  assert.deepEqual(outputNames(row({ files: 'd/x.STEP' })), [{ source: 'd/x.STEP', out: 'm.stpZ' }]);
  assert.deepEqual(outputNames(row({ files: 'd/m-ap203.step d/m-ap242.stp' })).map((o) => o.out),
    ['m-ap203.stpZ', 'm-ap242.stpZ']);
});

test('the comment holds the provenance, and refuses what a comment cannot hold', () => {
  const b = provenanceBlock(row({ trademark: 'Acme' }), '\n');
  assert.match(b, /^\/\* mcad-step: https:\/\/huggingface\.co\/datasets\/ncotb\/mcad-step\n/);
  for (const s of ['Title: A model', 'Author: Ann', 'Source: https://example.com/m', 'License: MIT (the text: ' +
    'LICENSES/MIT.txt', 'Trademarks: Acme', 'Takedown requests: https://github.com/ncotb/kerne/issues']) {
    assert.ok(b.includes(s), s);
  }
  assert.ok(b.endsWith('\n */'));
  assert.doesNotMatch(b, /License status/);
  assert.match(b, /\n \* Changes: this comment added;/);
  assert.match(provenanceBlock(row({ license: 'CERN-OHL-1.2' }), '\n'),
    /\n \* Changes: on 2026-12-05, this comment added;/);
  const on = provenanceBlock(row({ source_url: 'https://cad.onshape.com/documents/1', license_tab: 'none',
    author_onshape_user: 'ann1' }), '\r\n');
  assert.match(on, /Author: Ann \(Onshape user ann1\)\r\n/);
  assert.match(on, /License status: Onshape Public Document; no LICENSE tab \(checked 2026-12-05T10:00Z\)/);
  assert.doesNotMatch(on.replace(/\r\n/g, ''), /\n/);
  assert.throws(() => provenanceBlock(row({ author_name: 'Ren\xe9' }), '\n'), /U\+e9/);
  assert.throws(() => provenanceBlock(row({ title: 'a*/b' }), '\n'), /"\*\/"/);
});

test('the comment goes after HEADER; with the file\'s line ending, replacing ours, the rest unchanged', () => {
  const block = provenanceBlock(row({}), '\n');
  for (const eol of ['\n', '\r\n']) {
    const src = bytes(step(eol));
    const once = withProvenance(src, provenanceBlock(row({}), eol));
    assert.equal(text(once), step(eol).replace(`HEADER;${eol}`, `HEADER;${eol}${provenanceBlock(row({}), eol)}${eol}`));
    checkSame(src, once, 'x');
    checkSame(src, withProvenance(src, provenanceBlock(row({ title: 'ENDSEC; DATA;' }), eol)), 'x');
    // Again with another title: one comment, the new one.
    const twice = withProvenance(once, provenanceBlock(row({ title: 'B' }), eol));
    assert.equal(text(twice), text(withProvenance(src, provenanceBlock(row({ title: 'B' }), eol))));
  }
  // HEADER; with something after it on its line.
  const tight = bytes(step('\n', "HEADER;FILE_DESCRIPTION(('z'),'1');"));
  assert.match(text(withProvenance(tight, block)), /^ISO-10303-21;\nHEADER;\n\/\* mcad-step:[^]*\*\/\nFILE_DESC/);
  assert.throws(() => withProvenance(bytes('ISO-10303-21;\nDATA;\n'), block), /no HEADER;/);
});

test('a change past the header, or to its entities, is caught', () => {
  const src = bytes(step('\n'));
  assert.throws(() => checkSame(src, bytes(step('\n').replace('(3.,4.,5.)', '(3.,4.,6.)')), 'x'),
    /more than the comment/);
  assert.throws(() => checkSame(src, bytes(step('\n').replace('ENDSEC;\nDATA;', '/* x */ ENDSEC;\nDATA;')), 'x'),
    /more than the comment/);
  assert.throws(() => checkSame(src, bytes(step('\n').replace("('a')", "('b')")), 'x'), /header parses/);
  assert.throws(() => checkSame(src, bytes(step('\n').replace('ENDSEC;\nEND', "#3=CARTESIAN_POINT('',(0.,0.,0.));\n" +
    'ENDSEC;\nEND')), 'x'), /2 instances became 3/);
});

test('gzip is deterministic and round-trips', () => {
  const b = bytes(step('\n'));
  assert.deepEqual(gzip(b), gzip(b));
  assert.deepEqual(new Uint8Array(zlib.gunzipSync(gzip(b))), b);
  assert.deepEqual([...gzip(b).subarray(4, 8)], [0, 0, 0, 0]);
});

test('prepare writes the models and documents, leaves out rows not ready, and rewrites nothing unchanged', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcad-step-'));
  try {
    fs.mkdirSync(path.join(dir, 'src'));
    fs.mkdirSync(path.join(dir, 'lic'));
    fs.writeFileSync(path.join(dir, 'lic', 'MIT.txt'), 'MIT text\n');
    fs.writeFileSync(path.join(dir, 'src', 'a.step'), step('\r\n'), 'latin1');
    fs.writeFileSync(path.join(dir, 'src', 'm-ap203.step'), step('\n'), 'latin1');
    fs.writeFileSync(path.join(dir, 'src', 'g.stpZ'), zlib.gzipSync(Buffer.from(step('\n'), 'latin1')));
    const rows = [row({ name: 'one', files: 'src/a.step', trademark: 'Acme', title: 'A | B' }),
      row({ name: 'two', files: 'src/m-ap203.step src/g.stpZ', source_url: 'https://cad.onshape.com/documents/2',
        license_tab: 'CC BY 4.0' }),
      row({ name: 'later', files: 'src/a.step', include: '?' })];
    fs.writeFileSync(path.join(dir, 't.tsv'), tsv(rows));
    const out = path.join(dir, 'out');
    const r = prepare(path.join(dir, 't.tsv'), path.join(dir, 'lic'), out, dir);
    assert.deepEqual(r.written.sort(), ['ATTRIBUTION.md', 'LICENSE', 'LICENSES/MIT.txt', 'README.md', 'SHA256SUMS',
      'models/g.stpZ', 'models/m-ap203.stpZ', 'models/one.stpZ', 'onshape_model_attribution.md']);
    // The models' hashes, by name, as shasum -c reads them.
    const sha = (f: string) => createHash('sha256').update(fs.readFileSync(path.join(out, f))).digest('hex');
    assert.equal(fs.readFileSync(path.join(out, 'SHA256SUMS'), 'utf8'), ['models/g.stpZ', 'models/m-ap203.stpZ',
      'models/one.stpZ'].map((f) => `${sha(f)}  ${f}\n`).join(''));
    assert.deepEqual(r.skipped, [{ name: 'later', why: ["include is '?'"] }]);
    const one = zlib.gunzipSync(fs.readFileSync(path.join(out, 'models', 'one.stpZ'))).toString('latin1');
    assert.ok(one.startsWith('ISO-10303-21;\r\nHEADER;\r\n/* mcad-step:'));
    assert.ok(one.includes('Trademarks: Acme'));
    const g = zlib.gunzipSync(fs.readFileSync(path.join(out, 'models', 'g.stpZ'))).toString('latin1');
    assert.match(g, /License status: Onshape Public Document; LICENSE tab: CC BY 4\.0/);
    const att = fs.readFileSync(path.join(out, 'ATTRIBUTION.md'), 'utf8');
    assert.match(att, /\| `models\/m-ap203\.stpZ`<br>`models\/g\.stpZ` \| A model \| Ann \|/);
    assert.match(att, /\| `models\/one\.stpZ` \| A \\\| B \| Ann \|/);
    assert.match(att, /## Trademarks[^]*`one\.stpZ`\): Acme/);
    assert.doesNotMatch(att, /later/);
    const on = fs.readFileSync(path.join(out, 'onshape_model_attribution.md'), 'utf8');
    assert.doesNotMatch(on, /one\.stpZ/);
    const own = on.slice(on.indexOf('## Documents with a LICENSE tab of their own\n\n| File'));
    assert.match(own, /`g\.stpZ` \| https:\/\/cad\.onshape\.com\/documents\/2 \| CC BY 4\.0 \|/);
    assert.match(fs.readFileSync(path.join(out, 'README.md'), 'utf8'), /^---\nlicense: other\n[^]*3 files under/);
    assert.deepEqual(prepare(path.join(dir, 't.tsv'), path.join(dir, 'lic'), out, dir).written, []);
    fs.writeFileSync(path.join(dir, 'src', 'a.step'), step('\n'), 'latin1');
    assert.deepEqual(prepare(path.join(dir, 't.tsv'), path.join(dir, 'lic'), out, dir).written, ['models/one.stpZ',
      'SHA256SUMS']);
    // Two rows naming one output file.
    const clash = row({ name: 'x', files: 'src/m-ap203.step src/one.stp' });
    fs.writeFileSync(path.join(dir, 't.tsv'), tsv([rows[0]!, clash]));
    const again = () => prepare(path.join(dir, 't.tsv'), path.join(dir, 'lic'), out, dir);
    assert.throws(again, /models\/one\.stpZ: from both one and x/);
    fs.writeFileSync(path.join(dir, 't.tsv'), tsv([row({ license_file: 'GPL.txt', files: 'src/a.step' })]));
    assert.throws(again, /no GPL\.txt/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the Onshape document lists none with a tab of their own as none', () => {
  assert.match(onshapeMd([row({ source_url: 'https://cad.onshape.com/documents/3', license_tab: 'none' })]),
    /own\n\nNone\./);
  assert.doesNotMatch(attributionMd([row({})]), /## Trademarks/);
});
