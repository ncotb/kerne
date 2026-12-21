// Updates the mcad-step dataset on Hugging Face in one run: prepares it (scripts/mcad-step.ts) into <dataset-dir>,
// updates its catalog and previews (scripts/mcad-catalog.ts), compares the files the dataset should hold with what the
// host has, and uploads what's added or changed and deletes what's gone, as one commit whose message lists them.
//
//   node scripts/mcad-upload.ts [--upload] [--no-previews] <table.tsv> <licenses-dir> <dataset-dir>
//
// Without --upload it only says what it would do (prepare and the catalog still write <dataset-dir>). The files the
// dataset holds: its documents, SHA256SUMS's models, and the catalog's license files and pictures; anything else in
// <dataset-dir> is ignored, and anything else on the host deleted (but dotfiles: HF's .gitattributes). The host's
// hashes: a file in git by its blob's SHA-1, one in LFS by its SHA-256. Uploading needs `hf` and a write token
// (`hf auth login`).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { type Catalog, updateCatalog } from './mcad-catalog.ts';
import { DATASET, prepare, ROOT } from './mcad-step.ts';

/** The documents prepare and the catalog write, beside the models. */
export const DOCS = ['README.md', 'LICENSE', 'ATTRIBUTION.md', 'onshape_model_attribution.md', 'SHA256SUMS',
  'catalog.json'];

/** A file as the host lists it (the tree API's entry). */
export interface RemoteFile {
  path: string;
  /** Its git blob's SHA-1. */
  oid: string;
  /** In LFS: its SHA-256. */
  lfs?: { oid: string };
}

export interface Plan {
  added: string[];
  changed: string[];
  removed: string[];
}

/** git's id of a blob: SHA-1 of "blob <size>\0" and the bytes. */
export function gitBlobSha1(b: Uint8Array): string {
  return createHash('sha1').update(`blob ${b.length}\0`).update(b).digest('hex');
}

/** The files the dataset in `dir` holds, by path: its documents, models, license texts and pictures. */
export function datasetFiles(dir: string): string[] {
  const sums = fs.readFileSync(path.join(dir, 'SHA256SUMS'), 'utf8');
  const models = sums.split('\n').filter(Boolean).map((l) => {
    const m = /^[0-9a-f]{64} {2}(models\/\S+)$/.exec(l);
    if (!m) throw new Error(`SHA256SUMS: not a line of shasum's: ${l}`);
    return m[1]!;
  });
  const c = JSON.parse(fs.readFileSync(path.join(dir, 'catalog.json'), 'utf8')) as Catalog;
  const files = [...DOCS, ...models, ...c.models.flatMap((m) => [m.licenseFile, m.preview, m.thumbnail])];
  for (const f of files) {
    if (!fs.existsSync(path.join(dir, f))) throw new Error(`${f}: listed but not in ${dir}`);
    // (Paths go to `hf upload` as glob patterns.)
    if (/[*?[\]{}\\]/.test(f)) throw new Error(`${f}: a glob character in its name`);
  }
  return [...new Set(files)].sort();
}

/** What to upload and delete: `local` the dataset's files with their bytes' hashes, `remote` the host's. */
export function uploadPlan(local: Map<string, { sha1: string; sha256: string }>, remote: RemoteFile[]): Plan {
  const there = new Map(remote.filter((r) => !path.basename(r.path).startsWith('.')).map((r) => [r.path, r]));
  const plan: Plan = { added: [], changed: [], removed: [] };
  for (const [p, h] of [...local].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    const r = there.get(p);
    if (!r) plan.added.push(p);
    else if (r.lfs ? r.lfs.oid !== h.sha256 : r.oid !== h.sha1) plan.changed.push(p);
  }
  plan.removed = [...there.keys()].filter((p) => !local.has(p)).sort();
  return plan;
}

