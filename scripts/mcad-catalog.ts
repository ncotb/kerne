// The mcad-step dataset's catalog (scripts/mcad-step.ts prepares the dataset): catalog.json, which the viewer's demo
// picker reads, and previews/, a picture of each model on a transparent background (so it suits light and dark
// pages) and a small one for lists.
//
//   node scripts/mcad-catalog.ts [--no-previews] <table.tsv> <dataset-dir>
//
// A model (a row of the table, published: mcad-step.ts's notReady) is an entry, its files (several for one model in
// several APs) each with its size, gzipped and not, SHA-256, schema and what kerne makes of it:
//   - by the importer (unhealed): its B-rep parts, distinct and placed, their faces, the length unit written, the
//     model's bounding sphere (the importer's estimate: bounds.ts);
//   - by stepconv at each profile (coarse, medium, fine), meshed as the viewer meshes it (tess-kerne, SMLib its
//     fallback, healed, the rendering target): its triangles, placed; its errors and warnings; at medium the
//     tessellation's seconds, on the host `host` names (node scripts/host.ts's line).
// An entry is `disabled` when the table's optional column `disabled` says yes: still in the dataset, but the viewer
// doesn't offer it. The preview is the model's first file in the light theme's colours (`kerne-gui shot
// --background transparent`, iso, then trimmed and scaled by ImageMagick, its metadata stripped). An entry is
// computed again only when its file's SHA-256 or VERSION changes; a preview only when missing or its model's first
// file changed. Prints what it did. Needs kerne-occt's and kerne-smlib's modules built, Chrome and `magick`.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { partInstances } from '../packages/cad-scene/src/index.ts';
import { main } from '../packages/kerne-gui/bin/viewer.ts';
import { importStep } from '../packages/step-import/src/index.ts';
import { DATASET, notReady, outputNames, parseTable, ROOT, type Row } from './mcad-step.ts';

/** What's computed for a file: bumped when that changes, so every entry is computed again. */
export const VERSION = 1;
export const PROFILES = ['coarse', 'medium', 'fine'] as const;
/** The preview's height and the thumbnail's, in pixels. */
export const PREVIEW_HEIGHT = 400;
export const THUMB_HEIGHT = 96;
/** The dev server's port for the previews: its own, so a server already running elsewhere isn't reused. */
const SHOT_PORT = 5197;
/** How long a model may take in the page: some heal for over ten minutes. */
const SHOT_TIMEOUT_S = 3600;

export interface FileStats {
  path: string;
  /** Bytes as hosted (gzipped) and its STEP's. */
  size: number;
  stepSize: number;
  sha256: string;
  schema: string;
  /** The length unit written, in mm (1 millimetres, 25.4 inches). */
  unitMm: number;
  parts: number;
  placed: number;
  faces: number;
  /** The bounding sphere's centre and radius, mm. */
  sphere?: { centre: number[]; radius: number };
  triangles: Record<(typeof PROFILES)[number], number>;
  errors: number;
  warnings: number;
  /** stepconv's tessellation at medium, seconds (on the catalog's host). */
  meshSeconds: number;
}

export interface Entry {
  name: string;
  title: string;
  author: string;
  source: string;
  license: string;
  licenseFile: string;
  trademark?: string;
  /** Not offered by the viewer's picker (the table's `disabled` column yes). */
  disabled: boolean;
  files: FileStats[];
  preview: string;
  thumbnail: string;
}

export interface Catalog {
  dataset: string;
  version: number;
  host: string;
  models: Entry[];
}

/** stepconv's summary of a run, from its output: triangles placed, errors and warnings, tessellation seconds. */
export function stepconvSummary(text: string): { triangles: number; errors: number; warnings: number;
  seconds: number } {
  const t = /; (\d+) triangles;/.exec(text), d = /^(\d+) errors?, (\d+) warnings?/m.exec(text);
  const s = /tessellation ([\d.]+) s/.exec(text);
  if (!t || !d || !s) throw new Error(`stepconv's summary not found in: ${text.slice(0, 400)}`);
  return { triangles: Number(t[1]), errors: Number(d[1]), warnings: Number(d[2]), seconds: Number(s[1]) };
}

