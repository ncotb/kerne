// Importers' plan, phase 4: every corpus file imported, tessellated with our OCCT backend (a kerne-workers pool, the
// coarse profile, edges), exported with extras and mesh records in each form below, read back with our importers
// (gltf-import, 3mf-import; each file mesh then chosen by its records, as convert chooses), and compared with what was
// written by cad-scene's viewDifferences: placement by placement, names along the tree, visibility, every triangle's
// corners in the world with its face id and colour, every shared and free edge, curve and point. The imported scene
// must also be valid.
//
//   glb            GLB uncompressed, hidden placements written (KHR_node_visibility): lossless
//   glb-draco      GLB with Draco, hidden placements left out (the exporter's defaults): within Draco's step, 14
//                  bits over the largest part mesh's extent, hidden placements not compared (the file has none)
//   glb-meshopt    GLB with meshopt: 16 bits over the largest part mesh's volume
//   glb-instanced  GLB uncompressed with GPU instancing: within float32 rounding of the instances' transforms at the
//                  model's reach (8 steps)
//   3mf 3MF, an item per placed part, open meshes as surfaces, hidden placements kept (the 3MF plan's phase 3): face
//                  ids by our extras, no lines (3MF has none), parts without triangles not compared (3MF can't hold
//                  them); within 4 float32 steps of the farthest a part mesh's coordinates reach from its origin, in
//                  the world (the exporter writes the shortest text of each float32 vertex, which the importer reads as
//                  the decimal it is, up to half a step away)
//   3mf-assembly   3MF, the assembly as components, open meshes as surfaces, hidden placements left out: read as
//                  written, likewise compared, hidden placements not; names with their tabs and line breaks as
//                  spaces (the exporter's, in attributes)
//
// UNIT=mm|cm|m|in|ft writes every form in that unit (each format's default without it: 3MF the source's, the others
// metres), read back as written (our extras say a glTF's unit).
// PLANT=move|colour|hide|edge perturbs every imported scene (a vertex of its first triangle mesh moved 1 mm, its
// first material's red changed, its first placed part hidden, an edge dropped), to show the check fails then; counted
// only where it changed what the form compares (not the edge in the 3MF forms, which compare no lines, nor the hidden
// part where the form skips hidden placements; not a scene without a material, root or edge).
// A part whose meshing times out is listed by file (with its limit), so a timeout shows rather than only taking the
// part out of what's compared. LIMITS gives a file whose part meshes near the pool's default limit one well above its
// idle time, so its timeout means a regression, not a loaded host; the log names them. (In a round, MESH_CACHE, a
// mesh or timeout another check cached answers whatever the limit.)
// Several files at once (runner.ts: CHILDREN, MESH_WORKERS).
// Usage: node --max-old-space-size=12000 corpus_checks/roundtrip_corpus.ts [file-list.txt] [max MB, default 1000]
// (progress on standard error)

import fs from 'node:fs';
import { floatPositions, exportView, hasCode, identity, LENGTH_UNITS, leafParts, meshDeflections, multiply,
  partInstances, placedName, pruneView, tessellateScene, validate, viewDifferences, type ExportView, type ExportNode,
  type Mat4, type PartRef, type Scene, fatMesh } from '../packages/cad-scene/src/index.ts';
import { import3mf } from '../packages/3mf-import/src/index.ts';
import { threemf, type ThreeMfOptions } from '../packages/3mf-export/src/index.ts';
import { glb, type GltfOptions } from '../packages/gltf-export/src/index.ts';
import { importGltf } from '../packages/gltf-import/src/index.ts';
import { importStep } from '../packages/step-import/src/index.ts';
import { DEFAULT_TIMEOUT_MS, KernePool, PooledTessellator } from '../packages/kerne-workers/src/node.ts';
import { cachedMesher, reportMeshCache } from './mesh-cache.ts';
import { checkHeader, corpusFiles, fileMeshesForExport, plantVerdict, shortName, judgeHere, triageIn }
  from './corpus.ts';
