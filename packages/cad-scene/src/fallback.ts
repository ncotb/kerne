// A fallback backend: each part meshed by the primary tessellator, and again by the fallback where the request's target
// sends a face of the primary's result to it (or the primary failed the part), each face's mesh chosen by the target.
// Each side may be cached on its own (tess-cache), so a part the primary fails is meshed by the fallback once. Also
// judgeResult, a result's soundness by the B-rep (faces missing or off their area, open edges, shells not manifold).

import { type BrepData, openBrep } from '@ncotb/cad-brep';
import { GeometryError } from '@ncotb/cad-geom';
import { AreaOracleError, type FaceArea, oracleAreas } from './area-oracle.ts';
import { chordBulge, newBulgeCache } from './bulge.ts';
import { coded, type MeshProblem } from './codes.ts';
import { failedPart, thrownData } from './errors.ts';
import { isFailedError } from './fill.ts';
import { faceFailures } from './mesh.ts';
import { MeshJudgeError } from './mesh-judge.ts';
import { faceRecords, partSizeHere } from './records.ts';
import { chooseFace, CRITERIA, type Criterion, type FaceClasses, type Target, wantsFallback } from './targets.ts';
import { reportedCounts, type Triage, type TriageCounts, type TriageOutput, triagePart, type TriageRequest,
  triageRequestOf } from './triage.ts';
import { shellsOriented } from './orient.ts';
import { type Tidied, type Tidier, tidyHere, type TidyOptions, type TidyRequest } from './tidy.ts';
import { openEdgesCount } from './open-edges.ts';
import { notManifoldData, reported, shellDefects, shellsManifold } from './manifold.ts';
import type { Diagnostic } from './scene.ts';
import { faceUses } from './tessellate.ts';
import { addWires, missingWires, noneMissing } from './wires.ts';
import type { MeshedBy, TessellationProgress, TessellationRequest, TessellationResult, Tessellator, TessellatorInfo }
  from './tessellator.ts';

/** What judgeResult found wrong with a result. */
export interface Verdict {
  /** Whether nothing is. */
  ok: boolean;
  /** What is (empty when ok). */
  problems: MeshProblem[];
}

/** A thrown error as a problem. */
const threw = (e: Error): MeshProblem => ({ kind: 'threw', ...thrownData(e) });

/** A result's error diagnostic as a problem: its words, code and data. */
const said = (d: Diagnostic): MeshProblem => ({ kind: 'said', text: d.message, code: d.code, data: d.data });

/**
 * Whether a backend's result for a part (or the error its request threw) is sound: the request didn't throw, the part
 * has triangles, no error diagnostic (faces that failed to mesh, open edges: every backend gives both), each closed
 * shell's mesh a closed, oriented manifold (shellDefects, judged here on any backend's result), and no face of
 * the model missing or wrong by its area (faceFailures: failed, partly, excess; unverified isn't counted, as nothing
 * tells). A face's area is the oracle's where it has one (`given`, else the result's `oracle`, else made from
 * `model` on this thread: oracleAreas), else the result's own measure: a backend can mesh a face wrongly and measure
 * it just as wrongly (OCCT a sphere face as its complement), which only an independent area shows. `model` the part's
 * B-rep (the request's payload), for its faces; `deflection` the request's linear deflection, which faceFailures
 * judges by.
 */
