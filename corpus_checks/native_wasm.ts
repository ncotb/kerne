// A backend's native build against its WebAssembly build (tess-kerne's, or BACKEND's: SMLib's or OCCT's), part by
// part: every B-rep part of every listed file (healed at import, as by default) meshed by both, each in a
// kerne-workers pool of its own (the native one in child processes, the backend's workerIsolation), each part's CPU
// time limited (MESH_CPU_MS; a part over it failed, on that build), at the medium profile under the rendering
// target, with edges, measures and records, and each part classified:
//   - sameBytes: positions, normals, indices and face ranges the same;
//   - sameTriangles: indices and face ranges the same, positions within STEPS float32 steps (the normals other);
//   - differ: other meshes of the same faces (refinement tipped by libm's last bits, docs/plans' native backends
//     plan, step 1's record), by the per-face area's relative difference and the part's triangle count's, binned;
//   - bothFailed, or failed on one build only.
// Problems (each listed): a part failed on one build only; a face with triangles from one build only; a face in
// error under the rendering target (cad-scene's classify of its records) from one build only; a result whose
// `ranAs` isn't the build its pool asked (a binding that didn't load). A face warned of by one build only is tallied
// with examples, not a problem (a face near a warning's line lands on either side: the same plan's fine record).
// Known problems (KNOWN, by backend: each by file, part and kind, with its reason) are listed apart; the rest, and a
// file that fails, are the problems, exit 1 (a planted run: plantVerdict). Known entries not seen are listed.
// The mesh cache isn't used: it keys both builds alike, so it would serve one build's mesh for the other's.
// Times per build are summed but not compared: both pools run at once, sharing the cores.
// Usage: node corpus_checks/native_wasm.ts [file-list.txt] [max MB, default 1000]   (progress on standard error)
//   BACKEND=kerne|smlib|occt  the backend (default kerne). OCCT's requests are tess-kerne's (OCCT has no memory
//               budget). SMLib's carry tess-kerne's expected counts, as FallbackTessellator's do: each part meshed
//               first by tess-kerne's WebAssembly module (bounded by its 4 GB), its reported counts the SMLib
//               requests' expectedTriangles, and both builds given the module's budget (DEFAULT_MEMORY_BUDGET), so
//               they compare at one budget and no part is meshed natively past it. A part without a count for every
//               face and surface item (SMLib's budget would be none) is meshed by neither build and listed: never
//               natively without a budget.
//   WORKERS=<n> workers per build in each process (default: half the process's share, runner.ts)
//   PLANT=<bug> a bug planted in the native build's results before they're compared, to prove the check sees it:
//               fail (each file's first part failed), face (each part's first meshed face emptied), error (each
//               part's first face's records without triangles: crit-complete an error), area (positions scaled 1%
//               about the part's origin: seen as a face's area off by over 0.5%), ranAs (said to be WebAssembly's);
//               with BACKEND=smlib, uncounted (each part's first reported count dropped: every part listed as left
//               out, none meshed)
// Several files at once (runner.ts: CHILDREN, MESH_WORKERS).
import fs from 'node:fs';
import type { ExpectedTriangles, FaceRecords, TessellationRequest, TessellationResult }
  from '../packages/cad-scene/src/index.ts';
import { classify, failedPart, MESH_PROFILES, TARGETS } from '../packages/cad-scene/src/index.ts';
import { importStep } from '../packages/step-import/src/index.ts';
import { DEFAULT_MEMORY_BUDGET, surfaceKinds } from '../packages/kerne-smlib/src/index.ts';
import { KernePool, PooledTessellator } from '../packages/kerne-workers/src/node.ts';
import { checkHeader, corpusFiles, errorKey, plantVerdict, shortName } from './corpus.ts';
import { addInto, importProgress, runFiles, type FileCheck } from './runner.ts';
import { FULL, logDefaults, logEnv, type CheckLogs } from './log-args.ts';
import { poolBuilds } from './run_as.ts';

/** A problem's kind: with its file and part, what KNOWN is keyed by. */
export type ProblemKind = 'ranAs' | 'nativeOnlyFailed' | 'wasmOnlyFailed' | 'meshedNativeOnly' | 'meshedWasmOnly'
  | 'errorNativeOnly' | 'errorWasmOnly';

/** A problem found: its file (shortName), part (its source id), kind, and its words for the log. */
export interface Problem { file: string; part: number | undefined; kind: ProblemKind; text: string }

