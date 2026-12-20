// The mcad-step dataset (https://huggingface.co/datasets/ncotb/mcad-step): the demo and test models we host, each a
// .stpZ whose STEP header carries its provenance and license in a comment, with the dataset's README (its card),
// LICENSE, ATTRIBUTION.md, onshape_model_attribution.md and LICENSES/ beside them.
//
//   node scripts/mcad-step.ts prepare <table.tsv> <licenses-dir> <out-dir>
//
// The table (tab-separated, a header row) has a row per model: `name`, `files` (space-separated paths from the
// repository's root; several for one model's exports in several APs, each then named by its file), `title`,
// `author_name`, `author_onshape_user`, `source_url`, `created`, `license_tab`, `license`, `license_file` (a file in
// <licenses-dir>, copied to LICENSES/), `checked_at`, `include` (`yes` to publish), `trademark` (the owner of a
// trademark the model shows, for its notice), `notes` and the screening columns, which the dataset doesn't repeat.
// A row with `include` other than `yes`, or a required field empty, is left out and listed.
//
// Each model's STEP is unchanged but for the comment, inserted after `HEADER;` (a comment of ours from an earlier
// run replaced): checked byte for byte, and by parsing both, header and instance index alike. gzip at level 9 with
// no name or time, so the same source gives the same bytes. SHA256SUMS lists the models' hashes (`shasum -c`'s
// format: what test_corpus/demos/pull.sh fetches by). A file is written only when its bytes change; prints what it
// wrote.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { StepFile } from '../packages/step-parser/src/index.ts';

export const ROOT = path.join(import.meta.dirname, '..');
export const DATASET = 'ncotb/mcad-step';
export const DATASET_URL = `https://huggingface.co/datasets/${DATASET}`;
export const ISSUES_URL = 'https://github.com/ncotb/kerne/issues';
/** The first line of our comment in a STEP header: what marks it as ours. */
const MARK = '/* mcad-step:';

export type Row = Record<string, string>;

const REQUIRED = ['name', 'files', 'title', 'author_name', 'source_url', 'license', 'license_file', 'checked_at'];

/** The table's rows, by its header's column names; throws on a row with the wrong number of fields. */
export function parseTable(text: string): Row[] {
  const lines = text.split(/\r?\n/).filter((l) => l !== '');
  const head = lines[0]?.split('\t').map(unquote) ?? [];
  const twice = head.find((h, i) => head.indexOf(h) !== i);
  if (twice !== undefined) throw new Error(`the header names ${twice} twice`);
  return lines.slice(1).map((l, i) => {
    const f = l.split('\t');
    if (f.length !== head.length) throw new Error(`row ${i + 2}: ${f.length} fields, the header has ${head.length}`);
    return Object.fromEntries(head.map((h, j) => [h, unquote(f[j]!)]));
  });
}

/** A field as a spreadsheet saves it: one holding a comma or quote in quotes, its quotes doubled. */
export function unquote(field: string): string {
  const s = field.trim();
  return /^"[^]*"$/.test(s) && s.length > 1 ? s.slice(1, -1).replace(/""/g, '"').trim() : s;
}

/** Why a row isn't published (empty: it is). */
export function notReady(r: Row): string[] {
  const why = REQUIRED.filter((k) => !r[k]).map((k) => `no ${k}`);
  if (r.include !== 'yes') why.unshift(`include is '${r.include ?? ''}'`);
  return why;
}

/** The dataset's names for a row's files: the row's name for one file, each file's own name for several. */
export function outputNames(r: Row): { source: string; out: string }[] {
  const files = r.files!.split(/\s+/).filter(Boolean);
  const base = (f: string) => path.basename(f).replace(/\.(stp|step|p21|stpz)$/i, '');
  return files.map((f) => ({ source: f, out: `${files.length === 1 ? r.name : base(f)}.stpZ` }));
}

/** Whether a row came from Onshape (its source is a document there). */
export const fromOnshape = (r: Row) => /^https:\/\/cad\.onshape\.com\//.test(r.source_url ?? '') ||
  r.license_file === 'Onshape-Public-Document.txt';

