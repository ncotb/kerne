// The faces ours fails, again: the parts a rows file lists (failure_rows.ts, written by coverage_corpus.ts's FAILURES)
// meshed by tess-kerne alone, so a change to the mesher or healing is judged on the corpus's failures in minutes, not
// the coverage's hours. Each file imported with healing off and only its listed parts healed (cad-heal's default fixes,
// step-import's healImported with heal.parts: healing is per part, so this is the coverage's HEAL=1), then each listed
// part meshed under the rendering target at the profile the rows were meshed at (their profile column: one per file)
// with ours's CPU limit, by tessellateScene's request (cad-scene's partRequest), as the coverage meshes it. Per listed
// face, its cause in the list and now: meshed, failing with the same cause (cause keys as failure_rows.ts's causeKey
// makes them), failing with another, or not in the model (healing gave it another id); the goal faces (ours fails
// them, OCCT or SMLib meshes them, not beyond repair) and how many are left; every face of a listed part that isn't
// listed (so ours meshed it in the list's run) and fails now, a regression; and the listed parts their file no longer
// has.
// Usage: node corpus_checks/kerne_failures.ts [rows file, default corpus_checks/coverage_heal_failures.tsv]
//   HEAL=0        the listed parts meshed as imported (as the coverage without HEAL=1)
//   WORKERS=<n>   ours's workers (default 4)
//   CPU_MS=<ms>   ours's limit per part in its worker's CPU time (default 120000, the coverage's), 4 x it in wall time
//                 the backstop (at least 60 s); a part stopped at it fails whole, "part over N s CPU"
//   RUN_AS=<build> ours's build, native or wasm (run_as.ts)
//   PLANT=<bug>   on every listed part where it applies, to prove the check sees it: stays (a listed face ours meshes
//                 now emptied: must be failing), fixed (a listed face ours fails now given triangles: must be meshed
//                 now), cause (a listed face ours fails now with its own cause given status "planted": must be failing
//                 with another cause, "planted: <kind>"), regress (a face not listed that ours meshes emptied: must be
//                 a regression), missing (a row added for a part its file doesn't have: must be listed missing)
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { coded, MESH_PROFILES, type Part, partRequest, type TessellationResult,
  TARGETS } from '../packages/cad-scene/src/index.ts';
import { decode } from '../packages/cad-brep/src/index.ts';
import { healImported, importStep } from '../packages/step-import/src/index.ts';
import { KernePool, PooledTessellator } from '../packages/kerne-workers/src/node.ts';
import { type CauseData, failedCauseData, thrownClass } from './kerne_causes.ts';
import { causeKey, FAILURE_CLASS, type FailureRow, type ProfileName, profileOf, readFailures, rowOf }
  from './failure_rows.ts';
import { checkHeader, corpusDir, plantVerdict, repoDir } from './corpus.ts';
import { kerneOptions, poolBuilds } from './run_as.ts';
import { initAll } from './runner.ts';
import { logDefaults, type CheckLogs } from './log-args.ts';

/** What its log was made with (log-args.ts): its defaults. */
export const logs: CheckLogs = {
  kerne_failures: { args: ['corpus_checks/coverage_heal_failures.tsv'] },
  kerne_failures_coarse: { args: ['corpus_checks/coverage_heal_coarse_failures.tsv'] },
};

/** The plants (PLANT=). */
export const PLANTS = ['stays', 'fixed', 'cause', 'regress', 'missing'] as const;
/** A planted bug's name. */
export type Plant = typeof PLANTS[number];

/** What a listed face is now. */
export type FaceNow = 'meshed' | 'same' | 'other' | 'gone';

/** What ours made of one listed part: the faces it meshed, each failed face's own cause, the part's status. */
export interface PartNow {
  /** The part's model's face ids. */
  ids: readonly number[];
  /** The faces ours gave triangles. */
  meshed: ReadonlySet<number>;
  /** Each failed face's own cause (mesh.causes' data). */
  causes: ReadonlyMap<number, CauseData>;
  /** The part's status where ours failed it whole ("no triangles", "over N s CPU", "timeout", "crash", "error"). */
  partStatus?: string;
}

/** A listed face judged: its row, what it is now and its cause key now (empty where meshed or gone). */
export interface FaceJudged {
  /** The face's row in the list. */
  row: FailureRow;
  /** What it is now. */
  now: FaceNow;
  /** Its cause key now (failure_rows.ts's causeKey), where it fails now. */
  key: string;
}

