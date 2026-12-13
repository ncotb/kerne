import assert from 'node:assert/strict';
import { test } from 'node:test';
import { documents, groups, indexHtml } from '../scripts/docs-pdf.ts';

test('docs-pdf: every tracked Markdown document but CLAUDE.md, sorted; the index lists each one\'s PDF', () => {
  const docs = documents();
  assert.ok(docs.includes('README.md') && docs.includes('packages/cad-scene/README.md') &&
    docs.includes('docs/step_tutorial.md') && !docs.includes('CLAUDE.md'));
  assert.deepEqual(docs, [...docs].sort());
  assert.ok(docs.every((d) => d.endsWith('.md')));
  const html = indexHtml(['b/x.md', 'README.md', 'a & b.md']);
  const links = [...html.matchAll(/<li><a href="([^"]*)">/g)].map((m) => m[1]);
  assert.deepEqual(links, ['README.pdf', 'a &amp; b.pdf', 'b/x.pdf']);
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
