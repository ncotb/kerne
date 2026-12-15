// The faces our own tessellator (tess-kerne) fails on the demo models (test_corpus/demos.txt, fetched by
// test_corpus/demos/pull.sh: files from modern CAD systems), and whether the user sees a hole there: each
// file imported, its parts healed (cad-heal's default fixes, in the pool's workers, as kerne-cli convert's --heal),
// then meshed by tessellateScene at the medium profile through the fallback chain the user gets: ours, then SMLib, then
// OCCT (cad-scene's FallbackTessellator, per face, with its join, fill and orient). Every face of every B-rep part
// is counted:
//   - ours alone: the faces ours's own result (as the chain got it, before any fallback) gives no triangles, each with
//     its cause (our mesh.causes diagnostic's data; a part ours failed whole: its error) in a class by the cause's
//     kind: beyond repair (kerne_causes.ts), boundary crossing, turned, past deflection, capped, topology or sampling
//     (the rest); with the figures its cause states (result.kerne.failedFaces: triangles turned, the deviation as a
//     multiple of d, the edge or vertex off its surface, the cap);
//   - after the fallback: those of them still without triangles in the mesh tessellateScene keeps and not withheld by
//     the target (a hole: no backend meshed it), and any face meshed by ours that the chain's mesh lacks and the
//     target didn't withhold (none expected);
//   - withheld by the target (manufacturing): the faces whose mesh, ours's or the fallback's, is in error under it,
//     left out of the mesh the user gets (the level's withheld faces), apart from holes, by criterion in error (the
//     level's records classed again at the deflection the target floors the part's to, as tessellateScene judged
//     them; a face in error by several counted under each);
//   - kept with defects, apart from failed: the faces ours meshes and keeps with a small defect (tess-kerne's
//     keepDefects: turned, past its deflection, at its point cap), by defect;
//   - totals per file, per class and per surface kind (the primitives apart from the rest), and every failed or kept
//     face listed (file, part, face, surface kind, class, cause or defect, whether the fallback meshes it and whether
//     it's withheld), and every face withheld (its criteria in error, whether ours meshed it).
//   - record only, tess-kerne's thin-tilt pass (KerneStats.thinTrigger): the faces it judged near its trigger, those
//     within 0.1, 0.5 and 1 % of it counted, each within 1 % listed.
// Usage: node --max-old-space-size=12000 corpus_checks/kerne_models.ts [list, default test_corpus/demos.txt]
//   WORKERS=<n> workers per backend (default 6); CPU_MS=<ms> ours's limit per part in CPU time (default 600000)
//   HEAL_ON=<fixes> healing's fixes on beyond the defaults (cad-heal's names or FIX_ALIASES')
//   PLANT=hole  each file's first part's first face ours meshes emptied in ours's result and in the chain's mesh: it
//               must be counted failed by ours ("not in our diagnostics") and as a hole after the fallback
//   PLANT=part  each file's first part with faces left without a mesh after the chain: it must be counted among the
//     parts with faces and no triangles.
//   PLANT=curves  each file's first part with loose curves (curve items, wire bodies) left without its curves after
//     the chain: it must be counted among the parts whose curves no backend delivers.
//   PLANT=kept  each file's first part's first face ours meshes said kept with 3 triangles turned in ours's result: it
//               must be counted kept (turned), not failed, and not a hole
//   PLANT=turned  each file's first part's first face ours meshes emptied in ours's result, its cause's kind turned
//               triangles and its figures 3 turned: it must be counted failed by ours as turned, "3 triangles turned"
//   PLANT=withheld  each file's first part's first face ours meshes and the target kept added to its level's withheld
//               faces and emptied in the chain's mesh: it must be counted withheld (no criterion in error), not failed
//               by ours and not a hole
//   (hole, kept, turned, withheld: a run that plants no face fails, as one whose files' first parts have none)
// (progress on standard error)
import fs from 'node:fs';
import zlib from 'node:zlib';
import { classifyAll, coded, CRITERIA, deflectionFor, type FaceDefect, FallbackTessellator, hasCode,
  type KerneCauseFigures, type Mesh, MESH_PROFILES, modelSize, TARGETS, tessellateScene, type TessellationProgress,
  type TessellationRequest, type TessellationResult, type Tessellator }
  from '../packages/cad-scene/src/index.ts';