/** A listed part judged: its listed faces, and the faces not listed that fail now with their cause keys. */
export interface PartJudged {
  /** The listed faces, in the rows' order. */
  faces: FaceJudged[];
  /** The faces of the model not listed that ours fails now, by id, with their cause keys. */
  regressions: { face: number; key: string }[];
}

/** Whether a row is a goal face: ours fails it, OCCT or SMLib meshes it, and it isn't beyond repair. */
export const isGoal = (r: FailureRow) => r.cls === FAILURE_CLASS && (r.occt || r.smlib);

/**
 * A listed part's faces against what ours made of it now: each listed face meshed, failing with the cause it was
 * listed with or another (keyed as the list keys it: its own cause first, else the part's status, else none), or not
 * in the model; and each face of the model not listed that fails now.
 */
export function judgePart(rows: readonly FailureRow[], now: PartNow): PartJudged {
  const inModel = new Set(now.ids), listed = new Set(rows.map((r) => r.face));
  const keyNow = (r: FailureRow) => {
    const c = now.causes.get(r.face);
    return causeKey(rowOf({ ...r, ...(c ? { cause: c } : {}),
      ...(now.partStatus !== undefined ? { partStatus: now.partStatus } : {}) }));
  };
  const faces = rows.map((row): FaceJudged => {
    if (!inModel.has(row.face)) return { row, now: 'gone', key: '' };
    if (now.meshed.has(row.face)) return { row, now: 'meshed', key: '' };
    const key = keyNow(row);
    return { row, now: key === causeKey(row) ? 'same' : 'other', key };
  });
  const regressions = now.ids.filter((id) => !listed.has(id) && !now.meshed.has(id)).map((face) => ({ face,
    key: keyNow({ ...rows[0]!, face, source: 'none', status: '', kind: '' }) }));
  return { faces, regressions };
}

/** The listed rows grouped by file, then by part, each in the rows' order. */
export function byFilePart(rows: readonly FailureRow[]): Map<string, Map<number, FailureRow[]>> {
  const out = new Map<string, Map<number, FailureRow[]>>();
  for (const r of rows) {
    const parts = out.get(r.file) ?? new Map<number, FailureRow[]>();
    out.set(r.file, parts);
    parts.set(r.part, [...(parts.get(r.part) ?? []), r]);
  }
  return out;
}

const PLANT = (process.env.PLANT ?? '') as Plant | '';
if (PLANT && !(PLANTS as readonly string[]).includes(PLANT)) {
  throw new Error(`PLANT=${PLANT}: one of ${PLANTS.join(', ')}`);
}
const HEAL = process.env.HEAL !== '0';
const WORKERS = Number(process.env.WORKERS ?? 4);
const CPU_MS = Number(process.env.CPU_MS ?? 120_000);
/** Ours's wall-time backstop, as coverage_corpus.ts's: 4 x CPU_MS, at least 60 s. */
const BACKSTOP_MS = Math.max(4 * CPU_MS, 60_000);
/** A part's status at CPU_MS, as the coverage names it. */
const OVER = `over ${CPU_MS / 1000} s CPU`;
/** A part id no file has, for PLANT=missing. */
const NO_PART = 2 ** 31 - 1;

function readStep(f: string): Uint8Array {
  const b = fs.readFileSync(f);
  return new Uint8Array(b[0] === 0x1f && b[1] === 0x8b ? zlib.gunzipSync(b) : b);
}

/** The face ids a result gives triangles. */
function meshedIds(r: TessellationResult): Set<number> {
  const s = new Set<number>();
  for (const f of r.faces) if (f.entityId !== null && f.count > 0) s.add(f.entityId);
  return s;
}

/**
 * What ours made of a part, as the coverage's outcome reads it: a thrown error (its class, "over N s CPU" at ours's
 * CPU limit) or no triangles on any of its faces fails it whole.
 */
export function partNow(ids: readonly number[], r: TessellationResult | Error): PartNow {
  if (r instanceof Error) {
    const c = thrownClass(r);
    return { ids, meshed: new Set(), causes: new Map(), partStatus: c === 'cpuTimeout' ? OVER : c };
  }
  const meshed = meshedIds(r);
  const failed = ids.length > 0 && (!r.indices.length || meshed.size === 0);
  return { ids, meshed, causes: failedCauseData(r), ...(failed ? { partStatus: 'no triangles' } : {}) };
}

/**
 * A planted case: the face planted and what it must be judged as ("stays", "meshed", "regress", or the cause key a
 * swapped cause must show).
 */
export interface Planted {
  /** The face planted. */
  face: number;
  /** What it must be judged as. */
  expect: string;
}

