// SCRATCH (the O4 reach pass): judge_corpus.ts's MODE=kerne meshing without the judge, each face with triangles
// dumped to DUMP.<pid> (tab-separated: file, part, face, crit-distance value, its check, the face's tolerance as the
// records take it, the largest of its edges' (and their vertices') tolerances as healed, the largest as stated: the
// analysis's givenTolerance where healing grew one, else the model's; triangles). The tallies stay, the judge's zero.
// The mesh judge (cad-oracle's judgeMesh) over the corpus, the review its plan asks for before it's on by default
// (docs/plans/2026-12-11-finish-meshDeviationJudge-plan.md, sections 3 and 5). Every B-rep part meshed at the medium
// profile in kerne-workers pools, each file's parts healed at import as importStep's defaults do (HEAL=0 off):
//   MODE=kerne (default): tess-kerne's results judged here, in the check's own process, against tess-kerne's own
//     reported crit-distance and crit-angle (its records): where tess-kerne bounded or measured a face's distance the
//     judge's must be within tess-kerne's value, up to float32's rounding (every such face past it listed); where it
//     sampled, the two side by side (the judge over the limit, max(d, the face's tolerance), where tess-kerne's samples
//     were within it: a tess-kerne finding). Each face the judge puts past either is judged again by the search over
//     the surface's domain alone (judgeMesh's exact: the judge's local feet, taken within the deflection, can land on
//     a farther part of the surface and overstate): confirmed, a tess-kerne finding, or the judge overstating, listed
//     with both values and not counted against tess-kerne. PLANT=overstate raises the judge's distance on the first
//     bounded face of about one part in 10 (corpus.ts's plantedPart) past tess-kerne's bound (each must be found the
//     judge overstating), PLANT=bound halves tess-kerne's bound on its first bounded face the judge puts past
//     4 x the rounding (each must be confirmed; exit code 1 unless every plant is). The judge's angle past 1.1 x
//     where tess-kerne passed it, by surface kind and by whether tess-kerne's record counts turned triangles on the
//     face (a real turn, else to look at); faces the judge can't judge counted, the angle's by why (the judge's skips
//     on the face alone: no area, a pole or apex, thin, the normal refused, the side of 90 deg uncertain), and the
//     faces with thin triangles' samples whose side of 90 deg their rounding leaves uncertain. Every part meshed
//     under the rendering target (its deflection floor below). The judge's time
//     against tess-kerne's meshing (the pool's times per request, timesOf: wall from posting to a worker, so no
//     queueing, which with every part submitted at once would dwarf it, and the worker's CPU; their sum per file
//     checked against its workers x the file's time, which a queue's wait can't stay within), and the boundary
//     test's (decision 4: each vertex's next and previous corners summed and XORed over its triangles) timed alone
//     by the same loop in JavaScript on the same faces, a stand-in no faster than the module's, per part and summed,
//     the largest parts listed.
//   Each part is asked for at the medium profile's deflection as the rendering target floors it (deflectionFor: past
//     10 m across, 1e-5 x the part's size; requestFor), and judged at that deflection, so its mesh is the one
//     tessellateScene asks for under the target; the parts floored are counted.
//   MODE=foreign: SMLib and OCCT (its native route) with records, the judge filling crit-distance and crit-angle in
//     their workers; each face classed by each target (cad-scene's classify, at the medium profile's deflections:
//     the one mesh judged by each target's limits, not each target's own meshing) with and without those two values,
//     so the faces each target now warns of or withholds for them alone, by criterion, examples listed.
// Usage: node corpus_checks/judge_corpus.ts [list] [max MB, default 1000]   (progress on standard error; its logs'
// arguments its defaults, CORPUS_LOG=judge_corpus_foreign the foreign one's)
//   WORKERS=<n> workers per backend in each process (default: the process's share, halved for two backends)
//   RUN_AS=native|wasm tess-kerne's build (run_as.ts; unset its default), named in the header
//   PLANT=queued  MODE=kerne's meshing timed from submission to result, as the pool's times aren't: the files whose
//     summed wall passes their workers x time must be reported (the run's exit code 1 if none)
//   PLANT=cpuCap  MODE=kerne's CPU limit 1 ms: parts not meshed for it must be reported (exit code 1 if none)
// tess-kerne's pool limits each part's CPU time (MESH_CPU_MS), its wall time a backstop past it, so a part queued
// behind others, or on a slower core, isn't failed for the wait; a part not meshed is tallied by why (the pool's
// error code, else failed).
// Several files at once (runner.ts: CHILDREN, MESH_WORKERS).
import fs from 'node:fs';
import type { FaceRecords, TessellationRequest, TessellationResult } from '../packages/cad-scene/src/index.ts';
import { CHECK, classify, deflectionFor, failedPart, hasValue, MESH_PROFILES, modelSize, TARGET_NAMES, TARGETS,
  TessellationError } from '../packages/cad-scene/src/index.ts';
