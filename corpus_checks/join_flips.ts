// The fallback's holes and the join's split refusals (joinEdges' splitFlips, "a split would turn a triangle over"):
// each file imported, its parts healed (cad-heal's default fixes, in the pool's workers, as kerne-cli convert's
// --heal), then meshed by tessellateScene through ours then SMLib (FallbackTessellator, per face) at each run given
// (profile:target). Every composite (ours's mesh with faces taken from SMLib's) the fallback tidies is joined here
// first as the tidy will (joinEdges on the composite, then zipFaces on the faces taken beside edges it leaves open,
// as zipJoin does): for each face taken, its edges the join leaves open with why (JoinSkip, and splitFlips' whys, the
// points moved onto the edge and kept: SplitFlipsWhy) and the zip's reason for the face (ZipSkip's kind, or zipped);
// and every edge refused as splitFlips, whether the tidy (the zip, then the join) leaves it open. A face the fallback
// took and that has no triangles in the mesh tessellateScene keeps (put back after its composite was in error) is a
// hole: counted from its last composite, by whether an edge of it was refused as splitFlips (path 2), with the whys
// and the zip's reasons, and listed. For each face taken, its triangles in the composite before the join crossing its
// neighbours' (join_crossings.ts), and the deep crossings, an overlap past the slivers along an edge: the holes
// classed by their edges' whys and by those, against the faces taken and kept (a control).
//   PLANT=nozip: the tidy's zip off, so nothing the zip would mend is: every refused edge must be counted open (the
//   miscounted reported, exit 1 if any, or if no edge was refused).
//   PLANT=overlap: in each composite, a copy of a neighbour's triangle shrunk about its centroid added to the first
//   face taken before its crossings are counted: each such face must show a deep crossing (exit 1 if one doesn't, or
//   if nothing was planted).
// Usage: node --max-old-space-size=12000 corpus_checks/join_flips.ts <profile:target>[,...] <list> [<list> ...];
// each file in a child of the runner's (runner.ts: CHILDREN, MESH_WORKERS, the memory budget), whose three pools
// (ours, SMLib, jobs) have its meshing workers each.
//   B=<checkout>: an A/B of the join: each file imported and healed once, then meshed by this checkout's cad-scene (A)
//   and by the other's (B: its tessellateScene and FallbackTessellator, its tidies run by its own copy of this
//   check), each part's kept mesh hashed (SHA-256 of its positions, indices and face ranges); every part whose
//   meshes differ listed, with its holes in each. The tallies are A's.
//   B's modules are its own instances, so they are readied as A's are (otherTidy): its judge and area oracle set, on
//   this thread and in each worker before its tidies. Where B is this checkout's commit, both clean, every part must
//   match (exit 1 if one doesn't); a tidy of B's that fails is counted by its error's code.
//   PLANT=hash (with B): each file's first part with a mesh, its first position moved in B's mesh before hashing: each
//   must be listed as differing (exit 1 if one isn't, or if nothing was planted).
//   PLANT=unready (with B of the same commit): B's modules left as they load in the workers, its tidies failing for
//   want of a judge (MeshJudgeError's noMeshJudge): parts must differ and its tidies fail so (exit 1 if none do).
// The record of the 46 holes this check was made to find: join_flips.md.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import zlib from 'node:zlib';
import { openBrep } from '../packages/cad-brep/src/index.ts';
import { composeResults, edgeUsers, type JoinSkip, joinEdges, type Mesh, MESH_PROFILES, type MeshProfile,
  openEdges, type SplitFlipsWhy, type TargetName, type Tidied, type Tidier, tidyHere,
  type TessellationResult, type TidyRequest, zipFaces, floatPositions } from '../packages/cad-scene/src/index.ts';
import { poolHealer } from '../packages/cad-heal/src/index.ts';
import { healImported, importStep } from '../packages/step-import/src/index.ts';
import { KernePool, PooledTessellator } from '../packages/kerne-workers/src/node.ts';
import { checkHeader, corpusFiles, shortName, judgeHere } from './corpus.ts';
import { backendOptions, poolBuilds } from './run_as.ts';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { faceCrossings } from './join_crossings.ts';
import { logDefaults, type CheckLogs } from './log-args.ts';
import { type FileCheck, runFiles } from './runner.ts';