/** PLANT's bug on one listed part's result, in place on copies; what the planted case must be judged as. */
function plant(rows: readonly FailureRow[], ids: readonly number[], r: TessellationResult | Error):
  { r: TessellationResult | Error; planted?: Planted } {
  if (r instanceof Error || !PLANT || PLANT === 'missing') return { r };
  const listed = new Set(rows.map((x) => x.face)), meshed = meshedIds(r), inModel = new Set(ids);
  const empty = (id: number) => ({ ...r, faces: r.faces.map((f) => (f.entityId === id ? { ...f, count: 0 } : f)) });
  if (PLANT === 'stays' || PLANT === 'regress') {
    const id = PLANT === 'stays' ? rows.map((x) => x.face).find((f) => meshed.has(f))
      : ids.find((f) => !listed.has(f) && meshed.has(f));
    return id === undefined ? { r } : { r: empty(id), planted: { face: id, expect: PLANT } };
  }
  const failing = rows.map((x) => x.face).filter((f) => inModel.has(f) && !meshed.has(f));
  if (PLANT === 'fixed') {
    const id = failing[0];
    if (id === undefined) return { r };
    return { r: { ...r, faces: [...r.faces, { entityId: id, start: 0, count: 3 }] },
      planted: { face: id, expect: 'meshed' } };
  }
  const said = failedCauseData(r);
  const id = failing.find((f) => said.has(f));
  if (id === undefined) return { r };
  const c = said.get(id)!;
  return { r: { ...r, diagnostics: [...r.diagnostics, coded('info', 'mesh.causes', { causes: [
    { face: id, status: 'planted', cause: 'planted', ...(c.kind !== undefined ? { kind: c.kind } : {}) }] })] },
  planted: { face: id, expect: `planted: ${c.kind ?? '(no kind)'}` } };
}

/** Whether a planted case was judged as it must be. */
export function plantSeen(p: Planted, j: PartJudged): boolean {
  if (p.expect === 'regress') return j.regressions.some((x) => x.face === p.face);
  const f = j.faces.find((x) => x.row.face === p.face);
  if (!f) return false;
  if (p.expect === 'stays') return f.now === 'same' || f.now === 'other';
  if (p.expect === 'meshed') return f.now === 'meshed';
  return f.now === 'other' && f.key === p.expect;
}

/** A listed part's request: tessellateScene's under rendering at the rows' profile, the analysis with it. */
export const requestOf = (p: Pick<Part, 'origin' | 'brep'>, profile: ProfileName) =>
  partRequest({ origin: p.origin, brep: p.brep! }, { target: TARGETS.rendering, profile });

const where = (r: { file: string; part: number }) => `${r.file} #${r.part}`;
const surfaceOf = (p: Part, id: number) => {
  const d = p.brep!.model;
  for (let i = 0; i < d.face.id.length; i++) {
    if (d.face.id[i] === id) return (decode.surface(d, d.face.surface[i]!) as { kind: string }).kind;
  }
  return '?';
};