import { type BrepData, decode } from '../packages/cad-brep/src/index.ts';
import { importStep } from '../packages/step-import/src/index.ts';
import { KernePool, PoolError, PooledTessellator, type RequestTimes } from '../packages/kerne-workers/src/node.ts';
import { init as initOracle, Oracle, type OracleModule } from '../packages/cad-oracle/src/index.ts';
import { edgeRecords } from '../packages/cad-scene/src/index.ts';
import type { BrepAnalysis } from '../packages/cad-brep/src/index.ts';
import { checkHeader, corpusFiles, plantedPart, plantVerdict, shortName } from './corpus.ts';
import { backendOptions, poolBuilds } from './run_as.ts';
import { addInto, importProgress, runFiles, type FileCheck } from './runner.ts';
import { FULL, logDefaults, logEnv, type CheckLogs } from './log-args.ts';

/** What its logs were made with (log-args.ts): its defaults. */
export const logs: CheckLogs = {
  judge_corpus: { args: FULL, env: { RUN_AS: 'wasm' } },
  judge_corpus_foreign: { args: FULL, env: { MODE: 'foreign' } },
};

const MODE = logEnv(import.meta.filename, logs)('MODE') === 'foreign' ? 'foreign' : 'kerne';
const { linearDeflection: D, angularDeflection: ANG } = MESH_PROFILES.medium;
const EXAMPLES = 6;
const PLANT = process.env.PLANT ?? '';
if (PLANT && !['overstate', 'bound', 'queued', 'cpuCap'].includes(PLANT)) {
  throw new Error(`PLANT=${PLANT}: expected overstate, bound, queued or cpuCap`);
}
/** The plants on the judge's re-check of flagged faces (the others are on the meshing). */
const RECHECK_PLANT = PLANT === 'overstate' || PLANT === 'bound';
let maxBytes = 1000e6;
let pools: { name: string; t: PooledTessellator }[] = [];
let workersEach = 1;
/** tess-kerne's CPU limit per part, and its wall limit, a backstop (heal_effect.ts's). */
const MESH_CPU_MS = PLANT === 'cpuCap' ? 1 : 120_000, MESH_WALL_MS = Math.max(4 * MESH_CPU_MS, 60_000);
let oracleModule: OracleModule;

type Bins = Record<string, number>;
/** A ratio's bin: within the limit, to 1.1 x, to 2 x, past. */
const ratioBin = (x: number) => (x <= 1 ? '<=1' : x <= 1.1 ? '<=1.1' : x <= 2 ? '<=2' : '>2');
const bump = (b: Bins, k: string) => { b[k] = (b[k] ?? 0) + 1; };

const fresh = () => ({
  files: 0, skippedBig: 0, parts: 0, floored: 0, failedParts: 0, notMeshed: {} as Bins, faces: 0,
  unjudged: { distance: 0, angle: 0 },
  // MODE=kerne: by tess-kerne's check, the judge's distance over the limit, binned; the judge against tess-kerne's
  // value where it has one; angles the same against the angular deflection.
  distanceBy: {} as Record<string, Bins>, angleBy: {} as Record<string, Bins>, ratioToKerne: {} as Bins,
  // Faces the judge puts past tess-kerne's bound or measure, or past the limit where tess-kerne's samples passed:
  // confirmed by the search over the domain, or the judge overstating; the re-checks' time; the planted bugs.
  pastBound: 0, pastSampledPass: 0, overstatedBound: 0, overstatedSampled: 0, recheckMs: 0,
  planted: 0, plantedCaught: 0,
  // The judge's angle past 1.1 x where tess-kerne passed it: by surface kind and whether tess-kerne's record counts
  // turned triangles on the face; the faces whose angle isn't judged, by why (the judge's skips on the face alone).
  highBy: {} as Bins, angleWhy: {} as Bins, windowed: 0, uncertainFaces: 0, uncertainSamples: 0,
  allowed: 0,
  judgeMs: 0, boundaryMs: 0, samples: 0, local: 0, global: 0, boundaryWork: 0, triangles: 0,
  // tess-kerne's meshing as its pool timed each request (wall in the worker, its CPU; requests without CPU times
  // counted), and the files whose summed wall passes their workers x time.
  meshWallMs: 0, meshCpuMs: 0, noCpu: 0, overCapacity: 0,
  largest: [] as { where: string; triangles: number; judgeMs: number; boundaryMs: number; meshMs: number }[],
  // MODE=foreign: per backend and target, faces newly warn or error for crit-distance or crit-angle alone.
  foreign: {} as Record<string, { faces: number; judged: number; byTarget: Record<string, Bins> }>,
  tally: new Map<string, { n: number; ex: string[] }>(),
});
type Tallies = ReturnType<typeof fresh>;