import { BODY_KIND, type BrepData, decode, ITEM_KIND } from '../packages/cad-brep/src/index.ts';
import { fixesNamed, poolHealer } from '../packages/cad-heal/src/index.ts';
import { healImported, importStep } from '../packages/step-import/src/index.ts';
import { KernePool, PooledTessellator } from '../packages/kerne-workers/src/node.ts';
import { beyondRepair, defectsOf, failedCauses, failedKinds } from './kerne_causes.ts';
import { checkHeader, corpusFiles, shortName, judgeHere } from './corpus.ts';
import { backendOptions, runAsLine } from './run_as.ts';
import { logDefaults, type CheckLogs } from './log-args.ts';

/** What its logs were made with (log-args.ts): its defaults. */
export const logs: CheckLogs = {
  kerne_models: { args: ['test_corpus/demos.txt'], env: { WORKERS: '6' } },
};

if (import.meta.main) {
  const argv = logDefaults(import.meta.filename, logs);
  const WORKERS = Number(process.env.WORKERS ?? 6);
  /** HEAL_ON=<fixes>: fixes turned on beyond the defaults. */
  const healOn = Object.fromEntries((process.env.HEAL_ON ?? '').split(',').filter(Boolean).flatMap((f) => {
    if (!fixesNamed(f).length) throw new Error(`HEAL_ON: no fix named ${f}`);
    return fixesNamed(f).map((x) => [x, true]);
  }));
  const CPU_MS = Number(process.env.CPU_MS ?? 600000);
  const PLANT = process.env.PLANT ?? '';
  const PROFILE = MESH_PROFILES.medium;

  /** A tessellator in front of another keeping each result (or error) it gave, by the request's payload's buffer. */
  class Recorder implements Tessellator {
    readonly results = new Map<ArrayBufferLike, TessellationResult | Error>();
    readonly inner: Tessellator;
    constructor(inner: Tessellator) { this.inner = inner; }
    get info() { return this.inner.info; }
    get timeoutMs() { return this.inner.timeoutMs; }
    init(opts?: Record<string, unknown>) { return this.inner.init(opts); }
    async tessellate(req: TessellationRequest, onProgress?: (p: TessellationProgress) => void) {
      try {
        let r = await this.inner.tessellate(req, onProgress);
        if (['hole', 'kept', 'turned'].includes(PLANT) && this.results.size === 0) r = emptied(r);
        this.results.set(req.data.buffer, r);
        return r;
      } catch (e) {
        this.results.set(req.data.buffer, e as Error);
        throw e;
      }
    }
    dispose() { this.inner.dispose(); }
  }

  /**
   * PLANT: the result with its first meshed face's triangles dropped (hole), said kept, turned (kept), or failed with 3
   * triangles turned, by its cause's kind and figures (turned); a copy.
   */
  const planted = new Set<number>();
  /** Faces planted over the run (a run that plants none proves nothing). */
  let plantedFaces = 0;
  function emptied(r: TessellationResult): TessellationResult {
    const f = r.faces.find((x) => x.count > 0 && x.entityId !== null);
    if (!f) return r;
    if (!planted.has(f.entityId!)) plantedFaces++;
    planted.add(f.entityId!);
    if (PLANT === 'kept') {
      return { ...r, defects: [{ entityId: f.entityId!, pastLimits: false, what: '3 triangles turned', turned: 3 }],
        diagnostics: r.diagnostics.filter((x) => !hasCode(x, 'mesh.keptDefects')) };
    }
    const faces = r.faces.map((x) => (x.entityId === f.entityId ? { ...x, count: 0 } : x));
    if (PLANT === 'turned' && r.kerne) {
      const failed = { entityId: f.entityId!, status: 'planted', kind: 'turnedTriangles', cause: 'planted', turned: 3 };
      return { ...r, faces, kerne: { ...r.kerne, failedFaces: [...r.kerne.failedFaces, failed] },
        diagnostics: [...r.diagnostics, coded('warning', 'mesh.causes',
          { causes: [{ face: f.entityId!, status: 'planted', cause: 'planted', kind: 'turnedTriangles' }] })] };
    }
    return { ...r, faces };
  }

  /** The scene's first part with faces (PLANT=part's). */
  function firstWithFaces(scene: { parts: { brep?: { model: { face: { surface: ArrayLike<number> } } } }[] }): number {
    return scene.parts.findIndex((p) => (p.brep?.model.face.surface.length ?? 0) > 0);
  }

  /**
   * A failed face's class (a9's) by its cause's kind (tess-kerne's FaceCause by name; undefined: none given): beyond
   * repair, boundary crossing, turned, past deflection, capped, topology or sampling.
   */
  function classOf(kind: string | undefined): string {
    if (beyondRepair(kind)) return 'beyond repair';
    switch (kind) {
      case 'boundaryCrossing': case 'boundaryThroughPoint': return 'boundary crossing';
      case 'turnedTriangles': return 'turned';
      case 'pastDeflection': return 'past deflection';
      case 'capped': return 'capped';
      default: return 'topology or sampling';
    }
  }

  /** A kept face's defects classed by their numbers: turned, past deflection, capped, joined by " + "; else other. */
  function keptClass(x: FaceDefect): string {
    return [(x.turned ?? 0) > 0 ? 'turned' : '', (x.deviation ?? 0) > 0 ? 'past deflection' : '',
      x.capped ? 'capped' : ''].filter(Boolean).join(' + ') || 'other';
  }

  /** The figures a failed face's cause states (result.kerne.failedFaces), as the list's detail. */
  function detailOf(x: KerneCauseFigures | undefined): string {
    if (!x) return '';
    const g = (v: number) => String(Number(v.toPrecision(3)));
    const n = (v: number, what: string) => `${v} ${what}${v === 1 ? '' : 's'}`;
    return [
      x.turned !== undefined ? `${n(x.turned, 'triangle')} turned` : '',
      x.deviation ? `${g(x.deviation.timesD)} x d` : '',
      x.offSurface ? `${x.offSurface.kind} #${x.offSurface.id} ${g(x.offSurface.ratio)} x max(d, tol) off` : '',
      x.foldedEdges !== undefined ? n(x.foldedEdges, 'folded edge') : '',
      x.windingFaults !== undefined ? n(x.windingFaults, 'winding fault') : '',
      x.capped ? `${n(x.capped.triangles, 'triangle')} at a cap of ${x.capped.cap}` : '',
      x.thrown ? `cap ${x.thrown.cap}${x.thrown.memoryGiB !== undefined ? `, ${g(x.thrown.memoryGiB)} GiB` : ''}` : '',
    ].filter(Boolean).join('; ');
  }

  const CLASSES = ['beyond repair', 'boundary crossing', 'turned', 'past deflection', 'capped', 'topology or sampling'];
  const PRIMITIVES = new Set(['plane', 'cylinder', 'cone', 'sphere', 'torus']);
  /** A file's or the run's counts; `withheld` the faces withheld by the target, `held` by criterion in error. */
  type Counts = { faces: number; ours: Map<string, number>; after: Map<string, number>; kept: Map<string, number>;
    withheld: number; held: Map<string, number> };
  const counts = (): Counts => ({ faces: 0, ours: new Map(), after: new Map(), kept: new Map(), withheld: 0,
    held: new Map() });
  /** Per surface kind: faces, failed by ours alone, holes after the fallback, kept with defects, withheld. */
  type KindCounts = { faces: number; failed: number; holes: number; kept: number; withheld: number };
  const byKind = new Map<string, KindCounts>();
  const TARGET = TARGETS.manufacturing;
  /** No criterion in error for a withheld face (a planted one; a real one would be a bug in the level's records). */
  const NONE_IN_ERROR = 'no criterion in error';
  const bump = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) ?? 0) + 1);

  console.log(await checkHeader(runAsLine(), { runner: false }));
  console.log(`profile medium (linear ${PROFILE.linearDeflection} mm, angular ${PROFILE.angularDeflection}), healed, `
    + `chain ours -> SMLib -> OCCT; WORKERS=${WORKERS} CPU_MS=${CPU_MS}${PLANT ? ` PLANT=${PLANT}` : ''}`
    + `${Object.keys(healOn).length ? ` HEAL_ON=${Object.keys(healOn).join(',')}` : ''}`);
  const pool = (pkg: string, cls: string, cpu?: number) => new PooledTessellator(new KernePool({
    backend: { module: import.meta.resolve(`../packages/${pkg}/src/index.ts`), export: cls, ...backendOptions(pkg) },
    workers: WORKERS, timeoutMs: 4 * 3600e3, ...(cpu ? { cpuTimeoutMs: cpu } : {}) }));
  const kernePool = pool('tess-kerne', 'KerneTessellator', CPU_MS);
  const ours = new Recorder(kernePool);
  const chain = new FallbackTessellator(ours, new FallbackTessellator(pool('kerne-smlib', 'SmlibTessellator'),
    pool('kerne-occt', 'OcctTessellator')));
  await judgeHere();
  await chain.init();

  const total = counts(), perFile = new Map<string, Counts>();
  const listed: string[] = [], keptListed: string[] = [], withheldListed: string[] = [];
  // (Record only: tess-kerne's thinTrigger, the faces its thin-tilt pass judged near its trigger, 1 + its
  // thinTiltLimit, 0.02 by default; how many sit near it tells how often a mesh's small change flips the pass.)
  const TRIGGER = 1.02;
  const near: { what: string; ratio: number; held: number; before: number; after: number }[] = [];
  /** Parts the chain gives no triangles: with no faces (wireframe-only, empty) by representation, and with faces. */
  const noFaces = new Map<string, number>(), noTriangles: string[] = [];
  /**
   * Parts with loose items (curve items and wire bodies' edges, point items): how many, and those whose curves or
   * points the chain's mesh doesn't have (no backend delivered them), listed with what ours gave.
   */
  let looseParts = 0, curvesPlanted = 0;
  const curvesPlantedIn = new Set<string>();
  const looseMissing: string[] = [];
  /** A part's loose curves (curve items, wire bodies' edges) and point items, as its model has them. */
  function looseItems(d: BrepData): { curves: number; points: number } {
    let curves = 0, points = 0;
    for (let i = 0; i < d.item.kind.length; i++) {
      const k = d.item.kind[i]!, r = d.item.ref[i]!;
      if (k === ITEM_KIND.curve) curves++;
      else if (k === ITEM_KIND.point) points++;
      else if (k === ITEM_KIND.body && d.body.kind[r] === BODY_KIND.wire) curves += d.body.count[r]!;
    }
    return { curves, points };
  }
  /** Ours's time per part (the worker thread's CPU where the host gives it, and wall), the slowest kept for the
   * list. */
  const slow: { cpu: number; wall: number; what: string }[] = [];
  let ourCpu = 0;
  let plantMissed = 0;
  /** Withheld faces not planted whose records, classed again, have no criterion in error: the check misreads them. */
  let unexplained = 0;
  for (const f of corpusFiles(argv[0] ?? 'test_corpus/demos.txt')) {
    const name = shortName(f);
    const t0 = performance.now();
    process.stderr.write(`${name}: importing\n`);
    let bytes = new Uint8Array(fs.readFileSync(f));
    if (/\.stpZ$/i.test(f)) bytes = new Uint8Array(zlib.gunzipSync(bytes));
    const { scene } = await importStep(bytes, { heal: { heal: false } });
    await healImported(scene, { heal: { heal: true, concurrency: WORKERS, fixes: healOn,
      healer: poolHealer(kernePool.pool, import.meta.resolve('../packages/cad-heal/src/index.ts')) } });
    process.stderr.write(`${name}: healed, meshing ${scene.parts.filter((p) => p.brep).length} parts\n`);
    ours.results.clear();
    planted.clear();
    const res = await tessellateScene(scene, chain, { target: TARGET.name, profile: 'medium', concurrency: WORKERS,
      onPart: (_i, _m, done, n) => {
        if (done % 50 === 0 || done === n) process.stderr.write(`  ${name}: ${done}/${n}\n`);
      } });
    const C = counts();
    perFile.set(name, C);
    for (let i = 0; i < scene.parts.length; i++) {
      const p = scene.parts[i]!;
      if (!p.brep) continue;
      const d = p.brep.model;
      const r = ours.results.get(d.buffer);
      const mesh: Mesh | undefined = PLANT === 'part' && i === firstWithFaces(scene) ? undefined : res.meshes.get(i);
      const loose = looseItems(d);
      if (loose.curves || loose.points) {
        looseParts++;
        let curves = mesh?.curves?.length ?? 0;
        if (PLANT === 'curves' && loose.curves && !curvesPlantedIn.has(name)) {
          curvesPlantedIn.add(name), curvesPlanted++, curves = 0;
        }
        const points = (mesh?.points?.length ?? 0) / 3;
        if ((loose.curves && !curves) || (loose.points && !points)) {
          const o = r && !(r instanceof Error) ? `ours ${r.curves?.length ?? 0} polylines, ${r.pointIds?.length ?? 0} `
            + 'points' : 'ours failed';
          looseMissing.push(`${name}\t#${p.sources[0]!.id}\t${loose.curves} curves, ${loose.points} points; `
            + `delivered ${curves} polylines, ${points} points; ${o}`);
        }
      }
      if (!mesh || !mesh.indices.length) {
        if (!d.face.surface.length) {
          const rep = String(p.properties?.representation ?? 'unknown representation');
          noFaces.set(rep, (noFaces.get(rep) ?? 0) + 1);
        } else {
          noTriangles.push(`${name}\t#${p.sources[0]!.id}\t${d.face.surface.length} faces`);
        }
      }
      if (r && !(r instanceof Error)) {
        const t = kernePool.pool.timesOf(r);
        if (t) {
          ourCpu += t.cpuMs ?? t.wallMs;
          slow.push({ cpu: t.cpuMs ?? NaN, wall: t.wallMs, what: `${name}\t#${p.sources[0]!.id}\t`
            + `${d.face.surface.length} faces` });
          slow.sort((a, b) => (b.cpu || b.wall) - (a.cpu || a.wall));
          slow.length = Math.min(slow.length, 15);
        }
      }
      if (PLANT === 'hole' && mesh && planted.size) {
        for (const fc of mesh.faces) if (fc.source !== null && planted.has(fc.source)) fc.count = 0;
      }
      const lod = p.lods.find((l) => l.target === TARGET.name);
      // (Planted in the level itself, so a level not found or read wrong misses it.)
      if (PLANT === 'withheld' && lod && i === firstWithFaces(scene) && r && !(r instanceof Error)) {
        const fc = lod.mesh.faces.find((x) => x.count > 0 && x.source !== null && !lod.withheld?.includes(x.source)
          && r.faces.some((y) => y.entityId === x.source && y.count > 0));
        if (fc) lod.withheld = [...(lod.withheld ?? []), fc.source!], planted.add(fc.source!), plantedFaces++;
        if (fc && mesh) for (const x of mesh.faces) if (x.source === fc.source) x.count = 0;
      }
      const withheld = new Set(lod?.withheld ?? []);
      /** Each withheld face's criteria in error, as tessellateScene judged it. */
      const heldBy = new Map<number, string[]>();
      if (lod?.records && withheld.size) {
        const lin = deflectionFor(TARGET, lod.linearDeflection!, modelSize(d));
        const { faces: classed } = classifyAll(lod.records, TARGET, { linearDeflection: lin,
          angularDeflection: lod.angularDeflection! });
        for (const f of classed) {
          if (withheld.has(f.entityId)) heldBy.set(f.entityId, CRITERIA.filter((x) => f.criteria[x].class === 'error'));
        }
      }
      const kept = new Set(mesh ? mesh.faces.filter((x) => x.count > 0).map((x) => x.source) : []);
      const oursMeshed = new Set(r && !(r instanceof Error) ? r.faces.filter((x) => x.count > 0).map((x) => x.entityId)
        : []);
      const causes = r && !(r instanceof Error) ? failedCauses(r) : new Map<number, string>();
      const kinds = r && !(r instanceof Error) ? failedKinds(r) : new Map<number, string>();
      const figures = new Map(r && !(r instanceof Error)
        ? (r.kerne?.failedFaces ?? []).map((x) => [x.entityId, x] as const) : []);
      const keptBy = new Map(r && !(r instanceof Error) ? defectsOf(r).map((x) => [x.entityId, x] as const) : []);
      if (r && !(r instanceof Error)) {
        for (const x of r.kerne?.thinTrigger ?? []) near.push({ what: `${name}\t#${p.sources[0]!.id}\t#${x.entityId}`,
          ratio: x.ratio, held: x.held, before: x.trianglesBefore, after: x.trianglesAfter });
      }
      const whole = !r ? 'not meshed by ours (no request)'
        : r instanceof Error ? `part failed: ${r.message.split('\n')[0]}`
        : !r.indices.length ? 'part failed: no triangles' : undefined;
      for (let row = 0; row < d.face.surface.length; row++) {
        const id = d.face.id[row]!;
        C.faces++;
        const held = withheld.has(id);
        const hole = !kept.has(id) && !held;
        const kind = (decode.surface(d, decode.face(d, row).surface) as { kind: string }).kind;
        let K = byKind.get(kind);
        if (!K) byKind.set(kind, K = { faces: 0, failed: 0, holes: 0, kept: 0, withheld: 0 });
        K.faces++;
        if (held) {
          const by = heldBy.get(id)?.length ? heldBy.get(id)! : [NONE_IN_ERROR];
          C.withheld++, K.withheld++;
          for (const x of by) bump(C.held, x);
          withheldListed.push(`${name}\t#${p.sources[0]!.id}\t#${id}\t${kind}\t${by.join(', ')}\t`
            + `${oursMeshed.has(id) ? 'meshed by ours' : 'failed by ours'}`);
          if (PLANT === 'withheld' && planted.has(id) && (by[0] !== NONE_IN_ERROR || !oursMeshed.has(id) || hole)) {
            plantMissed++;
          }
          if (by[0] === NONE_IN_ERROR && !planted.has(id)) unexplained++;
        }
        if (oursMeshed.has(id) && keptBy.has(id)) {
          const x = keptBy.get(id)!;
          bump(C.kept, keptClass(x));
          if (PLANT === 'kept' && planted.has(id) && (keptClass(x) !== 'turned' || x.turned !== 3 || hole)) {
            plantMissed++;
          }
          K.kept++;
          keptListed.push(`${name}\t#${p.sources[0]!.id}\t#${id}\t${kind}\t${keptClass(x)}: ${x.what}`
            + `${hole ? '\tHOLE (missing after the chain)' : held ? '\twithheld' : ''}`);
        }
        if (oursMeshed.has(id)) {
          if (PLANT === 'kept' && planted.has(id) && !keptBy.has(id)) plantMissed++;
          if (hole) {
            bump(C.ours, 'meshed by ours, missing after'), bump(C.after, 'meshed by ours, missing after');
            listed.push(`${name}\t#${p.sources[0]!.id}\t#${id}\t-\tmeshed by ours, missing after the chain\t-\thole`);
          }
          continue;
        }
        const cause = whole ?? causes.get(id) ?? 'not in our diagnostics';
        const cls = whole ? 'topology or sampling' : classOf(kinds.get(id));
        const detail = whole ? 'whole part' : detailOf(figures.get(id));
        bump(C.ours, cls);
        K.failed++;
        if (hole) bump(C.after, cls), K.holes++;
        if (PLANT === 'hole' && planted.has(id) && !(!whole && !causes.has(id) && hole)) plantMissed++;
        if (PLANT === 'turned' && planted.has(id) && (cls !== 'turned' || detail !== '3 triangles turned')) {
          plantMissed++;
        }
        listed.push(`${name}\t#${p.sources[0]!.id}\t#${id}\t${kind}\t${cls}${detail ? ` (${detail})` : ''}: `
          + `${cause.slice(0, 200)}\t${hole ? 'HOLE' : held ? 'fallback meshes it, withheld' : 'fallback meshes it'}`);
      }
    }
    for (const [k, v] of C.ours) total.ours.set(k, (total.ours.get(k) ?? 0) + v);
    for (const [k, v] of C.after) total.after.set(k, (total.after.get(k) ?? 0) + v);
    for (const [k, v] of C.kept) total.kept.set(k, (total.kept.get(k) ?? 0) + v);
    for (const [k, v] of C.held) total.held.set(k, (total.held.get(k) ?? 0) + v);
    total.faces += C.faces, total.withheld += C.withheld;
    const sum = (m: Map<string, number>) => [...m.values()].reduce((a, b) => a + b, 0);
    process.stderr.write(`${name}: ${C.faces} faces, ours failed ${sum(C.ours)}, holes ${sum(C.after)}, `
      + `withheld ${C.withheld}, kept with defects ${sum(C.kept)}, `
      + `${((performance.now() - t0) / 1000).toFixed(0)} s\n`);
  }
  chain.dispose();

  const sum = (m: Map<string, number>) => [...m.values()].reduce((a, b) => a + b, 0);
  const byClass = (m: Map<string, number>) => [...CLASSES, 'meshed by ours, missing after'].filter((k) => m.get(k))
    .map((k) => `${k} ${m.get(k)}`).join(', ') || 'none';
  const byDefect = (m: Map<string, number>) => [...m].sort().map(([k, v]) => `${k} ${v}`).join(', ') || 'none';
  const byCriterion = (m: Map<string, number>) => [...CRITERIA, NONE_IN_ERROR].filter((k) => m.get(k))
    .map((k) => `${k} ${m.get(k)}`).join(', ') || 'none';
  console.log('\nper file: faces; failed by ours alone (by class); holes after the fallback (by class); withheld by '
    + 'the target (by criterion in error); kept with defects by ours, meshed (by defect)');
  for (const [name, C] of perFile) {
    console.log(`  ${name}: ${C.faces} faces; ours ${sum(C.ours)} (${byClass(C.ours)}); after ${sum(C.after)}`
      + ` (${byClass(C.after)}); withheld ${C.withheld} (${byCriterion(C.held)}); kept ${sum(C.kept)}`
      + ` (${byDefect(C.kept)})`);
  }
  console.log(`\ntotal: ${total.faces} faces; ours alone failed ${sum(total.ours)}; holes after the fallback `
    + `${sum(total.after)}; withheld by the target (${TARGET.name}) ${total.withheld}`);
  console.log(`  ours alone by class: ${byClass(total.ours)}`);
  console.log(`  after the fallback by class: ${byClass(total.after)}`);
  console.log(`  withheld by criterion in error: ${byCriterion(total.held)}`);
  console.log(`  kept with defects by ours (meshed, not failed): ${sum(total.kept)}; by defect: `
    + `${byDefect(total.kept)}`);
  console.log(`\nparts the chain gives no triangles: with faces ${noTriangles.length}; with no faces `
    + `${[...noFaces.values()].reduce((a, b) => a + b, 0)} (${[...noFaces].map(([k, v]) => `${k} ${v}`).join(', ')
    || 'none'})`);
  for (const l of noTriangles) console.log(`  ${l}`);
  console.log(`\nparts with loose curves or points (curve items, wire bodies, point items): ${looseParts}; `
    + `whose curves or points no backend delivers: ${looseMissing.length}`);
  for (const l of looseMissing) console.log(`  ${l}`);
  console.log(`\nours's time, CPU (the worker thread's) summed over parts: ${(ourCpu / 1000).toFixed(1)} s; `
    + 'the slowest parts: CPU s, wall s, file, part, faces');
  for (const x of slow) console.log(`  ${(x.cpu / 1000).toFixed(1)}\t${(x.wall / 1000).toFixed(1)}\t${x.what}`);
  console.log('\nper surface kind: faces, failed by ours alone, holes after the fallback, kept with defects, '
    + 'withheld');
  for (const prim of [true, false]) {
    const ks = [...byKind].filter(([k]) => PRIMITIVES.has(k) === prim).sort((a, b) => b[1].faces - a[1].faces);
    const all = ks.reduce((a, [, x]) => ({ faces: a.faces + x.faces, failed: a.failed + x.failed,
      holes: a.holes + x.holes, kept: a.kept + x.kept, withheld: a.withheld + x.withheld }),
    { faces: 0, failed: 0, holes: 0, kept: 0, withheld: 0 });
    const line = (k: string, x: KindCounts) => `    ${k}: ${x.faces} faces, failed ${x.failed}, holes ${x.holes}, `
      + `kept ${x.kept}, withheld ${x.withheld}`;
    console.log(line(prim ? 'primitives (plane, cylinder, cone, sphere, torus)' : 'the rest (free-form, swept, '
      + 'offset)', all).slice(2));
    for (const [k, x] of ks) console.log(line(k, x));
  }
  console.log('\nevery face ours fails: file, part, face, surface, class: cause, after the fallback');
  for (const l of listed) console.log(`  ${l}`);
  console.log('\nevery face ours keeps with a defect: file, part, face, surface, defect: as said');
  for (const l of keptListed) console.log(`  ${l}`);
  console.log('\nevery face withheld by the target: file, part, face, surface, criteria in error, ours');
  for (const l of withheldListed) console.log(`  ${l}`);
  console.log(`\nthe thin-tilt pass's trigger (patch ratio past ${TRIGGER}), record only: faces judged at `
    + `${1 + (TRIGGER - 1) / 2} or more ${near.length}, held ${near.filter((x) => x.held).length}, kept `
    + `${near.filter((x) => x.held === 2).length} (triangles ${near.reduce((t, x) => t + x.before, 0)} -> `
    + `${near.reduce((t, x) => t + x.after, 0)})`);
  for (const band of [0.001, 0.005, 0.01]) {
    const n = near.filter((x) => Math.abs(x.ratio / TRIGGER - 1) <= band);
    console.log(`  within ${band * 100} % of it: ${n.length} (under it ${n.filter((x) => x.ratio <= TRIGGER).length}, `
      + `past it ${n.filter((x) => x.ratio > TRIGGER).length}, kept held ${n.filter((x) => x.held === 2).length})`);
  }
  console.log('  each within 1 %: file, part, face, ratio, held (0 no, 1 put back, 2 kept), triangles before, after');
  for (const x of near.filter((y) => Math.abs(y.ratio / TRIGGER - 1) <= 0.01)) {
    console.log(`  ${x.what}\t${x.ratio.toFixed(5)}\t${x.held}\t${x.before}\t${x.after}`);
  }
  // (Each withheld face counted under at least one criterion, or under none in error.)
  if (sum(total.held) < total.withheld) {
    console.log(`\nwithheld faces ${total.withheld}, counted by criterion ${sum(total.held)}: some under none`);
    process.exitCode = 1;
  }
  if (unexplained) {
    console.log(`\n${unexplained} withheld faces with no criterion in error, not planted: classed otherwise than `
      + 'tessellateScene judged them');
    process.exitCode = 1;
  }
  if (PLANT === 'curves') {
    console.log(`\nPLANT=curves: ${looseMissing.length} parts' curves not delivered, of ${curvesPlanted} planted`);
    if (!curvesPlanted || looseMissing.length < curvesPlanted) process.exitCode = 1;
  } else if (PLANT === 'part') {
    const n = noTriangles.length;
    console.log(`\nPLANT=part: ${n} parts with faces and no triangles, of ${perFile.size} planted`);
    if (n < perFile.size) process.exitCode = 1;
  } else if (PLANT) {
    console.log(`\nPLANT=${PLANT}: ${plantedFaces} faces planted, ${plantMissed} miscounted`);
    if (plantMissed || !plantedFaces) process.exitCode = 1;
  }
}