async function main(argv: readonly string[]): Promise<void> {
  const [rowsFile] = argv;
  const rows = readFailures(path.resolve(repoDir, rowsFile!));
  if (PLANT === 'missing' && rows.length) rows.push({ ...rows[0]!, part: NO_PART, face: 1 });
  // (No rows, nothing meshed: the default profile only names it.)
  const profile = profileOf(rows) ?? 'medium';
  const { linearDeflection: LIN, angularDeflection: ANG } = MESH_PROFILES[profile];
  const listed = byFilePart(rows);
  const pool = new PooledTessellator(new KernePool({ ...poolBuilds(),
    backend: { module: import.meta.resolve('../packages/tess-kerne/src/index.ts'), export: 'KerneTessellator',
      options: kerneOptions() }, workers: WORKERS, cpuTimeoutMs: CPU_MS, timeoutMs: BACKSTOP_MS }));
  await initAll({ 'ours (tess-kerne)': pool });
  const healing = HEAL ? 'the listed parts healed (cad-heal\'s default fixes)' : 'healing off';
  console.log(await checkHeader(undefined, { runner: false, backends: ['tess-kerne'] }));
  console.log(`kerne_failures: ${rowsFile}: ${rows.length} faces of ${[...listed.values()]
    .reduce((a, m) => a + m.size, 0)} parts in ${listed.size} files; tess-kerne alone, ${WORKERS} workers, rendering, `
    + `${profile} (${LIN} mm, ${ANG} rad), ${healing}, ours's limit ${CPU_MS / 1000} s of CPU`);
  const T = { meshed: 0, same: 0, other: 0, gone: 0, goal: 0, goalLeft: 0 };
  const regressions: string[] = [], missing: string[] = [], others: string[] = [];
  let planted = 0, seen = 0;
  const missed: string[] = [];
  console.log('\n## Per listed part (cause in the list -> now)');
  for (const [file, parts] of listed) {
    const { scene } = await importStep(readStep(path.resolve(corpusDir, file)), { heal: { heal: false } });
    const index = new Map<number, number>();
    scene.parts.forEach((p, i) => { if (p.brep && !index.has(p.sources[0]!.id)) index.set(p.sources[0]!.id, i); });
    const found = [...parts.keys()].filter((id) => index.has(id));
    for (const id of parts.keys()) if (!index.has(id)) missing.push(where({ file, part: id }));
    if (PLANT === 'missing') {
      planted += parts.has(NO_PART) ? 1 : 0;
      seen += missing.includes(where({ file, part: NO_PART })) ? 1 : 0;
    }
    if (HEAL) await healImported(scene, { heal: { heal: true, parts: found.map((id) => index.get(id)!) } });
    const results = await Promise.all(found.map(async (id) => {
      const p = scene.parts[index.get(id)!]!;
      const r = await pool.tessellate(requestOf(p, profile)).catch((e: Error) => e);
      return { id, p, r, times: r instanceof Error ? undefined : pool.pool.timesOf(r) };
    }));
    for (const { id, p, r: got, times } of results) {
      const list = parts.get(id)!;
      const d = p.brep!.model;
      const ids = Array.from({ length: d.face.surface.length }, (_, i) => d.face.id[i]!);
      const { r, planted: pl } = plant(list, ids, got);
      const now = partNow(ids, r);
      const j = judgePart(list, now);
      if (pl) {
        planted++;
        if (plantSeen(pl, j)) seen++;
        else missed.push(`${where({ file, part: id })} face #${pl.face}: expected ${pl.expect}`);
      }
      const cpu = times?.cpuMs !== undefined ? `, ${(times.cpuMs / 1000).toFixed(1)} s CPU` : '';
      console.log(`${where({ file, part: id })} (${ids.length} faces, ${list.length} listed`
        + `${now.partStatus !== undefined ? `, part ${now.partStatus}` : ''}${cpu})`);
      for (const f of j.faces) {
        T[f.now]++;
        const goal = isGoal(f.row);
        if (goal) T.goal++;
        if (goal && f.now !== 'meshed') T.goalLeft++;
        const is = f.now === 'meshed' ? 'meshed' : f.now === 'gone' ? 'not in the model' : f.key;
        console.log(`  face #${f.row.face} (${f.row.surface}): ${causeKey(f.row)} -> ${is}${goal ? ' [goal]' : ''}`);
        if (f.now === 'other') others.push(`${where(f.row)} face #${f.row.face} (${f.row.surface}): `
          + `${causeKey(f.row)} -> ${f.key}`);
      }
      for (const x of j.regressions) {
        regressions.push(`${where({ file, part: id })} face #${x.face} (${surfaceOf(p, x.face)}): ${x.key}`);
      }
    }
  }
  await pool.dispose();
  console.log('\n## Totals');
  console.log(`listed faces ${rows.length - (PLANT === 'missing' ? 1 : 0)}: meshed now ${T.meshed}, failing with the `
    + `same cause ${T.same}, with another cause ${T.other}, not in the model ${T.gone}`);
  console.log(`goal faces (ours fails, OCCT or SMLib meshes, not beyond repair): ${T.goal}; goal faces left: `
    + `${T.goalLeft}`);
  console.log(`regressions (faces of a listed part not listed, so meshed in the list's run, failing now): `
    + `${regressions.length}`);
  for (const x of regressions) console.log(`  ${x}`);
  console.log(`listed parts their file doesn't have: ${missing.length}`);
  for (const x of missing) console.log(`  ${x}`);
  console.log(`faces failing with another cause than the list's (per-part healing, or a change since): `
    + `${others.length}`);
  for (const x of others) console.log(`  ${x}`);
  if (PLANT) {
    console.log(`\nplanted ${PLANT}: ${seen} of ${planted} seen`);
    for (const x of missed) console.log(`  missed: ${x}`);
    plantVerdict(planted, seen);
  }
}

if (import.meta.main) {
  const argv = logDefaults(import.meta.filename, logs);
  main(argv).catch((e: unknown) => {
    console.error(e);
    process.exitCode = 1;
  });
}