/**
 * Why a request left its part not meshed, as tallied: an error's code where it has one (a job's limits reject with
 * PoolError, a request's own with TessellationError: `cpuTimeout`, `timeout`, `trap`), `error` for another error,
 * `failed` for a result failing its part.
 */
export const whyNotMeshed = (r: unknown): string =>
  r instanceof PoolError || r instanceof TessellationError ? r.code : r instanceof Error ? 'error' : 'failed';

/**
 * A part's request as judge_corpus sends it: the rendering target at the medium profile, its linear deflection as the
 * target floors it for the part's size (deflectionFor, modelSize), with records; and that deflection, which its mesh
 * is judged at.
 */
export function requestFor(model: BrepData, origin: TessellationRequest['origin']):
  { req: TessellationRequest; lin: number } {
  const lin = deflectionFor(TARGETS.rendering, D, modelSize(model));
  return { lin, req: { format: 'cad-brep', target: TARGETS.rendering, data: new Uint8Array(model.buffer),
    origin, linearDeflection: lin, angularDeflection: ANG, records: true } };
}

/**
 * Whether requests' summed wall time (each from its start in a worker to its result) can have run on `workers`
 * workers within `elapsedMs`: a worker meshes one request at a time, so it can't pass workers x elapsed. Time spent
 * queued, counted as meshing, passes it wherever more requests than workers wait.
 */
export function withinCapacity(wallMs: number, workers: number, elapsedMs: number): boolean {
  return wallMs <= workers * elapsedMs;
}

/** The boundary test as judge.cpp runs it, per face over its triangles, in JavaScript: its time (ms). */
function boundaryMs(r: TessellationResult): number {
  const t0 = performance.now();
  const nv = r.positions.length / 3, local = new Int32Array(nv).fill(-1);
  let sink = 0;
  for (const f of r.faces) {
    const verts: number[] = [];
    for (let k = f.start; k < f.start + f.count; k++) {
      const v = r.indices[k]!;
      if (local[v]! < 0) local[v] = verts.length, verts.push(v);
    }
    const sum = new Float64Array(verts.length), bits = new Uint32Array(verts.length);
    for (let k = f.start; k + 2 < f.start + f.count; k += 3)
      for (let c = 0; c < 3; c++) {
        const a = local[r.indices[k + c]!]!, n = local[r.indices[k + (c + 1) % 3]!]!;
        const p = local[r.indices[k + (c + 2) % 3]!]!;
        sum[a]! += n - p, bits[a]! ^= n ^ p;
      }
    for (let i = 0; i < verts.length; i++) sink += sum[i] === 0 && bits[i] === 0 ? 1 : 0;
    for (const v of verts) local[v] = -1;
  }
  return sink >= 0 ? performance.now() - t0 : NaN;
}

/** The backends meshed, by MODE: each one's package and class. */
const NAMES = MODE === 'kerne' ? [['tess-kerne', 'KerneTessellator'] as const]
  : [['kerne-smlib', 'SmlibTessellator'] as const, ['kerne-occt', 'OcctTessellator'] as const];
/** Each backend's pool's workers in a child, given the child's meshing workers (WORKERS overrides). */
const workersOf = (meshWorkers: number) => Number(process.env.WORKERS ?? Math.max(1,
  Math.floor(meshWorkers / NAMES.length)));