/** What its logs were made with (log-args.ts): its defaults. */
export const logs: CheckLogs = {
  join_flips: { args: ['fine:rendering,fine:manufacturing,fine:analysis,medium:rendering,'
      + 'medium:manufacturing,medium:analysis', 'test_corpus/demos.txt'], env: { IDLE_MS: '0' } },
};

const PLANT = process.env.PLANT ?? '';

/** An edge a face taken leaves open in its composite once joined: why the join left it. */
export interface OpenEdge {
  edge: number;
  skip?: JoinSkip;
  moved?: SplitFlipsWhy;
  kept?: SplitFlipsWhy;
}
/** A composite's face taken from the fallback: its edges the join leaves open, and the zip's reason for it. */
export interface Taken {
  face: number;
  open: OpenEdge[];
  zip: string;
  /** In the composite before the join: pairs of its triangles crossing its neighbours', the deep ones, its own. */
  crossings: number;
  deep: number;
  self: number;
  /** The neighbours it overlaps deeply, by id. */
  over: number[];
  /** PLANT=overlap: the triangle planted in it. */
  planted?: true;
}
/** A composite: its faces taken, and its edges refused as splitFlips, each still open after the tidy or not. */
export interface Composite {
  taken: Taken[];
  refused: { edge: number; open: boolean; moved?: SplitFlipsWhy; kept: SplitFlipsWhy }[];
}

/** The job: a tidy as tidyHere, and for a composite, what its join and zip do (Composite). */
export function flipTidy(req: TidyRequest): { tidied: Tidied; composite?: Composite } {
  const d = openBrep(req.model);
  const options = PLANT === 'nozip' ? { ...req.options, zip: false } : req.options;
  const tidied = tidyHere(d, { ...req, options });
  if (!req.compose || !req.options.join) return { tidied };
  const defl = req.options.deflection, faces = new Set(req.compose.faces);
  const composed = composeResults(d, req.result, req.compose.with, faces);
  const j = joinEdges(d, composed, defl), users = edgeUsers(d);
  // (The faces taken beside an edge the join leaves open: those zipJoin zips.)
  const need = new Set<number>();
  for (const e of j.open) for (const f of users.get(e) ?? []) if (faces.has(f)) need.add(f);
  const z = need.size ? zipFaces(d, composed, defl, need) : undefined;
  const still = new Set(openEdges(d, tidied.result).open);
  const first = PLANT === 'overlap' ? plantOverlap(d, composed, faces) : undefined;
  const crossed = faceCrossings(d, first?.result ?? composed, faces, defl);
  const taken: Taken[] = [...faces].map((face) => ({ face, crossings: crossed.get(face)!.neighbours,
    deep: crossed.get(face)!.deep, self: crossed.get(face)!.self, over: crossed.get(face)!.over,
    ...(face === first?.face ? { planted: true as const } : {}), zip: !need.has(face) ? 'not needed'
    : z!.skipped.get(face)?.kind ?? 'zipped', open: j.open.filter((e) => users.get(e)?.includes(face)).map((edge) => {
    const w = j.flips.get(edge), skip = j.skipped.get(edge);
    return { edge, ...(skip ? { skip } : {}), ...(w?.moved ? { moved: w.moved } : {}), ...(w ? { kept: w.kept } : {}) };
  }) }));
  const refused = [...j.flips].map(([edge, w]) => ({ edge, open: still.has(edge), ...w }));
  return { tidied, composite: { taken, refused } };
}

/** A job's failure, as otherTidy returns it: the error's code, which a thread's rethrow would lose. */
export interface TidyFailed {
  failed: string;
}

// Each other checkout's flipTidy, once its modules are ready (readyOther), by the checkout's path.
const others = new Map<string, Promise<typeof flipTidy>>();

