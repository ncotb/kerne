// Healing's corpus guard, a tree against another: every file imported as users get it (importStep's defaults, so
// healed), and per B-rep part its source id, the healed model's hash and validateBrep's diagnostics counted by
// severity and code; then two such scans compared, failing where a part has a code its base scan hasn't or more of
// one (a healing change that makes models invalid shows there, whatever it changes by design).
//
// `scan <out.jsonl> [list ...]` (lists as the other checks take them; default the corpus's and the demo models'):
// one child process per file, in list order, resumable (files already in <out.jsonl> skipped; a header line first,
// HEAL_VERSION, and a scan of another version refused), no file started past BUDGET s (default 200), a child given
// what's left of LIMIT s (default 285), a file that runs out of that tried again next run, one given FILE_LIMIT s
// (default 280) and still unfinished recorded as failed. Exit 0 once every file is in, 3 while some are left.
// `compare <base.jsonl> <change.jsonl>`: the parts whose hash differs and the codes that fell are reported; exit 1
// where a code is new or grew in a part, a file failed in one scan only, a file is in one scan only or its parts
// differ. `one <file>`: one file's record on standard output (scan's child).
// Usage: node --max-old-space-size=8192 corpus_checks/heal_checks.ts scan|compare|one ...
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { type BrepData, validateBrep } from '../packages/cad-brep/src/index.ts';
import { HEAL_VERSION } from '../packages/cad-heal/src/index.ts';
import { importStep } from '../packages/step-import/src/index.ts';
import { corpusFiles, shortName } from './corpus.ts';

/** One healed B-rep part: its first source's id, its model's hash and validateBrep's diagnostics by code. */
export interface PartCheck {
  /** The part's first source id (the STEP instance), -1 where it has none. */
  source: number;
  /** The healed model's buffer's SHA-256, its first 16 hex digits. */
  hash: string;
  /** validateBrep's diagnostics on the healed model counted by `severity:code` (only those it has). */
  checks: Record<string, number>;
}

/** One file's record in a scan: its B-rep parts in the scene's order, or why it has none. */
export interface FileRecord {
  /** The file as shortName gives it (from the corpus's directory). */
  file: string;
  /** The parts, where the import finished. */
  parts?: PartCheck[];
  /** The child's signal or exit status, where it didn't finish. */
  failed?: string | number;
  /** The import's wall time (ms), healing included; reported, never compared. */
  ms?: number;
}

/** A scan's header, its first line. */
export interface ScanHeader {
  /** cad-heal's HEAL_VERSION in the tree scanned. */
  healVersion: number;
}

/** A part's record: its source, hash and checks. */
export function partCheck(model: BrepData, source: number): PartCheck {
  const checks: Record<string, number> = {};
  for (const x of validateBrep(model)) {
    const k = `${x.severity}:${x.code}`;
    checks[k] = (checks[k] ?? 0) + 1;
  }
  const hash = crypto.createHash('sha256').update(new Uint8Array(model.buffer)).digest('hex').slice(0, 16);
  return { source, hash, checks };
}

/** A file's record: imported with importStep's defaults (healed), each B-rep part's record. */
export async function fileRecord(file: string): Promise<FileRecord> {
  const t0 = performance.now();
  const { scene } = await importStep(new Uint8Array(fs.readFileSync(file)));
  const parts = scene.parts.filter((p) => p.brep).map((p) => partCheck(p.brep!.model, p.sources[0]?.id ?? -1));
  return { file: shortName(file), parts, ms: Math.round(performance.now() - t0) };
}

/** A scan's lines read back: its header and its files' records by file (a file twice: the last). */
export function readScan(text: string): { header?: ScanHeader; files: Map<string, FileRecord> } {
  const files = new Map<string, FileRecord>();
  let header: ScanHeader | undefined;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const x = JSON.parse(line) as Partial<ScanHeader & FileRecord>;
    if (x.file === undefined && typeof x.healVersion === 'number') header = { healVersion: x.healVersion };
    else if (typeof x.file === 'string') files.set(x.file, x as FileRecord);
    else throw new Error(`not a scan line: ${line.slice(0, 80)}`);
  }
  return { header, files };
}