export const check: FileCheck<undefined, Tallies> = {
  pools: (meshWorkers) => NAMES.map(([backend]) => ({ backend, workers: workersOf(meshWorkers) })),
  async setup({ meshWorkers, args }) {
    maxBytes = Number(args[1] ?? 1000) * 1e6;
    const names = NAMES;
    const workers = workersOf(meshWorkers);
    workersEach = workers;
    pools = names.map(([pkg, cls]) => ({ name: pkg!, t: new PooledTessellator(new KernePool({ ...poolBuilds(),
      backend: { module: import.meta.resolve(`../packages/${pkg}/src/index.ts`), export: cls!,
        ...backendOptions(pkg!) }, workers,
      ...pkg === 'tess-kerne' ? { cpuTimeoutMs: MESH_CPU_MS, timeoutMs: MESH_WALL_MS } : {} })) }));
    await Promise.all(pools.map((p) => p.t.init()));

  },
  async teardown() {
    await Promise.all(pools.map((p) => p.t.dispose()));
  },
  async file(f, _job, ctx) {
    const T = fresh();
    const note = (k: string, ex: string) => {
      const t = T.tally.get(k) ?? { n: 0, ex: [] };
      t.n++;
      if (t.ex.length < EXAMPLES) t.ex.push(ex);
      T.tally.set(k, t);
    };
    const bytes = fs.readFileSync(f);
    if (bytes.length > maxBytes) { T.skippedBig++; return T; }
    T.files++;
    const name = shortName(f);
    // (Its progress, healing a large file taking minutes, keeps the runner from taking the child for hung.)
    const heal = process.env.HEAL === '0' ? { heal: { heal: false } } : {};
    const { scene } = await importStep(new Uint8Array(bytes), { ...heal, ...importProgress(ctx) });
    const parts = scene.parts.filter((p) => p.brep);
    const t0File = performance.now(), wall0 = T.meshWallMs;
    await Promise.all(parts.map(async (p) => {
      const where = `${name} #${p.sources[0]!.id}`;
      const model = p.brep!.model;
      const { req, lin } = requestFor(model, p.origin);
      if (lin > D) T.floored++;
      for (const { name: who, t } of pools) {
        const t0 = performance.now();
        const r = await t.tessellate(req).catch((e: Error) => e);
        const queued = performance.now() - t0;
        ctx.progress(`${where} ${who}`);
        T.parts++;
        if (r instanceof Error || failedPart(r) || !r.records) {
          T.failedParts++;
          const why = whyNotMeshed(r);
          bump(T.notMeshed, why);
          note(`${who}: part not meshed (${why})`, where);
          continue;
        }
        if (MODE === 'kerne') dump(name, p.sources[0]!.id, model, p.brep!.analysis, r);
        else foreign(T, note, where, who, lin, r.records);
      }
    }));
    if (MODE === 'kerne' && !withinCapacity(T.meshWallMs - wall0, workersEach, performance.now() - t0File)) {
      T.overCapacity++;
      note('meshing\'s summed wall past workers x the file\'s time', name);
    }
    return T;
  },
};

type Note = (k: string, ex: string) => void;

/** A face's surface kind, an offset's or a trimmed surface's with its basis's. */
function kindOf(model: BrepData, rows: Map<number, number>, id: number): string {
  const row = rows.get(id);
  if (row === undefined) return 'no face';
  const s = decode.surface(model, decode.face(model, row).surface) as { kind: string; basis?: number };
  return s.basis === undefined ? s.kind : `${s.kind}(${(decode.surface(model, s.basis) as { kind: string }).kind})`;
}

