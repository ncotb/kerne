// Brings the mcad-step dataset (scripts/mcad-step.ts) up to date with the STEP files put in test_corpus/demos/: a new
// export of a model the dataset has, or a model it hasn't. Then prepares, catalogs and uploads as
// scripts/mcad-upload.ts does, and once the host has it all, puts the published .stpZ in their place.
//
//   node scripts/mcad-sync.ts [--upload] [--no-previews] [--table <tsv>] [--licenses <dir>] [--dataset <dir>]
//
// Defaults: the table workdir/models.tsv, the licenses workdir/demo-corpus/licenses, the dataset workdir/mcad-step
// (fetched from the host where it has no catalog.json, so the catalog's entries and pictures are reused).
//
// A STEP file in test_corpus/demos/ (.step, .stp or .p21; not .stpZ) is matched to the table by the
// dataset's name for it (mcad-step.ts's outputNames: `<name>.stpZ`, or each file's own for a model in several APs):
//   - one the table has whose STEP differs (but for our comment) is an update: the run publishes the new file in its
//     place;
//   - one the table has with the same STEP is left alone;
//   - one it hasn't is a new model: a row is added to the table, its files the new ones (`<name>-ap203`, `-ap214` and
//     `-ap242` one row, `<name>`), and its other fields left for you to fill in (title, author, source, license,
//     checked_at, `include` yes); it's published once they are.
// The run uploads only with --upload (else it says what it would upload). Once the host has every file, each row's file
// in test_corpus/demos/ that isn't a .stpZ is replaced in the table by the dataset's .stpZ, which is written there (as
// test_corpus/demos/pull.sh would fetch it), with .SHA256SUMS and ATTRIBUTION.md; the STEP files themselves are left
// for you to remove.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { type Catalog } from './mcad-catalog.ts';
import { DATASET_URL, notReady, outputNames, parseTable, readSource, ROOT, type Row, untouched, unquote }
  from './mcad-step.ts';
import { publish, remoteFiles } from './mcad-upload.ts';

/** The demos' directory, from the repository's root. */
export const DEMOS = 'test_corpus/demos';
const STEP = /\.(step|stp|p21)$/i;
/** A model's file named for its schema: one row for the model's files in several APs. */
const AP = /-ap(203|214|242)$/i;

/** What the STEP files in the demos' directory are to the table. */
export interface SourcePlan {
  /** A row's file to replace by a new one: the row, the file as the table has it, and the new one. */
  updated: { name: string; file: string; source: string }[];
  /** New files the table has the same STEP for. */
  same: string[];
  /** New models: the row to add, its files. */
  added: { name: string; files: string[] }[];
  /** Files the run can't place, and why. */
  refused: { source: string; why: string }[];
}

/** The STEP files in a directory, by their paths from the repository's root, sorted. */
export function findSources(dir = DEMOS, root = ROOT): string[] {
  return fs.readdirSync(path.join(root, dir), { withFileTypes: true }).filter((e) => e.isFile() && STEP.test(e.name))
    .map((e) => `${dir}/${e.name}`).sort();
}

/** A file's base name without its STEP or .stpZ extension. */
const baseOf = (f: string) => path.basename(f).replace(STEP, '').replace(/\.stpz$/i, '');

