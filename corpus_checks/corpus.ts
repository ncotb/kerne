// The test corpus: test_corpus/third_party.txt lists Part 21 files by path relative to test_corpus/third_party, where
// test_corpus/third_party/pull.sh checks out the third-party repositories (see test_corpus/README.md); demos.txt the
// demo models, as ../demos/<name>.stpZ, which test_corpus/demos/pull.sh fetches.
import fs from 'node:fs';
import path from 'node:path';
import { buildSubset, Reader, type StepModel } from '../packages/step-parser/src/index.ts';
import { Geometry } from '../packages/cad-geom/src/index.ts';
import { chooseFileMeshes, type FileChoiceOptions, hasCode, type Scene, type TessellationRequest,
  type TessellationResult } from '../packages/cad-scene/src/index.ts';
import { triageRequestOf } from '../packages/cad-scene/src/triage.ts';
import { type KernePoolBase, oracleHere, type PooledTessellator, poolTriage }
  from '../packages/kerne-workers/src/node.ts';
import { refuseStaleModules } from '../scripts/check-dist.ts';
import { hostLine } from '../scripts/host.ts';
import { type BuiltBackend, buildsLine } from './run_as.ts';

export const repoDir = path.resolve(import.meta.dirname, '..');
export const corpusDir = path.join(repoDir, 'test_corpus/third_party');
export const defaultList = path.join(repoDir, 'test_corpus/third_party.txt');

/** A list's path: a relative one from the working directory, else from the repository's root (log arguments'). */
export const listPath = (list: string) => (path.isAbsolute(list) || fs.existsSync(list) ? list
  : path.join(repoDir, list));

/**
 * Absolute paths of the files in a corpus list (default test_corpus/third_party.txt; listPath), each line from the
 * corpus's directory, or as it is where it's absolute (a test's files). Every check reads its list here once, so
 * it's where a check refuses to run on stale modules (scripts/check-dist.ts) or missing files.
 */
export function corpusFiles(list = defaultList): string[] {
  refuseStaleModules();
  const files = fs.readFileSync(listPath(list), 'utf8').trim().split('\n').filter((l) => l)
    .map((l) => path.isAbsolute(l) ? l : path.join(corpusDir, l));
  const missing = files.filter((f) => !fs.existsSync(f));
  if (missing.length) {
    const pull = missing[0]!.includes(`${path.sep}demos${path.sep}`) ? 'demos' : 'third_party';
    console.error(`${missing.length} corpus files missing (first: ${missing[0]}); run test_corpus/${pull}/pull.sh`);
    process.exit(1);
  }
  return files;
}

/**
 * cad-oracle as this process's mesh judge and area oracle (kerne-workers' oracleHere), as every pool worker has them:
 * for a check that records or tidies results on its own thread (a FallbackTessellator or tessellateScene without a
 * pool's tidier), which else throws MeshJudgeError. A check can't run without them.
 */
export async function judgeHere(): Promise<void> {
  const failed = await oracleHere();
  if (failed !== undefined) throw new Error(`cad-oracle failed to load: ${failed}`);
}

/** A corpus file's path relative to the corpus root, for reports. */
export const shortName = (f: string) => path.relative(corpusDir, f);

/**
 * A part's STEP subset of its file (its shape representation and what it reaches, the representation's mapped items
 * left out), as the importer gave backends before the B-rep model: for checks comparing with the file's own geometry.
 */
export function partSubset(model: StepModel, repId: number): Uint8Array {
  const root = model.resolve(repId);
  const exclude = new Set(new Reader(model).refs(root, 'items').filter((q) => q >= 0
    && model.isInstanceOf(q, 'MAPPED_ITEM')));
  return buildSubset(model.file, [root], { exclude }).bytes;
}

/**
 * Whether a part gets a check's planted bug: about one in `every`, by a hash (FNV-1a) of where it is (its file and
 * id), so a file's planting doesn't depend on the files before it (they run at once: runner.ts).
 */
export function plantedPart(where: string, every = 10): boolean {
  let h = 0x811c9dc5;
  for (let i = 0; i < where.length; i++) h = Math.imul(h ^ where.charCodeAt(i), 0x01000193) >>> 0;
  return h % every === 0;
}