export function judgeResult(r: TessellationResult | Error, model: BrepData | undefined, deflection: number,
  given?: ReadonlyMap<number, FaceArea>, analysis?: Uint8Array): Verdict {
  if (r instanceof Error) return { ok: false, problems: [threw(r)] };
  const errors = r.diagnostics.filter((d) => d.severity === 'error');
  if (failedPart(r)) return { ok: false, problems: errors.map(said) };
  const kinds = { failed: 0, partly: 0, excess: 0 };
  const bad = badFaces(r, model, deflection, given, analysis);
  for (const k of bad.values()) kinds[k]++;
  // (Faces the backend kept with a defect past its own limits: meshed wrongly, a fallback's mesh to be preferred.)
  const past = pastLimits(r).filter((id) => !bad.has(id)).length;
  const open = openEdgesCount(r.diagnostics);
  const shells = model ? reported(shellDefects(model, r), open > 0) : undefined;
  const manifold = !shells || shellsManifold(shells);
  // (Faces that failed and open edges are counted above, whatever their errors say.)
  const others = errors.filter((d) => !isFailedError(d) && openEdgesCount([d]) === 0);
  const problems: MeshProblem[] = [];
  for (const how of ['failed', 'partly', 'excess'] as const) {
    if (kinds[how]) problems.push({ kind: 'faces', how, count: kinds[how] });
  }
  if (past) problems.push({ kind: 'pastLimits', count: past });
  if (open) problems.push({ kind: 'open', count: open });
  if (!manifold) problems.push({ kind: 'notManifold', shells: notManifoldData(shells!) });
  for (const d of others) problems.push(said(d));
  return { ok: !problems.length, problems };
}

/**
 * The faces of the model a result meshes wrongly, by id: without triangles (any face, however small), meshed only in
 * part or over their area (faceFailures; unverified ones aren't counted, as nothing tells). A face's area is the
 * oracle's where it has one (`given`, else the result's `oracle`, else made from `model` here, which reads the
 * measures its `analysis` holds where they're of it), else the result's own measure. A face over its area is judged
 * against its boundary chords' bulge where `model` lets it be measured and the area is the oracle's (bulge.ts), else
 * against d x P.
 */
export function badFaces(r: TessellationResult, model: BrepData | undefined, deflection: number,
  given?: ReadonlyMap<number, FaceArea>, analysis?: Uint8Array): Map<number, 'failed' | 'partly' | 'excess'> {
  const expected: number[] = [];
  if (model) for (const id of model.face.id) if (id) expected.push(id);
  const uses = model ? faceUses(model) : new Map<number, number>();
  const faces = new Map<number, { area: number; perimeter: number; valid: boolean; uses?: number }>();
  const add = (id: number, m: { area: number; perimeter: number; valid: boolean }) => {
    const n = uses.get(id) ?? 1;
    faces.set(id, { ...m, ...(n > 1 ? { uses: n } : {}) });
  };
  for (const m of r.measures ?? []) add(m.entityId, m);
  const oracle = given ?? (r.oracle ? new Map(r.oracle.map((o) => [o.entityId, o]))
    : model && oracleAreas(model, analysis));
  for (const [id, o] of oracle ?? []) add(id, { area: o.area, perimeter: o.perimeter, valid: true });
  const mesh = { origin: r.origin, positions: r.positions, indices: r.indices,
    faces: r.faces.map((f) => ({ source: f.entityId, start: f.start, count: f.count })) };
  // (The bulge only where the area is the oracle's: a backend's own measure can be short by half on healed faces,
  // trj7_b1's B-splines by OCCT 10-47 % with meshes within 3 % of the oracle's, and a bound that tight makes its
  // error a flag. d x P judges against those, as without a model.)
  using cache = model ? newBulgeCache(model) : undefined;
  const excessSlack = cache ? (id: number) => (oracle?.has(id) ? chordBulge(model!, mesh, id, cache) : undefined)
    : undefined;
  const measures = faces.size ? { measures: { by: '', faces }, deflection, ...(excessSlack ? { excessSlack } : {}) }
    : undefined;
  const out = new Map<number, 'failed' | 'partly' | 'excess'>();
  for (const [id, k] of faceFailures(mesh, { expected, ...(measures ? { measured: measures } : {}) })) {
    if (k !== 'unverified') out.set(id, k);
  }
  // Every face without triangles, however small (faceFailures doesn't judge faces under the deflection squared: a
  // backend that leaves them out, where another meshes them, has still failed them).
  const meshed = new Set(r.faces.filter((f) => f.count > 0).map((f) => f.entityId));
  for (const id of expected) if (!meshed.has(id)) out.set(id, 'failed');
  return out;
}

const described = (i: TessellatorInfo) => `${i.name} ${i.version}`;

