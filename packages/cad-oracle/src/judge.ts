// cad-oracle as the area oracle that judges meshes (cad-scene's AreaOracle, which this matches structurally: cad-oracle
// doesn't depend on cad-scene): per part, the faces it trusts at JUDGE_RELATIVE, by face id, with their errors.
// kerne-workers' worker sets it as cad-scene's area oracle, so every backend's adapter gives these in its results.

import { analysisRowCount, openAnalysis, sha256WordsJs } from '@ncotb/cad-brep';
import { type EdgeJudgement, type FaceMeasure, flagsOf, type JudgedEdges, type JudgedMesh, type MeshJudgement, METHOD,
  type OracleModule, Oracle, type OracleWhy, STATUS, trusted } from './index.ts';

/**
 * The relative error (the boundary's bound included) a face's area must be within to judge a mesh by it: a third of
 * faceFailures' smallest tolerance (MISSING_FRACTION, 3 % short), so a mesh judged short is short of every area the
 * bound allows by at least 2 %. Judging's own level, not the oracle's verdicts' (oracle_corpus's 1e-6), nor healing's
 * (shells.ts's FACE_RELATIVE).
 */
export const JUDGE_RELATIVE = 1e-2;
/**
 * The quadrature's relative tolerance for judging (OracleOptions.relTol): about a quarter less time than the default
 * 1e-10 over the corpus and the user's models, the areas within 2e-6 of its on every face both trust (2e-4 is the
 * margin judging needs); coarser, no faster.
 */
export const JUDGE_REL_TOL = 1e-6;
/**
 * Whether judging projects coedges without p-curves (OracleOptions.projectMissing): off, as the projections cost about
 * 3.7 x OCCT's meshing on LMP1 (the user's models), so faces with such coedges stay unjudged by area, as with
 * cad-scene's own oracle.
 */
export const JUDGE_PROJECT = false;

/**
 * Names this oracle's judging areas in a backend's version where they're in its results (kerne-workers' pools), so a
 * cache keyed on the version misses when they change: bumped (the number) whenever the module's areas or which faces
 * it trusts change for some model.
 */
export const AREA_ORACLE_ID = `cad-oracle 9 (${JUDGE_RELATIVE}, relTol ${JUDGE_REL_TOL}${JUDGE_PROJECT ? ''
  : ', no projections'})`;

/**
 * cad-oracle as the mesh judge (cad-scene's MeshJudge, matched structurally): `judge(model, r, deflection, angle)`
 * the faces of `r` judged against the model (Oracle.judgeMesh), and `judgeEdges(model, r)` its edges' polylines
 * (Oracle.judgeEdges), an Oracle opened for each call. kerne-workers' worker sets it as cad-scene's mesh judge, so
 * records give every backend's faces crit-distance and crit-angle, and its edges crit-edge-distance.
 */
export function meshJudge(module: OracleModule): {
  readonly name: string;
  judge(model: { buffer: ArrayBuffer }, r: JudgedMesh, deflection: number, angle?: number): MeshJudgement;
  judgeEdges(model: { buffer: ArrayBuffer }, r: JudgedEdges): EdgeJudgement;
} {
  return {
    name: 'cad-oracle',
    judge(model, r, deflection, angle) {
      using o = new Oracle(module, model.buffer);
      return o.judgeMesh(r, deflection, angle);
    },
    judgeEdges(model, r) {
      using o = new Oracle(module, model.buffer);
      return o.judgeEdges(r);
    },
  };
}

/** A face's area and perimeter (the model's units) and the area's error estimate, as cad-scene's FaceArea. */
export interface JudgedArea {
  /** The face's area (mm^2). */
  area: number;
  /** Its perimeter (mm), a seam counted twice. */
  perimeter: number;
  /** The area's error estimate (mm^2). */
  error: number;
}

/** What the area oracle reads of a model: its buffer and its faces' ids (cad-brep's BrepData has both). */
export interface ModelLike {
  /** The model's buffer (cad-brep's format). */
  buffer: ArrayBuffer;
  /** Its faces' ids, by row. */
  face: { id: ArrayLike<number> };
}

/**
 * Whether judging projects, itself, the coedges without p-curves of the faces it can't trust otherwise (no projection
 * handed to it covers them: a backend that projected none, a fallback's faces): on, as the user decided, at that
 * cost (trj7_b1-ec-214's 414 faces: +35 s CPU for 230 faces more), the faces measured so alone.
 */
export const JUDGE_PROJECT_BARE = true;

/**
 * An area oracle on `module`: `areas(model, analysis?, projections?)` measures every face of the model (the analysis,
 * where given, supplying healed p-curves' deviations: OracleOptions.analysis; coedges without p-curves projected where
 * `project`, default JUDGE_PROJECT) and keeps those trusted within `relative` (default JUDGE_RELATIVE), by face id;
 * faces sharing an id are left out. The faces it doesn't trust so are measured again through `projections`, where
 * given (a backend's own of the coedges without p-curves: OracleOptions.projections); and those still untrusted for a
 * coedge without a p-curve, where `projectBare` (default JUDGE_PROJECT_BARE), with the oracle's own projections.
 * Unless `refuse` is false, a free-form face whose boundary's error alone rules it out isn't integrated
 * (OracleOptions.refuseRelative at `relative`): the faces trusted and their areas are the same either way.
 */