/** A code whose count in a part differs between the scans. */
export interface CodeChange { file: string; source: number; code: string; base: number; change: number }

/** Two scans compared (compareScans). */
export interface Comparison {
  /** The files in the base scan only, then those in the change scan only. */
  oneSide: [string[], string[]];
  /** Files that failed in either scan, each with both sides' failure (undefined: finished). */
  failed: { file: string; base?: string | number; change?: string | number }[];
  /** Files in both, finished in both, whose parts' sources differ in order or number. */
  partsDiffer: string[];
  /** Parts whose hash differs. */
  hashes: { file: string; part: number; source: number }[];
  /** Parts compared whose hash is the same. */
  same: number;
  /** Codes new or more in a part. */
  grown: CodeChange[];
  /** Codes fewer in a part, or gone. */
  fewer: CodeChange[];
  /** Each `error:` code's count over every part compared: base, change. */
  errors: Record<string, [number, number]>;
}

/** Two scans' files compared part by part, in the base's file order. */
export function compareScans(base: Map<string, FileRecord>, change: Map<string, FileRecord>): Comparison {
  const out: Comparison = { oneSide: [[...base.keys()].filter((f) => !change.has(f)),
    [...change.keys()].filter((f) => !base.has(f))], failed: [], partsDiffer: [], hashes: [], same: 0, grown: [],
  fewer: [], errors: {} };
  for (const [file, b] of base) {
    const c = change.get(file);
    if (!c) continue;
    if (b.failed !== undefined || c.failed !== undefined) {
      out.failed.push({ file, base: b.failed, change: c.failed });
      continue;
    }
    const bp = b.parts ?? [], cp = c.parts ?? [];
    if (bp.length !== cp.length || bp.some((p, i) => p.source !== cp[i]!.source)) {
      out.partsDiffer.push(file);
      continue;
    }
    bp.forEach((p, i) => {
      const q = cp[i]!;
      if (p.hash === q.hash) out.same++;
      else out.hashes.push({ file, part: i, source: p.source });
      for (const code of new Set([...Object.keys(p.checks), ...Object.keys(q.checks)])) {
        const n = p.checks[code] ?? 0, m = q.checks[code] ?? 0;
        if (m > n) out.grown.push({ file, source: p.source, code, base: n, change: m });
        else if (m < n) out.fewer.push({ file, source: p.source, code, base: n, change: m });
        if (code.startsWith('error:')) {
          const t = out.errors[code] ??= [0, 0];
          t[0] += n, t[1] += m;
        }
      }
    });
  }
  return out;
}

/** Whether a comparison fails the guard: a code new or grown, a one-sided failure or file, parts that differ. */
export function comparisonFails(c: Comparison): boolean {
  return c.grown.length > 0 || c.oneSide[0].length > 0 || c.oneSide[1].length > 0 || c.partsDiffer.length > 0
    || c.failed.some((x) => (x.base === undefined) !== (x.change === undefined));
}

