// cad-heal: the healing pass on a scene's B-rep models (packages/cad-heal/README.md, docs/dev-notes.md). Healing
// makes a healed model per part, which replaces the part's model in the scene, so every consumer (the tessellators, the
// oracle, the exporters) sees the same repairs. What it changes is in the healed model's own rows (p-curves it makes or
// reparameterizes, tolerances it grows), and where each value came from, with the tolerance before, is in the healed
// model's analysis buffer (cad-brep's analysis-layout.ts: pcurveFrom, toleranceFrom, givenTolerance, and toleranceError
// where a growth is past repair, which the mesher judges at the tolerance healing started from), with how it healed
// (the healing row). Healing works on the model it's given: a healed model healed again with other options is that
// model healed with them, and nothing goes back to the source (reload it to start again). What an earlier healing
// established of the model and this one leaves standing (faces' sides settled, shells' facing) is carried forward.
//
// One master switch (`heal`: on wherever healPart or healScene is called, in importers HEAL_BY_DEFAULT) leaves every
// model exactly as imported when off; under it, each fix can be turned off by name. Each p-curve fix reports one
// diagnostic per part it changes (a warning with its count and examples), and one for what it couldn't repair; the
// tolerances grown (edgeTolerance's, vertexTolerance's, pcurveEnds') are said per part, an info for the small
// growths and a warning or an error for the rest by how far they grew (fix/growth.ts). Parts heal one at a time
// here, or in parallel through a PartHealer (a worker pool's, kerne-workers). The geometry is cad-geom's (its
// WebAssembly module, `init`).

import { analysisRowCount, type BrepAnalysis, type BrepData, FACING, FACING_FROM, healingOf, LOOP_KIND, MEASURE_TRUST,
  modelHash, PROVENANCE, rowCount, withFreshIds, writeAnalysis } from '@ncotb/cad-brep';
import { Geometry, type GeomModule, init } from '@ncotb/cad-geom';
import { type Estimate, FLAGS, type FaceMeasure, init as initOracle, JUDGE_PROJECT, JUDGE_REL_TOL, METHOD, Oracle,
  shellBox, solidShells, STATUS } from '@ncotb/cad-oracle';
import { RayShellSide } from '@ncotb/cad-oracle/shell-side';
import { coded, type Diagnostic, dispatchOrder, partMeter, type PartOrder, PoolError, poolErrorIs,
  type Scene, type SourceId, spanOf, type WorkMeter } from '@ncotb/cad-scene';
import { bareOnGrown, type CurvesRecord, grewFrom, healCurves } from './curves.ts';
import { trimsAsBases } from './bases.ts';
import { compactCurves } from './compact.ts';
import { ModelEdit } from './edit.ts';
import { boundsCappedSaid, boundsSaid, closeSaid, coincidentSaid, collapseSaid, cornerSaid, finsSaid, joinSaid,
  looseSaid, loopsHeldSaid, loopsReversedSaid, loopsTurnedSaid, flatSaid, overshootSaid, poleEdgesSaid, rebuildSaid,
  senseSaid, sensesSaid, shellsTurnedSaid, sliversSaid, sewSaid, splitSaid, surfaceSaid, tightSaid, touchSaid }
  from './said.ts';
import { tolerances } from './measure.ts';
import { isError } from './fix/growth.ts';
import { curveTolerances, FAR, SPAN, strayPoles } from './fix/poles.ts';
import { type Tight, tightFaces } from './fix/tight.ts';
import { type CoincidentResult, mergeCoincident } from './fix/coincident.ts';
import { type TrimResult, trimOvershoots } from './fix/overshoot.ts';
import { settleEnds } from './fix/settle.ts';
import { type SewResult, sewEdges } from './fix/sew.ts';
import { type SurfaceResult, surfaceFaces } from './fix/surface.ts';
import { type SplitResult, splitVertices } from './fix/split.ts';
import { looseAgainstSense, looseFaces, looseSides, type SideResult } from './fix/side.ts';
import { type JoinResult, joinSegments } from './fix/join.ts';
import { BOUNDS_PASSES, type BoundsOptions, boundsPasses, type BoundsResult, faceBounds, type SenseResult, senseLoops }
  from './fix/sense.ts';
import { mendTouches, type RowsFrom, rowsFrom, type TouchResult } from './fix/touch.ts';
import { type CornerResult, splitCorners } from './fix/corner.ts';
import { type CloseResult, closeAtPoles } from './fix/close.ts';
import { collapseShortEdges, type CollapseResult, dropPoleEdges } from './fix/collapse.ts';
import { collapseSlivers, type SliverResult } from './fix/sliver.ts';
import { dropFlatPieces, type FlatResult } from './fix/flat.ts';
import { dropFins, type FinResult } from './fix/fin.ts';
import { rebuildCurves, type RebuildResult } from './fix/rebuild.ts';
import { faceRemoved, facesRemoved } from './removed.ts';
import { confirmAgainst, faceSenses, flipSenses, loopReversals, loopSigns, loopTurns, reverseLoops, type ShellVerdict,
  shellVerdicts, turnFaces, turnShells } from './fix/shells.ts';
import { fixesMask, fixesOn, HEAL_VERSION, type HealFix, type HealOptions, PCURVE_FIT_TOLERANCE } from './options.ts';
import { type HealProgress, healProgressWords, type HealSceneProgress } from './progress.ts';

export { FIX_ALIASES, FIXES_OFF_BY_DEFAULT, fixesMask, fixesNamed, fixesOn, HEAL_BY_DEFAULT, HEAL_FIXES, HEAL_VERSION,
  type HealFix, type HealOptions, PCURVE_FIT_TOLERANCE, UnknownFixError } from './options.ts';
export { compactCurves } from './compact.ts';
export { trimsAsBases } from './bases.ts';
export { type HealProgress, healProgressWords, type HealSceneProgress, healSceneProgressWords } from './progress.ts';

/** What healPart gives back for one part: the model, its analysis, what healing said and how long it took. */
export interface HealedPart {
  /** The healed model, or the model given where nothing changed. */
  model: BrepData;
  /** Whether any fix changed the model. */
  changed: boolean;
  /** The healed model's analysis (of `model`, by its hash); absent where no fix ran. */
  analysis?: BrepAnalysis;
  /**
   * What `model` is: 'healed' a model this call healed; 'kept' a healed model given back as it was (healed by these
   * options and HEAL_VERSION already, or healing off); 'none' not a healed one (cad-brep's healingOf: no healing row,
   * or one whose fixes are 0). healScene's Brep.healMs follows it.
   */
  state: 'healed' | 'kept' | 'none';
  /**
   * What healing said of the part (cad-scene's `heal.*` codes, each with the part's source where one was given): a
   * warning per fix that changed something, infos for what it looked at and left, the tolerances grown. Empty where
   * the model was kept.
   */
  diagnostics: Diagnostic[];
  /**
   * The ids of the given model's faces the healed one lacks (removed: a sliver, a fin, a flat piece), ascending;
   * absent where none was. healScene drops the scene's face materials for them.
   */
  removedFaces?: number[];
  /**
   * The part's healing time: the wall time of its healPart call (milliseconds, performance.now) on the thread it ran
   * on, a pool's worker for poolHealer's (so not the time it waited for one). Outside the model and analysis, which
   * stay the same bytes for the same input; a host's load, its power state and the worker's warmth change it.
   */
  ms: number;
}

/**
 * Heals one part's model (structured-clonable in and out, for workers). `module` is cad-geom's (default: init()'s);
 * `source` the part's, given to its diagnostics. `analysis` the model's (its hash the model's, else a throw: the
 * caller paired them wrongly). Healing works on the model as given, healed before or not. Where the analysis says it
 * was healed by these same options and this HEAL_VERSION already, or no fix is on, the model and analysis are given
 * back as they are, nothing said. Else the result's analysis is this healing's, with what the given analysis says
 * of the model and this healing leaves standing carried forward (carried's rule). The result has no curve row nothing
 * references (compact.ts), so it's canonical. `ms` the call's wall time.
 */
export async function healPart(model: BrepData, opts: HealOptions = {}, module?: GeomModule, source?: SourceId,
  analysis?: BrepAnalysis): Promise<HealedPart> {
  const start = performance.now(), r = await healUntimed(model, opts, module, source, analysis);
  return { ...r, ms: performance.now() - start };
}