/** A known divergence of a backend's two builds: its file, part and kind, and why it's known. */
export interface Known { file: string; part: number; kind: ProblemKind; why: string }

const GKV = 'gkv311-opencascade-dataset/step/';
const K1 = 'one face in error natively and meshed only as WebAssembly in the k1 UG translations of one model '
  + '(cause not investigated)';
const WASM_ERR = 'a face in error as WebAssembly only (cause not investigated)';
const TIPS = 'bug30790: OCCT on this file tips either way, faces in error by one build and meshed by the other';
const k1 = (file: string, face: string): Known[] => [{ file: GKV + file, part: 11, kind: 'errorNativeOnly',
  why: `${K1}: #${face}` }, { file: GKV + file, part: 11, kind: 'meshedWasmOnly', why: `${K1}: #${face}` }];
const tips = (part: number, ...kinds: ProblemKind[]): Known[] => kinds.map((kind) => ({ file: `${GKV}bug30790.step`,
  part, kind, why: TIPS }));

/**
 * The known divergences of each backend's two builds (corpus_checks/README.md's classification), listed apart and
 * not failed; any other problem, or a known one of another kind, fails. One not seen is listed, not failed.
 */
export const KNOWN: Record<'kerne' | 'smlib' | 'occt', readonly Known[]> = {
  kerne: [],
  smlib: [...k1('trj4_k1_top-ug-214.stp', '128'), ...k1('trj5_k1-ug-214.stp', '128'),
    ...k1('trj6_k1-ug-214.stp', '519'), ...k1('trj7_k1-ug-214.stp', '517'), ...k1('trj8_k1-ug-214.stp', '517'),
    { file: `${GKV}OCC5099.stp`, part: 14343, kind: 'errorWasmOnly', why: `${WASM_ERR}: #22328, #22788` },
    { file: `${GKV}OCC5099.stp`, part: 14343, kind: 'meshedNativeOnly', why: `${WASM_ERR}: #22328, #22788` },
    { file: `${GKV}trj4_s1-ec-214.stp`, part: 2017, kind: 'errorWasmOnly', why: `${WASM_ERR}: #2507` },
    { file: `${GKV}trj3_s1-ec-203.stp`, part: 1258, kind: 'errorWasmOnly', why: `${WASM_ERR}: #1461` },
    { file: `${GKV}trj3_s1-ec-214.stp`, part: 1132, kind: 'errorWasmOnly', why: `${WASM_ERR}: #1335` },
    { file: `${GKV}bug24055_8MTF-75LS05.step`, part: 93397, kind: 'errorWasmOnly', why: `${WASM_ERR}: #9652` },
    { file: `${GKV}as1_motor.step`, part: 6322, kind: 'wasmOnlyFailed', why: 'meshed natively (3.3 million '
      + 'triangles, about 8 GB), out of memory as WebAssembly (its 4 GB)' }],
  occt: [...tips(2448, 'errorNativeOnly', 'meshedWasmOnly'), ...tips(2445, 'meshedNativeOnly', 'errorWasmOnly'),
    ...tips(2439, 'errorNativeOnly', 'meshedWasmOnly'), ...tips(2421, 'meshedNativeOnly', 'errorWasmOnly'),
    ...tips(2418, 'meshedNativeOnly', 'errorWasmOnly'),
    ...tips(2409, 'meshedNativeOnly', 'errorNativeOnly', 'meshedWasmOnly', 'errorWasmOnly'),
    { file: `${GKV}bug24024_slow_import.stp`, part: 76247, kind: 'wasmOnlyFailed', why: 'meshed natively (437,500 '
      + 'triangles in about a minute), aborted inside OCCT as WebAssembly (mesh.partFailed, aborted)' }],
};

/**
 * The problems sorted by `known` (by file, part and kind): those it doesn't name (failures), those it does, with
 * the entry, and its entries none matched.
 */
export function sortProblems(problems: readonly Problem[], known: readonly Known[]):
  { failing: Problem[]; known: { p: Problem; k: Known }[]; unseen: Known[] } {
  const out = { failing: [] as Problem[], known: [] as { p: Problem; k: Known }[], unseen: [] as Known[] };
  const seen = new Set<Known>();
  for (const p of problems) {
    const k = known.find((x) => x.file === p.file && x.part === p.part && x.kind === p.kind);
    if (k) out.known.push({ p, k }), seen.add(k);
    else out.failing.push(p);
  }
  for (const k of known) if (!seen.has(k)) out.unseen.push(k);
  return out;
}