/** What each source is to the table's rows; `read` a file's STEP (paths from the repository's root). */
export function sourcePlan(rows: Row[], sources: string[], read: (file: string) => Uint8Array): SourcePlan {
  const plan: SourcePlan = { updated: [], same: [], added: [], refused: [] };
  const byOut = new Map<string, { name: string; file: string }>();
  const files = new Set<string>();
  for (const r of rows) {
    if (!r.name || !r.files) continue;
    for (const o of outputNames(r)) {
      byOut.set(baseOf(o.out), { name: r.name, file: o.source });
      files.add(o.source);
    }
  }
  const fresh = new Map<string, string[]>();
  for (const source of sources) {
    // (A file a row already names, a new model's row filled in: published as the row is.)
    if (files.has(source)) continue;
    const had = byOut.get(baseOf(source));
    if (!had) {
      const name = baseOf(source).replace(AP, '');
      fresh.set(name, [...fresh.get(name) ?? [], source]);
      continue;
    }
    let old: Uint8Array;
    try {
      old = read(had.file);
    } catch {
      plan.refused.push({ source, why: `${had.name}'s ${had.file} isn't here to compare with (pull.sh fetches it)` });
      continue;
    }
    if (untouched(read(source)) === untouched(old)) plan.same.push(source);
    else plan.updated.push({ name: had.name, file: had.file, source });
  }
  const names = new Set(rows.map((r) => r.name));
  for (const [name, list] of fresh) {
    // (A model in one file takes the file's name; outputNames names it by the row.)
    const single = list.length === 1 && !AP.test(baseOf(list[0]!));
    if (!single && list.some((f) => !AP.test(baseOf(f)))) {
      for (const source of list) plan.refused.push({ source, why: `${name}: files named both with and without an AP` });
    } else if (names.has(name)) {
      for (const source of list) plan.refused.push({ source, why: `the table has a row ${name} that doesn't name it` });
    } else plan.added.push({ name, files: list });
  }
  return plan;
}