async function healUntimed(model: BrepData, opts: HealOptions, module?: GeomModule, source?: SourceId,
  analysis?: BrepAnalysis): Promise<Omit<HealedPart, 'ms'>> {
  const fixes = new Set(fixesOn(opts));
  if (!fixes.size && !analysis) return { model, changed: false, state: 'none', diagnostics: [] };
  const fit = opts.pcurveFitTolerance ?? PCURVE_FIT_TOLERANCE;
  // (healingOf checks the analysis is the model's.)
  const before = analysis ? await healingOf(model, analysis) : undefined;
  // Healing off: the model as it is, with its analysis (still the model's); a healed one stays healed.
  if (!fixes.size) {
    return { model, changed: false, ...(analysis ? { analysis } : {}), state: before?.fixes ? 'kept' : 'none',
      diagnostics: [] };
  }
  if (before?.fixes === fixesMask(fixes) && Object.is(before.pcurveFitTolerance, fit)
    && before.version === HEAL_VERSION) {
    return { model, changed: false, analysis: analysis!, state: 'kept', diagnostics: [] };
  }
  const given = model, diagnostics: Diagnostic[] = [];
  // The curves' own fixes first, into a model of their own, so the face API measures the curves as fixed.
  const progress = opts.progress ?? (() => {}), pre = new ModelEdit(given);
  progress({ fix: 'strayPole' });
  const moved = fixes.has('strayPole') ? movePoles(given, pre, diagnostics) : 0;
  let fixed = pre.finish();
  const geom = module ?? await init();
  // A curve-bounded face's segments joined in the order and senses they meet in, first: as the source gives them they
  // don't chain (no vertex at a join, a segment's sense against its loop's), so the topology fixes, which work on
  // vertices and the uses meeting at them, and the curves' fixes, which take a segment's range by its sense, need the
  // joins (rows change).
  let join: JoinResult | undefined;
  if (fixes.has('segmentJoin')) {
    progress({ fix: 'segmentJoin' });
    join = joinSegments(geom, fixed);
    if (join) joinSaid(join, diagnostics), fixed = join.model;
  }
  // Vertices whose uses meet at points apart split before the curves' fixes: on the source's tolerances, before
  // vertexTolerance grows them to cover the gap (rows change from here; the curves' fixes run on the split rows).
  let split: SplitResult | undefined;
  if (fixes.has('vertexSplit')) {
    progress({ fix: 'vertexSplit' });
    split = splitVertices(geom, fixed);
    if (split) splitSaid(split, diagnostics), fixed = split.model;
  }
  // looseSide's neighbours' rule: loose faces on spheres and tori given the side their neighbours say, on the faces
  // loose as the part is given, before edgeSew: a face sewing puts in a shell is no longer loose, and orientShells,
  // which turns it with its shell, keeps whichever side its loop has (no rows change: the loops reversed in place,
  // before the curves' record is taken). Its rule for loops against their sense runs last, below.
  let loose: SideResult | undefined;
  if (fixes.has('looseSide')) {
    progress({ fix: 'looseSide' });
    loose = looseSides(geom, fixed);
    if (loose) {
      looseSaid(fixed, loose, diagnostics);
      // (Kept where none was reversed too: the faces it settled go in the analysis.)
      if (loose.reversed.length) fixed = loose.model;
    }
  }
  // Faces whose edges lie on each other's sewn, and the shells they join re-formed, on the source's edges before
  // anything merges a free edge into a neighbour in its own face (coincidentEdges) or turns an open face alone (rows
  // change).
  // A part's bare surfaces made faces where edgeSew, next, sews them to each other (rows appended: every row keeps its
  // index).
  let surf: SurfaceResult | undefined;
  if (fixes.has('surfaceFace')) {
    progress({ fix: 'surfaceFace' });
    surf = surfaceFaces(geom, fixed, opts.firstFreshId);
    if (surf) surfaceSaid(surf, diagnostics), fixed = surf.model;
  }
  let sew: SewResult | undefined;
  if (fixes.has('edgeSew')) {
    progress({ fix: 'edgeSew' });
    const r = sewEdges(geom, fixed, opts.firstFreshId);
    if (r) sewSaid(r, diagnostics);
    if (r?.sewn.length) sew = r, fixed = r.model;
  }
  // Loops left open at a pole closed through it, before the curves' fixes so they measure the closing lines (rows
  // change).
  let close: CloseResult | undefined;
  if (fixes.has('poleClose')) {
    progress({ fix: 'poleClose' });
    close = closeAtPoles(geom, fixed);
    if (close) closeSaid(close, diagnostics), fixed = close.model;
  }
  // Edges at a pole of their faces shorter than their tolerance collapsed, their vertices merged, before the curves'
  // fixes so they measure the edges at the merged vertices (rows change).
  let poleEdges: CollapseResult | undefined;
  if (fixes.has('poleEdgeDrop')) {
    progress({ fix: 'poleEdgeDrop' });
    poleEdges = dropPoleEdges(geom, fixed);
    if (poleEdges) poleEdgesSaid(poleEdges, diagnostics), fixed = poleEdges.model;
  }
  // Edges shorter than their tolerance collapsed, their vertices merged, before the curves' fixes so they measure the
  // edges at the merged vertices (rows change).
  let collapse: CollapseResult | undefined;
  if (fixes.has('shortEdgeCollapse')) {
    progress({ fix: 'shortEdgeCollapse' });
    collapse = collapseShortEdges(geom, fixed);
    if (collapse) collapseSaid(collapse, diagnostics), fixed = collapse.model;
  }
  // Faces narrower than their tolerance removed, their sides one edge, before the curves' fixes so they measure the
  // merged edges and moved vertices (rows change).
  let slivers: SliverResult | undefined;
  if (fixes.has('sliverCollapse')) {
    progress({ fix: 'sliverCollapse' });
    const r = collapseSlivers(geom, fixed);
    if (r) sliversSaid(r, diagnostics);
    if (r?.slivers.length) slivers = r, fixed = r.model;
  }
  // Fins (a plate thinner than the tolerance, its rims removed as slivers) dropped, the shell closed along their root,
  // before the curves' fixes so they measure the merged edges (rows change).
  let fins: FinResult | undefined;
  if (fixes.has('finDrop')) {
    progress({ fix: 'finDrop' });
    const r = dropFins(geom, fixed);
    if (r) finsSaid(r, diagnostics);
    if (r?.fins.length) fins = r, fixed = r.model;
  }
  // Loops winding round a period as no face can, mended by a loop reversed or a free closed edge's other arc, before
  // the curves' fixes so they measure the edges as mended (senses change).
  let sense: SenseResult | undefined;
  if (fixes.has('loopSense')) {
    progress({ fix: 'loopSense' });
    const r = senseLoops(geom, fixed);
    if (r) senseSaid(r, diagnostics);
    if (r?.sensed.length) sense = r, fixed = r.model;
  }
  // Edges whose curves lie off their faces while their vertices lie on them given curves through the vertices, last
  // before the curves' fixes, on the vertices as the topology's fixes left them; the curves' fixes then measure the
  // uses' p-curves against the new curves (no rows change).
  let rebuilt: RebuildResult | undefined;
  if (fixes.has('lineOnVertices') || fixes.has('curveFromFaces')) {
    progress({ fix: fixes.has('lineOnVertices') ? 'lineOnVertices' : 'curveFromFaces' });
    rebuilt = rebuildCurves(geom, fixed, fixes);
    if (rebuilt) rebuildSaid(rebuilt, diagnostics), fixed = rebuilt.model;
  }
  const edit = new ModelEdit(fixed);
  // (Kept to the end: coincidentEdges and orientShells' face measures take its projections where the model's bytes
  // are still fixed's.)
  using g = new Geometry(geom, new Uint8Array(fixed.buffer));
  let curves: CurvesRecord, healed: BrepData;
  // Edges coincident within their tolerance merged, on the curves as fixed (their ranges as the curves' fixes derived
  // them): rows change from here, so the curves' record is taken onto the merged rows. Where the curves' fixes left
  // the model's bytes as they were, on the curves step's geometry, its projections of bare uses made (on a free-form
  // part of bare uses seconds of each step's time: sit-stand #1655's; mergeCoincident compares the bytes).
  let merge: CoincidentResult | undefined;
  // pcurveTight's faces first, on the projections the curves' fixes then reuse.
  let tight: Tight | undefined;
  if (fixes.has('pcurveTight')) {
    progress({ fix: 'pcurveTight' });
    tight = tightFaces(g, fixed, fit);
    tightSaid(fixed, tight, fit, diagnostics);
  }
  curves = healCurves(g, fixed, fixes, edit, diagnostics, undefined, progress, fit, tight?.fit);
  // (A rebuilt edge's range is healing's, whatever the source gave.)
  for (const r of rebuilt?.rebuilt ?? []) curves.edgeRangeFrom[r.row] = PROVENANCE.healed;
  healed = compactCurves(edit.finish());
  const grownBare = bareOnGrown(fixed, healed, fixes), grew = grewFrom(fixed, healed);
  if (fixes.has('coincidentEdges')) {
    progress({ fix: 'coincidentEdges' });
    merge = mergeCoincident(geom, healed, curves.ranges, { geometry: g, model: fixed }, opts.firstFreshId);
  }
  if (merge) {
    coincidentSaid(merge, tolerances(healed).part, diagnostics);
    curves = mergedRecord(curves, healed, merge);
    healed = merge.model;
  }
  // Edges overshooting each other's crossing near their vertex trimmed there, on the merged rows (no rows change).
  let trim: TrimResult | undefined;
  if (fixes.has('trimOvershoot')) {
    progress({ fix: 'trimOvershoot' });
    trim = trimOvershoots(geom, healed, curves.ranges);
    if (trim?.trimmed.length) {
      overshootSaid(trim, diagnostics);
      curves = trimmedRecord(curves, trim);
      healed = trim.model;
    } else trim = undefined;
  }
  // A vertex standing for two corners split at them, the stretch between a new edge, on the trimmed rows (rows
  // change).
  let corner: CornerResult | undefined;
  if (fixes.has('cornerSplit')) {
    progress({ fix: 'cornerSplit' });
    corner = splitCorners(geom, healed, curves.ranges, opts.firstFreshId);
    if (corner) {
      cornerSaid(corner, diagnostics);
      curves = mergedRecord(curves, healed, corner);
      healed = corner.model;
    }
  }
  // Loops of one face meeting at a point to rounding made to share a vertex there, on the trimmed rows (rows change).
  let touch: TouchResult | undefined;
  if (fixes.has('vertexOnEdge')) {
    progress({ fix: 'vertexOnEdge' });
    touch = mendTouches(geom, healed, curves.ranges, opts.firstFreshId);
    if (touch) {
      touchSaid(touch, diagnostics);
      curves = mergedRecord(curves, healed, touch);
      healed = touch.model;
    }
  }
  // edgeSew once more where the fixes since grew tolerances (the curves' fixes, a merge, a touch) or gave edges new
  // curves (lineOnVertices, curveFromFaces): pairs they bring within reach are sewn now, else healing the result sews
  // them. Before the bare uses are given p-curves and the ends settled, which take its sewn uses too, and before the
  // face bounds and the shells (rows change).
  let resew: SewResult | undefined;
  if (fixes.has('edgeSew') && (merge || corner || touch || grew || rebuilt?.rebuilt.length)) {
    progress({ fix: 'edgeSew' });
    const r = sewEdges(geom, healed, opts.firstFreshId);
    if (r?.sewn.length) {
      sewSaid(r, diagnostics);
      curves = mergedRecord(curves, healed, r);
      resew = r, healed = r.model;
    }
  }
  // The uses those fixes left bare (a merged edge's uses from its second edge's faces, a split or trimmed use whose
  // p-curve couldn't be cut) given p-curves where their surface's pcurveMissing fix is on, as the curves' fixes give
  // every bare use, before the ends are measured again: else healing the result makes them. So too a use whose
  // projection failed at its edge's tolerance where the curves' fixes then grew it (in several pieces at the source's,
  // one at the grown). Only those fixes (and pcurveReparam, whose range clamp takes the written p-curves' domains), on
  // the rows as they are now.
  const missing = MISSING_FIXES.filter((x) => fixes.has(x));
  if ((merge || trim || corner || touch || resew || grownBare) && missing.length) {
    progress({ fix: missing[0]! });
    const only = new Set<HealFix>(fixes.has('pcurveReparam') ? [...missing, 'pcurveReparam'] : missing);
    const after = new ModelEdit(healed);
    using ga = new Geometry(geom, new Uint8Array(healed.buffer));
    const made = healCurves(ga, healed, only, after, diagnostics, undefined, progress, fit);
    healed = compactCurves(after.finish());
    curves = madeRecord(curves, made);
  }
  // The ends' gaps measured again where those fixes split or moved things (fix/settle.ts): tolerances grown to cover
  // them, as the curves' fixes would on the result. Not after the second sewing: sewing grows the edge it keeps and the
  // vertices it merges over every gap it makes, so the ends it leaves are within them already.
  if (merge || trim || corner || touch) {
    const s = settleEnds(geom, healed, fixes);
    if (s) {
      for (const x of s.growth.diagnostics(true)) diagnostics.push(x);
      healed = s.model;
    }
  }
  // A shell's detached flat pieces (a slit's walls come off the solid) dropped, before the face bounds and the shells
  // judge them (rows change).
  let flat: FlatResult | undefined;
  if (fixes.has('flatPieceDrop')) {
    progress({ fix: 'flatPieceDrop' });
    flat = dropFlatPieces(geom, await initOracle(), healed);
    if (flat) {
      flatSaid(flat, diagnostics);
      curves = mergedRecord(curves, healed, flat);
      healed = flat.model;
    }
  }
  // Faces whose loops run against their sense settled by their neighbours (loopSense's face bounds), before the
  // shells: their turns and volumes take the faces as settled. With orientShells, after its faces step, gated by the
  // oracle measures it made (BoundsOptions).
  // Two passes, each gated by what's cheap where it runs (loopSense on every face costs a tenth of healing): the
  // faces with an edge a neighbour uses the same way before orientShells' loopTurns (which would turn such a face
  // whole, sense and loops, where its loops alone ran backwards), and after its faces step, those the oracle measures
  // it made flag. Without orientShells, every face, again while it acts.
  const bounds: BoundsResult[] = [];
  let lateBounds: BoundsResult | undefined;  // (the pass after the faces step: its coedge map after loopTurns')
  const boundsOm = fixes.has('loopSense') ? await initOracle() : undefined;
  const faceBoundsStep = (flagged: boolean, opts?: BoundsOptions) => {
    progress({ fix: 'loopSense', stage: 'faceBounds', flagged });
    const r = faceBounds(geom, boundsOm!, healed, opts);
    if (r) boundsSaid(healed, r, diagnostics);
    if (!r || (!r.turned.length && !r.reversed.length)) return undefined;
    bounds.push(r), healed = r.model;
    return r;
  };
  // (Again while it acts: a face whose loops it reversed may now clash with a neighbour that ran against its sense
  // too, ec_turbine-A #11034's cap beside #10986, and a face settled makes a neighbour it left count, so healing the
  // result would settle that one: wgehaeuse_surface #95602's faces sewn by edgeSew. Only the faces beside those the
  // last pass settled are read again (no other face's neighbours changed), and at most BOUNDS_PASSES passes, so a
  // chain of faces each settling the next can't make it quadratic: past them the faces it would read next are said.)
  if (boundsOm) {
    const capped = boundsPasses((opts) => faceBoundsStep(false, opts), () => healed,
      fixes.has('orientShells') ? (_, clash) => clash : undefined);
    if (capped) boundsCappedSaid(healed, capped, BOUNDS_PASSES, diagnostics);
  }
  // Shells facing into their material turned, last: the curves' fixes made on the faces as the source oriented them.
  let shells: { verdicts: ShellVerdict[]; perm?: Int32Array; flipped: number[]; turnedFaces: number[];
    reversedLoops: number[] } | undefined;
  if (fixes.has('orientShells')) {
    progress({ fix: 'orientShells' });
    const om = await initOracle();
    let perm: Int32Array | undefined;
    // Loops that alone use their edges the same way as their neighbours, reversed first (their faces' senses kept),
    // so loopTurns doesn't turn the neighbours and then the face whole for one loop: ec_exhaust-A's flanges.
    // (Topology picks them; their winding against their face's clean loop decides: loopSigns.)
    const picked = fixes.has('loopsReversed') ? loopReversals(healed) : undefined;
    let lr: ReturnType<typeof loopSigns> | undefined;
    if (picked?.loops.length) {
      using gl = new Geometry(geom, new Uint8Array(healed.buffer));
      lr = loopSigns(gl, healed, picked);
      loopsHeldSaid(healed, lr.held, diagnostics);
    }
    if (lr?.loops.length) {
      loopsReversedSaid(healed, lr, diagnostics);
      const t = reverseLoops(healed, lr.loops, new Set(lr.faces));
      healed = t.model, perm = t.perm;
    }
    // Faces turned whole where a shell uses an edge twice the same way, then: the faces then agree.
    const lt = loopTurns(healed), turnedFaces = [...lt.turn.values()].flat();
    loopsTurnedSaid(healed, lt, diagnostics);
    if (turnedFaces.length) {
      const t = turnFaces(healed, new Set(turnedFaces));
      // (Rows: the model's row r was the reversal's row t.perm[r], which was the pass's perm of that.)
      healed = t.model, perm = perm ? t.perm.map((r) => perm![r]!) : t.perm;
    }
    // Faces whose loops run against their sense, where their neighbours agree with the loops, flipped first: a
    // shell's volume and sides are by its faces' senses.
    progress({ fix: 'orientShells', stage: 'faces' });
    // (Told again at most every PROGRESS_MS as the faces are measured: a large part's take a while, LMP1 #172440's
    // over 10 s, and a viewer and a pool's CPU limit hear from it meanwhile.)
    const nf = rowCount(healed, 'face');
    let sensed = 0;
    const tickFaces = ticker(progress);
    // (At judging's relTol, which the shells step's volumes take: the measures are kept for it, but for the faces
    // flipped here.)
    const measured = new Map<number, FaceMeasure>();
    // (On a free-form face with its flux about its solid shell's centre, which the shells step's volumes take, from
    // the same pass: about half the two's cost. Elsewhere, and for a face's second solid shell, the shells step takes
    // the flux itself where it needs it. The centre is the shell's vertices' box's, which no flip moves.)
    const centre = new Map<number, [number, number, number]>();
    for (const s of solidShells(healed)) {
      const b = shellBox(healed, s);
      for (const f of b.faces) if (!centre.has(f)) centre.set(f, b.c);
    }
    const fluxes = new Map<number, { c: [number, number, number]; flux: [Estimate, Estimate, Estimate] }>();
    const fs = (() => {
      // (Given the curves step's projections of the bare uses where the model is still its bytes: made there once,
      // else the oracle makes its own, the same.)
      using o = new Oracle(om, healed.buffer, { relTol: JUDGE_REL_TOL,
        ...sameBytes(healed, fixed) ? { projections: bareProjections(g, healed) } : {} });
      using g2 = new Geometry(geom, new Uint8Array(healed.buffer));
      // (Only where the face has area enough for its loops' sign to mean something: more than 4 x its error and
      // than its perimeter times the part's tolerance. A sliver's signed sum is rounding: the bicycle's #2757 has
      // tori of 1e-14 mm^2 flagged, and flipping them turned OCCT's mesh of the whole shell inside out.)
      const tol = tolerances(healed).part;
      const measure = (f: number) => {
        let m = measured.get(f);
        if (m) return m;
        const c = centre.get(f);
        const both = c ? o.faceAndFlux(f, c) : undefined;
        m = both ? both.measure : o.face(f);
        measured.set(f, m);
        if (both?.flux) fluxes.set(f, { c: c!, flux: both.flux });
        return m;
      };
      // (Its only flag, but for a projected boundary: where its loops wind a torus's minor circle (`winds`), or the
      // face has another caveat, the loops' signed sum doesn't say which way they run. LMP1 #172807's three such
      // tori flipped turned every backend's mesh of the shell inside out.)
      const flagged = (f: number) => {
        const m = measure(f);
        return m.flags.includes('orientation') && m.flags.every((x) => x === 'orientation' || x === 'projectedBoundary')
          && m.area.status === 'ok' && m.area.value > 4 * m.area.error && m.area.value > m.perimeter.value * tol;
      };
      // (Confirmed by the loops' 3D winding, independent of the oracle's sum: its flag has been false, on tori whose
      // loops it integrated a period off; where that can't tell, off such surfaces, by the neighbours: confirmAgainst.)
      return faceSenses(healed, (f) => {
        tickFaces(() => ({ fix: 'orientShells', stage: 'faces', done: sensed, total: nf }));
        sensed++;
        return flagged(f);
      }, (f, neighbours) => confirmAgainst(g2, healed, f, neighbours, flagged, measure));
    })();
    const flipped = [...fs.inClosed, ...fs.inSheets];
    sensesSaid(healed, fs, diagnostics, 'flipped');
    // (A flipped face's measure as the late face bounds read it: its own, its loops now with its sense. Measured
    // again there, by faceBounds' own oracle, which doesn't project bare uses, a face with one has no area and
    // doesn't count as a neighbour, so a face it would settle is left, and healing the result settles it.)
    const settled = new Map<number, FaceMeasure>();
    if (flipped.length) {
      healed = flipSenses(healed, flipped);
      for (const f of flipped) {
        const m = measured.get(f);
        if (m) settled.set(f, { ...m, flags: m.flags.filter((x) => x !== 'orientation') });
        measured.delete(f), fluxes.delete(f);
      }
    }
    if (boundsOm) {
      const b = faceBoundsStep(true, { measure: (f) => measured.get(f) ?? settled.get(f),
        gate: (f) => measured.get(f)?.flags.includes('orientation') ?? false });
      if (b) lateBounds = b;
      for (const f of [...b?.turned ?? [], ...b?.reversed ?? []]) measured.delete(f), fluxes.delete(f);
    }
    sensesSaid(healed, fs, diagnostics, 'left');
    progress({ fix: 'orientShells', stage: 'shells' });
    using sides = new RayShellSide(om, { checkSecondRay: true, relTol: JUDGE_REL_TOL });
    // (Told again at most every PROGRESS_MS, as each face's measure is asked for the shells' volumes.)
    let asked = 0;
    const tickShells = ticker(progress);
    const v = shellVerdicts(healed, om, sides, (f) => {
      tickShells(() => ({ fix: 'orientShells', stage: 'shells', done: asked }));
      asked++;
      return measured.get(f);
    }, (f, c) => {
      const x = fluxes.get(f);
      return x && x.c.every((k, i) => k === c[i]) ? x.flux : undefined;
    });
    for (const x of v.diagnostics) diagnostics.push(x);
    const wrong = v.verdicts.filter((x) => x.wrong);
    shells = { verdicts: v.verdicts, flipped, turnedFaces, reversedLoops: lr?.faces ?? [],
      ...(perm ? { perm } : {}) };
    if (wrong.length) {
      const t = turnShells(healed, wrong.map((x) => x.shell));
      // (Rows: the healed model's row r was the loops step's row t.perm[r], which was the pass's perm of that.)
      healed = t.model, shells.perm = perm ? t.perm.map((r) => perm[r]!) : t.perm;
      shellsTurnedSaid(healed, wrong, diagnostics);
    }
  }
  // looseSide's rule for loops against their sense, last: on the faces still loose (no shell uses them, so no other fix
  // turns them). Not before edgeSew with the neighbours' rule: such a face sewn with its loops reversed runs against
  // its shell, which orientShells then turns whole, and the fixes between (coincidentEdges' folds) see it so; sewn as
  // it is given, orientShells' faces step flips its sense to its loops, the same region. A part without loose faces
  // measures nothing here.
  let against: SideResult | undefined;
  if (fixes.has('looseSide')) {
    const lf = looseFaces(healed);
    if (lf.length) progress({ fix: 'looseSide' });
    const af = lf.length ? looseAgainstSense(await initOracle(), healed, lf) : [];
    if (af.length) {
      against = looseSides(geom, healed, af, false)!;
      looseSaid(healed, against, diagnostics);
      healed = against.model;
    }
  }
  // Rule 4 where healing gave an edge the range its use's trims are, so a rebuild (from JSON) gives the model back
  // (bases.ts); then every curve row nothing references dropped (rule 13: the trimmed rows, the curves of what the
  // fixes after the curves' dropped), so the result is canonical.
  const bases = trimsAsBases(healed);
  healed = compactCurves(bases.based ? bases.model : healed);
  // Every row a fix made without an id (a vertex, an edge, a fitted p-curve) given a fresh one (cad-brep's ids.ts),
  // before the analysis, which is tied to the model's bytes.
  const ids = withFreshIds(healed, opts.firstFreshId);
  healed = ids.model;
  const onward = rowsFrom(surf, rowsFrom(sew, rowsFrom(close, rowsFrom(poleEdges, rowsFrom(collapse,
    rowsFrom(slivers, rowsFrom(fins, rowsFrom(sense, rowsFrom(merge, rowsFrom(corner, rowsFrom(touch,
    rowsFrom(resew, flat))))))))))));
  const rows = rowsFrom(join, rowsFrom(split, onward));
  // (looseSide's faces on the healed model's rows: the faces each became, sewn into a shell or still loose.)
  const sided = { reversed: [...facesOnto(onward, loose?.reversed ?? []), ...against?.reversed ?? []],
    kept: facesOnto(onward, loose?.kept ?? []), perm: against?.perm };
  const decided = [...sided.reversed, ...sided.kept];
  const carry = carried(analysis, given, healed, rows, new Set(decided), new Set([...bounds.flatMap((b) =>
    [...b.turned, ...b.reversed]), ...sided.reversed]), !!shells);
  // The oracle's measure of every face as judging takes it (its relTol and projection, the model alone), kept in the
  // analysis so a judge of the healed model's meshes reads it rather than measuring again.
  progress({ stage: 'judging' });
  const judged = await judgingMeasures(healed, progress, [...decided, ...carry.settled]);
  progress({ stage: 'finishing' });
  const changed = !sameBytes(healed, model);
  const out = await analysisOf(healed, givenRows(given, rows), curves, { fixes: fixesMask(fixes), fit,
    strayPoles: moved }, judged, shells, sided, bounds, lateBounds, carry);
  if (source) for (const x of diagnostics) x.source = source;
  const removedFaces = changed ? facesRemoved(model, healed) : [];
  return { model: changed ? healed : model, changed, analysis: out, state: 'healed', diagnostics,
    ...(removedFaces.length ? { removedFaces } : {}) };
}

