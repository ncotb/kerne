import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { documents, groups, indexHtml, titleOf } from '../scripts/docs-pdf.ts';

test('docs-pdf: every tracked Markdown document but CLAUDE.md, sorted; the index lists each one\'s PDF', () => {
  const docs = documents();
  assert.ok(docs.includes('README.md') && docs.includes('packages/cad-scene/README.md') &&
    docs.includes('docs/step_tutorial.md') && !docs.includes('CLAUDE.md'));
  assert.deepEqual(docs, [...docs].sort());
  assert.ok(docs.every((d) => d.endsWith('.md')));
  const html = indexHtml(['b/x.md', 'README.md', 'a & b.md'], undefined, (d) => `T ${d}`);
  const links = [...html.matchAll(/<li><a href="([^"]*)">([^<]*)</g)].map((m) => [m[1], m[2]]);
  assert.deepEqual(links, [['README.pdf', 'kerne readme'], ['a &amp; b.pdf', 'T a &amp; b.md'],
    ['b/x.pdf', 'T b/x.md']]);
  assert.ok(html.includes('href="../api/"'));
});

test('docs-pdf: the index\'s groups, the README, packages by name (kerne-gui among them), other documents, the '
  + 'roadmap and plans, done last',
  () => {
  const names: Record<string, string> = { 'z-first': '@ncotb/a-pkg', 'a-second': '@ncotb/c-pkg',
    'kerne-gui': '@ncotb/b-pkg' };
  const docs = ['CHANGELOG.md', 'README.md', 'docs/plans/2026-01-02-x-plan.md', 'docs/plans/2026-01-01-roadmap-plan.md',
    'docs/plans/done/2025-01-01-old-plan.md', 'docs/testing.md', 'packages/a-second/README.md',
    'packages/a-second/docs/dev-notes.md', 'packages/kerne-gui/README.md', 'packages/z-first/docs/dev-notes.md',
    'packages/z-first/README.md', 'corpus_checks/README.md'];
  assert.deepEqual(groups(docs, (d) => names[d]!), [
    { title: 'kerne', docs: ['README.md'] },
    { title: 'Packages', docs: ['packages/z-first/README.md', 'packages/z-first/docs/dev-notes.md',
      'packages/kerne-gui/README.md', 'packages/a-second/README.md', 'packages/a-second/docs/dev-notes.md'] },
    { title: 'Other documents', docs: ['CHANGELOG.md', 'corpus_checks/README.md', 'docs/testing.md'] },
    { title: 'Plans', docs: ['docs/plans/2026-01-01-roadmap-plan.md', 'docs/plans/2026-01-02-x-plan.md'] },
    { title: 'Plans done', docs: ['docs/plans/done/2025-01-01-old-plan.md'] },
  ]);
  // (Every document of the repository's in exactly one group.)
  const all = documents();
  assert.deepEqual(groups(all).flatMap((g) => g.docs).sort(), [...all].sort());
});

test('docs-pdf: the index names documents: a package\'s readme with its others in parentheses, plans with dates',
  () => {
  const docs = ['packages/p/README.md', 'packages/p/docs/dev-notes.md', 'packages/p/docs/ref.md',
    'packages/q/README.md', 'docs/plans/2026-01-02-x-plan.md', 'docs/plans/done/2025-03-04-y-plan.md',
    'docs/testing.md'];
  const html = indexHtml(docs, (d) => `@s/${d}`, (d) => ({ 'packages/p/docs/ref.md': 'Reference',
    'docs/plans/2026-01-02-x-plan.md': 'Plan: x', 'docs/plans/done/2025-03-04-y-plan.md': 'Y',
    'docs/testing.md': 'Testing' })[d] ?? 'untitled');
  const lis = [...html.matchAll(/<li>(.*)<\/li>/g)].map((m) => m[1]!.replace(/<a href="([^"]*)">([^<]*)<\/a>/g,
    '[$2]($1)'));
  assert.deepEqual(lis, [
    '[p package readme](packages/p/README.pdf) ([dev notes](packages/p/docs/dev-notes.pdf), '
      + '[Reference](packages/p/docs/ref.pdf))',
    '[q package readme](packages/q/README.pdf)',
    '[Testing](docs/testing.pdf)',
    '[Plan: x (2026-01-02)](docs/plans/2026-01-02-x-plan.pdf)',
    '[Y (2025-03-04)](docs/plans/done/2025-03-04-y-plan.pdf)',
  ]);
  // (A document's title its heading, code spans as their text; a document without one its path.)
  assert.equal(titleOf('docs/testing.md'), 'Testing');
  assert.equal(titleOf('packages/kerne-occt/occt_overlay/README.md'), 'OCCT overlay headers');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-pdf-'));
  try {
    fs.mkdirSync(path.join(tmp, 'a'));
    fs.writeFileSync(path.join(tmp, 'a/n.md'), 'no heading\n\n## a section\n');
    fs.writeFileSync(path.join(tmp, 'a/c.md'), 'x\n# The `code` title\n');
    assert.deepEqual([titleOf('a/n.md', tmp), titleOf('a/c.md', tmp)], ['a/n', 'The code title']);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