import { type FileCheck, importProgress, runFiles } from './runner.ts';
import { FULL, logDefaults, type CheckLogs } from './log-args.ts';
import { backendOptions, poolBuilds } from './run_as.ts';

/** What its logs were made with (log-args.ts): its defaults. */
export const logs: CheckLogs = {
  roundtrip_corpus: { args: FULL },
};

/**
 * Wall-time limits per part, ms, by file (shortName), above the pool's default: bug24024_slow_import.stp's largest
 * part meshes in tens of seconds idle and timed out at the default under load.
 */
export const LIMITS: Readonly<Record<string, number>> = {
  'gkv311-opencascade-dataset/step/bug24024_slow_import.stp': 600_000,
};

const OCCT = { module: import.meta.resolve('../packages/kerne-occt/src/index.ts'), export: 'OcctTessellator',
  ...backendOptions('kerne-occt') };
// The process's own meshing pool and workers. (A file LIMITS names gets a pool of its own for its meshing, ended
// once it's meshed, so its workers don't stay.)
let tess: PooledTessellator, workers = 1;
const plant = process.env.PLANT;
const unitName = process.env.UNIT;
if (unitName !== undefined && !Object.hasOwn(LENGTH_UNITS, unitName)) throw new Error(`UNIT=${unitName}: not one of `
  + Object.keys(LENGTH_UNITS).join(', '));
const unit = unitName === undefined ? {} : { unit: LENGTH_UNITS[unitName as keyof typeof LENGTH_UNITS] };
// Coarse: this check only consumes meshes, which need not be fine to check what's done with them.
const meshing = meshDeflections({ profile: 'coarse' });
// (Each part as its export mesh: tessellateScene's, under the rendering target, or a file's, chosen as convert does.)
const opts = { edges: true, curves: true };
const choice = { target: 'rendering', ...meshing } as const;

const FORMS = ['glb', 'glb-draco', 'glb-meshopt', 'glb-instanced', '3mf', '3mf-assembly'] as const;
type Form = typeof FORMS[number];
const THREEMF: Partial<Record<Form, ThreeMfOptions>> = {
  '3mf': { extras: true, meshRecords: true, nonManifold: 'surface', hidden: 'keep' },
  '3mf-assembly': { extras: true, meshRecords: true, nonManifold: 'surface', build: 'assembly' },
};
const GLTF: Partial<Record<Form, GltfOptions>> = {
  'glb': { compression: 'none', hidden: 'extension' },
  'glb-draco': { compression: 'draco' },
  'glb-meshopt': { compression: 'meshopt', hidden: 'extension' },
  'glb-instanced': { compression: 'none', hidden: 'extension', instancing: true },
};
/** Per form; `planted` the files a plant changed (in what the form compares), `seen` those of them found to differ. */
const zero = () => ({ files: 0, same: 0, invalid: 0, failed: 0, exportMs: 0, importMs: 0, bytes: 0,
  planted: 0, seen: 0 });
type Totals = Record<Form, ReturnType<typeof zero>>;
/**
 * One file's results: `empty` with nothing to export (no placed part with a mesh), so not compared; `timedOut` its
 * parts whose meshing hit the time limit (`limit`, ms: the one the error gives, else the one asked for).
 */
interface Result { empty: boolean; totals: Totals; problems: string[]; unseen: string[]; timedOut: number;
  limit: number }

/**
 * The largest placed part mesh's extent, millimetres in the world (each placement's scale applied), and how far from
 * the origin anything placed reaches.
 */