function kerne(T: Tallies, note: Note, where: string, model: BrepData, lin: number, r: TessellationResult,
  times: RequestTimes | undefined) {
  const rec = r.records!, sampled = new Set(r.kerne?.sampled ?? []);
  const rows = new Map<number, number>();
  for (let k = 0; k < model.face.id.length; k++) rows.set(model.face.id[k]!, k);
  const t0 = performance.now();
  using o = new Oracle(oracleModule, model.buffer);
  const j = o.judgeMesh(r, lin);
  const judgeMs = performance.now() - t0, bMs = boundaryMs(r);
  const triangles = r.indices.length / 3;
  // (A pooled result always has times: none would be the pool's bug, its meshing then missing from the sums.)
  if (!times) note('tess-kerne: a result without its pool\'s times', where);
  const meshMs = times?.wallMs ?? 0;
  T.meshWallMs += meshMs;
  if (times?.cpuMs === undefined) T.noCpu++;
  else T.meshCpuMs += times.cpuMs;
  T.judgeMs += judgeMs, T.boundaryMs += bMs, T.triangles += triangles;
  T.samples += j.samples, T.local += j.local, T.global += j.global, T.boundaryWork += j.boundaryWork;
  T.windowed += j.windowed, T.uncertainSamples += j.skips.uncertain, T.allowed += j.allowed;
  for (let i = 0; i < j.uncertain.length; i++) if (j.uncertain[i]! > 0) T.uncertainFaces++;
  T.largest.push({ where, triangles, judgeMs, boundaryMs: bMs, meshMs });
  T.largest.sort((a, b) => b.triangles - a.triangles).splice(8);
  // Per face id: the judge's worst over its pieces.
  const dev = new Map<number, number>(), ang = new Map<number, number>();
  for (let i = 0; i < j.entityId.length; i++) {
    const id = j.entityId[i]!;
    if (!Number.isNaN(j.deviation[i]!)) dev.set(id, Math.max(dev.get(id) ?? 0, j.deviation[i]!));
    if (!Number.isNaN(j.normalAngle[i]!)) ang.set(id, Math.max(ang.get(id) ?? 0, j.normalAngle[i]!));
  }
  // (float32's rounding of a mesh point: a few units in the last place of the part's coordinates.)
  const slack = 1e-6 * (rec.partSize > 0 ? rec.partSize : 1);
  // The face's distance by the search over the domain alone, its pieces' worst.
  const exactly = (id: number) => {
    const t1 = performance.now();
    const e = o.judgeMesh({ ...r, faces: r.faces.filter((f) => f.entityId === id) }, lin, undefined,
      { exact: true });
    T.recheckMs += performance.now() - t1;
    let worst = NaN;
    for (const x of e.deviation) if (!Number.isNaN(x)) worst = Number.isNaN(worst) ? x : Math.max(worst, x);
    return worst;
  };
  let plant = RECHECK_PLANT && plantedPart(where);
  for (let k = 0; k < rec.entityId.length; k++) {
    if (!rec.triangles[k]) continue;
    const id = rec.entityId[k]!;
    T.faces++;
    const limit = Math.max(lin, Number.isFinite(rec.tolerance[k]!) ? rec.tolerance[k]! : 0);
    const dc = rec.deflectionCheck[k]!, nc = rec.surfaceAngleCheck[k]!;
    let v = rec.maxSurfaceDeflectionMillimeters[k]!;
    const va = rec.maxSurfaceAngleDeviationDegrees[k]! * Math.PI / 180;
    let d = dev.get(id);
    const a = ang.get(id);
    const bounded = (dc === CHECK.bounded || dc === CHECK.measured) && Number.isFinite(v);
    // (Planted on a face the judge puts within the bound: what the re-check finds is the plant's alone.)
    let planted = false;
    if (plant && bounded && d !== undefined && d <= v + slack) {
      if (PLANT === 'overstate') d = v + Math.max(lin / 2, 10 * slack), planted = true;
      else if (d > 4 * slack) v = d / 2, planted = true;
      if (planted) plant = false, T.planted++;
    }
    const key = (c: number, s: boolean) => `${Object.keys(CHECK).find((n) => CHECK[n as keyof typeof CHECK] === c)}`
      + (s ? ' (sampled face)' : ' (bounded face)');
    if (d === undefined) {
      T.unjudged.distance++;
      note('distance not judged', `${where} face #${id}`);
    } else {
      const kk = key(dc, sampled.has(id));
      bump(T.distanceBy[kk] ??= {}, ratioBin(d / limit));
      if (bounded && d > v + slack) {
        const e = exactly(id), confirmed = e > v + slack;
        if (confirmed) T.pastBound++;
        else T.overstatedBound++;
        if (planted && confirmed === (PLANT === 'bound')) T.plantedCaught++;
        note(confirmed ? 'the judge past tess-kerne\'s bound, confirmed by the search over the domain'
          : 'the judge overstating past tess-kerne\'s bound (within it by the search over the domain)',
        `${where} face #${id}: ${d.toPrecision(4)} (exact ${e.toPrecision(4)}) against ${v.toPrecision(4)}`
          + (planted ? ' (planted)' : ''));
      }
      if (dc === CHECK.sampled && v <= limit && d > limit + slack) {
        const e = exactly(id), confirmed = e > limit + slack;
        if (confirmed) T.pastSampledPass++;
        else T.overstatedSampled++;
        note(confirmed ? 'the judge past the limit where tess-kerne passed by samples, confirmed by the search over '
          + 'the domain' : 'the judge overstating past the limit where tess-kerne passed by samples (within it by the '
          + 'search over the domain)', `${where} face #${id}: ${d.toPrecision(4)} (exact ${e.toPrecision(4)}) `
          + `against ${limit.toPrecision(4)}`);
      }
      if (Number.isFinite(v) && v > 0) bump(T.ratioToKerne, ratioBin(d / v));
    }
    if (a === undefined) {
      T.unjudged.angle++;
      const alone = o.judgeMesh({ ...r, faces: r.faces.filter((f) => f.entityId === id) }, lin).skips;
      const why = [alone.degenerate && 'no area', alone.singular && 'at a pole or apex', alone.thin && 'thin',
        alone.noNormal && 'normal refused', alone.uncertain && 'side of 90 deg uncertain'].filter(Boolean).join(' + ')
        || 'no foot resolved';
      bump(T.angleWhy, why);
      note(`angle not judged: ${why}`, `${where} face #${id} (${kindOf(model, rows, id)})`);
    } else {
      bump(T.angleBy[key(nc, sampled.has(id))] ??= {}, ratioBin(a / ANG));
      if (hasValue(nc) && va <= ANG && a > ANG * 1.1) {
        const turned = rec.turned[k]! > 0 ? 'counts turned' : 'no turned';
        const k2 = `${kindOf(model, rows, id)}, tess-kerne's record ${turned}`;
        bump(T.highBy, k2);
        note(`the judge's angle past 1.1 x where tess-kerne passed it: ${k2}`,
          `${where} face #${id}: ${(a * 180 / Math.PI).toFixed(2)} deg`);
      }
    }
  }
}