/** The license status line, for an Onshape model: the LICENSE tab as found, and when. */
function status(r: Row): string | undefined {
  if (!fromOnshape(r)) return undefined;
  const tab = r.license_tab && r.license_tab !== 'none' ? `LICENSE tab: ${r.license_tab}` : 'no LICENSE tab';
  return `Onshape Public Document; ${tab} (checked ${r.checked_at})`;
}

/** The comment for a row's files, with the line ending given; throws on text a STEP comment can't hold. */
export function provenanceBlock(r: Row, eol: string): string {
  const lines = [
    `${MARK} ${DATASET_URL}`,
    `Title: ${r.title}`,
    `Author: ${r.author_name}${r.author_onshape_user ? ` (Onshape user ${r.author_onshape_user})` : ''}`,
    `Source: ${r.source_url}`,
    `License: ${r.license} (the text: LICENSES/${r.license_file} in the dataset)`,
  ];
  const s = status(r);
  if (s) lines.push(`License status: ${s}`);
  if (r.trademark) {
    lines.push(`Trademarks: ${r.trademark} is a trademark of its owner; this model is included for research, ` +
      'with no affiliation or endorsement');
  }
  // The CERN OHL (3.4 b) wants a modification's date beside its description: the day it was checked and prepared.
  const when = /^CERN-OHL/.test(r.license ?? '') ? `on ${r.checked_at!.slice(0, 10)}, ` : '';
  lines.push(`Changes: ${when}this comment added; otherwise the file as published, gzip-compressed`);
  lines.push(`Takedown requests: ${ISSUES_URL}`);
  const text = lines.map((l, i) => (i === 0 ? l : ` * ${l}`)).join(eol) + `${eol} */`;
  const bad = /[^\x20-\x7e\r\n]/.exec(text);
  if (bad) {
    throw new Error(`${r.name}: a character a STEP comment here can't hold: U+${bad[0].codePointAt(0)!.toString(16)}`);
  }
  if (text.slice(2, -2).includes('*/')) throw new Error(`${r.name}: "*/" in the provenance`);
  return text;
}

const latin1 = (b: Uint8Array) => Buffer.from(b.buffer, b.byteOffset, b.byteLength).toString('latin1');

/** The line ending a STEP file uses (CRLF if its start has one). */
export const eolOf = (b: Uint8Array) => (/\r\n/.test(latin1(b.subarray(0, 4096))) ? '\r\n' : '\n');

/** A STEP file's bytes with the block after `HEADER;` (and an earlier block of ours removed). */
export function withProvenance(bytes: Uint8Array, block: string): Uint8Array {
  let text = latin1(bytes);
  const at = text.indexOf('HEADER;');
  if (at < 0 || at > 4096) throw new Error('no HEADER; at the start of the file');
  const eol = eolOf(bytes);
  let pos = at + 'HEADER;'.length;
  if (!text.startsWith(eol, pos)) text = text.slice(0, pos) + eol + text.slice(pos);
  pos += eol.length;
  if (text.startsWith(MARK, pos)) {
    const end = text.indexOf('*/', pos) + 2;
    text = text.slice(0, pos) + text.slice(text.startsWith(eol, end) ? end + eol.length : end);
  }
  return new Uint8Array(Buffer.from(text.slice(0, pos) + block + eol + text.slice(pos), 'latin1'));
}

/** A file's text without our comment, and with a line break after `HEADER;`: what must not change. */
export function untouched(b: Uint8Array): string {
  const text = latin1(b), at = text.indexOf('HEADER;') + 'HEADER;'.length;
  let rest = text.slice(at).replace(/^\r?\n/, '');
  if (rest.startsWith(MARK)) rest = rest.slice(rest.indexOf('*/') + 2).replace(/^\r?\n/, '');
  return `${text.slice(0, at)}\n${rest}`;
}

/** Throws unless two files parse alike (header, instances) and are the same but for our comment. */
export function checkSame(a: Uint8Array, b: Uint8Array, name: string): void {
  const fa = new StepFile(a), fb = new StepFile(b);
  const same = (x: unknown, y: unknown) => JSON.stringify(x) === JSON.stringify(y);
  if (!same(fa.header, fb.header)) throw new Error(`${name}: the header parses differently`);
  if (fa.index.count !== fb.index.count) {
    throw new Error(`${name}: ${fa.index.count} instances became ${fb.index.count}`);
  }
  if (untouched(a) !== untouched(b)) throw new Error(`${name}: more than the comment changed`);
}