/** Float32 steps two builds' positions may differ by and still be the same triangles. */
export const STEPS = 4;
const EXAMPLES = 4;
const { linearDeflection: LIN, angularDeflection: ANG } = MESH_PROFILES.medium;
const PLANT = process.env.PLANT ?? '';
/** The backend compared (BACKEND), by its package and class. */
const BACKENDS = { kerne: ['tess-kerne', 'KerneTessellator'], smlib: ['kerne-smlib', 'SmlibTessellator'],
  occt: ['kerne-occt', 'OcctTessellator'] } as const;
/** What its logs were made with (log-args.ts): its defaults, tess-kerne's, SMLib's and OCCT's. */
export const logs: CheckLogs = {
  native_wasm: { args: FULL },
  native_wasm_smlib: { args: FULL, env: { BACKEND: 'smlib' } },
  native_wasm_occt: { args: FULL, env: { BACKEND: 'occt' } },
};

const BACKEND = logEnv(import.meta.filename, logs)('BACKEND') ?? 'kerne';
if (!Object.hasOwn(BACKENDS, BACKEND)) throw new Error(`BACKEND=${BACKEND}: kerne, smlib or occt`);
const [PKG, CLS] = BACKENDS[BACKEND as keyof typeof BACKENDS];
/** Each part's CPU limit, and its wall limit, a backstop (heal_effect.ts's). */
const MESH_CPU_MS = 120_000, MESH_WALL_MS = Math.max(4 * MESH_CPU_MS, 60_000);
type Build = 'native' | 'wasm';
const BUILDS: readonly Build[] = ['native', 'wasm'];

let maxBytes = 1000e6;
let pools: Record<Build, PooledTessellator>;
/** BACKEND=smlib: tess-kerne's WebAssembly module, for each part's expected counts. */
let counter: PooledTessellator | undefined;
type R = TessellationResult;

/** A build's outcome for a part: its result, or the error it threw. */
export type Outcome = R | Error;

export type Kind = 'sameBytes' | 'sameTriangles' | 'differ' | 'bothFailed' | 'nativeOnlyFailed' | 'wasmOnlyFailed';
/** Relative differences' bins: within 0.1%, 1%, 5%, past. */
export type Bin = '0.1%' | '1%' | '5%' | 'worse';
export const bin = (rel: number): Bin => (rel <= 1e-3 ? '0.1%' : rel <= 0.01 ? '1%' : rel <= 0.05 ? '5%' : 'worse');

/** One part's comparison: what kind, and the faces each build alone meshed, errs on or warns of. */
export interface PartComparison {
  kind: Kind;
  /** The build whose result says another `ranAs` than its pool asked, with what it said. */
  ranAsWrong: { build: Build; said: string }[];
  /** Faces (entity ids) with triangles from that build only. */
  meshedOnly: Record<Build, number[]>;
  /** Faces in error, or warned of, under the rendering target from that build only (its records classified). */
  errorOnly: Record<Build, number[]>;
  warnOnly: Record<Build, number[]>;
  triangles: Record<Build, number>;
  /** Faces meshed by both, and of them those with the same triangle count. */
  facesBoth: number;
  facesSameCount: number;
  /** Per face meshed by both, its mesh area's relative difference, binned; the largest, with its face. */
  areaBins: Record<Bin, number>;
  worstArea?: { face: number; rel: number };
}

/** Each face id's triangles and mesh area, over its ranges. */
export function faceAreas(r: R): Map<number, { area: number; tris: number }> {
  const out = new Map<number, { area: number; tris: number }>();
  const p = r.positions, ix = r.indices;
  for (const f of r.faces) {
    if (f.entityId === null) continue;
    const e = out.get(f.entityId) ?? { area: 0, tris: 0 };
    for (let k = f.start; k < f.start + f.count; k += 3) {
      const A = 3 * ix[k]!, B = 3 * ix[k + 1]!, C = 3 * ix[k + 2]!;
      const u0 = p[B]! - p[A]!, u1 = p[B + 1]! - p[A + 1]!, u2 = p[B + 2]! - p[A + 2]!;
      const v0 = p[C]! - p[A]!, v1 = p[C + 1]! - p[A + 1]!, v2 = p[C + 2]! - p[A + 2]!;
      e.area += Math.hypot(u1 * v2 - u2 * v1, u2 * v0 - u0 * v2, u0 * v1 - u1 * v0) / 2;
    }
    e.tris += f.count / 3;
    out.set(f.entityId, e);
  }
  return out;
}