/**
 * What `meshed` says of the fallback's part in its result, for the wires' warnings: the fallback's result itself (made
 * for the faces, reused for the wires), and whether its whole mesh was taken.
 */
interface Held {
  fallback?: Promise<TessellationResult | Error>;
  whole?: boolean;
}

/** How many faces a model has (by id; faces without one can't be told apart, and aren't counted). */
const modelFaces = (d: BrepData) => new Set([...d.face.id].filter((id) => id)).size;

/** The faces a result's backend kept with a defect past its own limits (TessellationResult's `defects`), by id. */
export function pastLimits(r: TessellationResult): number[] {
  return (r.defects ?? []).filter((x) => x.pastLimits).map((x) => x.entityId);
}

/** The faces a result has triangles for, by id, each once, ascending. */
function facesMeshed(r: TessellationResult): number[] {
  return [...new Set(r.faces.filter((x) => x.count > 0 && x.entityId !== null).map((x) => x.entityId!))]
    .sort((x, y) => x - y);
}

/**
 * A backend's failure as a result to judge; a MeshJudgeError or AreaOracleError (no mesh judge or area oracle on the
 * thread) rethrown, a host's wiring bug that must stop the run, never read as the backend's failure.
 */
const failure = (e: unknown): Error => {
  if (e instanceof MeshJudgeError || e instanceof AreaOracleError) throw e;
  if (e instanceof GeometryError && e.code === 'notReady') throw e;
  return e instanceof Error ? e : new Error(String(e));
};

/**
 * The primary tessellator, and where the request's target sends a face of its result to the fallback (wantsFallback)
 * or the primary failed the part, the fallback's too, each face's mesh chosen by the target (byTarget, the package's
 * README.md: choosing a mesh). The result says which (`backend`, `meshedBy`), with a warning naming what was wrong
 * with the primary's, or an info diagnostic where the fallback's was no better. Each result is joined (joinResult; a
 * composite's faces from the fallback that the join would leave open zipped first, zipResult), its sliver faces
 * filled (fillResult) and its solids' shells facing into the material turned over (orientResult) before it's judged,
 * unless `join`, `zip`, `fill` or `orient` is false. Both are asked for measures and records (to judge by) and edges
 * (to join by), which the result keeps only if the request asked (records always: a target's choice is made by them).
 * Both start at init (a worker pool starts one worker then, the rest as requests come).
 */
export class FallbackTessellator implements Tessellator {
  /** The backend asked first, for every part. */
  readonly primary: Tessellator;
  /**
   * The backend asked where the target sends a face of the primary's to it or the primary failed the part, and for
   * wireframe curves and points the primary's result lacks.
   */
  readonly fallback: Tessellator;

  /** Whether results are joined (joinResult) before they're judged; tessellateScene's `join` should agree. */
  readonly join: boolean;
  /** Whether faces no backend meshed are filled where slivers (fillResult) before results are judged. */
  readonly fill: boolean;
  /** Whether that fill also takes faces narrower than their own tolerance; tessellateScene's `fillTolerance`. */
  readonly fillTolerance: boolean;
  /**
   * Whether a composite's faces taken from the fallback that the join would leave open against the primary's faces
   * are zipped (zipResult) before the composite is joined and judged.
   */
  readonly zip: boolean;
  /** Whether solids' shells facing into the material are turned over (orientResult) before results are judged. */
  readonly orient: boolean;
  /**
   * Where results are tidied (joined, zipped, filled, oriented) and the composite made: poolTidier, a pool's workers
   * under its limits, where a tidy that fails or times out fails the request (never tidied on the calling thread
   * instead); none, on the calling thread, which holds up every other part's dispatch while a large part's tidy runs.
   */
  readonly tidier: Tidier | undefined;
  /**
   * Where each mesh is triaged when choosing between the two (triage.ts): a pool's triage job; none, triagePart on the
   * calling thread (tessellateScene's `triage`).
   */
  readonly triage: Triage | undefined;
  /** The primary's countExpected, else the fallback's; absent where neither has one. */
  readonly countExpected?: (req: TriageRequest) => Promise<TriageCounts>;