export function areaOracle(module: OracleModule, opts: { relative?: number; relTol?: number; project?: boolean;
  projectBare?: boolean; refuse?: boolean } = {}): {
  readonly name: string;
  areas(model: ModelLike, analysis?: { buffer: ArrayBuffer } | Uint8Array, projections?: Float64Array):
    Map<number, JudgedArea>;
} {
  const relative = opts.relative ?? JUDGE_RELATIVE, relTol = opts.relTol ?? JUDGE_REL_TOL;
  const projectMissing = opts.project ?? JUDGE_PROJECT, projectBare = opts.projectBare ?? JUDGE_PROJECT_BARE;
  const refuseRelative = opts.refuse === false ? 0 : relative;
  return {
    name: 'cad-oracle',
    areas(model, analysis, projections) {
      const out = new Map<number, JudgedArea>(), seen = new Set<number>(), shared = new Set<number>();
      const a = analysis === undefined ? undefined : analysis instanceof Uint8Array ? analysis
        : new Uint8Array(analysis.buffer);
      const keep = (id: number, m: FaceMeasure) => {
        if (!trusted(m, relative)) return false;
        out.set(id, { area: m.area.value, perimeter: m.perimeter.value, error: m.area.error });
        return true;
      };
      // The analysis's own measures where it holds them, of this model, taken with these options; else measured.
      const stored = a && storedMeasures(model, a, relTol, projectMissing);
      // The faces not trusted, each with its reason, where it has one, if known (a stored measure doesn't say).
      const untrusted: { f: number; known: boolean; why?: OracleWhy }[] = [];
      {
        using o = stored ? undefined : new Oracle(module, model.buffer, { relTol, refuseRelative, projectMissing,
          ...(a ? { analysis: a } : {}) });
        for (let f = 0; f < model.face.id.length; f++) {
          const id = model.face.id[f]!;
          if (!id) continue;
          if (seen.has(id)) { shared.add(id); continue; }
          seen.add(id);
          const m = stored ? stored(f) : o!.face(f);
          if (!keep(id, m)) untrusted.push({ f, known: !stored, ...(!stored && m.why ? { why: m.why } : {}) });
        }
      }
      // Measured again through the projections given (or, a reason not known, to learn it); then those still wanting
      // a p-curve through the oracle's own projections. Each pass only the faces left (an Oracle projects per face
      // asked).
      const own = projectBare && !projectMissing;
      let left = untrusted.filter((x) => projections?.length || (own && (!x.known || x.why === 'noPcurve')));
      if (left.length && (projections?.length || left.some((x) => !x.known))) {
        using o = new Oracle(module, model.buffer, { relTol, refuseRelative, projectMissing: false,
          ...(a ? { analysis: a } : {}),
          ...(projections?.length ? { projections } : {}) });
        const next: typeof left = [];
        for (const x of left) {
          const m = o.face(x.f);
          if (!keep(model.face.id[x.f]!, m)) next.push({ f: x.f, known: true, ...(m.why ? { why: m.why } : {}) });
        }
        left = next;
      }
      left = own ? left.filter((x) => x.why === 'noPcurve') : [];
      if (left.length) {
        using o = new Oracle(module, model.buffer, { relTol, refuseRelative, projectMissing: true,
          ...(a ? { analysis: a } : {}),
          ...(projections?.length ? { projections } : {}) });
        for (const x of left) keep(model.face.id[x.f]!, o.face(x.f));
      }
      for (const id of shared) out.delete(id);
      return out;
    },
  };
}

/**
 * The face measures an analysis holds (cad-brep's analysis-layout.ts: the face rows' areaStatus, area, perimeter ...),
 * by face row, where they're of `model` (the analysis row's hash its buffer's) and were taken with these options (its
 * measureRelTol and measureProject), on the model alone as judging takes them (not with the analysis's deviations);
 * else undefined. A row not measured (areaStatus 255) gives an unsupported measure.
 */
export function storedMeasures(model: ModelLike, analysis: Uint8Array, relTol: number, projectMissing: boolean):
  ((face: number) => FaceMeasure) | undefined {
  let a;
  try {
    a = openAnalysis(analysis);
  } catch {
    return undefined;
  }
  const n = model.face.id.length;
  if (analysisRowCount(a, 'face') !== n || a.analysis.measureRelTol[0] !== relTol
    || a.analysis.measureProject[0] !== (projectMissing ? 1 : 0)) return undefined;
  const hash = sha256WordsJs(new Uint8Array(model.buffer));
  if (!hash.every((w, i) => w === a.analysis.model[i])) return undefined;
  const F = a.face, none = { value: NaN, error: Infinity, status: 'unsupported' as const };
  const status = (k: number) => STATUS[k] ?? 'unsupported';
  return (f) => F.areaStatus[f] === 255 ? { area: none, perimeter: none, method: 'none', flags: [], offSurface: NaN,
    boundary: NaN, why: 'notMeasured' } : {
    area: { value: F.area[2 * f]!, error: F.area[2 * f + 1]!, status: status(F.areaStatus[f]!) },
    perimeter: { value: F.perimeter[2 * f]!, error: F.perimeter[2 * f + 1]!, status: status(F.perimeterStatus[f]!) },
    method: METHOD[F.method[f]!] ?? 'none', flags: flagsOf(F.flags[f]!), offSurface: F.offSurface[f]!,
    boundary: F.boundary[f]! };
}