/** The commit's message: a summary line, and the files a line each. */
export function commitMessage(p: Plan): { title: string; description: string } {
  const n = (k: number, what: string) => `${k} ${what}`;
  const title = [p.added.length && n(p.added.length, 'added'), p.changed.length && n(p.changed.length, 'changed'),
    p.removed.length && n(p.removed.length, 'removed')].filter(Boolean).join(', ');
  const description = [...p.added.map((f) => `added ${f}`), ...p.changed.map((f) => `changed ${f}`),
    ...p.removed.map((f) => `removed ${f}`)].join('\n');
  return { title: `Update: ${title}`, description };
}

/** `hf upload`'s arguments for a plan. */
export function hfArgs(p: Plan, dir: string, repo = DATASET): string[] {
  const m = commitMessage(p);
  return ['upload', repo, dir, '.', '--repo-type', 'dataset', ...[...p.added, ...p.changed].flatMap((f) =>
    ['--include', f]), ...p.removed.flatMap((f) => ['--delete', f]), '--commit-message', m.title,
  '--commit-description', m.description];
}

/** The host's files at `rev`, through the tree API (paged by its Link header). */
export async function remoteFiles(repo = DATASET, rev = 'main'): Promise<RemoteFile[]> {
  const out: RemoteFile[] = [];
  for (let url: string | undefined =
    `https://huggingface.co/api/datasets/${repo}/tree/${encodeURIComponent(rev)}?recursive=true`; url;) {
    const r: Response = await fetch(url);
    if (!r.ok) throw new Error(`${url}: ${r.status}`);
    const page = await r.json() as (RemoteFile & { type: string })[];
    for (const e of page) {
      if (e.type === 'file') out.push({ path: e.path, oid: e.oid, ...(e.lfs ? { lfs: { oid: e.lfs.oid } } : {}) });
    }
    url = /<([^>]+)>;\s*rel="next"/.exec(r.headers.get('link') ?? '')?.[1];
  }
  return out;
}

/**
 * Prepares the dataset in `dir` from the table, updates its catalog, and compares it with the host's files: what it
 * found to add, change and remove, and whether it uploaded them (with `upload`) or the host had them already.
 */
export async function publish(table: string, licenses: string, dir: string, opts: { upload?: boolean;
  previews?: boolean; say?: (line: string) => void } = {}): Promise<{ plan: Plan; current: boolean }> {
  const say = opts.say ?? (() => {});
  const prepared = prepare(table, licenses, dir);
  for (const f of prepared.written) say(`wrote ${f}`);
  for (const s of prepared.skipped) say(`left out ${s.name}: ${s.why.join(', ')}`);
  const host = execFileSync(process.execPath, [path.join(ROOT, 'scripts/host.ts')], { encoding: 'utf8' })
    .split('\n')[0]!.replace(/^host: /, '');
  await updateCatalog(table, dir, { host, previews: opts.previews !== false, say });
  const local = new Map(datasetFiles(dir).map((f) => {
    const b = fs.readFileSync(path.join(dir, f));
    return [f, { sha1: gitBlobSha1(b), sha256: createHash('sha256').update(b).digest('hex') }];
  }));
  const plan = uploadPlan(local, await remoteFiles());
  const m = commitMessage(plan);
  if (!m.description) {
    say(`${DATASET} is up to date`);
    return { plan, current: true };
  }
  say(`${m.title}\n${m.description}`);
  if (!opts.upload) {
    say('(not uploaded: --upload to)');
    return { plan, current: false };
  }
  execFileSync('hf', hfArgs(plan, dir), { stdio: 'inherit' });
  return { plan, current: true };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const flags = new Set(args.filter((a) => a.startsWith('--')));
  const [table, licenses, dataset] = args.filter((a) => !a.startsWith('--'));
  const unknown = [...flags].filter((f) => f !== '--upload' && f !== '--no-previews');
  if (!table || !licenses || !dataset || unknown.length) {
    console.error('usage: node scripts/mcad-upload.ts [--upload] [--no-previews] <table.tsv> <licenses-dir> ' +
      '<dataset-dir>');
    process.exit(2);
  }
  await publish(table, licenses, path.resolve(dataset), { upload: flags.has('--upload'),
    previews: !flags.has('--no-previews'), say: (l) => console.log(l) });
}
