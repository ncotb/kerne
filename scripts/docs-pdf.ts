// Every Markdown document in the repository as a PDF (scripts/md2pdf.typ, through Typst as md2pdf.sh runs it), in a
// tree that mirrors the repository's (`packages/cad-scene/README.md` as `packages/cad-scene/README.pdf`), with an
// index.html listing them; their links to each other go to each other's PDFs, and links to the deployed site
// (https://ncotb.github.io/kerne/: the API reference) to the site they're in, `--site` (md2pdf.typ's `site`), as
// absolute URLs. CLAUDE.md, notes for Claude, left out. Deployed beside the viewer at pdf/ (scripts/deploy-viewer.sh);
// the viewer's dev server serves the local copy at /pdf/, its links to the dev server running as they're made (on the
// LAN by the host's `.local` name where it has one, else on this host), else to the default one's.
//
//   node scripts/docs-pdf.ts [--out <dir>] [--site <url>]   (default: workdir/docs-pdf/, the dev server)

import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { lanName } from '../packages/kerne-gui/server/lan-name.ts';

const repo = path.resolve(import.meta.dirname, '..');
const typst = path.join(repo, 'third_party/typst');

/** The documents: every tracked Markdown file but CLAUDE.md, by path from the repository's root, sorted. */
export function documents(root = repo): string[] {
  return execFileSync('git', ['ls-files', '*.md'], { cwd: root, encoding: 'utf8' }).split('\n')
    .filter((f) => f && f !== 'CLAUDE.md').sort();
}

/**
 * The documents in the index's groups, in order: the repository's README; each package's (its README, then its other
 * documents), the packages by name (the API reference's order); the other documents
 * but the plans; the roadmap, then the other plans; the plans done.
 */
export function groups(docs: readonly string[], packageName: (dir: string) => string = (dir) =>
  (JSON.parse(fs.readFileSync(path.join(repo, 'packages', dir, 'package.json'), 'utf8')) as { name: string }).name):
  { title: string; docs: string[] }[] {
  const byPath = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  const pkg = (d: string) => /^packages\/([^/]+)\//.exec(d)?.[1];
  const dirs = [...new Set(docs.map(pkg).filter((x) => x !== undefined))];
  dirs.sort((a, b) => byPath(packageName(a), packageName(b)));
  const packages = dirs.flatMap((dir) => docs.filter((d) => pkg(d) === dir).sort((a, b) =>
    Number(b.endsWith(`${dir}/README.md`)) - Number(a.endsWith(`${dir}/README.md`)) || byPath(a, b)));
  const plan = (d: string) => d.startsWith('docs/plans/');
  const done = (d: string) => d.startsWith('docs/plans/done/');
  const roadmap = (d: string) => plan(d) && !done(d) && /roadmap/.test(path.basename(d));
  return [
    { title: 'kerne', docs: docs.filter((d) => d === 'README.md') },
    { title: 'Packages', docs: packages },
    { title: 'Other documents', docs: docs.filter((d) => d !== 'README.md' && !pkg(d) && !plan(d)).sort(byPath) },
    { title: 'Plans', docs: [...docs.filter(roadmap).sort(byPath),
      ...docs.filter((d) => plan(d) && !done(d) && !roadmap(d)).sort(byPath)] },
    { title: 'Plans done', docs: docs.filter(done).sort(byPath) },
  ].filter((g) => g.docs.length);
}

/** A document's title, its `#` heading (its code spans as plain text); its path where it has none. */
export function titleOf(doc: string, root = repo): string {
  const h = /^# (.+)$/m.exec(fs.readFileSync(path.join(root, doc), 'utf8'))?.[1];
  return h ? h.replace(/`([^`]*)`/g, '$1').trim() : doc.replace(/\.md$/, '');
}

/**
 * The index page: the documents' PDFs in groups (groups), named rather than by path: a package as one entry, its
 * README (`3mf-export package readme`) with its other documents after it in parentheses (`dev notes`, or their titles);
 * the repository's README as `kerne readme`; a plan by its title and its date (unless the title has it); every other
 * document by its title.
 */
export function indexHtml(docs: readonly string[], packageName?: (dir: string) => string,
  title: (doc: string) => string = (d) => titleOf(d)): string {
  const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  const a = (d: string, text: string) => `<a href="${esc(d.replace(/\.md$/, '.pdf'))}">${esc(text)}</a>`;
  const pkg = (d: string) => /^packages\/([^/]+)\//.exec(d)?.[1];
  const name = (d: string) => {
    if (d === 'README.md') return 'kerne readme';
    if (path.basename(d) === 'dev-notes.md') return 'dev notes';
    const date = /^docs\/plans\/(?:done\/)?(\d{4}-\d{2}-\d{2})-/.exec(d)?.[1];
    // (Its date after a plan's title, unless the title says it.)
    return date && !title(d).includes(date) ? `${title(d)} (${date})` : title(d);
  };
  const items = (g: { title: string; docs: string[] }) => {
    if (g.title !== 'Packages') return g.docs.map((d) => `<li>${a(d, name(d))}</li>`);
    // (Each package's documents together, as groups lists them: its README first.)
    const byPackage = new Map<string, string[]>();
    for (const d of g.docs) byPackage.set(pkg(d)!, [...byPackage.get(pkg(d)!) ?? [], d]);
    return [...byPackage].map(([dir, ds]) => {
      const readme = ds.find((d) => d === `packages/${dir}/README.md`);
      const others = ds.filter((d) => d !== readme).map((d) => a(d, name(d)));
      const head = readme ? a(readme, `${dir} package readme`) : `${esc(dir)} package`;
      return `<li>${head}${others.length ? ` (${others.join(', ')})` : ''}</li>`;
    });
  };
  const sections = groups(docs, packageName).map((g) => `<h2>${esc(g.title)}</h2>\n<ul>\n${items(g).join('\n')}\n`
    + '</ul>').join('\n');
  return `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" `
    + `content="width=device-width, initial-scale=1"><title>kerne documents</title><style>body{font:16px/1.5 `
    + `system-ui,sans-serif;margin:2em auto;max-width:48em;padding:0 16px}</style></head><body>\n<h1>kerne `
    + `documents (PDF)</h1>\n<p>The repository's Markdown documents as PDFs; the libraries' <a href="../api/">API `
    + `reference</a> beside them.</p>\n${sections}\n</body></html>\n`;
}

/**
 * The running dev server's address (packages/kerne-gui/bin/viewer.ts): on the LAN, by the host's `.local` name where
 * it has one, so the PDFs' links work on phones and tablets too; else on this host. With none running, the default's.
 */
async function devServer(): Promise<string> {
  let s: { url: string; lan: boolean; https: string; port: number };
  try {
    s = JSON.parse(fs.readFileSync(path.join(repo, 'packages/kerne-gui/.run/server.json'), 'utf8'));
  } catch {
    return 'http://localhost:5180/';
  }
  const name = s.lan ? await lanName() : undefined;
  return name ? `${s.https === 'none' ? 'http' : 'https'}://${name}:${s.port}/` : s.url;
}

if (import.meta.main) {
  const { values: o } = parseArgs({ options: { out: { type: 'string' }, site: { type: 'string' } } });
  const out = path.resolve(o.out ?? path.join(repo, 'workdir/docs-pdf'));
  const site = (o.site ?? await devServer()).replace(/\/?$/, '/');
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
      '--input', `site=${site}`,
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