/** The comparison as lines for people. */
export function comparisonText(c: Comparison): string {
  const at = (x: CodeChange) => `  ${x.file} #${x.source} ${x.code} ${x.base} -> ${x.change}`;
  return [
    `files in the base scan only: ${c.oneSide[0].length}${c.oneSide[0].map((f) => `\n  ${f}`).join('')}`,
    `files in the change scan only: ${c.oneSide[1].length}${c.oneSide[1].map((f) => `\n  ${f}`).join('')}`,
    `files failed: ${c.failed.length}${c.failed.map((x) => `\n  ${x.file}: base ${x.base ?? 'finished'}, change `
      + `${x.change ?? 'finished'}`).join('')}`,
    `files whose parts differ: ${c.partsDiffer.length}${c.partsDiffer.map((f) => `\n  ${f}`).join('')}`,
    `parts the same: ${c.same}; differing: ${c.hashes.length}`
      + c.hashes.map((x) => `\n  ${x.file} part ${x.part} #${x.source}`).join(''),
    `codes new or grown in a part: ${c.grown.length}${c.grown.map((x) => `\n${at(x)}`).join('')}`,
    `codes fewer in a part: ${c.fewer.length}${c.fewer.map((x) => `\n${at(x)}`).join('')}`,
    `errors by code, base -> change:${Object.entries(c.errors).sort().map(([k, [b, n]]) => ` ${k} ${b} -> ${n}`)
      .join(';') || ' none'}`,
  ].join('\n');
}

/** scan: every listed file's record appended to out, resumably, within the time limits. */
function scan(out: string, lists: string[]): number {
  const env = (k: string, d: number) => Number(process.env[k] ?? d);
  const BUDGET = env('BUDGET', 200), LIMIT = env('LIMIT', 285), FILE_LIMIT = env('FILE_LIMIT', 280);
  const t0 = Date.now(), el = () => (Date.now() - t0) / 1000;
  const had = fs.existsSync(out) ? readScan(fs.readFileSync(out, 'utf8')) : undefined;
  if (had?.header && had.header.healVersion !== HEAL_VERSION) {
    console.error(`${out} is a scan at HEAL_VERSION ${had.header.healVersion}, this tree's is ${HEAL_VERSION}`);
    return 2;
  }
  if (!had?.header) fs.appendFileSync(out, JSON.stringify({ healVersion: HEAL_VERSION } satisfies ScanHeader) + '\n');
  const files = (lists.length ? lists : ['test_corpus/third_party.txt', 'test_corpus/demos.txt']).flatMap(corpusFiles);
  let left = 0;
  for (const f of files) {
    if (had?.files.has(shortName(f))) continue;
    if (el() > BUDGET) { left++; continue; }
    const give = Math.floor(Math.min(FILE_LIMIT, LIMIT - el()));
    const r = spawnSync(process.execPath, ['--max-old-space-size=8192', import.meta.filename, 'one', f],
      { encoding: 'utf8', timeout: give * 1000, maxBuffer: 1 << 26 });
    const line = r.stdout.split('\n').filter(Boolean).pop();
    if (r.status === 0 && line) fs.appendFileSync(out, line + '\n');
    else if (give >= FILE_LIMIT) {
      const failed: FileRecord = { file: shortName(f), failed: r.signal ?? r.status ?? 'unknown' };
      fs.appendFileSync(out, JSON.stringify(failed) + '\n');
      console.error(`${shortName(f)}: failed (${failed.failed})${r.stderr ? `\n${r.stderr.slice(-300)}` : ''}`);
    } else left++;
  }
  console.error(left ? `${left} files left` : 'all done');
  return left ? 3 : 0;
}

if (import.meta.main) {
  const [mode, ...args] = process.argv.slice(2);
  if (mode === 'one' && args.length === 1) {
    process.stdout.write(JSON.stringify(await fileRecord(args[0]!)) + '\n');
  } else if (mode === 'scan' && args.length >= 1) {
    process.exitCode = scan(args[0]!, args.slice(1));
  } else if (mode === 'compare' && args.length === 2) {
    const [b, c] = args.map((f) => readScan(fs.readFileSync(f!, 'utf8')));
    console.log(`HEAL_VERSION base ${b!.header?.healVersion}, change ${c!.header?.healVersion}`);
    const r = compareScans(b!.files, c!.files);
    console.log(comparisonText(r));
    process.exitCode = comparisonFails(r) ? 1 : 0;
  } else {
    console.error('usage: heal_checks.ts scan <out.jsonl> [list ...] | compare <base.jsonl> <change.jsonl> '
      + '| one <file>');
    process.exitCode = 2;
  }
}