/** A field as a spreadsheet saves it: quoted, its quotes doubled, where it holds a quote; refuses a tab or newline. */
function field(s: string): string {
  if (/[\t\r\n]/.test(s)) throw new Error(`a tab or line break in a field: ${JSON.stringify(s)}`);
  return /"/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/**
 * The table's text with rows' `files` replaced (by row name) and rows added (their fields by the header's names, the
 * rest empty); the other rows, and the text's line endings, as they were.
 */
export function editTable(text: string, files: Map<string, string>, added: Row[] = []): string {
  const eol = /\r\n/.test(text) ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const head = lines[0]!.split('\t').map(unquote);
  const at = (k: string) => {
    const i = head.indexOf(k);
    if (i < 0) throw new Error(`the table has no ${k} column`);
    return i;
  };
  const nameAt = at('name'), filesAt = at('files');
  const out = lines.map((l, i) => {
    if (i === 0 || l === '') return l;
    const f = l.split('\t');
    const to = files.get(unquote(f[nameAt] ?? ''));
    if (to === undefined) return l;
    f[filesAt] = field(to);
    return f.join('\t');
  });
  while (out.length && out[out.length - 1] === '') out.pop();
  for (const r of added) out.push(head.map((h) => field(r[h] ?? '')).join('\t'));
  return out.join(eol) + eol;
}

/** The table's rows with each update's file put in place of the one it updates. */
export function withUpdates(text: string, updated: SourcePlan['updated']): string {
  const rows = parseTable(text);
  const files = new Map<string, string>();
  for (const u of updated) {
    const r = rows.find((x) => x.name === u.name)!;
    const now = (files.get(u.name) ?? r.files!).split(/\s+/).filter(Boolean);
    files.set(u.name, now.map((f) => (f === u.file ? u.source : f)).join(' '));
  }
  return editTable(text, files);
}

/** The published rows' files that are a STEP in the demos' directory: the dataset's .stpZ to take their place. */
export function toPublished(rows: Row[], demos = DEMOS): { name: string; source: string; out: string }[] {
  return rows.filter((r) => !notReady(r).length).flatMap((r) => outputNames(r)
    .filter((o) => path.dirname(o.source) === demos && STEP.test(o.source)).map((o) => ({ name: r.name!, ...o })));
}

/** Fetches the host's catalog.json and pictures into `dir`, where it has no catalog.json. */
async function seed(dir: string, say: (l: string) => void): Promise<void> {
  if (fs.existsSync(path.join(dir, 'catalog.json'))) return;
  const want = (await remoteFiles()).map((f) => f.path)
    .filter((p) => p === 'catalog.json' || p.startsWith('previews/'));
  for (const p of want) {
    const r = await fetch(`${DATASET_URL}/resolve/main/${p.split('/').map(encodeURIComponent).join('/')}`);
    if (!r.ok) throw new Error(`${p}: ${r.status}`);
    fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
    fs.writeFileSync(path.join(dir, p), new Uint8Array(await r.arrayBuffer()));
  }
  const c = JSON.parse(fs.readFileSync(path.join(dir, 'catalog.json'), 'utf8')) as Catalog;
  say(`fetched the host's catalog (${c.models.length} models) and ${want.length - 1} pictures into ${dir}`);
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const opt = (k: string, d: string) => {
    const i = args.indexOf(k);
    return i < 0 ? d : args.splice(i, 2)[1] ?? '';
  };
  const table = path.resolve(opt('--table', path.join(ROOT, 'workdir/models.tsv')));
  const licenses = path.resolve(opt('--licenses', path.join(ROOT, 'workdir/demo-corpus/licenses')));
  const dir = path.resolve(opt('--dataset', path.join(ROOT, 'workdir/mcad-step')));
  const unknown = args.filter((a) => a !== '--upload' && a !== '--no-previews');
  if (unknown.length || !table || !licenses || !dir) {
    console.error('usage: node scripts/mcad-sync.ts [--upload] [--no-previews] [--table <tsv>] [--licenses <dir>] ' +
      '[--dataset <dir>]');
    process.exit(2);
  }
  const say = (l: string) => console.log(l);
  const read = (f: string) => readSource(path.join(ROOT, f));
  let text = fs.readFileSync(table, 'utf8');
  const plan = sourcePlan(parseTable(text), findSources(), read);
  for (const u of plan.updated) say(`update ${u.name}: ${u.file} by ${u.source}`);
  for (const s of plan.same) say(`same as the dataset's: ${s}`);
  for (const r of plan.refused) say(`left alone ${r.source}: ${r.why}`);
  if (plan.added.length) {
    text = editTable(text, new Map(), plan.added.map((a) => ({ name: a.name, files: a.files.join(' ') })));
    fs.writeFileSync(table, text);
    for (const a of plan.added) {
      say(`new model ${a.name} (${a.files.join(', ')}): a row added to ${table}; fill in its title, author_name, ` +
        'source_url, license, license_file, checked_at (and the rest you know), include yes, then run this again');
    }
  }
  fs.mkdirSync(dir, { recursive: true });
  await seed(dir, say);
  // (The table as published: the updates' files in place of the ones they update. The table itself keeps the .stpZ.)
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mcad-sync-'));
  try {
    const work = path.join(tmp, 'models.tsv');
    fs.writeFileSync(work, withUpdates(text, plan.updated));
    const { current } = await publish(work, licenses, dir, { upload: args.includes('--upload'),
      previews: !args.includes('--no-previews'), say });
    const swap = toPublished(parseTable(fs.readFileSync(work, 'utf8')));
    const sources = new Set([...plan.updated.map((u) => u.source), ...swap.map((s) => s.source)]);
    if (!current) {
      if (sources.size) say(`(once uploaded, ${[...sources].join(', ')} give way to their .stpZ)`);
    } else {
      for (const s of swap) fs.copyFileSync(path.join(dir, 'models', s.out), path.join(ROOT, DEMOS, s.out));
      fs.copyFileSync(path.join(dir, 'SHA256SUMS'), path.join(ROOT, DEMOS, '.SHA256SUMS'));
      fs.copyFileSync(path.join(dir, 'ATTRIBUTION.md'), path.join(ROOT, DEMOS, 'ATTRIBUTION.md'));
      const files = new Map<string, string>();
      for (const r of parseTable(text)) {
        const to = outputNames(r).map((o) => (swap.some((s) => s.name === r.name && s.source === o.source)
          ? `${DEMOS}/${o.out}` : o.source));
        if (to.join(' ') !== outputNames(r).map((o) => o.source).join(' ')) files.set(r.name!, to.join(' '));
      }
      if (files.size) fs.writeFileSync(table, editTable(text, files));
      for (const s of swap) say(`${DEMOS}/${s.out}: as published, in the table for ${s.source}`);
      for (const s of sources) say(`${s}: published; yours to remove`);
      const listed = fs.readFileSync(path.join(ROOT, 'test_corpus/demos.txt'), 'utf8');
      for (const s of swap) {
        if (!listed.includes(`/${s.out}`)) say(`${s.out}: not in test_corpus/demos.txt (the corpus checks' list)`);
      }
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