  constructor(primary: Tessellator, fallback: Tessellator,
    opts: { join?: boolean; fill?: boolean; fillTolerance?: boolean; zip?: boolean; orient?: boolean;
      tidier?: Tidier; triage?: Triage } = {}) {
    this.primary = primary;
    this.fallback = fallback;
    this.join = opts.join ?? true;
    this.fill = opts.fill ?? true;
    this.fillTolerance = opts.fillTolerance ?? true;
    this.zip = opts.zip ?? true;
    this.orient = opts.orient ?? true;
    this.tidier = opts.tidier;
    this.triage = opts.triage;
    const counter = primary.countExpected ? primary : fallback.countExpected ? fallback : undefined;
    if (counter) this.countExpected = (req) => counter.countExpected!(req);
  }

  /**
   * The two backends' infos combined: `backends` names both; formats and support both have; the options and
   * analysis that change either's meshes.
   */
  get info(): TessellatorInfo {
    const p = this.primary.info, f = this.fallback.info;
    return {
      name: `${p.name}+${f.name}`, backends: { primary: p.name, fallback: f.name,
        primaryVersion: p.version, fallbackVersion: f.version },
      version: `${p.version}; fallback ${f.name} ${f.version}`,
      license: p.license === f.license ? p.license : `${p.license}; ${f.license}`,
      formats: p.formats.filter((x) => f.formats.includes(x)),
      supportsFaceIds: p.supportsFaceIds && f.supportsFaceIds, supportsEdges: p.supportsEdges && f.supportsEdges,
      supportsCurves: p.supportsCurves && f.supportsCurves,
      // (Either reading the analysis, or given options, changes the meshes: both backends mesh.)
      ...(p.readsAnalysis || f.readsAnalysis ? { readsAnalysis: true } : {}),
      ...(p.meshOptions || f.meshOptions ? { meshOptions: { ...p.meshOptions,
        ...Object.fromEntries(Object.entries(f.meshOptions ?? {}).map(([k, v]) => [`fallback.${k}`, v])) } } : {}),
      ...(p.builds || f.builds ? { builds: { ...p.builds,
        ...Object.fromEntries(Object.entries(f.builds ?? {}).map(([k, v]) => [`fallback.${k}`, v])) } } : {}),
    };
  }

  get timeoutMs(): number | undefined {
    return this.primary.timeoutMs;
  }

  /** Whether its primary would answer `req` without meshing (where the fallback's needed isn't known before). */
  holds(req: TessellationRequest): Promise<boolean> {
    return this.primary.holds?.(req) ?? Promise.resolve(false);
  }

  /** Starts both: `opts` the primary's (a backend's options are its own; a pool's come with its backend). */
  async init(opts?: Record<string, unknown>): Promise<void> {
    await Promise.all([this.primary.init(opts), this.fallback.init()]);
  }

  /**
   * The faces' result (meshed), then the model's wireframe curves and points the result lacks (missingWires) taken
   * from the fallback's result where it has them (its result already made for the faces, else asked for them); what
   * neither delivers is tessellateScene's to say. Each wire the fallback meshed is said in a warning, unless the
   * fallback meshed all of the part (its whole mesh taken, or a model without faces whose wires all came from it),
   * said in one warning for the part.
   */
  async tessellate(req: TessellationRequest, onProgress?: (p: TessellationProgress) => void):
    Promise<TessellationResult> {
    const held: Held = {};
    const r = await this.meshed(req, onProgress, held);
    const model = req.format === 'cad-brep' ? openBrep(req.data) : undefined;
    const missing = model ? missingWires(model, r) : { curves: [], points: [] };
    const b = noneMissing(missing) ? undefined : await (held.fallback ?? this.fallback.tessellate(req, onProgress)
      .catch(failure));
    const { result, added } = b && !(b instanceof Error) ? addWires(r, b, missing)
      : { result: r, added: { curves: [], points: [] } };
    if (noneMissing(added)) return result;
    const p = this.primary.info.name, f = this.fallback.info.name;
    // (The wires the model has, all of them: those of a result with none.)
    const allWires = model ? missingWires(model, { ...r, curves: [], points: undefined, pointIds: [] })
      : { curves: [], points: [] };
    const wiresAll = added.curves.length === allWires.curves.length && added.points.length === allWires.points.length;
    const notes: Diagnostic[] = [];
    if (wiresAll && (held.whole || !!model && modelFaces(model) === 0)) {
      notes.push(coded('warning', 'fallback.part', { primary: p, fallback: f, wires: added }));
    } else {
      for (const x of added.curves) notes.push(coded('warning', 'fallback.wire', { kind: 'curve', id: x, primary: p,
        fallback: f }));
      for (const x of added.points) notes.push(coded('warning', 'fallback.wire', { kind: 'point', id: x, primary: p,
        fallback: f }));
    }
    return { ...result, diagnostics: [...notes, ...result.diagnostics] };
  }