/** The spacing of float32 values at x (its unit in the last place); the smallest normal one's at 0. */
export function f32Step(x: number): number {
  const a = Math.abs(Math.fround(x));
  if (a < 2 ** -126) return 2 ** -149;
  return 2 ** (Math.floor(Math.log2(a)) - 23);
}

const sameArray = (a: ArrayLike<number> | undefined, b: ArrayLike<number> | undefined) => {
  if (a === undefined || b === undefined) return a === b;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
};
const sameFaces = (a: R['faces'], b: R['faces']) => a.length === b.length
  && a.every((f, i) => f.entityId === b[i]!.entityId && f.start === b[i]!.start && f.count === b[i]!.count);

/** Each face's overall class under the rendering target, by its records, by entity id. */
export function classes(rec: FaceRecords, r: R): Map<number, 'pass' | 'warn' | 'error'> {
  const expected = new Map<number, number>();
  for (const x of r.reported ?? []) if (x.expected > 0) expected.set(x.entityId, x.expected);
  const ctx = { linearDeflection: LIN, angularDeflection: ANG, expected };
  const out = new Map<number, 'pass' | 'warn' | 'error'>();
  for (let k = 0; k < rec.entityId.length; k++) {
    out.set(rec.entityId[k]!, classify(rec, k, TARGETS.rendering, ctx).overall);
  }
  return out;
}

/** The two builds' outcomes for one part compared, each by the build its pool asked for. */
/**
 * A tess-kerne result's reported counts as SMLib's expectedTriangles (every face it reported, its count as reported:
 * 0 a count, NaN none), with its records' part size; none where it reported nothing.
 */
export function expectedOf(r: TessellationResult): ExpectedTriangles | undefined {
  const rep = r.reported ?? [];
  if (!rep.length) return undefined;
  return { entityId: Float64Array.from(rep, (x) => x.entityId), expected: Float64Array.from(rep, (x) => x.expected),
    partSize: r.records?.partSize ?? NaN };
}

/**
 * The faces and surface items of `kinds` (kerne-smlib's surfaceKinds) without a count in `e` (none, NaN or negative,
 * or id 0), sorted: where any is, SMLib's budget would be none (budget.ts's bytesOf).
 */
export function uncounted(kinds: ReadonlyMap<number, number>, e: ExpectedTriangles | undefined): number[] {
  const count = new Map<number, number>();
  if (e) for (let k = 0; k < e.entityId.length; k++) count.set(e.entityId[k]!, e.expected[k]!);
  const out: number[] = [];
  for (const id of kinds.keys()) {
    const n = count.get(id);
    if (!id || n === undefined || !(n >= 0)) out.push(id);
  }
  return out.sort((a, b) => a - b);
}

