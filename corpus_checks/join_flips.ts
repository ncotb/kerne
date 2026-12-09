// The fallback's holes and the join's split refusals (joinEdges' splitFlips, "a split would turn a triangle over"):
// each file imported, its parts healed (cad-heal's default fixes, in the pool's workers, as stepconv's --heal), then
// meshed by tessellateScene through ours then SMLib (FallbackTessellator, per face) at each run given
// (profile:target). Every composite (ours's mesh with faces taken from SMLib's) the fallback tidies is joined here
// first as the tidy will (joinEdges on the composite, then zipFaces on the faces taken beside edges it leaves open,
// as zipJoin does): for each face taken, its edges the join leaves open with why (JoinSkip, and splitFlips' whys, the
// points moved onto the edge and kept: SplitFlipsWhy) and the zip's reason for the face (ZipSkip's kind, or zipped);
// and every edge refused as splitFlips, whether the tidy (the zip, then the join) leaves it open. A face the fallback
// took and that has no triangles in the mesh tessellateScene keeps (put back after its composite was in error) is a
// hole: counted from its last composite, by whether an edge of it was refused as splitFlips (path 2), with the whys
// and the zip's reasons, and listed.
//   PLANT=nozip: the tidy's zip off, so nothing the zip would mend is: every refused edge must be counted open (the
//   miscounted reported, exit 1 if any, or if no edge was refused).
// Usage: node --max-old-space-size=12000 corpus_checks/join_flips.ts <profile:target>[,...] <list> [<list> ...];
// WORKERS per pool (default 4). The record of the 46 holes this check was made to find: join_flips.md.

import fs from 'node:fs';
import zlib from 'node:zlib';
import { openBrep } from '../packages/cad-brep/src/index.ts';
import { composeResults, edgeUsers, FallbackTessellator, type JoinSkip, joinEdges, MESH_PROFILES, type MeshProfile,
  openEdges, type SplitFlipsWhy, type TargetName, tessellateScene, type Tidied, type Tidier, tidyHere,
  type TidyRequest, zipFaces } from '../packages/cad-scene/src/index.ts';
import { poolHealer } from '../packages/cad-heal/src/index.ts';
import { healImported, importStep } from '../packages/step-import/src/index.ts';
import { WorkerTessellator } from '../packages/tess-workers/src/node.ts';
import { checkHeader, corpusFiles, shortName } from './corpus.ts';

const WORKERS = Number(process.env.WORKERS ?? 4);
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
}
/** A composite: its faces taken, and its edges refused as splitFlips, each still open after the tidy or not. */
export interface Composite {
  taken: Taken[];
  refused: { edge: number; open: boolean }[];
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
  const taken: Taken[] = [...faces].map((face) => ({ face, zip: !need.has(face) ? 'not needed'
    : z!.skipped.get(face)?.kind ?? 'zipped', open: j.open.filter((e) => users.get(e)?.includes(face)).map((edge) => {
    const w = j.flips.get(edge), skip = j.skipped.get(edge);
    return { edge, ...(skip ? { skip } : {}), ...(w?.moved ? { moved: w.moved } : {}), ...(w ? { kept: w.kept } : {}) };
  }) }));
  const refused = [...j.flips.keys()].map((edge) => ({ edge, open: still.has(edge) }));
  return { tidied, composite: { taken, refused } };
}