  /** The part's faces: the primary's result, the fallback's (`held.fallback`), or both's, by the target. */
  private async meshed(req: TessellationRequest, onProgress: ((p: TessellationProgress) => void) | undefined,
    held: Held): Promise<TessellationResult> {
    const model = req.format === 'cad-brep' ? openBrep(req.data) : undefined;
    // (Edges to join by, measures and records to judge by: kept only if the request asked, records always.)
    const ask = { ...req, measures: true, records: true,
      ...((this.join || this.fill) && model ? { edges: true } : {}) };
    const healed = shellsOriented(req.analysis);
    // (`taken`: a composite's faces from the fallback, zipped first where the join would leave them open;
    // `compose`, the composite made there too. With a tidier, in its workers; where it fails or times out there,
    // this throws, and the part fails: never tidied here instead, nor kept untidied. Without one, here.)
    const tidy = async (r: TessellationResult, t: Tessellator | string, taken?: ReadonlySet<number>,
      more: { compose?: TidyRequest['compose'] } = {}): Promise<Tidied> => {
      if (!model) return { result: r };
      const options: TidyOptions = { deflection: req.linearDeflection, angularDeflection: req.angularDeflection,
        zip: this.zip, join: this.join,
        fill: this.fill, fillTolerance: this.fillTolerance, orient: this.orient,
        ...(taken ? { taken: [...taken] } : {}),
        ...(healed ? { healed: { backend: typeof t === 'string' ? t : `${t.info.name} ${t.info.version}` } } : {}) };
      const tr: TidyRequest = { model: req.data, result: r, options,
        ...(more.compose ? { compose: more.compose } : {}) };
      return this.tidier ? this.tidier(tr, req.meter) : tidyHere(model, tr);
    };
    // (A backend that didn't measure them, run on this thread: measured here, with the part's size as a pool's worker
    // takes it, so a part is judged alike with a pool and without; cad-geom's size failing, warned of.)
    const recorded = (r: TessellationResult) => {
      if (r.records) return r;
      const diagnostics = [...r.diagnostics];
      const partSize = model ? partSizeHere(model, diagnostics) : undefined;
      return { ...r, diagnostics, records: faceRecords(ask, r, model, partSize !== undefined ? { partSize } : {}) };
    };
    // (A backend's failure is a result to judge; a tidy's fails the part, thrown past the judging; a host's missing
    // mesh judge, recording here, fails the whole run.)
    const run = async (t: Tessellator, more: Partial<TessellationRequest> = {}):
      Promise<TessellationResult | Error> => {
      const r = await t.tessellate({ ...ask, ...more }, onProgress).then(recorded).catch(failure);
      return r instanceof Error ? r : (await tidy(r, t)).result;
    };
    return this.byTarget(req, req.target, run, tidy, held);
  }