/**
 * Readies another checkout's modules on this thread as judgeHere does this one's (its corpus.ts judgeHere, where it
 * has one: one without predates the judge being required). A worker's oracleHere sets the judge, the area oracle and
 * cad-geom's module only on the instances its own kerne-workers imports, this checkout's; the other's cad-scene, a
 * separate instance, would else throw MeshJudgeError (noMeshJudge) in every tidy and fail its part.
 */
export async function readyOther(checkout: string): Promise<void> {
  const c = await import(pathToFileURL(`${checkout}/corpus_checks/corpus.ts`).href) as
    { judgeHere?: () => Promise<void> };
  await c.judgeHere?.();
}

/**
 * The job for B: `checkout`'s flipTidy, its modules readied first (readyOther). An error with a code comes back as
 * TidyFailed, so the caller can count it by its code.
 */
export async function otherTidy(input: { checkout: string; req: TidyRequest }):
  Promise<ReturnType<typeof flipTidy> | TidyFailed> {
  let f = others.get(input.checkout);
  if (!f) {
    const own = pathToFileURL(`${input.checkout}/corpus_checks/join_flips.ts`).href;
    others.set(input.checkout, f = (PLANT === 'unready' ? Promise.resolve() : readyOther(input.checkout))
      .then(async () => (await import(own) as typeof import('./join_flips.ts')).flipTidy));
  }
  const tidy = await f;
  try {
    return tidy(input.req);
  } catch (e) {
    const code = (e as { code?: unknown }).code;
    if (typeof code === 'string') return { failed: code };
    throw e;
  }
}

/**
 * PLANT=overlap: a copy of a neighbour's first triangle, shrunk to half about its centroid, added to the first face of
 * `faces` that has a neighbour with triangles: it lies inside that triangle, so it must count as a deep crossing.
 */
function plantOverlap(d: ReturnType<typeof openBrep>, r: TessellationResult, faces: ReadonlySet<number>):
  { result: TessellationResult; face: number } | undefined {
  const users = edgeUsers(d);
  for (const face of faces) {
    for (const [, fs] of users) {
      if (!fs.includes(face)) continue;
      for (const g of fs) {
        const range = g === face ? undefined : r.faces.find((x) => x.entityId === g && x.count >= 3);
        if (!range) continue;
        const c = [0, 1, 2].map((k) => Array.from(r.positions.subarray(3 * r.indices[range.start + k]!,
          3 * r.indices[range.start + k]! + 3)));
        const m = [0, 1, 2].map((j) => (c[0]![j]! + c[1]![j]! + c[2]![j]!) / 3);
        const at = r.positions.length / 3, positions = new Float32Array(r.positions.length + 9);
        positions.set(r.positions);
        for (let k = 0; k < 3; k++) for (let j = 0; j < 3; j++) positions[3 * (at + k) + j] = (c[k]![j]! + m[j]!) / 2;
        const indices = new Uint32Array(r.indices.length + 3);
        indices.set(r.indices);
        indices.set([at, at + 1, at + 2], r.indices.length);
        const faces2 = [...r.faces, { entityId: face, start: r.indices.length, count: 3 }];
        return { result: { ...r, positions, indices, faces: faces2, normals: undefined } as TessellationResult, face };
      }
    }
  }
  return undefined;
}

/** One run's tallies (profile:target), a file's or the merged files'. */
export interface Tally {
  parts: number;
  composed: number;
  composites: number;
  refused: number;
  refusedOpen: number;
  holes: number;
  path2: number;
  why: Map<string, number>;
  zip: Map<string, number>;
  other: Map<string, number>;
  classes: Map<string, number>;
  control: Map<string, number>;
  refusedWhy: Map<string, number>;
  listed: string[];
}

/** A file's result: each run's tallies (in the runs' order), the A/B's and the plants' counts. */
export interface FlipsResult {
  runs: Tally[];
  differing: string[];
  compared: number;
  plantedHash: number;
  seenHash: number;
  planted: number;
  unseen: number;
  miscounted: number;
  /** B's tidies that failed, by their error's code. */
  failedTidies: Map<string, number>;
}

const fresh = (): Tally => ({ parts: 0, composed: 0, composites: 0, refused: 0, refusedOpen: 0, holes: 0, path2: 0,
  why: new Map(), zip: new Map(), other: new Map(), classes: new Map(), control: new Map(), refusedWhy: new Map(),
  listed: [] });
