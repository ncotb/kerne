// Every Markdown document in the repository as a PDF (scripts/md2pdf.typ, through Typst as md2pdf.sh runs it), in a
// tree that mirrors the repository's (`packages/cad-scene/README.md` as `packages/cad-scene/README.pdf`), with an
// index.html listing them; their links to each other go to each other's PDFs, and links to the deployed site
// (https://ncotb.github.io/kerne/: the API reference) to the site they're in (md2pdf.typ's `site`). CLAUDE.md, notes
// for Claude, left out. Deployed beside the viewer at pdf/ (scripts/deploy-viewer.sh); the viewer's dev server serves
// the local copy at /pdf/.
//
//   node scripts/docs-pdf.ts [--out <dir>]   (default: workdir/docs-pdf/)

import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

const repo = path.resolve(import.meta.dirname, '..');
const typst = path.join(repo, 'third_party/typst');

/** The documents: every tracked Markdown file but CLAUDE.md, by path from the repository's root, sorted. */
export function documents(root = repo): string[] {
  return execFileSync('git', ['ls-files', '*.md'], { cwd: root, encoding: 'utf8' }).split('\n')
    .filter((f) => f && f !== 'CLAUDE.md').sort();
}

/** The index page: each document's PDF by its path, the repository's README first. */
export function indexHtml(docs: readonly string[]): string {
  const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  const first = [...docs].sort((a, b) => Number(b === 'README.md') - Number(a === 'README.md'));
  const rows = first.map((d) => {
    const pdf = d.replace(/\.md$/, '.pdf');
    return `<li><a href="${esc(pdf)}">${esc(pdf)}</a></li>`;
  }).join('\n');
  return `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" `
    + `content="width=device-width, initial-scale=1"><title>kerne documents</title><style>body{font:16px/1.5 `
    + `system-ui,sans-serif;margin:2em auto;max-width:48em;padding:0 16px}</style></head><body>\n<h1>kerne `
    + `documents (PDF)</h1>\n<p>The repository's Markdown documents as PDFs; the libraries' <a href="../api/">API `
    + `reference</a> beside them.</p>\n<ul>\n${rows}\n</ul>\n</body></html>\n`;
}

if (import.meta.main) {
  const { values: o } = parseArgs({ options: { out: { type: 'string' } } });
  const out = path.resolve(o.out ?? path.join(repo, 'workdir/docs-pdf'));
  if (!fs.existsSync(path.join(typst, 'bin/typst'))) {
    execFileSync(path.join(repo, 'scripts/fetch-typst.sh'), { stdio: 'inherit' });
  }
  const docs = documents();
  // (Dated by the last commit, so the same tree gives the same bytes: Typst dates a PDF now by default.)
  const date = execFileSync('git', ['log', '-1', '--format=%ct'], { cwd: repo, encoding: 'utf8' }).trim();
  fs.rmSync(out, { recursive: true, force: true });
  const failed: string[] = [];
  const one = (d: string) => new Promise<void>((done) => {
    const pdf = path.join(out, d.replace(/\.md$/, '.pdf'));
    fs.mkdirSync(path.dirname(pdf), { recursive: true });
    execFile(path.join(typst, 'bin/typst'), ['compile', '--root', repo, '--package-cache-path',
      path.join(typst, 'packages'), '--ignore-system-fonts', '--creation-timestamp', date, '--input', `md=/${d}`,
      '--input', 'site=1',
      path.join(repo, 'scripts/md2pdf.typ'), pdf], (e, _out, err) => {
      if (e) { failed.push(d); process.stderr.write(`${d}:\n${err}`); }
      done();
    });
  });
  // (A few at a time: Typst uses several threads itself.)
  const queue = [...docs];
  await Promise.all(Array.from({ length: Math.max(1, Math.floor(os.availableParallelism() / 2)) }, async () => {
    for (let d = queue.shift(); d !== undefined; d = queue.shift()) await one(d);
  }));
  fs.writeFileSync(path.join(out, 'index.html'), indexHtml(docs));
  console.log(`${docs.length - failed.length} of ${docs.length} documents: ${out}`);
  if (failed.length) process.exit(1);
}
