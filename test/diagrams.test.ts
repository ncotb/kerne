// The Markdown's diagrams (scripts/diagrams.ts): every image made from its source as it is now (run `npm run
// diagrams`; the pre-commit hook does) and shown by some Markdown, none of ours left without a source, no source in
// the Markdown (a ```mermaid block: only some viewers draw those, each its own way; a script block: GitHub shows its
// text); moving such a script block to its file; and npm-stage's README images at the release's tag.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { test } from 'node:test';
import fs from 'node:fs';
import { allDiagrams, DiagramError, hashOf, imagesIn, inlineIn, madeFrom, markdownFiles, ourImages, ROOT,
  withoutInline } from '../scripts/diagrams.ts';
import { rawImages } from '../scripts/npm-stage.ts';

test('diagrams: every image is current (else `npm run diagrams`) and shown by some Markdown; none of ours left without '
  + 'a source', () => {
  const all = allDiagrams();
  assert.ok(all.length > 0);
  const stale = all.filter((d) => madeFrom(path.join(ROOT, d.image)) !== hashOf(d.source)).map((d) => d.file);
  assert.deepEqual(stale, [], 'out of date or missing: run `npm run diagrams`');
  const made = new Set(all.map((d) => d.image));
  assert.deepEqual(ourImages().filter((f) => !made.has(f)), [], 'no source: run `npm run diagrams`');
  const shown = new Set(markdownFiles().flatMap((f) => imagesIn(fs.readFileSync(path.join(ROOT, f), 'utf8'), f)));
  assert.deepEqual(all.filter((d) => !shown.has(d.image)).map((d) => d.file), [], 'shown by no Markdown');
});

test('diagrams: no source in the Markdown, as a ```mermaid block or a script block', () => {
  // (git grep exits 1 when nothing matches.)
  const r = spawnSync('git', ['grep', '-l', '-e', '^```mermaid', '-e', '^<script type="text/x-mermaid">$', '--',
    '*.md'], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(r.status, 1, r.stdout || r.stderr);
});

test('imagesIn: the relative SVG images, from the root; not absolute ones or URLs', () => {
  assert.deepEqual(imagesIn('![A](diagrams/a.svg) ![B](../x/b.svg) ![C](/c.svg) ![D](https://e/d.svg) ![E](e.png)',
    'packages/p/docs/notes.md'), ['packages/p/docs/diagrams/a.svg', 'packages/p/x/b.svg']);
});

test('withoutInline: each script block of Mermaid moved to the .mmd beside its image, the image kept where the block '
  + 'was; a block without an image, an absolute or non-SVG image, or a block left open, an error', () => {
  const block = (img: string, gap = '\n') => `<script type="text/x-mermaid">\nflowchart TD\n  a --> b\n</script>\n${
    gap}${img}\n`;
  assert.deepEqual(withoutInline(`# T\n\n${block('![A](diagrams/a.svg)')}\ntext\n\n${block('![B](../x/b.svg)', '')}`,
    'packages/p/docs/notes.md'), { text: '# T\n\n![A](diagrams/a.svg)\n\ntext\n\n![B](../x/b.svg)\n', moved: [
    { file: 'packages/p/docs/diagrams/a.mmd', source: 'flowchart TD\n  a --> b' },
    { file: 'packages/p/x/b.mmd', source: 'flowchart TD\n  a --> b' }] });
  const refused = (code: DiagramError['code'], line?: number, image?: string) => (e: unknown) =>
    e instanceof DiagramError && e.code === code && e.file === 'a.md' && e.line === line && e.image === image;
  assert.throws(() => inlineIn(`x\n\n${block('text')}`, 'a.md'), refused('noImage', 3));
  assert.throws(() => inlineIn(block('![A](/abs.svg)'), 'a.md'), refused('imageNotRelativeSvg', 1, '/abs.svg'));
  assert.throws(() => inlineIn(block('![A](https://x/a.svg)'), 'a.md'),
    refused('imageNotRelativeSvg', 1, 'https://x/a.svg'));
  assert.throws(() => inlineIn(block('![A](a.png)'), 'a.md'), refused('imageNotRelativeSvg', 1, 'a.png'));
  assert.throws(() => inlineIn('<script type="text/x-mermaid">\nflowchart TD\n</script> x\n', 'a.md'),
    refused('unclosed'));
  // (Named in the text, not a block.)
  assert.deepEqual(withoutInline('Write `<script type="text/x-mermaid">` blocks.\n', 'a.md').moved, []);
});

test('DiagramError: its words from its code, file, line and image', () => {
  assert.deepEqual([new DiagramError('noImage', 'a.md', 3), new DiagramError('imageNotRelativeSvg', 'a.md', 1, 'a.png'),
    new DiagramError('unclosed', 'a.md')].map((e) => [e.name, e.message]), [
    ['DiagramError', 'a.md:3: a diagram\'s source must be followed by its image, ![...](x.svg)'],
    ['DiagramError', 'a.md:1: a diagram\'s image must be a relative .svg path: a.png'],
    ['DiagramError', 'a.md: a diagram\'s script block isn\'t closed by </script> on a line of its own']]);
});

test('hashOf: the source decides it', () => {
  assert.equal(hashOf('flowchart TD\n  a'), hashOf('flowchart TD\n  a'));
  assert.notEqual(hashOf('flowchart TD\n  a'), hashOf('flowchart TD\n  b'));
});

test('rawImages: a package README\'s relative images at the release\'s tag; absolute ones and links as they are',
  () => {
  assert.equal(rawImages('x ![D](diagrams/a.svg) ![E](./docs/diagrams/b.svg) ![F](https://e/c.png) [link](g.md) '
    + '![G](../h.svg)', 'cad-scene', '0.4.1'),
  'x ![D](https://raw.githubusercontent.com/ncotb/kerne/V0.4.1/packages/cad-scene/diagrams/a.svg) '
    + '![E](https://raw.githubusercontent.com/ncotb/kerne/V0.4.1/packages/cad-scene/docs/diagrams/b.svg) '
    + '![F](https://e/c.png) [link](g.md) ![G](https://raw.githubusercontent.com/ncotb/kerne/V0.4.1/packages/h.svg)');
});