const bump = (m: Map<string, number>, k: string, n = 1) => m.set(k, (m.get(k) ?? 0) + n);

/**
 * A file's result added to the files' before it. Maps take keys in the order they first came, file by file, so the
 * tables' ties (sorted by count, stably) list as one process over the files in order would.
 */
export function mergeFlips(all: FlipsResult, r: FlipsResult): void {
  r.runs.forEach((x, k) => {
    const T = all.runs[k]!;
    for (const n of ['parts', 'composed', 'composites', 'refused', 'refusedOpen', 'holes', 'path2'] as const) {
      T[n] += x[n];
    }
    for (const m of ['why', 'zip', 'other', 'classes', 'control', 'refusedWhy'] as const) {
      for (const [key, n] of x[m]) bump(T[m], key, n);
    }
    for (const l of x.listed) T.listed.push(l);
  });
  for (const l of r.differing) all.differing.push(l);
  for (const n of ['compared', 'plantedHash', 'seenHash', 'planted', 'unseen', 'miscounted'] as const) all[n] += r[n];
  for (const [key, n] of r.failedTidies) bump(all.failedTidies, key, n);
}

/** A result with nothing in it, for `runs` runs. */
export const freshFlips = (runs: number): FlipsResult => ({ runs: Array.from({ length: runs }, fresh), differing: [],
  compared: 0, plantedHash: 0, seenHash: 0, planted: 0, unseen: 0, miscounted: 0, failedTidies: new Map() });

/** The runs (profile:target) a command line's first argument names; throws on one it doesn't know. */
export function runsOf(arg: string | undefined): [MeshProfile, TargetName][] {
  const runs = (arg ?? '').split(',').map((r) => r.split(':') as [MeshProfile, TargetName]);
  if (!runs.length || runs.some(([p, t]) => !MESH_PROFILES[p] || !['rendering', 'manufacturing', 'analysis']
    .includes(t))) throw new Error('usage: join_flips.ts <profile:target>[,...] <list> [<list> ...]');
  return runs;
}

type Scene = typeof import('../packages/cad-scene/src/index.ts');
/** A side of the A/B: a cad-scene's tessellateScene through its fallback, and the composites its tidies made. */
interface Side {
  api: Scene;
  chain: InstanceType<Scene['FallbackTessellator']>;
  composites: Map<ArrayBufferLike, Composite[]>;
  failedTidies: Map<string, number>;
}

// A child's own: its pools, its sides, its command line's runs. Set by setup.
let runs: [MeshProfile, TargetName][] = [];
let workers = 1;
let kerne: PooledTessellator, smlib: PooledTessellator, jobs: KernePool;
let A: Side, B: Side | undefined;

/** B's checkout, from B= (A/B mode), resolved; none without it. */
const otherCheckout = () => (process.env.B ? path.resolve(process.env.B) : undefined);

/**
 * A side (above): its tidies run that checkout's flipTidy in the jobs pool, each part's composites kept in order by
 * its model's buffer (the fallback composes a part again where it puts a face back).
 */
async function side(api: Scene, checkout?: string): Promise<Side> {
  const composites = new Map<ArrayBufferLike, Composite[]>(), failedTidies = new Map<string, number>();
  const job = { module: import.meta.url, export: checkout ? 'otherTidy' : 'flipTidy' };
  const tidier: Tidier = async (req, meter) => {
    const o = await jobs.run<{ tidied: Tidied; composite?: Composite } | TidyFailed>(job,
      checkout ? { checkout, req } : req, meter ? { meter } : {});
    if ('failed' in o) {
      bump(failedTidies, o.failed);
      throw new Error(`B's tidy failed: ${o.failed}`);
    }
    if (o.composite) {
      const c = composites.get(req.model.buffer) ?? [];
      c.push(o.composite);
      composites.set(req.model.buffer, c);
    }
    return o.tidied;
  };
  const chain = new api.FallbackTessellator(kerne, smlib, { tidier });
  await chain.init();
  return { api, chain, composites, failedTidies };
}