function largest(view: ExportView): { extent: number; reach: number; local: number } {
  let most = 0, reach = 0, far = 0;
  const walk = (n: ExportView['roots'][number], parent: Mat4) => {
    const t = multiply(parent, n.transform);
    for (const p of n.parts) {
      const w = multiply(t, p.transform), scale = Math.hypot(w[0]!, w[1]!, w[2]!);
      const m = view.looks[p.look]!.mesh;
      // (The faces' positions as floats: a mesh on a position grid holds them only as quantizedPositions.)
      const faces = m.positions ?? (m.quantizedPositions ? floatPositions(m) : undefined);
      const all = [faces, m.edgePositions, m.curvePositions, m.points].filter((a) => a?.length) as Float32Array[];
      const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
      for (const a of all) for (let i = 0; i < a.length; i += 3) for (let k = 0; k < 3; k++) {
        lo[k] = Math.min(lo[k]!, a[i + k]!); hi[k] = Math.max(hi[k]!, a[i + k]!);
      }
      if (lo[0]! > hi[0]!) continue;
      most = Math.max(most, scale * Math.max(hi[0]! - lo[0]!, hi[1]! - lo[1]!, hi[2]! - lo[2]!));
      const local = Math.max(...[0, 1, 2].map((k) => Math.max(Math.abs(lo[k]!), Math.abs(hi[k]!))));
      reach = Math.max(reach, Math.hypot(w[12]!, w[13]!, w[14]!) + scale * Math.sqrt(3) * local);
      far = Math.max(far, scale * local);
    }
    n.children.forEach((c) => walk(c, t));
  };
  // (The scene's root parts as a node at the top.)
  walk({ transform: identity(), parts: view.parts, children: view.roots } as unknown as ExportNode, identity());
  return { extent: most, reach, local: far };
}

/**
 * Drops the part references `keep` doesn't keep, each component's and the root parts, in place, and renumbers the
 * overrides' `ref`s with them (an override naming a dropped reference dropped too), as leafParts renumbers them: an
 * override names its reference by index in the component its path ends at (the root parts for an empty path).
 */
export function dropRefs(scene: Scene, keep: (r: PartRef) => boolean): void {
  const kept = (list: PartRef[]) => {
    const to: number[] = [], out: PartRef[] = [];
    for (const r of list) to.push(keep(r) ? out.push(r) - 1 : -1);
    return { to, out };
  };
  const byComponent = scene.components.map((c) => kept(c.parts)), root = kept(scene.rootParts ?? []);
  // (The component at each override's path, read before anything changes: children aren't dropped.)
  const at = (path: number[]): number | undefined => {
    let comp: number | undefined;
    for (const [k, i] of path.entries()) {
      comp = (k === 0 ? scene.roots[i] : scene.components[comp!]!.children[i])?.component;
      if (comp === undefined) return undefined;
    }
    return comp;
  };
  scene.overrides = scene.overrides.flatMap((o) => {
    if (o.ref === undefined) return [o];
    const comp = o.path.length ? at(o.path) : undefined;
    const to = o.path.length ? (comp === undefined ? undefined : byComponent[comp]!.to) : root.to;
    const ref = to?.[o.ref];
    return ref === undefined || ref < 0 ? [] : [{ ...o, ref }];
  });
  scene.components.forEach((c, i) => { c.parts = byComponent[i]!.out; });
  if (scene.rootParts) scene.rootParts = root.out;
}

/**
 * The planted bug, if any, in an imported scene, and whether it changed what the form compares: a scene without a
 * material, a root or an edge takes none; a vertex moves 1 mm or 10 x the form's tolerance, whichever is more; a
 * hidden root counts only where it hides a part with triangles and the form doesn't skip hidden placements, an edge
 * only where it compares lines.
 */