export const gzip = (b: Uint8Array) => new Uint8Array(zlib.gzipSync(b, { level: 9 }));

/** A source file's bytes, gunzipped if it's compressed. */
export function readSource(file: string): Uint8Array {
  const b = fs.readFileSync(file);
  return new Uint8Array(b[0] === 0x1f && b[1] === 0x8b ? zlib.gunzipSync(b) : b);
}

const md = (s: string) => s.replace(/\|/g, '\\|');
/** A row's files as code spans, `<br>`-joined, with a prefix. */
const filesOf = (r: Row, dir = '') => outputNames(r).map((o) => `\`${dir}${o.out}\``).join('<br>');

export function attributionMd(rows: Row[]): string {
  const lines = [`# Attribution

Every model in [${DATASET}](${DATASET_URL}): its files, author, source and license. Each file's STEP header repeats this in a comment. License texts are in \`LICENSES/\`.

| Files | Title | Author | Source | License |
|---|---|---|---|---|`];
  for (const r of rows) {
    lines.push(`| ${filesOf(r, 'models/')} | ${md(r.title!)} | ${md(r.author_name!)} | [source](${r.source_url}) | ` +
      `[${md(r.license!)}](LICENSES/${r.license_file}) |`);
  }
  const marks = rows.filter((r) => r.trademark);
  if (marks.length) {
    lines.push(`
## Trademarks

These models show products whose names are trademarks of their owners. They are included for research, with no affiliation with or endorsement by the owners:
`);
    for (const r of marks) lines.push(`- ${md(r.title!)} (${filesOf(r).replace(/<br>/g, ', ')}): ${md(r.trademark!)}`);
  }
  lines.push(`
## Takedown requests

If you hold rights in a model here and want it removed, open an issue at ${ISSUES_URL} naming the file and the grounds.
`);
  return lines.join('\n');
}

export function onshapeMd(rows: Row[]): string {
  const on = rows.filter(fromOnshape);
  const lines = [`# Onshape models

Models exported from public Onshape documents. Each was checked before export: for a LICENSE tab (none means the Onshape Terms of Use grant applies, \`LICENSES/Onshape-Public-Document.txt\`; a tab must allow public redistribution), for imported vendor subassemblies, and, for documents created before 2018-08-07, for legacy license notes.

| File | Onshape document | Author | License status |
|---|---|---|---|`];
  for (const r of on) {
    const who = [r.author_name, r.author_onshape_user && `Onshape user ${r.author_onshape_user}`].filter(Boolean)
      .join(', ');
    lines.push(`| ${filesOf(r)} | ${r.source_url} | ${md(who)} | ${md(status(r)!)} |`);
  }
  const tabs = on.filter((r) => r.license_tab && r.license_tab !== 'none');
  lines.push('', '## Documents with a LICENSE tab of their own', '');
  if (!tabs.length) lines.push('None.');
  else {
    lines.push('| File | Onshape document | Its LICENSE tab |', '|---|---|---|');
    for (const r of tabs) lines.push(`| ${filesOf(r)} | ${r.source_url} | ${md(r.license_tab!)} |`);
  }
  lines.push('');
  return lines.join('\n');
}

export function licenseText(): string {
  return `The files in ${DATASET} are under different licenses, each file's its own.

ATTRIBUTION.md lists every model with its author, source and license, and each
model's STEP header repeats them in a comment. The license texts are in
LICENSES/. onshape_model_attribution.md records the models exported from public
Onshape documents and how their licenses were checked.

Takedown requests: open an issue at ${ISSUES_URL} naming
the file and the grounds.
`;
}