const hash = (m: Mesh | undefined) => {
  if (!m) return 'no mesh';
  const h = createHash('sha256');
  const p = floatPositions(m);
  h.update(new Uint8Array(p.buffer, p.byteOffset, p.byteLength));
  h.update(new Uint8Array(m.indices.buffer, m.indices.byteOffset, m.indices.byteLength));
  h.update(JSON.stringify(m.faces));
  return h.digest('hex');
};
/** A part's holes: each face taken by its last composite that has no triangles in the kept mesh. */
const holesOf = (cs: Composite[] | undefined, m: Mesh | undefined) => {
  const last = new Map<number, Taken>();
  for (const c of cs ?? []) for (const t of c.taken) last.set(t.face, t);
  const meshed = new Set(m ? m.faces.filter((x) => x.count > 0).map((x) => x.source) : []);
  return { last, meshed, holes: [...last.keys()].filter((f) => !meshed.has(f)) };
};
const overlap = (t: Taken) => (t.deep ? 'overlapping a neighbour' : t.crossings ? 'crossing one along an edge only'
  : 'crossing none');

/**
 * The per-file part, in the runner's children: a child's pools are ours and SMLib (WebAssembly or native, as RUN_AS
 * says) and a pool of jobs (healing, the tidies), `meshWorkers` workers each.
 */