if (import.meta.main) {
  const runs = (process.argv[2] ?? '').split(',').map((r) => r.split(':') as [MeshProfile, TargetName]);
  if (!runs.length || runs.some(([p, t]) => !MESH_PROFILES[p] || !['rendering', 'manufacturing', 'analysis']
    .includes(t))) throw new Error('usage: join_flips.ts <profile:target>[,...] <list> [<list> ...]');
  const lists = process.argv.slice(3);
  console.log(await checkHeader());
  console.log(`runs ${runs.map(([p, t]) => `${p}:${t}`).join(', ')} (profile:target); healed, chain ours -> SMLib `
    + `per face; lists ${lists.join(', ')}; WORKERS=${WORKERS}${PLANT ? ` PLANT=${PLANT}` : ''}`);
  const pool = (pkg: string, cls: string) => new WorkerTessellator({
    backend: { module: import.meta.resolve(`../packages/${pkg}/src/index.ts`), export: cls }, workers: WORKERS,
    timeoutMs: 4 * 3600e3, cpuTimeoutMs: 600_000 });
  const jobs = new WorkerTessellator({ workers: WORKERS, timeoutMs: 4 * 3600e3 });
  await jobs.init();
  // (Each part's composites in order, by its model's buffer: the fallback composes a part again where it puts a
  // face back.)
  const composites = new Map<ArrayBufferLike, Composite[]>();
  const job = { module: import.meta.url, export: 'flipTidy' };
  const tidier: Tidier = async (req, meter) => {
    const o = await jobs.run<{ tidied: Tidied; composite?: Composite }>(job, req, meter ? { meter } : {});
    if (o.composite) {
      const c = composites.get(req.model.buffer) ?? [];
      c.push(o.composite);
      composites.set(req.model.buffer, c);
    }
    return o.tidied;
  };
  const chain = new FallbackTessellator(pool('tess-kerne', 'KerneTessellator'), pool('kerne-smlib', 'SmlibTessellator'),
    { tidier });
  await chain.init();
  type Tally = { parts: number; composed: number; composites: number; refused: number; refusedOpen: number;
    holes: number; path2: number; why: Map<string, number>; zip: Map<string, number>; other: Map<string, number>;
    listed: string[] };
  const fresh = (): Tally => ({ parts: 0, composed: 0, composites: 0, refused: 0, refusedOpen: 0, holes: 0, path2: 0,
    why: new Map(), zip: new Map(), other: new Map(), listed: [] });
  const bump = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) ?? 0) + 1);
  const tallies = new Map(runs.map(([p, t]) => [`${p}:${t}`, fresh()]));
  let miscounted = 0;
  const started = performance.now();
  for (const f of lists.flatMap((l) => corpusFiles(l))) {
    const name = shortName(f);
    process.stderr.write(`${name}: importing\n`);
    let bytes = new Uint8Array(fs.readFileSync(f));
    if (/\.stpZ$/i.test(f)) bytes = new Uint8Array(zlib.gunzipSync(bytes));
    const { scene } = await importStep(bytes, { heal: { heal: false } });
    await healImported(scene, { heal: { heal: true, concurrency: WORKERS,
      healer: poolHealer(jobs, import.meta.resolve('../packages/cad-heal/src/index.ts')) } });
    for (const [profile, target] of runs) {
      const T = tallies.get(`${profile}:${target}`)!;
      process.stderr.write(`${name}: ${profile}:${target}\n`);
      composites.clear();
      const res = await tessellateScene(scene, chain, { profile, target, concurrency: WORKERS });
      scene.parts.forEach((p, i) => {
        if (!p.brep) return;
        T.parts++;
        const cs = composites.get(p.brep.model.buffer);
        if (!cs) return;
        T.composed++;
        T.composites += cs.length;
        for (const c of cs) for (const x of c.refused) {
          T.refused++;
          if (x.open) T.refusedOpen++;
          if (PLANT === 'nozip' && !x.open) miscounted++;
        }
        // Each face taken by its last composite; a hole where the kept mesh has no triangles for it.
        const last = new Map<number, Taken>();
        for (const c of cs) for (const t of c.taken) last.set(t.face, t);
        const mesh = res.meshes.get(i);
        const meshed = new Set(mesh ? mesh.faces.filter((x) => x.count > 0).map((x) => x.source) : []);
        for (const [face, t] of last) {
          if (meshed.has(face)) continue;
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
            .join(', ') || 'none'}`);
        }
      });
    }
  }
  chain.dispose();
  jobs.dispose();
  console.log(`${((performance.now() - started) / 1000).toFixed(0)} s`);
  const table = (title: string, m: Map<string, number>) => {
    console.log(title);
    for (const [k, n] of [...m].sort((a, b) => b[1] - a[1])) console.log(`    ${String(n).padStart(6)}  ${k}`);
  };
  for (const [run, T] of tallies) {
    console.log(`${run}: ${T.parts} B-rep parts, ${T.composed} composed per face (${T.composites} composites); `
      + `${T.holes} holes (a face taken, then no triangles), ${T.path2} of them beside an edge refused as splitFlips `
      + `(path 2); ${T.refused} edges refused as splitFlips in all composites, ${T.refusedOpen} left open by the tidy`);
    table('  path 2 holes\' refused edges by why (points moved onto the edge / kept):', T.why);
    table('  the other holes\' open edges by the join\'s reason:', T.other);
    table('  holes by the zip\'s reason:', T.zip);
    console.log('  holes:');
    for (const l of T.listed) console.log(`    ${l}`);
  }
  if (PLANT === 'nozip') {
    const refused = [...tallies.values()].reduce((s, T) => s + T.refused, 0);
    console.log(`PLANT=nozip: ${refused} refused, ${miscounted} counted mended without the zip`);
    if (!refused || miscounted) process.exitCode = 1;
  }
}