/** runner.ts's watchdog where IDLE_MS is unset: a child silent this long on one file is killed. */
export const IDLE_MS_DEFAULT = 5 * 60_000;

/** The watchdog's time in ms (IDLE_MS; 0 or less none), the default where unset or empty. Throws on a non-number. */
export function idleMs(env: NodeJS.ProcessEnv = process.env): number {
  const v = env.IDLE_MS;
  if (v === undefined || v === '') return IDLE_MS_DEFAULT;
  const ms = Number(v);
  if (!Number.isFinite(ms)) throw new Error(`IDLE_MS=${v}: a number of milliseconds`);
  return ms;
}

/**
 * The header's line for the runner's watchdog (checkHeader's), whatever its value, so every log says how it was made
 * (logs from before the line have none). A log that needs another sets IDLE_MS in its `logs` entry (log-args.ts).
 */
export function idleLine(env: NodeJS.ProcessEnv = process.env): string {
  const ms = idleMs(env), given = env.IDLE_MS !== undefined && env.IDLE_MS !== '';
  const what = ms > 0 ? `a child silent ${ms / 1000} s on a file killed` : 'the watchdog off';
  return `runner: ${given ? `IDLE_MS=${ms}` : `IDLE_MS unset, the default ${ms}`}, ${what}`;
}

/**
 * A check's first lines: the host's, then the runner's watchdog (idleLine; `runner: false` in a check that doesn't run
 * its files through runner.ts), then the build each module runs as (run_as.ts's buildsLine: `backends` the ones the
 * check meshes with whose build RUN_AS sets, with cad-geom and cad-oracle, which it loads in this thread as RUN_AS
 * asks, so call this before anything else loads them; a RunAsError where one can't), then `extra` where given, then
 * on a planted run (PLANT set) the banner that keeps its log from passing for a reference one.
 */
export async function checkHeader(extra?: string, opts: { runner?: boolean; backends?: BuiltBackend[] } = {}):
  Promise<string> {
  const lines = [await hostLine(), ...(opts.runner ?? true ? [idleLine()] : []), await buildsLine(opts.backends),
    ...(extra ? [extra] : []), ...(process.env.PLANT ? [PLANTED_BANNER] : [])];
  return lines.join('\n');
}
export const PLANTED_BANNER = 'PLANTED RUN: not a reference log';

/**
 * A planted run's verdict: the exit code 0 only if something was planted and every plant seen, else 1 (said on
 * standard error), so the run's own question has a machine answer.
 */
export function plantVerdict(planted: number, seen: number): void {
  if (planted > 0 && seen === planted) return;
  process.stderr.write(`planted run failed: ${seen} of ${planted} plants seen\n`);
  process.exitCode = 1;
}

/**
 * The data fields that say what kind of problem a diagnostic is, whatever its code: tallies group by them, and by
 * every boolean field. Anything else (ids, counts, names, words such as `text`, `error`, `reason`) varies within a
 * kind and is left out, but for KEY_FIELDS' codes.
 */
const KIND_FIELDS = new Set(['kind', 'what', 'why', 'dir', 'by', 'side', 'parse', 'how', 'section', 'pool', 'stage',
  'fix', 'on', 'form', 'status', 'type', 'types', 'unknown', 'schema', 'with', 'declared', 'problem', 'errorCode']);
/** Codes whose kind is in other fields too: an attribute's problem is its entity's and its name's. */
const KEY_FIELDS: Record<string, string[]> = {
  'step.attribute': ['owner', 'name'],
  'step.attributeCount': ['type', 'count', 'expected'],
};

/**
 * A diagnostic's tally key from its severity, code and data, never its words: the code, then its data's kind
 * fields (KIND_FIELDS, booleans, KEY_FIELDS), nested problems and carried diagnostics (`from`, or `code` with `data`)
 * followed.
 */
export function diagnosticKey(d: { severity: string; code?: string; data?: unknown }): string {
  return `${d.severity} ${dataKey(d.code, d.data)}`;
}

