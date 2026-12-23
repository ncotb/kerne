// The B-rep model from STEP (step-import's brep.ts) over the corpus: every file imported, unhealed; each B-rep part's
// model checked by validateBrep, its face, edge and vertex ids against the STEP instances of those kinds in the part's
// closure (none lost but what a diagnostic says, none made up), a JSON round trip to the same bytes; the rows tallied
// by kind (to compare with step_geometry.log), the import's B-rep diagnostics by kind; the import's time, and the
// models' size against the STEP subsets' they replace. A row with a fresh id (scene.firstFreshId or above, not a
// copy's) is one the importer made (curve-bounded surfaces' vertices), tallied; the closure expected leaves out the
// faces an import.brep diagnostic's data names as left out (faceNoSurface, a face missing or unsupported), and what
// only they reach. Failures, exit 1: an id made up or lost, a JSON round trip that changes the model, and a
// validateBrep error but brep.loopOpen at a loop the import named as not chaining (loopNotChained: the file's);
// the rest (warnings, the import's diagnostics) is the input's, tallied. PLANT=face drops one face from every 10th
// part's model (each must show as a lost face), PLANT=edge points one edge of every 10th part at another vertex (each
// must fail validation).
// Usage: node --max-old-space-size=12000 corpus_checks/brep_corpus.ts [file-list.txt] [max MB]
import fs from 'node:fs';
import { type BrepData, brepFromJson, brepHasCode, brepToJson, COLUMNS, CURVE_KIND, decode,
  ITEM_KIND, LOOP_KIND, openBrep, rowCount, SHELL_KIND, SURFACE_KIND, BODY_KIND, validateBrep }
  from '../packages/cad-brep/src/index.ts';
import { buildSubset, closure, readStep } from '../packages/step-parser/src/index.ts';
import { brepWords, type BrepProblem, hasCode } from '../packages/cad-scene/src/index.ts';
import { importStep } from '../packages/step-import/src/index.ts';
import { checkHeader, corpusFiles, diagnosticKey, plantVerdict, shortName } from './corpus.ts';
import { FULL, logDefaults, type CheckLogs } from './log-args.ts';

/** What its logs were made with (log-args.ts): its defaults. */
export const logs: CheckLogs = {
  brep_corpus: { args: FULL },
};