export function comparePart(o: Record<Build, Outcome>): PartComparison {
  const c: PartComparison = { kind: 'differ', ranAsWrong: [], meshedOnly: { native: [], wasm: [] },
    errorOnly: { native: [], wasm: [] }, warnOnly: { native: [], wasm: [] }, triangles: { native: 0, wasm: 0 },
    facesBoth: 0, facesSameCount: 0, areaBins: { '0.1%': 0, '1%': 0, '5%': 0, worse: 0 } };
  const failed = (x: Outcome) => x instanceof Error || failedPart(x);
  for (const b of BUILDS) {
    const x = o[b];
    if (!(x instanceof Error) && x.ranAs !== b) c.ranAsWrong.push({ build: b, said: x.ranAs ?? 'nothing' });
  }
  const fn = failed(o.native), fw = failed(o.wasm);
  if (fn || fw) {
    c.kind = fn && fw ? 'bothFailed' : fn ? 'nativeOnlyFailed' : 'wasmOnlyFailed';
    return c;
  }
  const n = o.native as R, w = o.wasm as R;
  c.triangles = { native: n.indices.length / 3, wasm: w.indices.length / 3 };
  const sameIx = sameArray(n.indices, w.indices) && sameFaces(n.faces, w.faces);
  if (sameIx && sameArray(n.positions, w.positions) && sameArray(n.normals, w.normals)) c.kind = 'sameBytes';
  else if (sameIx && n.positions.length === w.positions.length) {
    let within = true;
    for (let i = 0; i < n.positions.length && within; i++) {
      const a = n.positions[i]!, b = w.positions[i]!;
      within = Math.abs(a - b) <= STEPS * Math.max(f32Step(a), f32Step(b));
    }
    if (within) c.kind = 'sameTriangles';
  }
  const an = faceAreas(n), aw = faceAreas(w);
  for (const [id, x] of an) {
    const y = aw.get(id);
    if (x.tris > 0 && !(y && y.tris > 0)) c.meshedOnly.native.push(id);
    if (!(x.tris > 0 && y && y.tris > 0)) continue;
    c.facesBoth++;
    if (x.tris === y.tris) c.facesSameCount++;
    const rel = Math.abs(x.area - y.area) / Math.max(x.area, y.area, Number.MIN_VALUE);
    c.areaBins[bin(rel)]++;
    if (!c.worstArea || rel > c.worstArea.rel) c.worstArea = { face: id, rel };
  }
  for (const [id, y] of aw) if (y.tris > 0 && !((an.get(id)?.tris ?? 0) > 0)) c.meshedOnly.wasm.push(id);
  if (n.records && w.records) {
    const cn = classes(n.records, n), cw = classes(w.records, w);
    for (const [id, x] of cn) {
      const y = cw.get(id);
      if (y === undefined) continue;
      if (x === 'error' && y !== 'error') c.errorOnly.native.push(id);
      if (y === 'error' && x !== 'error') c.errorOnly.wasm.push(id);
      if (x === 'warn' && y === 'pass') c.warnOnly.native.push(id);
      if (y === 'warn' && x === 'pass') c.warnOnly.wasm.push(id);
    }
  }
  return c;
}

/** PLANT's bug on the native build's outcome for a part (`first`: the file's first part); whether it changed it. */
export function plant(o: Outcome, first: boolean, what = PLANT): { o: Outcome; changed: boolean } {
  if (o instanceof Error || !what) return { o, changed: false };
  if (what === 'fail') return first ? { o: new Error('planted'), changed: true } : { o, changed: false };
  if (what === 'ranAs') return { o: { ...o, ranAs: 'wasm' }, changed: true };
  if (what === 'area') {
    const positions = Float32Array.from(o.positions, (v) => v * 1.01);
    return { o: { ...o, positions }, changed: o.indices.length > 0 };
  }
  if (what === 'face') {
    const k = o.faces.findIndex((f) => f.count > 0 && f.entityId !== null);
    if (k < 0) return { o, changed: false };
    // (Every range of that face emptied, so no triangles of it remain.)
    const id = o.faces[k]!.entityId;
    return { o: { ...o, faces: o.faces.map((f) => (f.entityId === id ? { ...f, count: 0 } : f)) }, changed: true };
  }
  if (what === 'error' && o.records && o.records.entityId.length > 0) {
    const triangles = o.records.triangles.slice();
    triangles[0] = 0;
    return { o: { ...o, records: { ...o.records, triangles } }, changed: true };
  }
  return { o, changed: false };
}

/** Whether the comparison shows PLANT's bug. */
export function plantSeen(c: PartComparison, what = PLANT): boolean {
  if (what === 'fail') return c.kind === 'nativeOnlyFailed';
  if (what === 'ranAs') return c.ranAsWrong.some((x) => x.build === 'native');
  if (what === 'area') return (c.worstArea?.rel ?? 0) > 5e-3;
  if (what === 'face') return c.meshedOnly.wasm.length > 0;
  if (what === 'error') return c.errorOnly.native.length > 0;
  return false;
}

const fresh = () => ({
  files: 0, skippedBig: 0, parts: 0, plantedParts: 0, plantedSeen: 0,
  kinds: { sameBytes: 0, sameTriangles: 0, differ: 0, bothFailed: 0, nativeOnlyFailed: 0, wasmOnlyFailed: 0 } as
    Record<Kind, number>,
  triangles: { native: 0, wasm: 0 }, ms: { native: 0, wasm: 0, parts: 0 },
  /** Over the parts both meshed: the part's triangle count's relative difference, binned. */
  partTris: { '0.1%': 0, '1%': 0, '5%': 0, worse: 0 } as Record<Bin, number>,
  faces: { both: 0, sameCount: 0 },
  areas: { '0.1%': 0, '1%': 0, '5%': 0, worse: 0 } as Record<Bin, number>,
  warnOnly: { native: 0, wasm: 0 },
  problems: [] as Problem[],
  /** By key, a count and examples: what's tallied but not a problem. */
  tally: new Map<string, { n: number; ex: string[] }>(),
  plantedMissed: [] as string[],
  /** BACKEND=smlib: the parts left out, without a count for every face and surface item, and why. */
  uncounted: [] as string[],
});
type Tallies = ReturnType<typeof fresh>;