export function readmeMd(rows: Row[]): string {
  const files = rows.flatMap(outputNames).length;
  return `---
license: other
license_name: per-file-licenses
license_link: LICENSE
pretty_name: MCAD STEP models
viewer: false
tags:
- cad
- step
- mechanical-engineering
- 3d
size_categories:
- n<1K
---

# MCAD STEP models

Mechanical CAD models in STEP (ISO 10303-21), gzip-compressed (\`.stpZ\`), for demonstrating and testing CAD software: the demo models of the [kerne](https://github.com/ncotb/kerne) viewer and test inputs for its tessellation and other kernel operations. ${files} files under \`models/\`.

## Licenses

Each file has its own license: [ATTRIBUTION.md](ATTRIBUTION.md) lists every model's author, source and license, each file's STEP header repeats them in a comment, and the license texts are in \`LICENSES/\`. Models from public Onshape documents: [onshape_model_attribution.md](onshape_model_attribution.md).

## Catalog

\`catalog.json\` lists the models with each file's size, SHA-256, schema, parts, faces, extent and triangles at three meshing levels, as kerne reads them; \`previews/\` has a picture of each model on a transparent background, and a thumbnail. kerne's \`scripts/mcad-catalog.ts\` makes both.

## Downloading

Any file by URL, no account needed: \`https://huggingface.co/datasets/${DATASET}/resolve/main/models/<file>\` (CORS allowed, so a web page can fetch it). Everything: \`hf download ${DATASET} --repo-type dataset --local-dir mcad-step\`.

## Takedown requests

If you hold rights in a model here and want it removed, open an issue at ${ISSUES_URL} naming the file and the grounds.
`;
}

/** Writes a file if its bytes differ; whether it did. */
function put(file: string, data: Uint8Array | string): boolean {
  const b = typeof data === 'string' ? Buffer.from(data) : Buffer.from(data);
  if (fs.existsSync(file) && fs.readFileSync(file).equals(b)) return false;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, b);
  return true;
}

export interface Prepared {
  written: string[];
  skipped: { name: string; why: string[] }[];
}

/** Prepares the dataset's files in `out` from the table; what it wrote (from `out`) and what it left out. */
export function prepare(table: string, licenses: string, out: string, root = ROOT): Prepared {
  const rows = parseTable(fs.readFileSync(table, 'utf8'));
  const res: Prepared = { written: [], skipped: [] };
  const ready = rows.filter((r) => {
    const why = notReady(r);
    if (why.length) res.skipped.push({ name: r.name ?? '?', why });
    return !why.length;
  });
  const seen = new Map<string, string>();
  const sums: string[] = [];
  for (const r of ready) {
    if (!fs.existsSync(path.join(licenses, r.license_file!))) {
      throw new Error(`${r.name}: no ${r.license_file} in ${licenses}`);
    }
    for (const { source, out: name } of outputNames(r)) {
      const other = seen.get(name);
      if (other) throw new Error(`models/${name}: from both ${other} and ${r.name}`);
      seen.set(name, r.name!);
      const src = readSource(path.join(root, source));
      const step = withProvenance(src, provenanceBlock(r, eolOf(src)));
      checkSame(src, step, name);
      const z = gzip(step);
      sums.push(`${createHash('sha256').update(z).digest('hex')}  models/${name}`);
      if (put(path.join(out, 'models', name), z)) res.written.push(`models/${name}`);
    }
  }
  sums.sort((a, b) => (a.slice(66) < b.slice(66) ? -1 : 1));
  for (const f of new Set(ready.map((r) => r.license_file!))) {
    if (put(path.join(out, 'LICENSES', f), fs.readFileSync(path.join(licenses, f)))) res.written.push(`LICENSES/${f}`);
  }
  const docs: [string, string][] = [['README.md', readmeMd(ready)], ['LICENSE', licenseText()],
    ['ATTRIBUTION.md', attributionMd(ready)], ['onshape_model_attribution.md', onshapeMd(ready)],
    ['SHA256SUMS', sums.map((l) => `${l}\n`).join('')]];
  for (const [f, text] of docs) if (put(path.join(out, f), text)) res.written.push(f);
  return res;
}

if (import.meta.main) {
  const [cmd, table, licenses, out] = process.argv.slice(2);
  if (cmd !== 'prepare' || !table || !licenses || !out) {
    console.error('usage: node scripts/mcad-step.ts prepare <table.tsv> <licenses-dir> <out-dir>');
    process.exit(2);
  }
  const r = prepare(table, licenses, out);
  for (const f of r.written) console.log(`wrote ${f}`);
  for (const s of r.skipped) console.log(`left out ${s.name}: ${s.why.join(', ')}`);
}