/** The importer's view of a file: schema, unit, parts, placements, faces, bounding sphere. */
export async function structure(step: Uint8Array): Promise<Pick<FileStats, 'schema' | 'unitMm' | 'parts' | 'placed' |
  'faces' | 'sphere'>> {
  const { scene } = await importStep(step, { heal: { heal: false } });
  const brep = scene.parts.flatMap((p, i) => (p.brep ? [i] : []));
  const placed = [...partInstances(scene)].filter((p) => scene.parts[p.part]?.brep).length;
  const faces = brep.reduce((n, i) => n + scene.parts[i]!.brep!.model.face.id.length, 0);
  const schemas = scene.properties.schemas;
  const b = scene.bounds;
  return { schema: typeof schemas === 'string' ? schemas.replace(/\s*\{[^}]*\}/g, '') : '',
    unitMm: scene.sourceUnit ?? 1, parts: brep.length, placed, faces,
    ...(b && Number.isFinite(b.radius) ? { sphere: { centre: [...b.center].map(round), radius: round(b.radius) } }
      : {}) };
}

const round = (x: number) => Math.round(x * 1000) / 1000;
const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

/** A file's stats, stepconv run at each profile on it. */
async function fileStats(dataset: string, rel: string, tmp: string): Promise<FileStats> {
  const file = path.join(dataset, rel);
  const gz = fs.readFileSync(file), step = new Uint8Array(zlib.gunzipSync(gz));
  const s = await structure(step);
  const triangles = {} as FileStats['triangles'];
  let errors = 0, warnings = 0, meshSeconds = 0;
  for (const p of PROFILES) {
    // (Its summary on standard error.)
    const run = spawnSync(process.execPath, ['--max-old-space-size=12000',
      path.join(ROOT, 'packages/kerne-cli/bin/stepconv.ts'), `--${p}`, '--target', 'rendering', file, '-o',
      path.join(tmp, 'm.glb')], { encoding: 'utf8', maxBuffer: 256 << 20 });
    if (run.status !== 0 && run.status !== 4) throw new Error(`stepconv ${rel} --${p}: exit ${run.status}: ` +
      `${run.stderr.slice(-400)}`);
    const r = stepconvSummary(run.stdout + run.stderr);
    triangles[p] = r.triangles;
    if (p === 'medium') [errors, warnings, meshSeconds] = [r.errors, r.warnings, r.seconds];
  }
  return { path: rel, size: gz.length, stepSize: step.length, sha256: sha256(gz), ...s, triangles, errors, warnings,
    meshSeconds };
}

/**
 * The model's preview and thumbnail from its first file, written beside the catalog: `kerne-gui shot` with a dev
 * server of its own (`runDir`, its record, apart from the one kerne-gui keeps), serving the dataset.
 */
async function previews(dataset: string, e: Entry, tmp: string, runDir: string): Promise<void> {
  const shot = path.join(tmp, 'shot.png');
  const said: string[] = [];
  const code = await main(['shot', path.join(dataset, e.files[0]!.path), '-o', shot, '--size', '1200x1200',
    '--view', 'iso', '--theme', 'light', '--background', 'transparent', '--content-root', dataset, '--port',
    String(SHOT_PORT), '--timeout', String(SHOT_TIMEOUT_S)],
  { out: (t) => said.push(t), err: (t) => said.push(t), runDir });
  if (code !== 0) throw new Error(`kerne-gui shot ${e.files[0]!.path}: exit ${code}: ${said.join('')}`);
  fs.mkdirSync(path.join(dataset, 'previews'), { recursive: true });
  for (const [out, h] of [[e.preview, PREVIEW_HEIGHT], [e.thumbnail, THUMB_HEIGHT]] as const) {
    execFileSync('magick', [shot, '-trim', '+repage', '-resize', `x${h}`, '-strip', '-define',
      'png:exclude-chunks=date,time', path.join(dataset, out)]);
  }
}