  /**
   * The part's faces chosen by `target` (the package's README.md, choosing a mesh): the primary's result, classed
   * by its records; where a face of it sends the part to the fallback (wantsFallback) or the part failed, the
   * fallback's too, and for each face the trigger names the mesh chooseFace picks (one it doesn't name stays the
   * primary's), composed into the primary's and joined. A face taken from the fallback (whose own mesh isn't in error)
   * that is in error once composed (an edge the join leaves unsewn) is put back, and the rest composed again. Faces
   * both meshes have in error keep the primary's (tessellateScene withholds them). A part the primary failed (an error,
   * no triangles) is the fallback's whole where the fallback's has triangles.
   */
  private async byTarget(req: TessellationRequest, target: Target,
    run: (t: Tessellator, more?: Partial<TessellationRequest>) => Promise<TessellationResult | Error>,
    tidy: (r: TessellationResult, t: Tessellator | string, taken?: ReadonlySet<number>,
      more?: { compose?: TidyRequest['compose'] }) => Promise<Tidied>,
    held: Held): Promise<TessellationResult> {
    const ctx = { linearDeflection: req.linearDeflection, angularDeflection: req.angularDeflection };
    // (Every mesh of the part triaged by the primary's reported counts, the ones its mesh was capped by, else the
    // fallback's where only it reports them: the meshes and the composite are of the same part under the same
    // parameters.)
    let reported: ReturnType<typeof reportedCounts>;
    const triage = this.triage ?? triagePart;
    const triaged = async (r: TessellationResult) => (r.records ? await triage({ request: triageRequestOf(req),
      records: r.records, target, context: ctx, ...(reported ? { reported } : {}) }) : undefined);
    const byFace = (t: TriageOutput | undefined) => new Map<number, FaceClasses>((t?.faces ?? [])
      .map((x) => [x.entityId, x]));
    const classes = async (r: TessellationResult) => byFace(await triaged(r));
    const p = this.primary.info.name, f = this.fallback.info.name;
    const a = await run(this.primary);
    const aFailed = a instanceof Error || failedPart(a);
    if (!aFailed) reported = reportedCounts(a as TessellationResult);
    // (The primary's triage: its faces' classes, and the expected counts they were classed by.)
    const ta = aFailed ? undefined : await triaged(a as TessellationResult);
    const wanting = (ta?.faces ?? []).filter((x) => wantsFallback(x, target));
    if (!aFailed && !wanting.length) return this.finish(a as TessellationResult, this.primary, req, []);
    const why: MeshProblem[] = [aFailed ? (a instanceof Error ? threw(a) : { kind: 'noTriangles' })
      : { kind: 'target', count: wanting.length, on: target.fallbackOn, target: target.name }];
    // (The expected counts the primary's triage had, for the fallback's memory budget: none where it failed the part
    // or nothing counted. The fallback's mesh is triaged by the primary's reported counts too, so neither needs the
    // other's records.)
    const e = ta?.expected, size = (a as TessellationResult).records?.partSize ?? NaN;
    const b = await (held.fallback = run(this.fallback, e ? { expectedTriangles: { entityId: e.entityId,
      expected: e.count, partSize: size } } : {}));
    if (aFailed) {
      // (The fallback's where it has triangles, or where the primary's threw: a result, if one without triangles.)
      if (!(b instanceof Error) && (a instanceof Error || !failedPart(b))) {
        held.whole = true;
        return this.finish(b, this.fallback, req, [coded('warning', 'fallback.part', { primary: p, fallback: f,
          problems: why })]);
      }
      if (a instanceof Error) return this.finish(this.bothFailed(req, a, b as Error), this.primary, req, []);
      return this.finish(a, this.primary, req, []);
    }
    const ra = a as TessellationResult;
    // (The faces kept as the primary's though the fallback meshed them, with the criteria its mesh fails: for the
    // withheld message, tessellateScene's.)
    const fallbackErrors = new Map<number, Criterion[]>();
    const inError = (x: FaceClasses) => CRITERIA.filter((k) => x.criteria[k].class === 'error');
    const noted = (r: TessellationResult): TessellationResult => ({ ...r,
      ...(fallbackErrors.size ? { fallbackErrors: { by: f, faces: [...fallbackErrors].sort(([x], [y]) => x - y)
        .map(([entityId, criteria]) => ({ entityId, criteria })) } } : {}) });
    const kept = () => this.finish(noted(ra), this.primary, req, [coded('info', 'fallback.noBetter', { primary: p,
      fallback: f, problems: why, target: target.name })]);
    if (b instanceof Error || failedPart(b)) return kept();
    const rb = b;
    // (A primary that reported no counts triaged again by the fallback's, where it reports them.)
    const theirs = reported ? undefined : reportedCounts(rb);
    if (theirs) reported = theirs;
    const ca = theirs ? await classes(ra) : byFace(ta), cb = await classes(rb);
    for (const x of ca.values()) {
      const y = cb.get(x.entityId);
      if (y && wantsFallback(x, target) && chooseFace(x, y) === 'withheld') fallbackErrors.set(x.entityId, inError(y));
    }
    // (Only faces the target wants replaced; one it only warns of under a trigger on errors stays the primary's.)
    let taken = [...ca.values()].filter((x) => wantsFallback(x, target) && chooseFace(x, cb.get(x.entityId))
      === 'fallback').map((x) => x.entityId).sort((x, y) => x - y);
    const by = `${p} with faces from ${f}`;
    const compose = async () => (taken.length ? (await tidy(ra, by, new Set(taken), { compose: { with: rb,
      faces: taken } })).result : undefined);
    let c = await compose();
    if (c) {
      const cc = await classes(c);
      // (A face is taken only where its own mesh isn't in error.)
      const broken = taken.filter((x) => cc.get(x)?.overall === 'error');
      if (broken.length) {
        for (const x of broken) fallbackErrors.set(x, inError(cc.get(x)!));
        taken = taken.filter((x) => !broken.includes(x));
        c = await compose();
      }
    }
    if (!c) return kept();
    const n = taken.length;
    const backend = `${described(this.primary.info)}, with ${n} ${n === 1 ? 'face' : 'faces'} by `
      + described(this.fallback.info);
    return this.finish(noted({ ...c, backend }), this.primary, req, [coded('warning', 'fallback.faces', {
      primary: p, fallback: f, target: target.name, problems: why, faces: taken })], taken);
  }