function perturb(s: Scene, compares: { hidden: boolean; lines: boolean; tolerance: number }): boolean {
  if (!plant) return false;
  const part = s.parts.find((p) => p.meshForExport?.indices.length);
  if (plant === 'move' && part) {
    const m = part.meshForExport = fatMesh(part.meshForExport!);
    m.positions[m.indices[0]! * 3] = m.positions[m.indices[0]! * 3]! + Math.max(1, 10 * compares.tolerance);
    return true;
  }
  if (plant === 'colour' && s.materials[0]) {
    s.materials[0].color = [(s.materials[0].color[0] + 0.5) % 1, s.materials[0].color[1], s.materials[0].color[2]];
    return true;
  }
  const hides = () => {
    for (const x of partInstances(s)) {
      if (x.path[0] === 0 && x.visible && (s.parts[x.part]!.meshForExport?.indices.length ?? 0) > 0) return true;
    }
    return false;
  };
  if (plant === 'hide' && s.roots.length && compares.hidden && hides()) {
    s.overrides.push({ path: [0], visible: false, sources: [] });
    return true;
  }
  if (plant === 'edge' && compares.lines) {
    const e = s.parts.find((p) => p.meshForExport?.edges?.some((x) => x.kind === 'shared' || x.kind === 'free'));
    const m = e?.meshForExport;
    if (m) {
      m.edges = m.edges!.filter((x, i, all) => i !== all.findIndex((y) => y.kind === 'shared' || y.kind === 'free'));
      return true;
    }
  }
  return false;
}

