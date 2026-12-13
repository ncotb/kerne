import assert from 'node:assert/strict';
import { test } from 'node:test';
import { documents, indexHtml } from '../scripts/docs-pdf.ts';

test('docs-pdf: every tracked Markdown document but CLAUDE.md, sorted; the index lists each one\'s PDF', () => {
  const docs = documents();
  assert.ok(docs.includes('README.md') && docs.includes('packages/cad-scene/README.md') &&
    docs.includes('docs/step_tutorial.md') && !docs.includes('CLAUDE.md'));
  assert.deepEqual(docs, [...docs].sort());
  assert.ok(docs.every((d) => d.endsWith('.md')));
  const html = indexHtml(['b/x.md', 'README.md', 'a & b.md']);
  const links = [...html.matchAll(/<li><a href="([^"]*)">/g)].map((m) => m[1]);
  assert.deepEqual(links, ['README.pdf', 'b/x.pdf', 'a &amp; b.pdf']);
  assert.ok(html.includes('href="../api/"'));
});