  /**
   * The result where both backends' requests threw (a primary's timeout, then the fallback's): no triangles, an error
   * for each, so the caller has a failed part with its causes rather than an exception.
   */
  private bothFailed(req: TessellationRequest, a: Error, b: Error): TessellationResult {
    return { origin: req.origin ?? [0, 0, 0], positions: new Float32Array(), indices: new Uint32Array(), faces: [],
      splitOfBy: 'position', diagnostics: [coded('error', 'tessellation.failed', thrownData(a)),
        coded('error', 'fallback.failedToo', { fallback: this.fallback.info.name, ...thrownData(b) })] };
  }

  /**
   * The result as the request asked for it (its records kept: the target's choice is made by them), saying who made
   * it (`backend`, and `meshedBy`: `taken` the fallback's faces in the primary's, or all with triangles where it's the
   * fallback's whole; a backend's own meshedBy, a nested FallbackTessellator's, replaced), with `notes` first.
   */
  private finish(r: TessellationResult, by: Tessellator, req: TessellationRequest, notes: Diagnostic[],
    taken: number[] = []): TessellationResult {
    const meshedBy: MeshedBy = by === this.fallback ? { primary: this.primary.info.name,
      fallback: this.fallback.info.name, faces: facesMeshed(r), whole: true }
      : { primary: this.primary.info.name, fallback: this.fallback.info.name, faces: taken };
    const out: TessellationResult = { ...r, backend: r.backend ?? described(by.info), meshedBy,
      diagnostics: [...notes, ...r.diagnostics] };
    if (!req.measures) { delete out.measures; delete out.oracle; }
    if (!req.edges) { delete out.edges; delete out.edgePositions; }
    return out;
  }

  memoryBytes(): number {
    return (this.primary.memoryBytes?.() ?? 0) + (this.fallback.memoryBytes?.() ?? 0);
  }

  /** Disposes both backends. */
  dispose(): void {
    this.primary.dispose();
    this.fallback.dispose();
  }
}