export const check: FileCheck<undefined, Result> = {
  // (Not the pool a file LIMITS names gets beside this one, while it meshes: one file's.)
  pools: (meshWorkers) => [{ backend: 'kerne-occt', workers: meshWorkers }],
  async setup({ meshWorkers }) {
    await judgeHere();
    workers = meshWorkers;
    tess = new PooledTessellator(new KernePool({ ...poolBuilds(), backend: OCCT, workers }));
    await tess.init();
  },
  async file(f, _job, ctx) {
    const name = shortName(f);
    const limit = LIMITS[name];
    const r: Result = { empty: false, totals: Object.fromEntries(FORMS.map((x) => [x, zero()])) as Totals,
      problems: [], unseen: [], timedOut: 0, limit: limit ?? DEFAULT_TIMEOUT_MS };
    const bytes = fs.readFileSync(f);
    const { scene } = await importStep(bytes, importProgress(ctx));
    const own = limit === undefined ? undefined
      : new PooledTessellator(new KernePool({ ...poolBuilds(), backend: OCCT, workers, timeoutMs: limit }));
    let diagnostics;
    await fileMeshesForExport(scene, choice);
    try {
      await own?.init();
      ({ diagnostics } = await tessellateScene(scene, cachedMesher(own ?? tess), { target: 'rendering', ...meshing,
        edges: true, concurrency: workers, triage: triageIn(own ?? tess), forExport: true,
        onPart: (_p, _m, done, total) => ctx.progress(`meshed ${done}/${total}`) }));
    } finally {
      own?.dispose();
    }
    for (const d of diagnostics) {
      if (hasCode(d, 'tessellation.failed') && (d.data.errorCode === 'timeout' || d.data.errorCode === 'cpuTimeout')) {
        r.timedOut++;
        if (d.data.timeoutMs !== undefined) r.limit = d.data.timeoutMs;
      }
    }
    const view = exportView(scene, opts);
    if (!view.roots.length && !view.parts.length) return { ...r, empty: true };
    const { extent, reach, local } = largest(view);
    for (const form of FORMS) {
      const t = r.totals[form];
      t.files++;
      ctx.progress(form);
      const problem = (msg: string) => { r.problems.push(`${form} ${name}: ${msg}`); };
      try {
        let back: Scene;
        const te = performance.now();
        if (THREEMF[form]) {
          const out = threemf(scene, view, { ...THREEMF[form], ...unit });
          const bytes = new Uint8Array(out.chunks.reduce((n, c) => n + c.length, 0));
          let at = 0;
          for (const c of out.chunks) { bytes.set(c, at); at += c.length; }
          t.exportMs += performance.now() - te;
          t.bytes += bytes.length;
          const ti = performance.now();
          back = import3mf(bytes).scene;
          t.importMs += performance.now() - ti;
        } else {
          const out = await glb(scene, view, { extras: true, meshRecords: true, ...GLTF[form], ...unit });
          t.exportMs += performance.now() - te;
          t.bytes += out.bytes.length;
          const ti = performance.now();
          back = (await importGltf(out.bytes)).scene;
          t.importMs += performance.now() - ti;
        }
        // Draco's step: 14 bits over a part mesh's extent; meshopt's 16 over its volume; doubled for rounding at both
        // ends, and the default 1e-4 mm for the lossless forms.
        // Instancing's transforms are float32 translation, rotation and scale: a few float32 steps at the model's
        // reach.
        const tolerance = form === 'glb-draco' ? 2 * extent / 16383 : form === 'glb-meshopt' ? 2 * extent / 65535
          : form === 'glb-instanced' ? Math.max(1e-4, 8 * reach * 2 ** -24)
            : THREEMF[form] ? Math.max(1e-4, 4 * local * 2 ** -24) : undefined;
        const skipHidden = form === 'glb-draco' || form === '3mf-assembly';
        await fileMeshesForExport(back, choice);
        const planted = perturb(back, { hidden: !skipHidden, lines: !THREEMF[form], tolerance: tolerance ?? 1e-4 });
        const invalid = validate(back);
        if (invalid.length) { t.invalid++; problem(`invalid: ${invalid.slice(0, 3).join('; ')}`); }
        const o = GLTF[form], o3 = THREEMF[form];
        // What the file was meant to hold: the tree without empty nodes, hidden placements only where written; for
        // 3MF, only placed parts with triangles (the parts not kept left out of each node, as pruneView doesn't).
        const has = (p: ExportNode['parts'][number]) => (o3!.hidden === 'keep' || p.visible)
          && heldView.looks[p.look]!.mesh.indices.length > 0 && heldView.looks[p.look]!.groups.length > 0;
        const only = (n: ExportNode): ExportNode => ({ ...n, parts: n.parts.filter(has),
          children: n.children.map(only) });
        const spaced = (n: ExportNode): ExportNode => ({ ...n, name: n.name.replace(/[\t\n\r]/g, ' '),
          children: n.children.map(spaced) });
        // For 3MF, the scene as the file holds it, read back as any scene is: a component left with one part
        // (another having no triangles, or hidden and left out) is then a leaf, the part placed (leafParts). (The
        // part references dropped, the overrides' references renumbered with them: dropRefs.)
        const drawn = new Set(view.looks.filter((l) => l.mesh.indices.length > 0 && l.groups.length > 0)
          .map((l) => l.part));
        const keepRef = (r: PartRef) => drawn.has(r.part) && (o3?.hidden === 'keep' || r.visible !== false);
        // The assembly form holds no external references nor line breaks in names (spaces, in attributes).
        const asm = o3?.build === 'assembly';
        const named = (r: PartRef): PartRef => (asm ? { ...r, name: placedName(held, r).replace(/[\t\n\r]/g, ' ') }
          : r);
        const held: Scene = o3 ? { ...scene, components: scene.components.map(({ external, ...c }) => ({ ...c,
          ...(external && !asm ? { external } : {}), parts: [...c.parts],
          children: c.children.map((x) => ({ ...x })) })),
        roots: scene.roots.map((x) => ({ ...x })), ...(scene.rootParts ? { rootParts: [...scene.rootParts] } : {}) }
          : scene;
        if (o3) {
          dropRefs(held, keepRef);
          leafParts(held);
          // (Placed parts named as they're read back, once leaves are placed.)
          for (const c of held.components) c.parts = c.parts.map(named);
          if (held.rootParts) held.rootParts = held.rootParts.map(named);
        }
        const heldView = o3 ? exportView(held, opts) : view;
        const kept = o3 ? heldView.roots.map(only).map(o3.build === 'assembly' ? spaced : (n) => n) : [];
        const written = o3 ? pruneView({ ...heldView, parts: heldView.parts.filter(has), roots: kept }, has)
          : pruneView(view, o?.hidden === 'extension' ? undefined : (p) => p.visible);
        const d = viewDifferences({ scene: held, view: written }, { scene: back, view: exportView(back, opts) },
          { tolerance, skipHidden, lines: !o3, max: 3 });
        if (d.length) problem(d.join(' | ').slice(0, 600));
        else t.same++;
        if (planted) {
          t.planted++;
          if (d.length) t.seen++;
          else r.unseen.push(`${form} ${name}`);
        }
      } catch (e) {
        t.failed++;
        problem(`threw: ${(e as Error).stack?.slice(0, 300)}`);
      }
    }
    return r;
  },
  teardown() {
    reportMeshCache();
    tess.dispose();
  },
};