/** The face API's projection records (Geometry.projectionRecord) of every coedge without a p-curve, concatenated, for
 * an oracle on the same bytes (OracleOptions.projections); one it can't project left out (the oracle's own then). */
function bareProjections(g: Geometry, d: BrepData): Float64Array {
  const parts: Float64Array[] = [];
  let n = 0;
  for (let c = 0; c < rowCount(d, 'coedge'); c++) {
    if (d.coedge.pcurve[c]! >= 0) continue;
    const r = g.projectionRecord(c);
    if (r instanceof Float64Array) parts.push(r), n += r.length;
  }
  const out = new Float64Array(n);
  let at = 0;
  for (const r of parts) out.set(r, at), at += r.length;
  return out;
}


/**
 * The healed model's faces that faces `fs` of an earlier model became, by `rows` (healed to earlier; none: the same
 * rows), in row order.
 */
function facesOnto(rows: RowsFrom | undefined, fs: number[]): number[] {
  if (!rows || !fs.length) return fs;
  const of = new Set(fs), out: number[] = [];
  for (let f = 0; f < rows.faceFrom.length; f++) if (of.has(rows.faceFrom[f]!)) out.push(f);
  return out;
}

/** Whether two models' buffers hold the same bytes. */
function sameBytes(x: BrepData, y: BrepData): boolean {
  const a = new Uint8Array(x.buffer), b = new Uint8Array(y.buffer);
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

/** strayPole: each stray pole (fix/poles.ts's rule) moved in `edit`, in one diagnostic for the part; how many. */
function movePoles(model: BrepData, edit: ModelEdit, diagnostics: Diagnostic[]): number {
  const tol = tolerances(model), byCurve = curveTolerances(model, tol.edge);
  const moves = strayPoles(model, (c) => byCurve.get(c) ?? tol.part, tol.size, tol.lo, tol.hi);
  if (!moves.length) return 0;
  for (const m of moves) for (let k = 0; k < 3; k++) edit.set('pool', 'curveReal', m.at + k, m.to[k]!);
  diagnostics.push(coded('warning', 'heal.strayPoles', { moves: moves.map((m) => ({ curve: { id:
    model.curve.id[m.curve]!, row: m.curve }, pole: m.pole, out: m.out })), size: tol.size, far: FAR, span: SPAN }));
  return moves.length;
}

/** The healed model's analysis: provenance of p-curves and tolerances, the source's tolerances, the deviations
 * measured; the rest not computed (NaN, none). */
async function analysisOf(healed: BrepData, source: GivenRows, curves: CurvesRecord,
  how: { fixes: number; fit: number; strayPoles: number }, judged: JudgedRows,
  shells: { verdicts: ShellVerdict[]; perm?: Int32Array; flipped: number[]; turnedFaces: number[];
    reversedLoops: number[] } | undefined,
  loose: { reversed: number[]; kept: number[]; perm?: Int32Array | undefined }, bounds: BoundsResult[],
  late: BoundsResult | undefined, carry: Carried):
  Promise<BrepAnalysis> {
  const nv = rowCount(healed, 'vertex'), ne = rowCount(healed, 'edge'), nc = rowCount(healed, 'coedge');
  // What's indexed by coedge, in the healed model's rows: loopSense's reversed faces' loops' rows are reversed, then
  // loopsReversed's loops', loopTurns' faces' and turned shells', then the faces looseSide reversed against their
  // sense (each perm new to old, its own inverse: each reverses loops in place). Its neighbours' rule ran before the
  // curves' record was taken, on its rows already.
  // (New to old, latest first: looseSide's, the late face bounds', orientShells' (turned shells', loopTurns',
  // loopsReversed's), the early face bounds' from the last. Each reverses whole loops in place, so their product is
  // its own inverse too.)
  const early = bounds.filter((b) => b !== late).reverse();
  const maps = [loose.perm, late?.perm, shells?.perm, ...early.map((b) => b.perm)].filter((x) => x !== undefined);
  const perm = maps.length ? maps.reduce((x, y) => x.map((r) => y[r]!)) : undefined;
  const byRow = <T extends Float64Array | Int32Array | Uint8Array>(x: T, width = 1): T => {
    if (!perm) return x;
    const y = x.slice() as T;
    for (let r = 0; r < nc; r++) for (let w = 0; w < width; w++) y[r * width + w] = x[perm[r]! * width + w]!;
    return y;
  };
  const nan = (n: number) => new Float64Array(n).fill(NaN), zero = (n: number) => new Uint8Array(n);
  const from = (table: 'vertex' | 'edge', n: number) => {
    const out = zero(n);
    for (let i = 0; i < n; i++) {
      const given = source[table].tolerance[i]!, now = healed[table].tolerance[i]!;
      out[i] = Object.is(given, now) ? Number.isNaN(given) ? PROVENANCE.none : PROVENANCE.given : PROVENANCE.healed;
    }
    return out;
  };
  // Growth past its error limit (growth.ts's rule, from the tolerance healing started from): beyond repair.
  const start = tolerances(source);
  const past = (table: 'vertex' | 'edge', n: number, startOf: (i: number) => number) => {
    const out = zero(n);
    for (let i = 0; i < n; i++) {
      const now = healed[table].tolerance[i]!;
      if (!Object.is(source[table].tolerance[i]!, now) && isError(startOf(i), now, start.size)) out[i] = 1;
    }
    return out;
  };
  const face = new Int32Array(nc).fill(-1), loop = new Int32Array(nc).fill(-1);
  for (let f = 0; f < rowCount(healed, 'face'); f++) {
    for (let l = healed.face.firstLoop[f]!; l < healed.face.firstLoop[f]! + healed.face.loopCount[f]!; l++) {
      if (healed.loop.kind[l] !== LOOP_KIND.edge) continue;
      for (let c = healed.loop.first[l]!; c < healed.loop.first[l]! + healed.loop.count[l]!; c++) {
        face[c] = f, loop[c] = l;
      }
    }
  }
  return writeAnalysis({
    analysis: { model: await modelHash(healed), uncertainty: [tolerances(healed).part], measureRelTol: [JUDGE_REL_TOL],
      measureProject: [JUDGE_PROJECT ? 1 : 0] },
    vertex: { measured: nan(nv), first: new Int32Array(nv).fill(-1), count: new Int32Array(nv),
      toleranceFrom: from('vertex', nv), givenTolerance: source.vertex.tolerance,
      toleranceError: past('vertex', nv, start.vertex) },
    edge: { range: healed.edge.range, rangeFrom: curves.edgeRangeFrom, measured: nan(ne),
      first: new Int32Array(ne).fill(-1), count: new Int32Array(ne), toleranceFrom: from('edge', ne),
      givenTolerance: source.edge.tolerance, toleranceError: past('edge', ne, start.edge) },
    coedge: { range: nan(2 * nc), rangeFrom: zero(nc), deviation: byRow(curves.deviation), face, loop,
      pcurveFrom: byRow(curves.pcurveFrom) },
    // (perm is its own inverse: loops reversed in place, a loop reversed twice back as it was.)
    trace: traceRows(perm ? curves.traces.map((t) => ({ ...t, coedge: perm[t.coedge]! })) : curves.traces),
    ...(shells ? { shell: shellRows(healed, shells.verdicts) } : carry.shell ? { shell: carry.shell } : {}),
    face: { ...faceRows(healed, [...bounds.flatMap((b) => b.turned), ...shells?.flipped ?? []],
      shells?.turnedFaces ?? [], [...bounds.flatMap((b) => b.reversed), ...loose.reversed],
      [...loose.kept, ...carry.settled], shells?.reversedLoops ?? []),
    ...judged },
    healing: { fixes: [how.fixes], pcurveFitTolerance: [how.fit], version: [HEAL_VERSION],
      strayPoles: [how.strayPoles] },
  });
}

/**
 * What analysisOf takes of the model healing started from, on the healed model's rows: the given model's own where no
 * fix changed the topology, else each row's from the given row it came from (NaN, -1 or the new vertex's point where
 * a fix made it).
 */
type GivenRows = Pick<BrepData, 'part'> & { vertex: Pick<BrepData['vertex'], 'point' | 'tolerance'>;
  edge: Pick<BrepData['edge'], 'tolerance'> };

function givenRows(given: BrepData, merge: RowsFrom | undefined): GivenRows {
  if (!merge) return given;
  const m = merge.model, pick = <T extends Float64Array | Int32Array>(xs: T, from: Int32Array, width: number,
    none: number, own?: T) => {
    const out = new (xs.constructor as new (n: number) => T)(from.length * width);
    for (let i = 0; i < from.length; i++) {
      for (let k = 0; k < width; k++) {
        out[i * width + k] = from[i]! >= 0 ? xs[from[i]! * width + k]! : own ? own[i * width + k]! : none;
      }
    }
    return out;
  };
  return { part: given.part,
    vertex: { point: pick(given.vertex.point, merge.vertexFrom, 3, NaN, m.vertex.point),
      tolerance: pick(given.vertex.tolerance, merge.vertexFrom, 1, NaN) },
    edge: { tolerance: pick(given.edge.tolerance, merge.edgeFrom, 1, NaN) } };
}

/**
 * The curves' record on the merged rows: each row's from the row it came from, but a use the merge left bare (its
 * p-curve dropped) has none, and a split edge's range is healing's.
 */
function mergedRecord(r: CurvesRecord, before: BrepData, merge: RowsFrom): CurvesRecord {
  const m = merge.model, nc = rowCount(m, 'coedge'), ne = rowCount(m, 'edge');
  // (The maps are to the model the merge was given: the curves' rows.)
  const pcurveFrom = new Uint8Array(nc), deviation = new Float64Array(nc).fill(NaN);
  for (let c = 0; c < nc; c++) {
    const k = merge.coedgeFrom[c]!;
    if (k < 0 || (m.coedge.pcurve[c]! < 0 && before.coedge.pcurve[k]! >= 0)) continue;
    pcurveFrom[c] = r.pcurveFrom[k]!, deviation[c] = r.deviation[k]!;
  }
  const edgeRangeFrom = new Uint8Array(ne), ranges = new Float64Array(2 * ne).fill(NaN);
  for (let e = 0; e < ne; e++) {
    const k = merge.edgeFrom[e]!;
    if (k < 0) continue;
    const same = Object.is(m.edge.range[2 * e], before.edge.range[2 * k])
      && Object.is(m.edge.range[2 * e + 1], before.edge.range[2 * k + 1]);
    edgeRangeFrom[e] = same ? r.edgeRangeFrom[k]! : PROVENANCE.healed;
    if (same) ranges[2 * e] = r.ranges[2 * k]!, ranges[2 * e + 1] = r.ranges[2 * k + 1]!;
  }
  // A trace's row for each use of its coedge that kept its p-curve.
  const byFrom = new Map<number, number[]>();
  for (let c = 0; c < nc; c++) {
    const k = merge.coedgeFrom[c]!;
    if (k >= 0 && m.coedge.pcurve[c]! >= 0) (byFrom.get(k) ?? byFrom.set(k, []).get(k)!).push(c);
  }
  const traces = r.traces.flatMap((t) => (byFrom.get(t.coedge) ?? []).map((c) => ({ ...t, coedge: c })));
  return { pcurveFrom, deviation, edgeRangeFrom, ranges, traces };
}

/** The pcurveMissing fixes, one per surface kind. */
const MISSING_FIXES: readonly HealFix[] = ['pcurveMissingOnPlane', 'pcurveMissingOnElementary',
  'pcurveMissingOnFreeForm'];

/** The curves' record with what a later pass on the same rows made: its p-curves and ranges healing's. */
function madeRecord(r: CurvesRecord, made: CurvesRecord): CurvesRecord {
  const pcurveFrom = r.pcurveFrom.slice(), deviation = r.deviation.slice();
  for (let c = 0; c < pcurveFrom.length; c++) {
    if (made.pcurveFrom[c] === PROVENANCE.healed) pcurveFrom[c] = PROVENANCE.healed, deviation[c] = made.deviation[c]!;
  }
  const edgeRangeFrom = r.edgeRangeFrom.slice(), ranges = r.ranges.slice();
  for (let e = 0; e < edgeRangeFrom.length; e++) {
    if (made.edgeRangeFrom[e] === PROVENANCE.healed) edgeRangeFrom[e] = PROVENANCE.healed;
    if (Number.isNaN(ranges[2 * e])) ranges[2 * e] = made.ranges[2 * e]!, ranges[2 * e + 1] = made.ranges[2 * e + 1]!;
  }
  return { pcurveFrom, deviation, edgeRangeFrom, ranges, traces: [...r.traces, ...made.traces] };
}

/** The curves' record once trimOvershoot trimmed edges: their ranges healing's, the uses it left bare without p-curves'
 * records. */
function trimmedRecord(r: CurvesRecord, trim: TrimResult): CurvesRecord {
  const edgeRangeFrom = r.edgeRangeFrom.slice(), ranges = r.ranges.slice();
  for (const e of trim.edges) edgeRangeFrom[e] = PROVENANCE.healed, ranges[2 * e] = ranges[2 * e + 1] = NaN;
  const pcurveFrom = r.pcurveFrom.slice(), deviation = r.deviation.slice(), bare = new Set(trim.dropped);
  for (const c of bare) pcurveFrom[c] = 0, deviation[c] = NaN;
  return { pcurveFrom, deviation, edgeRangeFrom, ranges, traces: r.traces.filter((t) => !bare.has(t.coedge)) };
}


/**
 * The analysis's shell rows (every model shell): the oracle's signed volume and error, how the shell faced as healing
 * was given it (by the volume's sign or point classification), and whether healing turned it.
 */
function shellRows(model: BrepData, verdicts: ShellVerdict[]) {
  const n = rowCount(model, 'shell'), volume = new Float64Array(2 * n).fill(NaN);
  const facing = new Uint8Array(n), facingFrom = new Uint8Array(n), turned = new Uint8Array(n);
  for (const v of verdicts) {
    const x = v.volume, s = v.shell;
    volume[2 * s] = x.volume, volume[2 * s + 1] = x.error;
    const byVolume = x.known ? (x.volume > 0 ? FACING.out : FACING.in) : FACING.unknown;
    const bySide = x.side === 'outside' ? FACING.out : x.side === 'inside' ? FACING.in : FACING.unknown;
    facing[s] = byVolume && bySide && byVolume !== bySide ? FACING.unknown : byVolume || bySide;
    facingFrom[s] = byVolume && bySide ? FACING_FROM.both : byVolume ? FACING_FROM.volume
      : bySide ? FACING_FROM.classification : FACING_FROM.none;
    if (v.wrong) turned[s] = 1;
  }
  return { volume, facing, facingFrom, turned };
}

/** What carried gives analysisOf: the faces to mark settled (bit 8), and shell rows where orientShells didn't run. */
interface Carried {
  settled: number[];
  shell?: ReturnType<typeof shellRows>;
}

/**
 * What the analysis `a` of the model healing was given (`given`) says of the model that this healing left standing,
 * on the healed model's rows (`rows` the topology fixes' maps, healed to given; none: the same rows):
 * - each loose face (looseSide's, in no shell) that maps to one given face of side settled (bit 4 or 8: looseSide
 *   decided it, so it runs as settled), unless this healing's looseSide decided it (`decided`): it's settled, as bit 8
 *   says. A face no given face maps to, or that shares its given face with another, keeps nothing;
 * - where orientShells didn't run (`oriented` false) and `a` has shell rows, each shell's facing and how it was found,
 *   from the given shell holding every face it has from one (none where it holds a face of no given shell: a loose
 *   face this healing sewed in, which may run against it), and its volume where its faces are exactly that shell's
 *   and none was turned by this healing (`turned`), else NaN; both the other way where `a`'s healing turned the shell.
 *   `turned` stays 0: nothing turned the shell.
 * Nothing where there's no analysis or its tables aren't the given model's rows (not analysed).
 */
function carried(a: BrepAnalysis | undefined, given: BrepData, healed: BrepData, rows: RowsFrom | undefined,
  decided: ReadonlySet<number>, turned: ReadonlySet<number>, oriented: boolean): Carried {
  const out: Carried = { settled: [] };
  if (!a) return out;
  const from = rows?.faceFrom ?? Int32Array.from({ length: rowCount(healed, 'face') }, (_, f) => f);
  const uses = new Int32Array(rowCount(given, 'face'));
  for (const g of from) if (g >= 0) uses[g]!++;
  if (analysisRowCount(a, 'face') === rowCount(given, 'face')) {
    for (const f of looseFaces(healed)) {
      const g = from[f]!;
      if (g >= 0 && uses[g] === 1 && (a.face.turned[g]! & 12) && !decided.has(f)) out.settled.push(f);
    }
  }
  if (oriented || analysisRowCount(a, 'shell') !== rowCount(given, 'shell') || !rowCount(given, 'shell')) return out;
  const shellsOf = new Map<number, number[]>();
  for (let s = 0; s < rowCount(given, 'shell'); s++) {
    for (let u = given.shell.first[s]!; u < given.shell.first[s]! + given.shell.count[s]!; u++) {
      const g = given.faceUse.face[u]!;
      (shellsOf.get(g) ?? shellsOf.set(g, []).get(g)!).push(s);
    }
  }
  const n = rowCount(healed, 'shell'), volume = new Float64Array(2 * n).fill(NaN);
  const facing = new Uint8Array(n), facingFrom = new Uint8Array(n);
  for (let s = 0; s < n; s++) {
    const faces: number[] = [];
    for (let u = healed.shell.first[s]!; u < healed.shell.first[s]! + healed.shell.count[s]!; u++) {
      faces.push(healed.faceUse.face[u]!);
    }
    const mapped = faces.map((f) => from[f]!).filter((g) => g >= 0);
    if (!mapped.length) continue;
    // (The first given shell holding every mapped face: a face of two shells names both; a face of none (a loose face
    // this healing sewed in) leaves none, since this healing didn't orient the shell it joined.)
    const g = (shellsOf.get(mapped[0]!) ?? []).find((x) => mapped.every((f) => shellsOf.get(f)?.includes(x)));
    if (g === undefined) continue;
    // (a's row is of the shell as its healing was given it: one it turned faces and measures the other way now.)
    const flip = a.shell.turned[g] === 1, was = a.shell.facing[g]!;
    facing[s] = flip && was ? (was === FACING.out ? FACING.in : FACING.out) : was;
    facingFrom[s] = a.shell.facingFrom[g]!;
    const same = mapped.length === faces.length && faces.length === given.shell.count[g]
      && new Set(mapped).size === mapped.length && !faces.some((f) => turned.has(f));
    if (same) volume[2 * s] = (flip ? -1 : 1) * a.shell.volume[2 * g]!, volume[2 * s + 1] = a.shell.volume[2 * g + 1]!;
  }
  out.shell = { volume, facing, facingFrom, turned: new Uint8Array(n) };
  return out;
}

/** The analysis's face rows (every model face): nothing measured, how orientShells turned each face. */
/** The face rows' measure columns (analysis-layout.ts), as judgingMeasures fills them. */
type JudgedRows = Awaited<ReturnType<typeof judgingMeasures>>;

/**
 * Every face's measure as judging takes it (cad-oracle's JUDGE_REL_TOL and JUDGE_PROJECT, on the model alone), with
 * its flux about its first solid shell's vertices' box centre where it has one (the shells step's terms), as the
 * analysis's face columns.
 */
async function judgingMeasures(model: BrepData, progress: (p: HealProgress) => void, settled: number[] = []) {
  const n = rowCount(model, 'face'), om = await initOracle();
  const area = new Float64Array(2 * n).fill(NaN), perimeter = new Float64Array(2 * n).fill(NaN);
  const areaStatus = new Uint8Array(n).fill(255), perimeterStatus = new Uint8Array(n).fill(255);
  const method = new Uint8Array(n), flags = new Uint32Array(n), offSurface = new Float64Array(n).fill(NaN);
  const boundary = new Float64Array(n).fill(NaN), fluxCentre = new Float64Array(3 * n).fill(NaN);
  const flux = new Float64Array(6 * n).fill(NaN), fluxStatus = new Uint8Array(3 * n).fill(255);
  const areaFrom = new Uint8Array(n);
  const centre = new Map<number, [number, number, number]>();
  for (const s of solidShells(model)) {
    const b = shellBox(model, s);
    for (const f of b.faces) if (!centre.has(f)) centre.set(f, b.c);
  }
  const tick = ticker(progress);
  using o = new Oracle(om, model.buffer, { relTol: JUDGE_REL_TOL, projectMissing: JUDGE_PROJECT });
  const settledSet = new Set(settled);
  for (let f = 0; f < n; f++) {
    tick(() => ({ stage: 'judging', done: f, total: n }));
    const c = centre.get(f), both = c ? o.faceAndFlux(f, c) : undefined, m = both ? both.measure : o.face(f);
    area[2 * f] = m.area.value, area[2 * f + 1] = m.area.error, areaStatus[f] = STATUS.indexOf(m.area.status);
    perimeter[2 * f] = m.perimeter.value, perimeter[2 * f + 1] = m.perimeter.error;
    perimeterStatus[f] = STATUS.indexOf(m.perimeter.status), method[f] = METHOD.indexOf(m.method);
    flags[f] = m.flags.reduce((b, x) => b | FLAGS[x], 0), offSurface[f] = m.offSurface, boundary[f] = m.boundary;
    // (Its side settled by looseSide: as an oracle given this analysis says, which reads the turned bits.)
    if (settledSet.has(f)) flags[f]! &= ~FLAGS.loose;
    areaFrom[f] = m.area.status === 'ok' ? m.method === 'closedForm' ? MEASURE_TRUST.exact : MEASURE_TRUST.estimate
      : MEASURE_TRUST.none;
    if (!c) continue;
    // (The flux about c: with the area's pass on a free-form face, else on its own.)
    const fx = both?.flux ?? o.faceFlux(f, c);
    fluxCentre.set(c, 3 * f);
    for (let k = 0; k < 3; k++) {
      flux[6 * f + 2 * k] = fx[k]!.value, flux[6 * f + 2 * k + 1] = fx[k]!.error;
      fluxStatus[3 * f + k] = STATUS.indexOf(fx[k]!.status);
    }
  }
  return { area, areaFrom, areaStatus, perimeter, perimeterStatus, method, flags, offSurface, boundary, fluxCentre,
    flux, fluxStatus };
}

function faceRows(model: BrepData, flipped: number[], turnedFaces: number[], reversed: number[], kept: number[],
  loopsReversed: number[]) {
  const n = rowCount(model, 'face'), turned = new Uint8Array(n);
  for (const f of loopsReversed) turned[f]! |= 16;
  for (const f of kept) turned[f]! |= 8;
  // (Toggled: a face flipped or reversed twice, by two steps, is as it was.)
  for (const f of flipped) turned[f]! ^= 1;
  for (const f of turnedFaces) turned[f]! |= 2;
  for (const f of reversed) turned[f]! ^= 4;
  return { outerLoop: new Int32Array(n).fill(-1), outerFrom: new Uint8Array(n),
    uv: new Float64Array(4 * n).fill(NaN), area: new Float64Array(2 * n).fill(NaN), areaFrom: new Uint8Array(n),
    turned };
}

/** The analysis's trace rows, in coedge order. */
export function traceRows(traces: CurvesRecord['traces']) {
  const t = traces.toSorted((a, b) => a.coedge - b.coedge), col = (k: keyof typeof t[number]) => t.map((x) => x[k]);
  return { coedge: col('coedge'), status: col('status'), tol: col('tol'), offSurface: col('offSurface'),
    stopAt: col('stopAt'), stopWhy: col('stopWhy') };
}

/** One part's healing, structured-clonable (for a worker): healPart's arguments but the module and progress. */
export interface HealRequest {
  /** The model to heal, healed before or not. */
  model: BrepData;
  /** healPart's options; progress goes through the job's own channel instead. */
  options: Omit<HealOptions, 'progress'>;
  /** The part's source, given to its diagnostics. */
  source?: SourceId;
  /** The model's analysis, where it has one (a healed model's: what it says of the model carried forward). */
  analysis?: BrepAnalysis;
}

/** Heals one part wherever it runs (a pool's worker, running healJob), telling `progress` where it is. */
export type PartHealer = (req: HealRequest, progress: (p: HealProgress) => void, meter?: WorkMeter) =>
  Promise<HealedPart>;

/** healPart for a worker: kerne-workers' pool runs it as the job `{ module: '@ncotb/cad-heal', export: 'healJob' }`. */
export function healJob(req: HealRequest, progress: (message: string, data: HealProgress) => void):
  Promise<HealedPart> {
  return healPart(req.model, { ...req.options, progress: (p) => progress(healProgressWords(p), p) }, undefined,
    req.source, req.analysis);
}

/** The least time between the progress messages a step sends from within (the faces and shells steps'). */
export const PROGRESS_MS = 1000;

/**
 * A step's progress from within: told `what()` at most every PROGRESS_MS (the first one PROGRESS_MS after the step
 * began, so a quick step adds nothing).
 */
function ticker(progress: (p: HealProgress) => void): (what: () => HealProgress) => void {
  let last = performance.now();
  return (what) => {
    const now = performance.now();
    if (now - last >= PROGRESS_MS) last = now, progress(what());
  };
}

/**
 * How long one part may heal in a worker before its worker is stopped and the part kept as imported, with a warning
 * naming where healing was, so a hung part can't hang a load: HEAL_CPU_TIMEOUT_MS of the worker thread's CPU time
 * (kerne-workers' cpuTimeoutMs: checked at each progress message and on the pool's timer), so a loaded host doesn't
 * change which parts finish; 15 minutes, 1.7 x the slowest part measured (bug29979_firetherm_12 #206858, 538 s).
 * HEAL_TIMEOUT_MS of wall time is the backstop where there's no thread CPU time (browsers). Healing on the caller's
 * own thread has no limit (it can't be stopped).
 */
export const HEAL_CPU_TIMEOUT_MS = 15 * 60_000;
/** The wall-time limit on one part healing in a worker: the backstop where there's no thread CPU time (above). */
export const HEAL_TIMEOUT_MS = 2 * HEAL_CPU_TIMEOUT_MS;

/** What poolHealer needs of a pool: kerne-workers' KernePool.run. */
export interface JobRunner {
  /**
   * Runs the export `job.export` of the module `job.module` in a worker on `input`, resolving to what it returns; each
   * progress message the job sends goes to `onProgress`. A job past `timeoutMs` of wall time or `cpuTimeoutMs` of the
   * worker's CPU time is stopped and rejects (kerne-workers' PoolError), as does a worker lost or a pool disposed.
   */
  run<T>(job: { module: string; export: string }, input: unknown,
    opts?: { onProgress?: (message: string, data?: unknown) => void; timeoutMs?: number; cpuTimeoutMs?: number;
      meter?: WorkMeter }): Promise<T>;
}

/**
 * A PartHealer running healJob in `pool`'s workers, each part within HEAL_CPU_TIMEOUT_MS of CPU time and
 * HEAL_TIMEOUT_MS of wall time; `module` the specifier the workers import cad-heal by (a URL, or the key a bundled
 * worker entry gives it).
 */
export function poolHealer(pool: JobRunner, module: string): PartHealer {
  const job = { module, export: 'healJob' };
  // (The job sends its progress's words and data (healJob): the data passed on.)
  return (req, progress, meter) => pool.run<HealedPart>(job, req, {
    onProgress: (_, data) => progress(data as HealProgress), timeoutMs: HEAL_TIMEOUT_MS,
    cpuTimeoutMs: HEAL_CPU_TIMEOUT_MS, ...(meter ? { meter } : {}) });
}

/** healScene's options: healPart's for every part, and how the parts are sent out, watched and stopped. */
export interface HealSceneOptions extends Omit<HealOptions, 'progress'> {
  /** Told each part as it starts, and where healing is in it (healPart's progress) after (HealSceneProgress). */
  progress?: (p: HealSceneProgress) => void;
  /** Where each part heals: by default here, healPart with healScene's module. */
  healer?: PartHealer;
  /** How many parts heal at once (with a healer elsewhere: in parallel). Default 1. */
  concurrency?: number;
  /** The order the parts go out in (cad-scene's PartOrder): 'file' (the default) or 'largest'; the result the same. */
  order?: PartOrder;
  /** Told as each part is healed: how many of the parts with models are done. */
  onPart?: (done: number, total: number) => void;
  /** Only these parts (indices), the rest left as they are; default every part with a model. */
  parts?: readonly number[];
  /**
   * Told each part with a model as it's ready to mesh (its index; for cad-scene's partFeed, read by tessellateScene's
   * `ready`): at once for those not to be healed, else as each is healed (its model and analysis set) or its
   * healer elsewhere fails (its model as imported).
   */
  onReady?: (part: number) => void;
  /**
   * Stops healing: no more parts go out, those healing finish (or end with the pool, which the caller disposes), the
   * diagnostics of the parts healed are added, and healScene throws the signal's reason.
   */
  signal?: AbortSignal;
}

/**
 * The scene's face materials for part `part`'s faces `removed` names dropped (its own, and instance overrides' for it),
 * so none names a face its healed model lacks.
 */
function dropFaceMaterials(scene: Scene, part: number, removed: readonly number[]): void {
  const p = scene.parts[part]!;
  if (p.faceMaterials) {
    const kept = p.faceMaterials.filter((f) => !faceRemoved(removed, f.face));
    if (kept.length) p.faceMaterials = kept;
    else delete p.faceMaterials;
  }
  for (const o of scene.overrides) {
    if (!o.faceMaterials) continue;
    const kept = o.faceMaterials.filter((f) => f.part !== part || !faceRemoved(removed, f.face));
    if (kept.length) o.faceMaterials = kept;
    else delete o.faceMaterials;
  }
}

/**
 * Heals every part's model in the scene (or those of the parts `parts` names) in place, its analysis (of the healed
 * model) set beside it, the face materials (its own and overrides') of faces healing removed dropped, and its
 * diagnostics added to the scene's in the parts' order however many heal at once. A part
 * healed before heals as it is (healPart's rules); with healing off nothing is done, a part healed before staying
 * healed. `progress` is told each part as it starts, and where healing is in it after the part's name. A part a
 * healer elsewhere fails on (its worker crashed, a time limit) keeps its model as it was, with a warning; healing
 * here throws, as does a pool disposed (kerne-workers' PoolError 'disposed') unless the signal stopped healing.
 */
export async function healScene(scene: Scene, opts: HealSceneOptions = {}, module?: GeomModule): Promise<void> {
  const { progress, healer, concurrency, onPart, onReady, signal, order, parts: named, ...given } = opts;
  const fresh = given.firstFreshId ?? scene.firstFreshId;
  const options = fresh !== undefined ? { ...given, firstFreshId: fresh } : given;
  const heal: PartHealer = healer
    ?? ((req, said) => healPart(req.model, { ...req.options, progress: said }, module, req.source, req.analysis));
  const parts = (named ?? scene.parts.map((_, i) => i)).filter((i) => !!scene.parts[i]?.brep);
  // Healing off: every part ready as it is.
  if (!fixesOn(opts).length) {
    if (onReady) for (const i of parts) onReady(i);
    return;
  }
  if (!parts.length) return;
  // (Each part's healing time is this healing's: Part.work.)
  for (const i of parts) if (scene.parts[i]!.work?.heal) delete scene.parts[i]!.work!.heal;
  const said: Diagnostic[][] = [];
  let next = 0, done = 0;
  const sequence = dispatchOrder(parts.map((i) => scene.parts[i]!.brep!.model.buffer.byteLength), order);
  const run = async () => {
    while (next < parts.length && !signal?.aborted) {
      const k = sequence[next++]!, i = parts[k]!, part = scene.parts[i]!, brep = part.brep!, source = part.sources[0];
      const where = { part: i, parts: scene.parts.length };
      progress?.(where);
      let r: HealedPart;
      // (Its time: its job's in a worker, else the call's here.)
      const meter = partMeter(), t0 = performance.now();
      const timed = () => { part.work = { ...part.work, heal: spanOf(meter, t0, performance.now()) }; };
      try {
        r = await heal({ model: brep.model, options, ...(source ? { source } : {}),
          ...(brep.analysis ? { analysis: brep.analysis } : {}) },
          (at) => progress?.({ ...where, at }), meter);
      } catch (e) {
        if (!healer) throw e;
        // (The pool disposed: healing stopped, not this part's failure. With the signal aborted, healScene throws its
        // reason below; else the pool's error.)
        if (poolErrorIs(e, 'disposed')) {
          if (signal?.aborted) return;
          throw e;
        }
        timed();
        // (Its model and analysis kept as they were, so its healMs too.)
        // (A timeout says its limit and where healing was; a lost worker or a job's own error, its message.)
        const why = poolErrorIs(e, 'timeout', 'cpuTimeout') ? { timeoutMs: e.timeoutMs!, cpu: e.code === 'cpuTimeout',
          ...(e.lastProgress ? { last: e.lastProgress.message } : {}) } : { error: `${(e as Error).message ?? e}`,
            ...(e instanceof PoolError ? { pool: e.code, ...(e.job !== undefined ? { job: e.job } : {}) } : {}) };
        said[k] = [{ ...coded('warning', 'heal.failed', why), ...(source ? { source } : {}) }];
        onPart?.(++done, parts.length);
        onReady?.(i);
        continue;
      }
      if (r.changed) brep.model = r.model;
      if (r.removedFaces?.length) dropFaceMaterials(scene, i, r.removedFaces);
      if (r.analysis) brep.analysis = r.analysis;
      // (Present exactly where the model is a healed one, the time of the healing that made it.)
      if (r.state === 'healed') brep.healMs = r.ms;
      else if (r.state === 'none') delete brep.healMs;
      said[k] = r.diagnostics;
      timed();
      onPart?.(++done, parts.length);
      onReady?.(i);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(Math.floor(concurrency ?? 1), parts.length)) }, run));
  for (const d of said) if (d) for (const x of d) scene.diagnostics.push(x);
  if (signal?.aborted) throw signal.reason;
}