function foreign(T: Tallies, note: Note, where: string, who: string, lin: number, rec: FaceRecords) {
  const F = T.foreign[who] ??= { faces: 0, judged: 0, byTarget: {} };
  const ctx = { linearDeflection: lin, angularDeflection: ANG };
  const without = { ...rec, deflectionCheck: new Uint8Array(rec.entityId.length),
    surfaceAngleCheck: new Uint8Array(rec.entityId.length) };
  for (let k = 0; k < rec.entityId.length; k++) {
    if (!rec.triangles[k]) continue;
    F.faces++;
    if (rec.deflectionCheck[k] === CHECK.sampled || rec.surfaceAngleCheck[k] === CHECK.sampled) F.judged++;
    for (const t of TARGET_NAMES) {
      const now = classify(rec, k, TARGETS[t], ctx), before = classify(without, k, TARGETS[t], ctx);
      const B = F.byTarget[t] ??= {};
      for (const c of ['crit-distance', 'crit-angle'] as const) bump(B, `${c} ${now.criteria[c].class}`);
      if (now.overall !== before.overall) {
        bump(B, `overall ${before.overall} -> ${now.overall}`);
        const why = (['crit-distance', 'crit-angle'] as const).filter((c) => now.criteria[c].class === now.overall);
        note(`${who} ${t}: ${before.overall} -> ${now.overall} by ${why.join(', ')}`, `${where} face `
          + `#${rec.entityId[k]}: ${why.map((c) => `${now.criteria[c].ratio?.toFixed(2)} x`).join(', ')}`);
      }
    }
  }
}