if (import.meta.main) {
  const argv = logDefaults(import.meta.filename, logs);
  console.log(await checkHeader(undefined, { runner: false }));

  const maxMB = Number(argv[1] ?? 1000);
  const plant = process.env.PLANT;
  const tally = new Map<string, number>();
  const add = (k: string, n = 1) => tally.set(k, (tally.get(k) ?? 0) + n);
  const problems = new Map<string, { n: number; ex: string[] }>();
  let failures = 0;
  const note = (k: string, ex: string, n = 1, fails = true) => {
    if (fails) failures += n;
    const p = problems.get(k) ?? { n: 0, ex: [] };
    p.n += n;
    if (p.ex.length < 3) p.ex.push(ex);
    problems.set(k, p);
  };
  const nameOf = (table: Record<string, number>, n: number) => Object.keys(table).find((k) => table[k] === n) ?? `${n}`;

  let files = 0, parts = 0, skipped = 0, plantedParts = 0, plantedCaught = 0;
  let importTime = 0, subsetTime = 0, subsetBytes = 0, modelBytes = 0;

  /** A copy of a model with a defect planted (PLANT), and whether it was planted. */
  function planted(d: BrepData, k: number): BrepData | undefined {
    if (!plant || k % 10) return undefined;
    if (plant === 'face' && rowCount(d, 'face') > 0) {
      const j = brepToJson(d);
      const victim = j.faces.length - 1;
      j.faces.pop();
      for (const s of j.shells) s.faces = s.faces.filter((u) => u.face !== victim);
      j.items = j.items.filter((it) => !(it.kind === 'face' && it.ref === victim));
      return brepFromJson(j);
    }
    if (plant === 'edge' && rowCount(d, 'coedge') > 1 && rowCount(d, 'vertex') > 1) {
      const c = openBrep(d.buffer.slice(0));
      // An edge used in an edge loop of two or more coedges, its start moved to another vertex.
      for (let l = 0; l < rowCount(c, 'loop'); l++) {
        if (c.loop.kind[l] !== LOOP_KIND.edge || c.loop.count[l]! < 2) continue;
        const e = c.coedge.edge[c.loop.first[l]!]!;
        if (c.edge.start[e]! < 0) continue;
        c.edge.start[e] = (c.edge.start[e]! + 1) % rowCount(c, 'vertex');
        if (c.edge.start[e] === c.edge.end[e]) continue;
        return c;
      }
    }
    return undefined;
  }

  for (const path of corpusFiles(argv[0])) {
    if (fs.statSync(path).size > maxMB * 1e6) { skipped++; continue; }
    files++;
    const name = shortName(path);
    process.stderr.write(`${files} ${name}\n`);
    const bytes = new Uint8Array(fs.readFileSync(path));
    const file = await readStep(bytes);
    let t = performance.now();
    // Healing off: the subject is the importer's model (heal_again validates and round-trips healed ones).
    const { scene, model } = await importStep(file, { heal: { heal: false } });
    importTime += performance.now() - t;
    for (const d of scene.diagnostics) {
      if (!hasCode(d, 'import.brep')) continue;
      note(`import ${diagnosticKey(d)}`, `${name} #${d.source?.id}: ${brepWords(d.data)}`, 1, false);
    }

    for (const part of scene.parts) {
      const brep = part.brep;
      if (!brep) continue;
      const d = brep.model;
      const repId = part.sources[0]!.id;
      parts++;
      const where = `${name} #${repId}`;
      modelBytes += d.buffer.byteLength;

      const check = planted(d, parts) ?? d;
      const isPlanted = check !== d;
      if (isPlanted) plantedParts++;
      let caught = false;

      // (The import's diagnostics on this part that name what it left out or read as the file gives it, by data.)
      const said = (kinds: (p: BrepProblem) => boolean) => new Set(scene.diagnostics.flatMap((x) =>
        x.source?.id === repId && hasCode(x, 'import.brep') && 'problem' in x.data && kinds(x.data.problem)
          ? x.data.ids : []));
      const unchained = said((p) => p.kind === 'loopNotChained');
      const facesLeftOut = said((p) => p.kind === 'faceNoSurface'
        || (p.kind === 'missing' || p.kind === 'unsupported') && p.what === 'face');
      for (const x of validateBrep(check)) {
        const files = x.severity === 'error' && !(brepHasCode(x, 'brep.loopOpen') && unchained.has(x.data.id));
        note(`validate ${diagnosticKey(x)}${files ? '' : x.severity === 'error' ? ' (a loop the file\'s)' : ''}`,
          `${where}: ${x.message}`, 1, files);
        if (x.severity === 'error') caught = true;
      }
      // Through JSON objects, the same bytes; through JSON text, the same values (text loses the sign of zero).
      const j = brepToJson(check);
      if (Buffer.compare(Buffer.from(brepFromJson(j).buffer), Buffer.from(check.buffer))) {
        note('JSON round trip changed the bytes', where);
      }
      const text = brepFromJson(JSON.parse(JSON.stringify(j)));
      for (const c of COLUMNS) {
        const a = (check[c.table] as Record<string, ArrayLike<number>>)[c.column]!;
        const b = (text[c.table] as Record<string, ArrayLike<number>>)[c.column]!;
        let same = a.length === b.length;
        for (let i = 0; same && i < a.length; i++) same = a[i] === b[i] || (Number.isNaN(a[i]!) && Number.isNaN(b[i]!));
        if (!same) note('JSON text round trip changed a value', `${where}: ${c.table}.${c.column}`);
      }

      // Ids against the closure's instances of each kind: faces (curve-bounded surfaces too), edge curves
      // (curve-bounded surfaces' edges are their boundaries' segments, counted apart), vertices.
      const root = model.resolve(repId);
      // The importer's closure: the representation's own mapped items left out (what they map is placed apart).
      const exclude = new Set<number>();
      for (const q of closure(model.file, [root])) if (model.isInstanceOf(q, 'MAPPED_ITEM')) exclude.add(q);
      // (The faces the import says it left out, and what only they reach: not expected in the model.)
      const leftOut = new Set(exclude);
      for (const id of facesLeftOut) { const q = model.resolve(id); if (q >= 0) leftOut.add(q); }
      if (facesLeftOut.size) add('faces the import left out (a diagnostic names them)', facesLeftOut.size);
      const inClosure = closure(model.file, [root], leftOut);
      // The subset this model replaces, for its size.
      t = performance.now();
      subsetBytes += buildSubset(model.file, [root], { exclude }).bytes.length;
      subsetTime += performance.now() - t;
      // The nested-edge repair (import.brep's nestedRepaired): the edge curve it uses lies outside the closure (no
      // oriented edge uses it), and the edge the nested element named, with its vertices, may leave the model.
      const refOf = (id: number, attr: string) => {
        const v = model.bind(model.resolve(id)).get(attr);
        return v?.k === 'ref' ? v.v : undefined;
      };
      const repairUsed = new Set<number>(), replaced = { face: new Set<number>(), edge: new Set<number>(),
        vertex: new Set<number>() };
      for (const x of scene.diagnostics) {
        if (x.source?.id !== repId || !hasCode(x, 'import.brep') || !('nestedRepaired' in x.data)) continue;
        repairUsed.add(x.data.nestedRepaired.curve);
        const e = refOf(x.data.nestedRepaired.element, 'edge_element');
        if (e === undefined) continue;
        replaced.edge.add(e);
        for (const end of ['edge_start', 'edge_end']) {
          const v = refOf(e, end);
          if (v !== undefined) replaced.vertex.add(v);
        }
      }
      const want = { face: new Set<number>(), edge: new Set<number>(), vertex: new Set<number>() };
      for (const q of inClosure) {
        const id = model.file.index.ids[q]!;
        if (model.isInstanceOf(q, 'FACE_SURFACE') || model.isInstanceOf(q, 'CURVE_BOUNDED_SURFACE')) want.face.add(id);
        else if (model.isInstanceOf(q, 'EDGE_CURVE')) want.edge.add(id);
        else if (model.isInstanceOf(q, 'VERTEX_POINT')) want.vertex.add(id);
      }
      // A copy's fresh id (above the file's ids) stands for the id it copies.
      const sourceOf = new Map<number, number>();
      for (let k = 0; k < rowCount(check, 'copy'); k++) {
        const c = decode.copy(check, k);
        sourceOf.set(c.id, c.source);
      }
      for (const kind of ['face', 'edge', 'vertex'] as const) {
        const ids = check[kind].id;
        const got = new Set<number>();
        for (let k = 0; k < ids.length; k++) {
          const id = sourceOf.get(ids[k]!) ?? ids[k]!;
          if (!id) { note(`a ${kind} without an id`, where); continue; }
          if (want[kind].has(id)) got.add(id);
          else {
            const q = model.resolve(id);
            if (kind === 'edge' && q >= 0 && model.isInstanceOf(q, 'COMPOSITE_CURVE_SEGMENT')) {
              add('edges from curve-bounded surfaces');
            } else if (kind === 'edge' && repairUsed.has(id)) {
              add('edges the nested-edge repair used (outside the closure)');
            } else if (scene.firstFreshId !== undefined && id >= scene.firstFreshId) {
              add(`${kind === 'vertex' ? 'vertices' : `${kind}s`} the importer made (fresh ids)`);
            }
            else note(`a ${kind} whose id isn't a ${kind} of the part's closure`, `${where} -> #${id}`);
          }
        }
        const plural = kind === 'vertex' ? 'vertices' : `${kind}s`;
        const gone = [...want[kind]].filter((id) => !got.has(id));
        const lost = gone.filter((id) => !replaced[kind].has(id));
        if (gone.length > lost.length) add(`${plural} the nested-edge repair replaced`, gone.length - lost.length);
        if (lost.length) {
          note(`${plural} in the closure not in the model`, `${where} -> #${lost.slice(0, 3).join(', #')}`,
            lost.length);
          if (kind === 'face') caught = true;
        }
        add(plural, ids.length);
      }
      if (isPlanted && caught) plantedCaught++;

      // Tallies by kind.
      for (let k = 0; k < rowCount(d, 'curve'); k++) {
        add(`curve ${d.curve.dim[k]}D ${nameOf(CURVE_KIND, d.curve.kind[k]!)}`);
        if (d.curve.kind[k] === CURVE_KIND.bspline) {
          const c = decode.curve(d, k);
          if (c.kind === 'bspline' && c.weights) add(`curve ${d.curve.dim[k]}D bspline rational`);
        }
      }
      for (let k = 0; k < rowCount(d, 'surface'); k++) add(`surface ${nameOf(SURFACE_KIND, d.surface.kind[k]!)}`);
      for (let k = 0; k < rowCount(d, 'loop'); k++) add(`loop ${nameOf(LOOP_KIND, d.loop.kind[k]!)}`);
      for (let k = 0; k < rowCount(d, 'shell'); k++) add(`shell ${nameOf(SHELL_KIND, d.shell.kind[k]!)}`);
      for (let k = 0; k < rowCount(d, 'body'); k++) add(`body ${nameOf(BODY_KIND, d.body.kind[k]!)}`);
      for (let k = 0; k < rowCount(d, 'item'); k++) add(`item ${nameOf(ITEM_KIND, d.item.kind[k]!)}`);
      let pc = 0;
      for (let k = 0; k < rowCount(d, 'coedge'); k++) if (d.coedge.pcurve[k]! >= 0) pc++;
      add('coedges', rowCount(d, 'coedge'));
      add('coedges with a p-curve', pc);
      for (let k = 0; k < rowCount(d, 'edge'); k++) if (d.edge.curve[k]! < 0) add('edges without a 3D curve');
    }
  }

  console.log(`${files} files (${skipped} over ${maxMB} MB skipped), ${parts} B-rep parts`);
  console.log(`import ${(importTime / 1000).toFixed(1)} s (the models built); the subsets they replace `
    + `${(subsetTime / 1000).toFixed(1)} s to build`);
  console.log(`models ${(modelBytes / 1e6).toFixed(1)} MB, subsets ${(subsetBytes / 1e6).toFixed(1)} MB`);
  if (plant) {
    console.log(`PLANT=${plant}: ${plantedParts} parts planted, ${plantedCaught} caught`);
    plantVerdict(plantedParts, plantedCaught);
  }
  console.log(`failures ${failures}`);
  // (A planted run's failures are its plants': plantVerdict decides.)
  if (!plant && failures) process.exitCode = 1;
  console.log('\n## rows by kind');
  for (const [k, n] of [...tally].sort()) console.log(String(n).padStart(9), k);
  console.log('\n## problems');
  for (const [k, v] of [...problems].sort((a, b) => b[1].n - a[1].n)) {
    console.log(String(v.n).padStart(9), k, ' e.g.', v.ex.join('; '));
  }
}