/** The catalog's text: an entry per line group, ASCII (non-ASCII escaped). */
export function catalogText(c: Catalog): string {
  return JSON.stringify(c, null, 1).replace(/[\u0080-\uffff]/g,
    (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`) + '\n';
}

/** Computes what's out of date and writes catalog.json and the previews; what it did, a line each. */
export async function updateCatalog(table: string, dataset: string, opts: { host?: string;
  previews?: boolean; say?: (line: string) => void } = {}): Promise<string[]> {
  const rows = parseTable(fs.readFileSync(table, 'utf8')).filter((r) => !notReady(r).length);
  const file = path.join(dataset, 'catalog.json');
  const old: Catalog | undefined = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : undefined;
  const known = new Map((old?.version === VERSION ? old.models : []).flatMap((m) => m.files)
    .map((f) => [f.sha256, f]));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mcad-catalog-'));
  const said: string[] = [];
  const say = (line: string) => {
    said.push(line);
    opts.say?.(line);
  };
  const models: Entry[] = [];
  let host = old?.host ?? '';
  const original = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : undefined;
  // (Written as each file is computed, the entries not reached yet as they were, so a run stopped keeps its work.)
  const save = (all: Entry[]) => fs.writeFileSync(file, catalogText({ dataset: DATASET, version: VERSION, host,
    models: all }));
  try {
    for (const r of rows) {
      const files: FileStats[] = [];
      for (const { out } of outputNames(r)) {
        const rel = `models/${out}`;
        const sha = sha256(fs.readFileSync(path.join(dataset, rel)));
        const k = known.get(sha);
        if (k) files.push({ ...k, path: rel });
        else {
          host = opts.host ?? host;
          files.push(await fileStats(dataset, rel, tmp));
          save([...models, entryOf(r, files), ...(old?.models ?? []).filter((m) => m.name !== r.name &&
            !models.some((x) => x.name === m.name))]);
          say(`computed ${rel}`);
        }
      }
      const e = entryOf(r, files);
      const before = old?.models.find((m) => m.name === e.name);
      const stale = before?.files[0]?.sha256 !== files[0]!.sha256 || !fs.existsSync(path.join(dataset, e.preview)) ||
        !fs.existsSync(path.join(dataset, e.thumbnail));
      if (stale && opts.previews !== false) {
        await previews(dataset, e, tmp, path.join(tmp, 'run'));
        say(`pictured ${e.name}`);
      }
      models.push(e);
    }
  } finally {
    if (fs.existsSync(path.join(tmp, 'run'))) await main(['stop'], { out: () => {}, err: () => {},
      runDir: path.join(tmp, 'run') });
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  const text = catalogText({ dataset: DATASET, version: VERSION, host, models });
  if (original !== text) {
    fs.writeFileSync(file, text);
    say('wrote catalog.json');
  }
  return said;
}

/** A row's entry, its files given. */
export function entryOf(r: Row, files: FileStats[]): Entry {
  return { name: r.name!, title: r.title!, author: r.author_name!, source: r.source_url!, license: r.license!,
    licenseFile: `LICENSES/${r.license_file}`, ...(r.trademark ? { trademark: r.trademark } : {}),
    disabled: /^\s*yes\s*$/i.test(r.disabled ?? ''), files,
    preview: `previews/${r.name}.png`, thumbnail: `previews/${r.name}-thumb.png` };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const noPreviews = args.includes('--no-previews');
  const [table, dataset] = args.filter((a) => a !== '--no-previews');
  if (!table || !dataset) {
    console.error('usage: node scripts/mcad-catalog.ts [--no-previews] <table.tsv> <dataset-dir>');
    process.exit(2);
  }
  const host = execFileSync(process.execPath, [path.join(ROOT, 'scripts/host.ts')], { encoding: 'utf8' })
    .split('\n')[0]!.replace(/^host: /, '');
  await updateCatalog(table, path.resolve(dataset), { host, previews: !noPreviews, say: (line) => console.log(line) });
}