if (import.meta.main) {
  const argv = logDefaults(import.meta.filename, logs);
  console.log(await checkHeader(undefined, { backends: MODE === 'kerne' ? ['tess-kerne']
    : ['kerne-smlib', 'kerne-occt'] }));
  maxBytes = Number(argv[1] ?? 1000) * 1e6;
  const all = fresh();
  const t0 = performance.now();
  const rows: string[] = [];
  const list = argv[0] ?? 'test_corpus/third_party.txt';
  const { children } = await runFiles(import.meta.url, check,
    corpusFiles(list).map((f) => ({ path: f, job: undefined })), argv,
    (f, out) => {
      if ('error' in out) { rows.push(`${shortName(f)}: failed: ${out.error.split('\n')[0]}`); return; }
      for (const [k, t] of out.result.tally) {
        const u = all.tally.get(k) ?? { n: 0, ex: [] };
        u.n += t.n;
        for (const e of t.ex) if (u.ex.length < EXAMPLES) u.ex.push(e);
        all.tally.set(k, u);
      }
      const largest = out.result.largest;
      out.result.tally = new Map(), out.result.largest = [];
      addInto(all, out.result);
      all.largest.push(...largest);
      all.largest.sort((a, b) => b.triangles - a.triangles).splice(8);
    });
  const T = all, s = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
  const bins = (b: Bins) => ['<=1', '<=1.1', '<=2', '>2'].map((k) => `${k} ${b[k] ?? 0}`).join(', ');
  const healing = process.env.HEAL === '0' ? 'off' : 'on';
  console.log(`judge ${MODE}, medium profile (${D} mm, ${ANG} rad), healing ${healing}: ${T.files} files `
    + `(${T.skippedBig} skipped), ${T.floored} parts at rendering's floored deflection, ${T.parts} part meshings `
    + `(${T.failedParts} not meshed${T.failedParts ? `: ${
      Object.entries(T.notMeshed).sort().map(([k, n]) => `${k} ${n}`).join(', ')}` : ''}), ${T.faces} faces with `
    + 'triangles');
  if (MODE === 'kerne') {
    console.log(`  not judged: distance ${T.unjudged.distance}, angle ${T.unjudged.angle}`);
    console.log('  the judge\'s distance over the limit max(d, tol), by tess-kerne\'s check:');
    for (const [k, b] of Object.entries(T.distanceBy).sort()) console.log(`    ${k}: ${bins(b)}`);
    console.log(`  past tess-kerne's bound or measure, confirmed by the search over the domain: ${T.pastBound}; `
      + `past the limit where it passed by samples, confirmed: ${T.pastSampledPass}; the judge overstating `
      + `(within them by that search): ${T.overstatedBound} and ${T.overstatedSampled}; re-checked in `
      + `${s(T.recheckMs)}`);
    if (RECHECK_PLANT) console.log(`  PLANT=${PLANT}: ${T.planted} faces planted, ${T.plantedCaught} found `
      + (PLANT === 'overstate' ? 'the judge overstating' : 'confirmed'));
    console.log(`  the judge's distance over tess-kerne's value where it has one: ${bins(T.ratioToKerne)}`);
    console.log('  the judge\'s angle over the angular deflection, by tess-kerne\'s normal check:');
    for (const [k, b] of Object.entries(T.angleBy).sort()) console.log(`    ${k}: ${bins(b)}`);
    const sorted = (b: Bins) => Object.entries(b).sort((x, y) => y[1] - x[1]).map(([k, n]) => `${k} ${n}`).join('; ');
    console.log(`  the judge's angle past 1.1 x where tess-kerne passed it, by surface: ${sorted(T.highBy)}`);
    console.log(`  the angle not judged, by why: ${sorted(T.angleWhy)}`);
    console.log(`  thin triangles' samples on an uncertain side of 90 deg: ${T.uncertainSamples} on `
      + `${T.uncertainFaces} faces; corners taken at their feet by an edge's or vertex's tolerance: ${T.allowed}`);
    console.log(`  time: the judge ${s(T.judgeMs)}; tess-kerne's meshing, summed over requests as its pool timed `
      + `them: wall ${s(T.meshWallMs)} (from posting to a worker to the result), CPU ${s(T.meshCpuMs)} (the worker's`
      + `${T.noCpu ? `; ${T.noCpu} requests without it` : ''}); the judge ${(T.judgeMs / T.meshWallMs).toFixed(3)} x `
      + `the wall, ${(T.judgeMs / T.meshCpuMs).toFixed(3)} x the CPU`);
    console.log('  files whose meshing\'s summed wall passes their workers x the file\'s time: '
      + `${T.overCapacity}${T.overCapacity ? ' (queueing counted as meshing: these times are wrong)' : ''}`);
    console.log(`  ${T.samples} samples (${T.local} local tries, ${T.windowed} windows, ${T.global} searches over `
      + `the domain), ${T.triangles} triangles`);
    console.log(`  the boundary test: ${T.boundaryWork} steps; its loop in JavaScript ${s(T.boundaryMs)}, `
      + `${(100 * T.boundaryMs / T.judgeMs).toFixed(2)} % of the judge's time`);
    for (const x of T.largest) console.log(`    ${x.where}: ${x.triangles} triangles, judge ${s(x.judgeMs)}, `
      + `boundary ${(100 * x.boundaryMs / x.judgeMs).toFixed(2)} %, meshing ${s(x.meshMs)} wall`);
    if (PLANT === 'queued') plantVerdict(1, T.overCapacity > 0 ? 1 : 0);
    if (PLANT === 'cpuCap') plantVerdict(1, (T.notMeshed.cpuTimeout ?? 0) > 0 ? 1 : 0);
    if (RECHECK_PLANT) plantVerdict(T.planted, T.plantedCaught);
  } else {
    for (const [who, F] of Object.entries(T.foreign)) {
      console.log(`  ${who}: ${F.faces} faces, ${F.judged} judged`);
      for (const [t, b] of Object.entries(F.byTarget)) console.log(`    ${t}: ${Object.entries(b).sort()
        .map(([k, n]) => `${k} ${n}`).join(', ')}`);
    }
  }
  console.log(`  ${((performance.now() - t0) / 1000).toFixed(0)} s, ${children || 1} processes`);
  console.log();
  for (const [k, t] of [...T.tally].sort((x, y) => y[1].n - x[1].n)) console.log(
    `${String(t.n).padStart(8)} ${k}  e.g. ${t.ex.join('; ')}`);
  for (const r of rows) console.log(r);
}