/** Each build's pool's workers in a child, given the child's meshing workers (WORKERS overrides). */
const workersEach = (meshWorkers: number) => Number(process.env.WORKERS ?? Math.max(1, Math.floor(meshWorkers / 2)));

export const check: FileCheck<undefined, Tallies> = {
  // (Each build's pool asks its build; SMLib's check counts with tess-kerne's WebAssembly build beside them.)
  pools: (meshWorkers) => [...BUILDS.map((runAs) => ({ backend: PKG, options: { runAs },
    workers: workersEach(meshWorkers) })),
    ...(BACKEND === 'smlib' ? [{ backend: 'tess-kerne' as const, options: { runAs: 'wasm' as const },
      workers: workersEach(meshWorkers) }] : [])],
  async setup({ meshWorkers, args }) {
    maxBytes = Number(args[1] ?? 1000) * 1e6;
    const workers = workersEach(meshWorkers);
    const pool = (runAs: Build) => new PooledTessellator(new KernePool({ ...poolBuilds(),
      backend: { module: import.meta.resolve(`../packages/${PKG}/src/index.ts`), export: CLS, options: { runAs } },
      workers, cpuTimeoutMs: MESH_CPU_MS, timeoutMs: MESH_WALL_MS }));
    pools = { native: pool('native'), wasm: pool('wasm') };
    if (BACKEND === 'smlib') {
      counter = new PooledTessellator(new KernePool({ ...poolBuilds(), backend: { module: import.meta.resolve(
        '../packages/tess-kerne/src/index.ts'), export: 'KerneTessellator', options: { runAs: 'wasm' } }, workers,
      cpuTimeoutMs: MESH_CPU_MS, timeoutMs: MESH_WALL_MS }));
      await counter.init();
    }
    await Promise.all(BUILDS.map((b) => pools[b].init()));
  },
  async teardown() {
    await Promise.all(BUILDS.map((b) => pools[b].dispose()));
    counter?.dispose();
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
    const { scene } = await importStep(new Uint8Array(bytes), importProgress(ctx));
    const parts = scene.parts.filter((p) => p.brep);
    let done = 0;
    const results = await Promise.all(parts.map(async (p) => {
      const req: TessellationRequest = { target: TARGETS.rendering, format: 'cad-brep',
        data: new Uint8Array(p.brep!.model.buffer),
        ...(p.brep!.analysis ? { analysis: new Uint8Array(p.brep!.analysis.buffer) } : {}),
        origin: p.origin, linearDeflection: LIN, angularDeflection: ANG, edges: true, measures: true, records: true };
      let asked = req;
      if (counter) {
        // (SMLib's budget from tess-kerne's counts; none for every face and surface item: the part left out.)
        const k = await counter.tessellate({ ...req, edges: false, measures: false })
          .catch((e: Error) => e);
        if (PLANT === 'uncounted' && !(k instanceof Error)) k.reported = k.reported?.slice(1);
        const e = k instanceof Error ? undefined : expectedOf(k);
        const missing = uncounted(surfaceKinds(p.brep!.model), e);
        if (!e || missing.length) {
          return { p, uncountedFaces: e ? missing : 'all' as const, n: undefined, w: undefined };
        }
        asked = { ...req, expectedTriangles: e, memoryBudget: DEFAULT_MEMORY_BUDGET };
      }
      // (Each result's worker CPU time, as the pool measured it: a wall time from here would count the queue's wait.)
      const run = async (b: Build) => {
        const r: Outcome = await pools[b].tessellate(asked).catch((e: Error) => e);
        return { r, ms: r instanceof Error ? undefined : pools[b].pool.timesOf(r)?.cpuMs };
      };
      const [n, w] = await Promise.all([run('native'), run('wasm')]);
      ctx.progress(`meshed ${++done}/${parts.length}`);
      return { p, n, w };
    }));
    results.forEach((x, i) => {
      const { p } = x;
      const where = `${name} #${p.sources[0]?.id ?? '?'}`;
      const problem = (kind: ProblemKind, text: string) => T.problems.push({ file: name, part: p.sources[0]?.id,
        kind, text: `${where}: ${text}` });
      const { n, w } = x;
      if (!n || !w) {
        const u = x.uncountedFaces!;
        T.uncounted.push(`${where}: ${u === 'all' ? 'tess-kerne gave no counts'
          : `no count for #${u.slice(0, 8).join(', #')}${u.length > 8 ? ', ...' : ''}`}`);
        return;
      }
      T.parts++;
      // (Only parts both builds meshed with a CPU time, so the two sums are over the same parts.)
      if (n.ms !== undefined && w.ms !== undefined) {
        T.ms.native += n.ms;
        T.ms.wasm += w.ms;
        T.ms.parts++;
      }
      const planted = plant(n.r, i === 0);
      if (planted.changed) T.plantedParts++;
      const c = comparePart({ native: planted.o, wasm: w.r });
      if (planted.changed) {
        if (plantSeen(c)) T.plantedSeen++;
        else T.plantedMissed.push(where);
      }
      T.kinds[c.kind]++;
      for (const x of c.ranAsWrong) problem('ranAs', `${x.build} pool's result ran as ${x.said}`);
      const why = (o: Outcome) => (o instanceof Error ? errorKey(o) : 'no triangles, an error said');
      if (c.kind === 'nativeOnlyFailed') problem('nativeOnlyFailed', `failed natively only: ${why(planted.o)}`);
      if (c.kind === 'wasmOnlyFailed') problem('wasmOnlyFailed', `failed as WebAssembly only: ${why(w.r)}`);
      if (c.kind === 'bothFailed') note(`failed on both: ${why(planted.o)}`, where);
      if (c.kind === 'nativeOnlyFailed' || c.kind === 'wasmOnlyFailed' || c.kind === 'bothFailed') return;
      T.triangles.native += c.triangles.native;
      T.triangles.wasm += c.triangles.wasm;
      const tn = c.triangles.native, tw = c.triangles.wasm;
      T.partTris[bin(Math.abs(tn - tw) / Math.max(tn, tw, 1))]++;
      T.faces.both += c.facesBoth;
      T.faces.sameCount += c.facesSameCount;
      for (const b of Object.keys(c.areaBins) as Bin[]) T.areas[b] += c.areaBins[b];
      if (c.worstArea && c.worstArea.rel > 0.01) {
        note('a face whose area differs by over 1%', `${where} face #${c.worstArea.face}: `
          + `${(100 * c.worstArea.rel).toFixed(2)}%`);
      }
      for (const b of BUILDS) {
        const other = b === 'native' ? 'WebAssembly' : 'natively';
        const label = b === 'native' ? 'natively' : 'as WebAssembly';
        if (c.meshedOnly[b].length) {
          problem(b === 'native' ? 'meshedNativeOnly' : 'meshedWasmOnly', `faces meshed ${label} only (none ${other}): `
            + `#${c.meshedOnly[b].join(', #')}`);
        }
        if (c.errorOnly[b].length) {
          problem(b === 'native' ? 'errorNativeOnly' : 'errorWasmOnly', `faces in error ${label} only: `
            + `#${c.errorOnly[b].join(', #')}`);
        }
        T.warnOnly[b] += c.warnOnly[b].length;
        for (const id of c.warnOnly[b]) note(`a face warned of ${label} only`, `${where} face #${id}`);
      }
    });
    return T;
  },
};

const pct = (a: number, b: number) => (b ? `${(100 * a / b).toFixed(1)}%` : '-');
const bins = (b: Record<Bin, number>) => `within 0.1% ${b['0.1%']}, 1% ${b['1%']}, 5% ${b['5%']}, worse ${b.worse}`;

if (import.meta.main) {
  const argv = logDefaults(import.meta.filename, logs);
  console.log(await checkHeader(`${PKG}: native against WebAssembly (each pool asks its build: runAs)`));
  maxBytes = Number(argv[1] ?? 1000) * 1e6;
  const all = fresh();
  const t0 = performance.now();
  const failedFiles: string[] = [];
  const { children, meshWorkers } = await runFiles(import.meta.url, check,
    corpusFiles(argv[0]).map((f) => ({ path: f, job: undefined })), argv,
    (f, out) => {
      if ('error' in out) { failedFiles.push(`${shortName(f)}: ${out.error.split('\n')[0]}`); return; }
      const r = out.result;
      for (const [k, t] of r.tally) {
        const u = all.tally.get(k) ?? { n: 0, ex: [] };
        u.n += t.n;
        for (const e of t.ex) if (u.ex.length < EXAMPLES) u.ex.push(e);
        all.tally.set(k, u);
      }
      const { tally: _t, ...rest } = r;
      addInto(all, rest);
    });
  const workers = workersEach(meshWorkers);
  console.log(`${all.files} files (${all.skippedBig} over the size limit), ${children} at once, ${workers} workers `
    + `per build in each, ${((performance.now() - t0) / 1000).toFixed(0)} s`);
  console.log(`parts ${all.parts}: the same bytes ${all.kinds.sameBytes}, the same triangles (positions within `
    + `${STEPS} float32 steps) ${all.kinds.sameTriangles}, other meshes ${all.kinds.differ}; failed on both `
    + `${all.kinds.bothFailed}, natively only ${all.kinds.nativeOnlyFailed}, as WebAssembly only `
    + `${all.kinds.wasmOnlyFailed}`);
  console.log(`triangles over the parts both meshed: natively ${all.triangles.native}, as WebAssembly `
    + `${all.triangles.wasm} (${pct(all.triangles.native - all.triangles.wasm, all.triangles.wasm)})`);
  console.log(`  each part's count's difference: ${bins(all.partTris)}`);
  console.log(`faces meshed by both ${all.faces.both}, with the same triangle count ${all.faces.sameCount} `
    + `(${pct(all.faces.sameCount, all.faces.both)})`);
  console.log(`  each face's area's difference: ${bins(all.areas)}`);
  console.log(`faces warned of under the rendering target by one build only: natively ${all.warnOnly.native}, as `
    + `WebAssembly ${all.warnOnly.wasm}`);
  console.log(`meshing CPU time (the workers', over the ${all.ms.parts} parts both builds meshed; both pools at once): `
    + `natively ${(all.ms.native / 1000).toFixed(0)} s, as WebAssembly ${(all.ms.wasm / 1000).toFixed(0)} s`);
  if (BACKEND === 'smlib') {
    console.log(`parts left out, without tess-kerne's count for every face and surface item (SMLib's budget would be `
      + `none): ${all.uncounted.length}`);
    for (const u of all.uncounted) console.log(`  ${u}`);
  }
  console.log('tallied (count, examples):');
  for (const [k, t] of [...all.tally].sort((a, b) => b[1].n - a[1].n || (a[0] < b[0] ? -1 : 1))) {
    console.log(`  ${String(t.n).padStart(6)} ${k}: ${t.ex.join('; ')}`);
  }
  // (Known divergences listed apart, by file, part and kind; a file that failed is always a problem.)
  const sorted = sortProblems(all.problems, KNOWN[BACKEND as keyof typeof KNOWN]);
  console.log(`known problems ${sorted.known.length} (KNOWN, by file, part and kind)`);
  for (const { p, k } of sorted.known) console.log(`  ${p.text} [${k.why}]`);
  if (sorted.unseen.length) console.log(`known, not seen ${sorted.unseen.length}`);
  for (const k of sorted.unseen) console.log(`  ${k.file} #${k.part} ${k.kind} [${k.why}]`);
  const problems = [...failedFiles.map((x) => `file failed: ${x}`), ...sorted.failing.map((p) => p.text)];
  console.log(`problems ${problems.length}`);
  for (const p of problems) console.log(`  ${p}`);
  if (PLANT === 'uncounted') {
    console.log(`planted ${PLANT}: ${all.uncounted.length} parts left out, ${all.parts} meshed`);
    plantVerdict(1, all.uncounted.length > 0 && all.parts === 0 ? 1 : 0);
  } else if (PLANT) {
    console.log(`planted ${PLANT}: ${all.plantedSeen} of ${all.plantedParts} parts seen`);
    for (const m of all.plantedMissed.slice(0, 20)) console.log(`  missed: ${m}`);
    plantVerdict(all.plantedParts, all.plantedSeen);
  // (A planted run's problems are its plants': plantVerdict decides.)
  } else if (problems.length) process.exitCode = 1;
}
