import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { catalogText, entryOf } from '../scripts/mcad-catalog.ts';
import { commitMessage, datasetFiles, DOCS, gitBlobSha1, hfArgs, uploadPlan } from '../scripts/mcad-upload.ts';

test("a blob's id is git's", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcad-upload-'));
  try {
    for (const bytes of [Buffer.alloc(0), Buffer.from('ISO-10303-21;\n'), Buffer.from([0, 255, 10, 13, 0x1f, 0x8b])]) {
      const f = path.join(dir, 'b');
      fs.writeFileSync(f, bytes);
      assert.equal(gitBlobSha1(bytes), execFileSync('git', ['hash-object', '--no-filters', f], { encoding: 'utf8' })
        .trim());
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/** A dataset directory: two models, one with a picture. */
function dataset(dir: string, extra: { sums?: string; drop?: string; name?: string } = {}) {
  const row = (name: string) => ({ name, title: 'T', author_name: 'A', source_url: 's', license: 'L',
    license_file: `${name === 'a' ? 'CC' : 'GPL'}.txt` });
  const models = [entryOf(row('a'), []), entryOf(row(extra.name ?? 'b'), [])];
  const files = [...DOCS, 'models/a.stpZ', 'models/b-ap203.stpZ', 'models/b-ap242.stpZ', 'LICENSES/CC.txt',
    'LICENSES/GPL.txt', 'previews/a.png', 'previews/a-thumb.png', `previews/${extra.name ?? 'b'}.png`,
    `previews/${extra.name ?? 'b'}-thumb.png`, 'stray.txt', 'models/stray.stpZ'];
  for (const f of files.filter((f) => f !== extra.drop)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), f);
  }
  fs.writeFileSync(path.join(dir, 'SHA256SUMS'), extra.sums ?? `${'a'.repeat(64)}  models/a.stpZ\n${
    'b'.repeat(64)}  models/b-ap203.stpZ\n${'c'.repeat(64)}  models/b-ap242.stpZ\n`);
  fs.writeFileSync(path.join(dir, 'catalog.json'), catalogText({ dataset: 'd', version: 1, host: 'h', models }));
}

test("the dataset's files: its documents, SHA256SUMS's models, the catalog's licenses and pictures; " +
  'nothing else in the directory', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcad-upload-'));
  try {
    dataset(dir);
    assert.deepEqual(datasetFiles(dir), ['ATTRIBUTION.md', 'LICENSE', 'LICENSES/CC.txt', 'LICENSES/GPL.txt',
      'README.md', 'SHA256SUMS', 'catalog.json', 'models/a.stpZ', 'models/b-ap203.stpZ', 'models/b-ap242.stpZ',
      'onshape_model_attribution.md', 'previews/a-thumb.png', 'previews/a.png', 'previews/b-thumb.png',
      'previews/b.png']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  for (const [extra, err] of [[{ drop: 'previews/a-thumb.png' }, /previews\/a-thumb.png: listed but not/],
    [{ drop: 'models/b-ap242.stpZ' }, /models\/b-ap242.stpZ: listed but not/],
    [{ drop: 'onshape_model_attribution.md' }, /onshape_model_attribution.md: listed/],
    [{ sums: `${'a'.repeat(64)} models/a.stpZ\n` }, /not a line of shasum's/],
    [{ sums: `${'a'.repeat(63)}  models/a.stpZ\n` }, /not a line of shasum's/],
    [{ sums: `${'a'.repeat(64)}  a.stpZ\n` }, /not a line of shasum's/],
    [{ name: 'b*' }, /glob character/]] as const) {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'mcad-upload-'));
    try {
      dataset(d, extra);
      assert.throws(() => datasetFiles(d), err, JSON.stringify(extra));
    } finally {
      fs.rmSync(d, { recursive: true, force: true });
    }
  }
});

test('the plan: files not on the host added, those whose hash differs changed (git or LFS), the host\'s others ' +
  'removed but its dotfiles', () => {
  const h = (s: string) => ({ sha1: s.repeat(40), sha256: s.repeat(64) });
  const local = new Map([['z.md', h('1')], ['models/a.stpZ', h('2')], ['models/b.stpZ', h('3')],
    ['README.md', h('4')], ['previews/a.png', h('5')], ['models/c.stpZ', h('6')]]);
  const plan = uploadPlan(local, [
    { path: 'README.md', oid: '4'.repeat(40) },
    { path: 'models/a.stpZ', oid: 'f'.repeat(40), lfs: { oid: '2'.repeat(64) } },
    { path: 'models/b.stpZ', oid: '3'.repeat(40), lfs: { oid: 'e'.repeat(64) } },
    { path: 'z.md', oid: '9'.repeat(40) },
    // (Same SHA-1, but in LFS by another SHA-256: changed.)
    { path: 'models/c.stpZ', oid: '6'.repeat(40), lfs: { oid: '7'.repeat(64) } },
    { path: 'models/gone.stpZ', oid: '0'.repeat(40), lfs: { oid: '0'.repeat(64) } },
    { path: 'LICENSES/old.txt', oid: '0'.repeat(40) },
    { path: '.gitattributes', oid: '0'.repeat(40) }, { path: 'x/.keep', oid: '0'.repeat(40) },
  ]);
  assert.deepEqual(plan, { added: ['previews/a.png'], changed: ['models/b.stpZ', 'models/c.stpZ', 'z.md'],
    removed: ['LICENSES/old.txt', 'models/gone.stpZ'] });
  assert.deepEqual(uploadPlan(new Map([['a', h('1')]]), [{ path: 'a', oid: '1'.repeat(40) }]),
    { added: [], changed: [], removed: [] });
});

test("the commit: its message lists the files; hf's arguments include what's added or changed, delete what's " +
  'removed', () => {
  const plan = { added: ['previews/a.png'], changed: ['catalog.json', 'models/b.stpZ'], removed: ['models/c.stpZ'] };
  assert.deepEqual(commitMessage(plan), { title: 'Update: 1 added, 2 changed, 1 removed',
    description: 'added previews/a.png\nchanged catalog.json\nchanged models/b.stpZ\nremoved models/c.stpZ' });
  assert.deepEqual(commitMessage({ added: [], changed: ['x'], removed: [] }),
    { title: 'Update: 1 changed', description: 'changed x' });
  assert.deepEqual(hfArgs(plan, '/d', 'o/r'), ['upload', 'o/r', '/d', '.', '--repo-type', 'dataset',
    '--include', 'previews/a.png', '--include', 'catalog.json', '--include', 'models/b.stpZ',
    '--delete', 'models/c.stpZ', '--commit-message', 'Update: 1 added, 2 changed, 1 removed',
    '--commit-description',
    'added previews/a.png\nchanged catalog.json\nchanged models/b.stpZ\nremoved models/c.stpZ']);
});