/** The part's tolerance as records.ts's partTolerance has it. */
function partTol(model: BrepData): number {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  const p = model.vertex.point;
  let any = false;
  for (let v = 0; v < p.length / 3; v++) {
    const x = [p[3 * v]!, p[3 * v + 1]!, p[3 * v + 2]!];
    if (!x.every(Number.isFinite)) continue;
    any = true;
    for (let c = 0; c < 3; c++) lo[c] = Math.min(lo[c]!, x[c]!), hi[c] = Math.max(hi[c]!, x[c]!);
  }
  const floor = any ? 1e-9 * Math.hypot(hi[0]! - lo[0]!, hi[1]! - lo[1]!, hi[2]! - lo[2]!) : 0;
  const u = model.part.uncertainty[0]!;
  return Math.max(Number.isFinite(u) && u > 0 ? u : 1e-5, floor);
}

/** One row per face with triangles of tess-kerne's result r, appended to DUMP.<pid>. */
function dump(file: string, part: number, model: BrepData, analysis: BrepAnalysis | undefined, r: TessellationResult) {
  const out = process.env.DUMP;
  if (!out) return;
  const rec = r.records!, er = edgeRecords(model, r), part0 = partTol(model);
  const g = (t: number | undefined) => (t !== undefined && Number.isFinite(t) && t > 0 ? t : 0);
  const rowOf = new Map<number, number>();
  er.entityId.forEach((id, k) => rowOf.set(id, k));
  // Stated per edge record: the larger of the part's and each row's (and its vertices') given tolerance where
  // healing recorded one, else the model's.
  const stated = new Float64Array(er.entityId.length).fill(part0);
  const e = model.edge, vt = model.vertex.tolerance;
  const eg = analysis?.edge.givenTolerance, vg = analysis?.vertex.givenTolerance;
  const st = (given: number | undefined, now: number) => (given !== undefined && Number.isFinite(given) ? g(given) : g(now));
  for (let row = 0; row < e.id.length; row++) {
    const k = rowOf.get(e.id[row]!);
    if (k === undefined) continue;
    const s0 = e.start[row]!, t0 = e.end[row]!;
    stated[k] = Math.max(stated[k]!, st(eg?.[row], e.tolerance[row]!), s0 >= 0 ? st(vg?.[s0], vt[s0]!) : 0,
      t0 >= 0 ? st(vg?.[t0], vt[t0]!) : 0);
  }
  const byFace = new Map<number, number[]>();
  for (let k = 0; k < er.entityId.length; k++)
    for (let q = er.faceStart[k]!; q < er.faceStart[k + 1]!; q++)
      (byFace.get(er.faceIds[q]!) ?? byFace.set(er.faceIds[q]!, []).get(er.faceIds[q]!)!).push(k);
  const faceTol = new Map<number, number>();
  for (let f = 0; f < model.face.id.length; f++) {
    const t = model.face.tolerance[f]!, tol = Number.isFinite(t) && t > part0 ? t : part0;
    faceTol.set(model.face.id[f]!, Math.max(faceTol.get(model.face.id[f]!) ?? 0, tol));
  }
  const tris = new Map<number, number>();
  for (const f of r.faces) if (f.entityId !== null) tris.set(f.entityId, (tris.get(f.entityId) ?? 0) + f.count / 3);
  const lines: string[] = [];
  for (let k = 0; k < rec.entityId.length; k++) {
    const id = rec.entityId[k]!, n = tris.get(id) ?? 0;
    if (!n) continue;
    let grown = 0, given = 0;
    for (const x of byFace.get(id) ?? []) grown = Math.max(grown, er.tolerance[x]!), given = Math.max(given, stated[x]!);
    lines.push([file, part, id, rec.maxSurfaceDeflectionMillimeters[k], rec.deflectionCheck[k], faceTol.get(id) ?? NaN,
      grown, given, n].join('\t'));
  }
  fs.appendFileSync(`${out}.${process.pid}`, lines.join('\n') + (lines.length ? '\n' : ''));
}