function dataKey(code: string | undefined, data: unknown): string {
  if (code === undefined) return '(no code)';
  const parts: string[] = [];
  const extra = new Set(KEY_FIELDS[code] ?? []);
  const walk = (x: unknown, at: string) => {
    if (!x || typeof x !== 'object' || Array.isArray(x)) return;
    const o = x as Record<string, unknown>;
    if (typeof o.code === 'string' && 'data' in o) { parts.push(`${at}${dataKey(o.code, o.data)}`); return; }
    for (const [k, v] of Object.entries(o)) {
      if (k === 'from') { walk(v, `${at}from `); continue; }
      const kind = KIND_FIELDS.has(k) || (at === '' && extra.has(k));
      const scalar = typeof v === 'string' || (typeof v === 'number' && extra.has(k));
      if (typeof v === 'boolean' || (kind && scalar)) {
        parts.push(`${at}${k}=${v}`);
      } else if (kind && Array.isArray(v) && v.every((y) => typeof y === 'string')) {
        parts.push(`${at}${k}=${v.join(',')}`);
      } else if (v && typeof v === 'object' && !Array.isArray(v)) walk(v, `${at}${k}.`);
    }
  };
  walk(data, '');
  return parts.length ? `${code} ${parts.join(' ')}` : code;
}

/**
 * A failed part's result (cad-scene's failedPart: no triangles and an error), its tally key and words: the backend and
 * kind of its mesh.partFailed, else the first error's code; the words that diagnostic's message, for examples only.
 */
export function partFailedKey(r: Pick<TessellationResult, 'diagnostics'>): [string, string] {
  const errors = r.diagnostics.filter((d) => d.severity === 'error');
  const d = errors.find((x) => hasCode(x, 'mesh.partFailed')) ?? errors[0];
  if (!d) return ['no error said', ''];
  const words = d.message.split('\n')[0]!;
  return [hasCode(d, 'mesh.partFailed') ? `${d.data.backend}: ${d.data.kind}` : d.code ?? 'uncoded', words];
}

/** A thrown error's tally key: its class and, where it has one, its code. */
export function errorKey(e: unknown): string {
  if (!(e instanceof Error)) return `thrown ${typeof e}`;
  const code = (e as { code?: unknown }).code;
  return `${e.name}${typeof code === 'string' ? ` ${code}` : ''}`;
}

/**
 * Where a check's parts are triaged, as kerne-cli convert triages them: kerne-workers' triage job in `pool`'s workers,
 * tess-kerne counting crit-triangles' expected triangles there where the backend reported none.
 */
export function triageIn(pool: PooledTessellator | KernePoolBase): ReturnType<typeof poolTriage> {
  return poolTriage('pool' in pool ? pool.pool : pool,
    import.meta.resolve('../packages/kerne-workers/src/triage-job.ts'));
}

/**
 * Each part's file mesh chosen for export as kerne-cli convert chooses it (chooseFileMeshes with `forExport`): a part
 * without a B-rep takes its best file mesh; a B-rep part one only where its records say it meets the target.
 */
export async function fileMeshesForExport(scene: Scene, opts: Omit<FileChoiceOptions, 'forExport'>): Promise<void> {
  await chooseFileMeshes(scene, { ...opts, forExport: true });
}

/**
 * `req` with tess-kerne's expected counts as SMLib's `expectedTriangles` (its memory budget, kerne-smlib's budget.ts,
 * applies only with them), as the fallback gives them: with the part's size (cad-geom's partSize, as the fallback
 * takes it from its primary's records), without which a part past the budget can't be coarsened and is refused; NaN
 * where cad-geom fails on the model. `req` itself where the count fails. `counter` a tess-kerne pool (its
 * countExpected job).
 */
export async function withExpected(counter: Pick<PooledTessellator, 'countExpected'>, req: TessellationRequest):
  Promise<TessellationRequest> {
  const c = await counter.countExpected(triageRequestOf(req)).catch(() => undefined);
  if (!c) return req;
  const partSize = await partSizeOf(req.data).catch(() => NaN);
  return { ...req, expectedTriangles: { entityId: c.entityId, expected: c.count, partSize } };
}

/** The part's size by cad-geom (Geometry's partSize), its module loaded on first use. */
async function partSizeOf(data: Uint8Array): Promise<number> {
  using g = await Geometry.open(data);
  return g.partSize();
}