export const check: FileCheck<undefined, FlipsResult> = {
  pools: (meshWorkers) => [{ backend: 'tess-kerne', workers: meshWorkers },
    { backend: 'kerne-smlib', workers: meshWorkers }, { workers: meshWorkers }],
  async setup({ meshWorkers, args }) {
    runs = runsOf(args[0]);
    workers = meshWorkers;
    const pool = (pkg: string, cls: string) => new PooledTessellator(new KernePool({ ...poolBuilds(),
      backend: { module: import.meta.resolve(`../packages/${pkg}/src/index.ts`), export: cls, ...backendOptions(pkg) },
      workers, timeoutMs: 4 * 3600e3, cpuTimeoutMs: 600_000 }));
    jobs = new KernePool({ ...poolBuilds(), workers, timeoutMs: 4 * 3600e3 });
    kerne = pool('tess-kerne', 'KerneTessellator');
    smlib = pool('kerne-smlib', 'SmlibTessellator');
    await judgeHere();
    await jobs.init();
    A = await side(await import('../packages/cad-scene/src/index.ts'));
    const other = otherCheckout();
    if (other) await readyOther(other);
    B = other ? await side(await import(pathToFileURL(`${other}/packages/cad-scene/src/index.ts`).href) as Scene,
      other) : undefined;
  },
  async teardown() {
    await Promise.all([kerne.dispose(), smlib.dispose(), jobs.dispose()]);
  },
  async file(f, _job, ctx) {
    const R = freshFlips(runs.length), name = shortName(f);
    ctx.progress(`${name}: importing`);
    let bytes = new Uint8Array(fs.readFileSync(f));
    if (/\.stpZ$/i.test(f)) bytes = new Uint8Array(zlib.gunzipSync(bytes));
    const { scene } = await importStep(bytes, { heal: { heal: false } });
    await healImported(scene, { heal: { heal: true, concurrency: workers,
      healer: poolHealer(jobs, import.meta.resolve('../packages/cad-heal/src/index.ts')) },
      onProgress: (p) => ctx.progress(`${name}: healing ${p.done}/${p.total}`) });
    for (const [k, [profile, target]] of runs.entries()) {
      const T = R.runs[k]!;
      ctx.progress(`${name}: ${profile}:${target}`);
      A.composites.clear();
      const res = await A.api.tessellateScene(scene, A.chain, { profile, target, concurrency: workers });
      if (B) {
        B.composites.clear();
        const rb = await B.api.tessellateScene(scene, B.chain, { profile, target, concurrency: workers });
        const first = PLANT === 'hash' ? scene.parts.findIndex((_, i) => rb.meshes.get(i)?.indices.length) : -1;
        if (first >= 0) {
          const m = rb.meshes.get(first)!;
          rb.meshes.set(first, { ...m, positions: Float32Array.from(floatPositions(m), (x, j) => (j ? x : x + 1)) });
          R.plantedHash++;
        }
        scene.parts.forEach((p, i) => {
          R.compared++;
          const ma = res.meshes.get(i), mb = rb.meshes.get(i);
          if (hash(ma) === hash(mb)) return;
          const key = (m: Map<ArrayBufferLike, Composite[]>) => (p.brep ? m.get(p.brep.model.buffer) : undefined);
          const ha = holesOf(key(A.composites), ma).holes, hb = holesOf(key(B!.composites), mb).holes;
          R.differing.push(`${profile}:${target} ${name} #${p.sources[0]?.id}: holes A ${ha.map((x) => `#${x}`)
            .join(' ') || 'none'}, B ${hb.map((x) => `#${x}`).join(' ') || 'none'}${i === first ? ' (planted)' : ''}`);
          if (i === first) R.seenHash++;
        });
      }
      scene.parts.forEach((p, i) => {
        if (!p.brep) return;
        T.parts++;
        const cs = A.composites.get(p.brep.model.buffer);
        if (!cs) return;
        T.composed++;
        T.composites += cs.length;
        for (const c of cs) for (const t of c.taken) if (t.planted) {
          R.planted++;
          if (!t.deep) R.unseen++;
        }
        for (const c of cs) for (const x of c.refused) {
          T.refused++;
          bump(T.refusedWhy, `${x.moved ?? 'cornersApartSnap'} / ${x.kept}`);
          if (x.open) T.refusedOpen++;
          if (PLANT === 'nozip' && !x.open) R.miscounted++;
        }
        const { last, meshed } = holesOf(cs, res.meshes.get(i));
        for (const [face, t] of last) {
          if (meshed.has(face)) {
            bump(T.control, overlap(t));
            continue;
          }
          T.holes++;
          const flips = t.open.filter((e) => e.skip === 'splitFlips');
          if (flips.length) {
            T.path2++;
            for (const e of flips) bump(T.why, `${e.moved ?? 'cornersApartSnap'} / ${e.kept}`);
          } else if (!t.open.length) bump(T.other, 'no open edge');
          else for (const e of t.open) bump(T.other, e.skip ?? 'no reason');
          bump(T.zip, t.zip);
          T.listed.push(`${name} #${p.sources[0]?.id} face #${face}: zip ${t.zip}; open ${t.open.map((e) => `#${e.edge}`
            + ` ${e.skip ?? 'no reason'}${e.kept ? ` (${e.moved ?? 'cornersApartSnap'} / ${e.kept})` : ''}`)
            .join(', ') || 'none'}; before the join ${t.crossings} crossings with neighbours (${t.deep} deep: `
            + `${t.over.map((g) => `#${g}`).join(' ') || 'none'}), ${t.self} with itself`);
          const why = t.open.some((e) => e.skip && e.skip !== 'splitFlips') ? 'an edge skipped otherwise'
            : t.open.some((e) => e.kept === 'moveTurns') ? 'a moveTurns edge' : 'only fanTurns and twoSplits edges';
          bump(T.classes, `${why}; ${overlap(t)}${t.self ? ', crossing itself' : ''}`);
        }
      });
    }
    // (B's tidies' failures in this file: its side's counts since the last file.)
    if (B) {
      for (const [c, n] of B.failedTidies) bump(R.failedTidies, c, n);
      B.failedTidies.clear();
    }
    return R;
  },
};

if (import.meta.main) {
  const argv = logDefaults(import.meta.filename, logs);
  const runList = runsOf(argv[0]);
  const lists = argv.slice(1);
  console.log(await checkHeader(undefined, { backends: ['tess-kerne', 'kerne-smlib'] }));
  console.log(`runs ${runList.map(([p, t]) => `${p}:${t}`).join(', ')} (profile:target); healed, chain ours -> SMLib `
    + `per face; lists ${lists.join(', ')}${PLANT ? ` PLANT=${PLANT}` : ''}`);
  const other = otherCheckout();
  // (B of this commit, both clean: the A/B must find nothing. The commit and tracked files compared, not the builds.)
  const commit = (dir: string) => {
    const git = (...a: string[]) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8' });
    return git('status', '--porcelain', '--untracked-files=no') ? undefined : git('rev-parse', 'HEAD').trim();
  };
  const sameCommit = other !== undefined && commit(path.dirname(import.meta.dirname)) !== undefined
    && commit(path.dirname(import.meta.dirname)) === commit(other);
  const all = freshFlips(runList.length), failed: string[] = [];
  const started = performance.now();
  const files = lists.flatMap((l) => corpusFiles(l)).map((p) => ({ path: p, job: undefined }));
  const { children, meshWorkers } = await runFiles(import.meta.url, check, files, argv, (f, out) => {
    if ('error' in out) failed.push(`${shortName(f)}: ${out.error.split('\n')[0]}`);
    else mergeFlips(all, out.result);
  });
  for (const l of failed) console.log(`failed: ${l}`);
  console.log(`${((performance.now() - started) / 1000).toFixed(0)} s, ${children || 1} processes x ${meshWorkers} `
    + 'meshing workers per pool');
  const table = (title: string, m: Map<string, number>) => {
    console.log(title);
    for (const [k, n] of [...m].sort((a, b) => b[1] - a[1])) console.log(`    ${String(n).padStart(6)}  ${k}`);
  };
  runList.forEach(([p, t], k) => {
    const T = all.runs[k]!;
    console.log(`${p}:${t}: ${T.parts} B-rep parts, ${T.composed} composed per face (${T.composites} composites); `
      + `${T.holes} holes (a face taken, then no triangles), ${T.path2} of them beside an edge refused as splitFlips `
      + `(path 2); ${T.refused} edges refused as splitFlips in all composites, ${T.refusedOpen} left open by the tidy`);
    table('  every edge refused as splitFlips, by why (points moved onto the edge / kept):', T.refusedWhy);
    table('  path 2 holes\' refused edges by why (points moved onto the edge / kept):', T.why);
    table('  the other holes\' open edges by the join\'s reason:', T.other);
    table('  holes by the zip\'s reason:', T.zip);
    table('  holes by their edges\' whys and their crossings with neighbours before the join:', T.classes);
    table('  the control, faces taken and kept (not holes), by their crossings with neighbours:', T.control);
    console.log('  holes:');
    for (const l of T.listed) console.log(`    ${l}`);
  });
  const { differing, failedTidies } = all;
  if (other) {
    console.log(`A/B: A this checkout, B ${other}: ${all.compared} parts compared over the runs, ${differing.length} `
      + `meshes differing`);
    for (const l of differing) console.log(`    ${l}`);
    console.log(`B's tidies failed: ${[...failedTidies].map(([c, n]) => `${n} ${c}`).join(', ') || 'none'}`
      + `${sameCommit ? '; B is this commit, both clean: every part must match' : ''}`);
    if (sameCommit && PLANT !== 'hash' && PLANT !== 'unready' && differing.length) process.exitCode = 1;
  }
  if (PLANT === 'unready') {
    const n = failedTidies.get('noMeshJudge') ?? 0;
    console.log(`PLANT=unready: ${differing.length} parts differing, ${n} of B's tidies failed noMeshJudge`);
    if (!other || !sameCommit || !differing.length || !n) process.exitCode = 1;
  }
  if (PLANT === 'hash') {
    console.log(`PLANT=hash: ${all.plantedHash} planted, ${all.plantedHash - all.seenHash} of them not listed as `
      + 'differing');
    if (!other || !all.plantedHash || all.seenHash < all.plantedHash) process.exitCode = 1;
  }
  if (PLANT === 'overlap') {
    console.log(`PLANT=overlap: ${all.planted} planted, ${all.unseen} without a deep crossing`);
    if (!all.planted || all.unseen) process.exitCode = 1;
  }
  if (PLANT === 'nozip') {
    const refused = all.runs.reduce((s, T) => s + T.refused, 0);
    console.log(`PLANT=nozip: ${refused} refused, ${all.miscounted} counted mended without the zip`);
    if (!refused || all.miscounted) process.exitCode = 1;
  }
}