if (import.meta.main) {
  const argv = logDefaults(import.meta.filename, logs);
  console.log(await checkHeader(undefined, { backends: ['kerne-occt'] }));
  const maxBytes = Number(argv[1] ?? 1000) * 1e6;
  const all = corpusFiles(argv[0]);
  const list = all.filter((f) => fs.statSync(f).size <= maxBytes);
  const skipped = all.length - list.length;
  const totals = Object.fromEntries(FORMS.map((x) => [x, zero()])) as Totals;
  const problems: string[] = [];
  const empty: string[] = [], unseen: string[] = [], timedOut: string[] = [];
  let files = 0;
  const t0 = Date.now();
  await runFiles(import.meta.url, check, list.map((f) => ({ path: f, job: undefined })), argv,
    (f, out) => {
      files++;
      if ('error' in out) {
        if (problems.length < 300) problems.push(`${shortName(f)}: failed: ${out.error.slice(0, 300)}`);
        return;
      }
      const r = out.result;
      if (r.empty) empty.push(shortName(f));
      if (r.timedOut) timedOut.push(`${shortName(f)} ${r.timedOut} (limit ${r.limit / 1000} s)`);
      for (const x of FORMS) for (const k of Object.keys(zero()) as (keyof ReturnType<typeof zero>)[]) {
        totals[x][k] += r.totals[x][k];
      }
      for (const p of r.problems) if (problems.length < 300) problems.push(p);
      for (const x of r.unseen) unseen.push(x);
    });

  console.log(`${files} files (${skipped} over the size limit), ${((Date.now() - t0) / 1000).toFixed(0)} s` +
    (plant ? `, PLANT=${plant}` : ''));
  console.log(`time limit per part ${DEFAULT_TIMEOUT_MS / 1000} s; by file: ` + Object.entries(LIMITS)
    .map(([f, ms]) => `${f} ${ms / 1000} s`).join(', '));
  console.log(`parts timed out: ${timedOut.join(', ') || 'none'}`);
  console.log(`nothing to export (not compared): ${empty.join(', ') || 'none'}`);
  for (const form of FORMS) {
    const t = totals[form];
    console.log(`${form.padEnd(14)} ${t.same} of ${t.files} the same; ${t.invalid} invalid, ${t.failed} threw; ` +
      `${(t.bytes / 1e6).toFixed(1)} MB, export ` +
      `${(t.exportMs / 1000).toFixed(1)} s, import ${(t.importMs / 1000).toFixed(1)} s`);
  }
  console.log(`problems ${problems.length}`);
  for (const p of problems) console.log(`  ${p}`);
  if (plant) {
    // Every file and form the plant changed must differ.
    const planted = FORMS.reduce((n, x) => n + totals[x].planted, 0);
    const seen = FORMS.reduce((n, x) => n + totals[x].seen, 0);
    console.log(`PLANT=${plant}: ${planted} files and forms planted, ${seen} seen`);
    console.log(`  not seen: ${unseen.slice(0, 20).join('; ') || 'none'}`);
    plantVerdict(planted, seen);
  // (A planted run's problems are its plants': plantVerdict decides.)
  } else if (problems.length) process.exitCode = 1;
}
