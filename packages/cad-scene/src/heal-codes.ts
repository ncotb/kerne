// Healing's diagnostic codes (cad-heal's producers): each code's data and the builder of its message, part of the one
// union in codes.ts. Ids are the model's (0 where an entity has none); a Row also has its row, named where there's no
// id. Examples (`examples`) are a few of what a fix changed, by id; `count` counts them all. A reason (`why`) is a
// kind, with what it names; the builders make the words.

import { ORACLE_WHY_WORDS, type OracleWhy, type ShellVolumeWhy, shellVolumeWhyWords } from '@ncotb/cad-oracle';
import type { PoolErrorCode } from './errors.ts';

/** An entity by its id, or by its row where its id is 0. */
export interface Row {
  /** The model's id for the entity; 0 where it has none. */
  id: number;
  /** The entity's row (index) in the model's table of its kind. */
  row: number;
}

/**
 * A tolerance grown by healing, an edge's or a vertex's, from `start` to `grown` by `fixes`; `error` and `gap` by the
 * rules.
 */
export interface HealGrowth {
  /** Whether it's an edge's tolerance or a vertex's. */
  kind: 'edge' | 'vertex';
  /** The edge's or vertex's id. */
  id: number;
  /** Its tolerance before healing grew it, in millimetres. */
  start: number;
  /**
   * Where `start` came from: `own`, the row's stated tolerance; `part`, the part's (cad-heal's measure.ts,
   * tolerances), the row's stated one being below it; `none`, the part's, the row stating none.
   */
  startFrom: 'own' | 'part' | 'none';
  /** Its tolerance as grown, in millimetres. */
  grown: number;
  /** The names of the fixes that grew it (`edgeTolerance`, `vertexTolerance`, `pcurveEnds`). */
  fixes: string[];
  /**
   * Whether the growth is past the rule that stops the row being trusted (heal.tolerancesGrown's `errorRatio` and
   * `sizeShare`; the analysis's toleranceError): an error.
   */
  error: boolean;
  /**
   * Present where the growth covers a real gap (past heal.tolerancesGrown's `gapFloor` mm and `errorRatio` x its
   * start): an error in severity, though the row is still trusted where `error` is false.
   */
  gap?: true;
}

/** An edge given a new curve through its vertices (lineOnVertices, curveFromFaces): its kind, how far the old curve
 * was off the edge's faces (mm, sampled) and the edge's tolerance that was past. */
export interface RebuiltEdge {
  edge: Row;
  kind: 'line' | 'circle';
  off: number;
  tolerance: number;
}

/** A coedge by its id and its edge's id. */
export interface CoedgeRef {
  /** The coedge's id. */
  coedge: number;
  /** Its edge's id. */
  edge: number;
}

/** A trace stopped: its coedge, the curve's parameter it stopped at, and why (TRACE_STOP's name). */
export interface StopRef extends CoedgeRef {
  /** The edge's curve's parameter where the trace stopped. */
  at: number;
  /** Why it stopped: TRACE_STOP's name for the reason (cad-brep). */
  stop: string;
}

/** A count of coedges or p-curves a fix changed, with the first few. */
interface Counted<E = CoedgeRef> {
  count: number;
  examples: E[];
}

/** Why a projection gave no p-curve: none made, several pieces, or one with no form in the model. */
export type ProjectionWhy = 'notMade' | 'severalPieces' | 'noModelForm';

/** Why a coedge's p-curve wasn't made or replaced (the edge's curve's projection or its image on a plane). */
export type PcurveWhy = ProjectionWhy | 'onAnotherRange' | 'notNearer'
  | 'not3d' | 'noMap' | 'lineSquare' | 'conicReversed' | 'noPointImage';

/** Why a trace gave no p-curve: its fit's projection, its fit's range, a stop, a fit short of the tolerance. */
export type TraceWhy = ProjectionWhy | 'onAnotherRange' | 'stopped' | 'fitShort' | { projection: string };

/** Why a face was left: loopSense's (a count of edges, or none alone) or sliverCollapse's. */
export type FaceLeftWhy =
  | { kind: 'edgesEach'; edges: number }
  | { kind: 'noEdgeAlone' }
  | { kind: 'itemNames' }
  | { kind: 'shellsOnlyFace' }
  | { kind: 'endsMerge' }
  | { kind: 'edgeMovedFar'; edge: number; length: number; moved: number }
  | { kind: 'crossesInUv'; face: number }
  | { kind: 'sidesNotEvaluated' }
  | { kind: 'sidesUvNotFound' }
  | { kind: 'surfaceNotEvaluated' }
  | { kind: 'surfaceFar'; distance: number };

/** Why finDrop left a fin: a root edge without a coincident pair, a pair apart by more than the tolerance (the
 * kept edge, the other, mm), an item naming a face, its shell emptied, a remaining edge's end moved too far. */
export type FinLeftWhy =
  | { kind: 'rootUnpaired'; edge: number }
  | { kind: 'rootApart'; edges: [number, number]; apart: number }
  | { kind: 'named'; face: number }
  | { kind: 'shellEmptied' }
  | { kind: 'edgeMovedFar'; edge: number; length: number; moved: number };

/** Why orientShells left a shell using an edge twice the same way. */
export type EdgeTwiceWhy = 'noTurning' | 'sharedFace';

/**
 * Why loopsReversed held a loop its topology picked: it and its face's clean loop already wind opposite ways in (u, v)
 * (`opposite`), one's area is within its rounding bound (`withinBound`), one winds a period (`winds`), or one couldn't
 * be read (`unread`: its uses don't chain or don't evaluate).
 */
export type LoopHeldWhy = 'opposite' | 'withinBound' | 'winds' | 'unread';

/** A loop loopsReversed held: its face, its clean partner, both signed (u, v) areas and the larger rounding bound. */
export interface LoopHeld {
  /** The loop's face. */
  face: Row;
  /** The loop held. */
  loop: Row;
  /** The clean loop of its face it was compared with. */
  partner: Row;
  /** The loop's signed (u, v) area (NaN where not read or winding a period). */
  area: number;
  /** Its partner's. */
  partnerArea: number;
  /** The larger of the two areas' rounding bounds (NaN where either wasn't read). */
  bound: number;
  /** Why it's held. */
  why: LoopHeldWhy;
}

/** Each healing code's data. */
export interface HealDiagnosticData {
  /**
   * loopsReversed: `loops` reversed, one loop of each of `faces` that alone used its edges as its neighbours do, the
   * faces' senses kept.
   */
  'heal.loopsReversed': { faces: Row[]; loops: Row[] };
  /**
   * loopsReversed: loops its topology picked (every edge used the same way as a neighbour uses it, another loop of
   * the face agreeing with its neighbours) left as they are, by their winding against that loop's.
   */
  'heal.loopsHeld': { loops: LoopHeld[] };
  /** orientShells: `faces` faces of `shells` turned to agree with their shells' other faces. */
  'heal.facesTurned': { faces: number; shells: Row[] };
  /** orientShells: a shell using an edge twice the same way, left as built. */
  'heal.edgeTwiceLeft': { shell: Row; why: EdgeTwiceWhy };
  /** orientShells: faces' senses flipped to their loops'. */
  'heal.sensesFlipped': { faces: Row[]; inClosed: number; inSheets: number };
  /** orientShells: faces whose loops run against their sense left as built, and why. */
  'heal.sensesLeft': { faces: Row[]; why: 'alone' | 'refused' | 'unconfirmed' | 'disputed' };
  /** orientShells: solids' shells facing the wrong way turned, each by what. */
  'heal.shellsTurned': { shells: { shell: Row; by: 'both' | 'volume' | 'side'; volume: number }[] };
  /** orientShells: a shell left as built, its exact volume and point classification disagreeing. */
  'heal.shellDisagrees': { shell: Row; volume: number; side: 'outside' | 'inside' };
  /**
   * orientShells: a shell oriented by one method alone, the other unsure: by the volume, point classification's why
   * (cad-oracle's OracleWhy); by point classification, the volume's (its ShellVolumeWhy); none where not known.
   */
  'heal.shellOrientedBy': { shell: Row; by: 'volume'; why?: OracleWhy }
    | { shell: Row; by: 'side'; why?: ShellVolumeWhy };
  /** orientShells: a shell facing the wrong way left as built, sharing faces with another. */
  'heal.shellShares': { shell: Row };
  /** pcurveTight: faces given p-curves fitted within `fit` mm, down to `tightest`. */
  'heal.tightCaught': { faces: Row[]; fit: number; tightest: number };
  /** pcurveTight: faces whose loops collapse even fitted within `fit` mm, left as they are. */
  'heal.tightLeft': { faces: Row[]; fit: number };
  /** strayPole: poles moved onto their neighbours' common point (`far`, `span`: the rule's limits). */
  'heal.strayPoles': { moves: { curve: Row; pole: number; out: number }[]; size: number; far: number; span: number };
  /** trimOvershoot: consecutive edges trimmed at their crossing; `dropped` uses' p-curves dropped. */
  'heal.trimOvershoot': { trimmed: { face: number; edges: [number, number]; vertex: number; moved: number;
    tails: [number, number]; tolBefore: number; tolAfter: number }[]; dropped: number };
  /**
   * cornerSplit: vertices split at the two crossings of their crossing faces' pairs (`faces` those two, then the two
   * joining faces the new edge runs in; `edges` each pair's two), the stretch between a new line edge; `dropped`
   * trimmed uses' p-curves dropped.
   */
  'heal.cornerSplit': { split: { vertex: number; faces: number[]; edges: number[]; moved: number[]; tails: number[];
    length: number; offFaces: number; tolerance: number; tolBefore: number; tolAfter: number[] }[]; dropped: number };
  /** looseSide: loose faces' loops reversed (by their neighbours' side, or against their sense), or left. */
  'heal.looseSide': { faces: Row[]; how: 'byNeighbours' | 'againstSense' | 'undecided' };
  /** vertexSplit: vertices whose uses meet apart, given vertices of their own. */
  'heal.vertexSplit': { split: { vertex: number; added: number; distance: number; tolerance: number;
    edges: number[] }[] };
  /** vertexOnEdge: edges split at another loop's vertex, and vertices of two loops merged. */
  'heal.vertexOnEdge': { touched: { kind: 'split' | 'merged'; face: number; other: number; vertex: number;
    gap: number }[]; pcurvesDropped: number };
  /** poleClose: faces closed through their pole by two lines. */
  'heal.poleClose': { closed: { face: number; edge: number; distances: [number, number]; offSurface: number[];
    tolerance: number }[] };
  /**
   * lineOnVertices: edges whose line lay off their faces given the line through their vertices; `off` how far the old
   * line was from the faces' surfaces (mm, sampled), `tolerance` the edge's it was past.
   */
  'heal.lineOnVertices': { edges: RebuiltEdge[] };
  /** curveFromFaces: edges whose curve lay off their faces given the line or circle the two faces meet in. */
  'heal.curveFromFaces': { edges: RebuiltEdge[] };
  /**
   * edgeSew: free edges sewn in pairs (`edge` kept, `other` sewn onto it, their widest gap and the tolerance it's
   * within); edges left with several candidates (`unsewn`), pairs left whose vertices would spread past their
   * tolerances (`apart`); sheet bodies joined (`body` kept, `bodies` joined into it), loose faces made bodies
   * (`made`, each body's faces); how many shells re-formed, how many of them closed, how many bodies made solids.
   */
  'heal.edgeSew': { sewn: { edge: number; other: number; gap: number; tolerance: number }[]; unsewn: number[];
    apart: [number, number][]; joined: { body: number; bodies: number[] }[]; made: number[][]; shells: number;
    closed: number; solids: number };
  /** surfaceFace: bare surfaces made faces over their natural bounds for edgeSew to sew (`surfaces` their ids, `faces`
   * the faces' ids, paired by index). */
  'heal.surfaceFace': { surfaces: number[]; faces: number[] };
  /** poleEdgeDrop: edges on a curve that is one point at a pole of their faces dropped, `vertices` merged, faces
   * `removed`. */
  'heal.poleEdgeDrop': { dropped: { edge: number; length: number }[]; vertices: number; removed: number[] };
  /** shortEdgeCollapse: edges shorter than the tolerance collapsed, `vertices` merged, faces `removed`. */
  'heal.shortEdgeCollapse': { collapsed: { edge: number; length: number }[]; vertices: number; removed: number[] };
  /** loopSense: faces settled by their neighbours: turned, or their loops reversed (`alone`: none to tell). */
  'heal.loopsSettled': { turned: Row[]; reversed: Row[]; alone: Row[] };
  /**
   * loopSense: faces left as built: their neighbours disagree, or none counts but every edge they share already runs
   * the other way from the neighbours'.
   */
  'heal.loopsLeft': { faces: Row[] };
  /**
   * loopSense: the face bounds stopped at their cap of `passes` while still settling faces; `faces` the ones beside
   * the last settled, which the next pass would have read (healing the result may settle them).
   */
  'heal.boundsCapped': { passes: number; faces: Row[] };
  /** loopSense: a face whose loops wound round its surface's period, an edge taken the other way. */
  'heal.loopWound': { face: number; winding: number; edge: number };
  /** loopSense or sliverCollapse: a face left, and why. */
  'heal.faceLeft': { fix: string; face: number; why: FaceLeftWhy };
  /** segmentJoin: a face's boundary segments joined. */
  'heal.segmentJoin': { face: number; loops: number; turned: number; moved: number; gap: number; tolerance: number };
  /** sliverCollapse: a sliver face removed; `grown` its kept side's tolerance, null where not grown. */
  'heal.sliverRemoved': { face: number; length: number; width: number; tolerance: number; sides: [number, number];
    ends: number[]; moved: number; grown: number | null };
  /**
   * flatPieceDrop: a shell's detached closed piece dropped, every face of it on an opposite face of it within the
   * part's tolerance and no volume: its faces (ids), area (mm^2), signed volume (mm^3), the tolerance.
   */
  'heal.flatPieceDropped': { faces: number[]; area: number; volume: number; tolerance: number };
  /**
   * finDrop: a fin's two faces removed (the first's root edges kept), the root's edge pairs merged (kept, merged),
   * faces left with only edges run there and back removed with it (`bands`), the root's widest gap and the farthest
   * an edge's end moved (mm), the tolerance.
   */
  'heal.finDropped': { faces: [number, number]; root: [number, number][]; bands: number[]; width: number;
    moved: number; tolerance: number };
  /** finDrop: a fin left, and why. */
  'heal.finLeft': { faces: [number, number]; why: FinLeftWhy };
  /** coincidentEdges: stretches of consecutive edges merged; `part` the part's tolerance. */
  'heal.coincidentEdges': { merged: { face: number; edges: [number, number]; length: number; distance: number;
    tolerance: number; grown: number | null; onImages: boolean }[]; removed: number[]; pcurvesDropped: number;
    part: number };
  /** edgeTolerance: coedges' curves traced, given the trace's p-curve; `grown` of them with tolerances grown. */
  'heal.tracesKept': Counted & { grown: number; worst: number };
  /** edgeTolerance: coedges' curves traced, left without a p-curve. */
  'heal.tracesBare': Counted & { why: TraceWhy };
  /** edgeTolerance: traces stopped before their curves' ends. */
  'heal.tracesStopped': Counted<StopRef>;
  /** A pcurveMissing fix: p-curves made by projecting their edges' curves. */
  'heal.pcurvesMade': Counted & { fix: string; worst: number };
  /** A pcurveMissing fix: coedges left without a p-curve. */
  'heal.pcurvesNotMade': Counted & { fix: string; why: PcurveWhy };
  /** pcurveMissingOnPlane: p-curves made on planes. */
  'heal.pcurvesOnPlane': Counted & { worst: number };
  /** pcurveMissingOnPlane: coedges on planes left without a p-curve. */
  'heal.pcurvesNotOnPlane': Counted & { why: PcurveWhy };
  /** pcurveReparam: p-curves given their edges' curves' parameter. */
  'heal.pcurvesReparam': Counted;
  /** pcurveReparam: p-curves' edges' ranges put on their domains. */
  'heal.pcurvesToRange': Counted;
  /** pcurveReparam: p-curves of another kind not reparameterized, replaced where they can be. */
  'heal.pcurvesReparamKind': Counted;
  /** Written p-curves left past a side of their surfaces' domains. */
  'heal.pcurvesUndecided': Counted;
  /** A fix's p-curves put on their surfaces' domains. */
  'heal.pcurvesOnDomain': Counted & { fix: string; past: number; moved: number };
  /** pcurveReplace: p-curves replaced by projections, `dropped` on planes; `examples` of both. */
  'heal.pcurvesReplaced': { replaced: number; dropped: number; worstGiven: number; worstNew: number;
    examples: CoedgeRef[] };
  /** pcurveReplace: p-curves off their edges' curves kept. */
  'heal.pcurvesKept': Counted & { why: PcurveWhy };
  /** pcurveReplace: p-curves off their edges' curves by at most `small` mm kept. */
  'heal.pcurvesKeptSmall': Counted & { small: number; why: PcurveWhy };
  /**
   * Tolerances grown within `within` mm (none an error), each to `factor` times what's measured (each growth's
   * `startFrom`: `own`, its stated tolerance; `part`, the part's, its stated one below it; `none`, the part's, none
   * stated); `afterTopology`, where the ends were measured again after the topology fixes.
   */
  'heal.tolerancesGrownSmall': { growths: HealGrowth[]; within: number; factor: number; growers: string[];
    afterTopology?: boolean };
  /**
   * Tolerances grown past that (`errorRatio`, `sizeShare`, `size`: the rule an error is past; `gapFloor` and
   * `errorRatio`: the rule a growth covering a real gap is past, an error too).
   */
  'heal.tolerancesGrown': { growths: HealGrowth[]; factor: number; errorRatio: number; sizeShare: number;
    size: number; gapFloor: number; growers: string[]; afterTopology?: boolean };
  /**
   * Healing a part threw (`error` its words; `pool` a worker pool's code for it, `job` the pool's job), or its job ran
   * out of time (`timeoutMs`; `cpu`: of CPU time; `last`: where it was said to be): the model as imported.
   */
  'heal.failed': { error: string; pool?: PoolErrorCode; job?: string }
    | { timeoutMs: number; cpu: boolean; last?: string };
}

type HealCode = keyof HealDiagnosticData;

const pl = (n: number, one: string, many: string) => (n === 1 ? one : many);
const counted = (n: number, one: string, many: string) => `${n} ${pl(n, one, many)}`;
const ref = (r: Row) => (r.id ? `#${r.id}` : `row ${r.row}`);
const idOr = (x: number) => (x ? `#${x}` : 'one without an id');
const p3 = (x: number) => x.toPrecision(3), p2 = (x: number) => x.toPrecision(2);
/** The first ten, then ", ..." where there are more. */
const tenOf = (rs: readonly Row[]) => `${rs.slice(0, 10).map(ref).join(', ')}${rs.length > 10 ? ', ...' : ''}`;
/** "edge #5", or "edge without an id" for a row without one. */
const kindId = (kind: string, id: number) => (id ? `${kind} #${id}` : `${kind} without an id`);
const coedgeOf = (x: CoedgeRef) => `${kindId('coedge', x.coedge)} (${kindId('edge', x.edge)})`;
/** Rebuilt edges, the first five with how far each old curve was off, then how many more. */
const rebuiltList = (edges: readonly RebuiltEdge[]) => `${edges.slice(0, 5).map((x) => `${ref(x.edge)} (a ${x.kind}, `
  + `${p2(x.off)} mm off at a tolerance of ${p2(x.tolerance)} mm)`).join(', ')}${edges.length > 5
  ? `; ${edges.length - 5} more` : ''}`;
/** The examples, then how many more. */
const said = <E>(c: Counted<E>, word: (x: E) => string = coedgeOf as never) => `${c.examples.map(word).join(', ')}${
  c.count > c.examples.length ? `, ${c.count - c.examples.length} more` : ''}`;
const PCURVE_WHY: Record<PcurveWhy | 'stopped' | 'fitShort', string> = { notMade: 'not made',
  severalPieces: 'several pieces', noModelForm: 'no model form', onAnotherRange: 'on another range',
  notNearer: 'not nearer', not3d: 'not a 3D curve', noMap: 'no map given', lineSquare: 'a line square to the plane',
  conicReversed: 'a conic turning the other way in (u, v)',
  noPointImage: 'a kind with no point-by-point image (trimmed, composite, offset)', stopped: 'stopped',
  fitShort: 'its fit short of the tolerance' };
const traceWhy = (w: TraceWhy) => typeof w === 'string' ? PCURVE_WHY[w] : `projection ${w.projection}`;
const LOOP_HELD: Record<LoopHeldWhy, string> = { opposite: 'the two wind opposite ways already',
  withinBound: 'an area within its rounding', winds: 'a loop winding a period', unread: 'a loop not read' };
const heldOne = (x: LoopHeld) => `${ref(x.face)} (loop ${ref(x.loop)} ${p3(x.area)} against ${ref(x.partner)} `
  + `${p3(x.partnerArea)}, within ${x.bound.toExponential(1)}: ${LOOP_HELD[x.why]})`;
const EDGE_TWICE: Record<EdgeTwiceWhy, string> = { noTurning: 'no turning of its faces uses every edge once each way',
  sharedFace: 'a face to turn is another shell\'s too' };
/** A face left's reason in words. */
function faceLeftWhy(w: FaceLeftWhy): string {
  switch (w.kind) {
    case 'edgesEach': return `${w.edges} edges each make it bound a region taken the other way`;
    case 'noEdgeAlone': return 'no edge of it alone on a closed curve makes it bound a region taken the other way';
    case 'itemNames': return 'an item names it';
    case 'shellsOnlyFace': return 'its shell\'s only face';
    case 'endsMerge': return 'its ends would merge into one vertex';
    case 'edgeMovedFar': return `an edge at it (${idOr(w.edge)}, ${p2(w.length)} mm) would have its end moved `
      + `${p2(w.moved)} mm`;
    case 'crossesInUv': return `${kindId('face', w.face)} would cross itself in (u, v)`;
    case 'sidesNotEvaluated': return 'its sides\' points not evaluated';
    case 'sidesUvNotFound': return 'its sides\' (u, v) not found';
    case 'surfaceNotEvaluated': return 'its surface between the sides not evaluated';
    case 'surfaceFar': return `its surface ${p2(w.distance)} mm from its sides between them`;
  }
}
/** A fin left's reason in words. */
function finLeftWhy(w: FinLeftWhy): string {
  switch (w.kind) {
    case 'rootUnpaired': return `its root's edge ${idOr(w.edge)} has no coincident edge of the other face`;
    case 'rootApart': return `its root's edges ${idOr(w.edges[0])} and ${idOr(w.edges[1])} lie ${p2(w.apart)} mm `
      + 'apart, past the tolerance';
    case 'named': return `an item names ${kindId('face', w.face)}`;
    case 'shellEmptied': return 'it would leave its shell with no faces';
    case 'edgeMovedFar': return `an edge at its root (${idOr(w.edge)}, ${p2(w.length)} mm) would have its end moved `
      + `${p2(w.moved)} mm`;
  }
}
/** A tolerance in a growth's message. */
const gmm = (x: number) => `${x >= 1e-3 ? x.toPrecision(3) : x.toExponential(2)} mm`;
const what = (g: HealGrowth) => kindId(g.kind, g.id);
const ratio = (g: HealGrowth) => g.grown / g.start;

/** "2 edges and 1 vertex (edgeTolerance 2 edges, vertexTolerance 1 vertex)": the growths counted, by fix. */
function grownCounted(xs: readonly HealGrowth[], growers: readonly string[]): string {
  const counts = (ys: readonly HealGrowth[]) => {
    const e = ys.filter((y) => y.kind === 'edge').length, v = ys.length - e;
    return [e ? counted(e, 'edge', 'edges') : '', v ? counted(v, 'vertex', 'vertices') : ''].filter(Boolean)
      .join(' and ');
  };
  const fixes = growers.map((f) => [f, xs.filter((x) => x.fixes.includes(f))] as const).filter(([, ys]) => ys.length)
    .map(([f, ys]) => `${f} ${counts(ys)}`).join(', ');
  return `${counts(xs)} (${fixes})`;
}

const AFTER = 'after the topology fixes: ';
const SENSES_LEFT = {
  alone: 'loops run against their sense left as built (no neighbour to tell which is right)',
  refused: 'loops\' signed sum runs against their sense left as built (their winding in 3D runs with it)',
  unconfirmed: 'loops\' signed sum runs against their sense left as built (their winding in 3D can\'t confirm it)',
  disputed: 'loops run against their sense left as built (a neighbour uses a shared edge the same way)',
} as const;
const SHELL_BY = { both: 'its exact volume and point classification', volume: 'its exact volume',
  side: 'point classification' } as const;

/** Each healing code's message from its data. */
export const HEAL_MESSAGES: { [C in HealCode]: (data: HealDiagnosticData[C]) => string } = {
  'heal.loopsReversed': ({ faces, loops }) => `loopsReversed: ${counted(loops.length, 'loop', 'loops')} of `
    + `${counted(faces.length, 'face', 'faces')} reversed (every edge of it used the same way as a neighbour uses it, `
    + `another loop of its face agreeing with its neighbours and winding the same way in (u, v); the senses kept): `
    + `${tenOf(faces)}`,
  'heal.loopsHeld': ({ loops }) => `loopsReversed: ${counted(loops.length, 'loop', 'loops')} used the same way as `
    + `a neighbour uses it held (another loop of its face agreeing with its neighbours, but not winding the same way): `
    + `${loops.slice(0, 10).map(heldOne).join(', ')}${loops.length > 10 ? ', ...' : ''}`,
  'heal.facesTurned': ({ faces, shells }) => `orientShells: ${counted(faces, 'face', 'faces')} of `
    + `${counted(shells.length, 'shell', 'shells')} turned to agree with their shells' other faces (an edge used twice `
    + `the same way): ${tenOf(shells)}`,
  'heal.edgeTwiceLeft': ({ shell, why }) => `orientShells: shell ${ref(shell)} uses an edge twice the same way, left `
    + `as built: ${EDGE_TWICE[why]}`,
  'heal.sensesFlipped': ({ faces, inClosed, inSheets }) => `orientShells: ${counted(faces.length, 'face\'s',
    'faces\'')} sense flipped to their loops' (the loops ran against it, the neighbours agreeing with the loops; `
    + `${inClosed} in closed shells, ${inSheets} in sheets): ${tenOf(faces)}`,
  'heal.sensesLeft': ({ faces, why }) => `orientShells: ${counted(faces.length, 'face', 'faces')} whose `
    + `${SENSES_LEFT[why]}: ${tenOf(faces)}`,
  'heal.shellsTurned': ({ shells }) => `orientShells: ${counted(shells.length, 'shell', 'shells')} of solids facing `
    + `the wrong way turned (${shells.slice(0, 10).map((x) => `${ref(x.shell)}: by ${SHELL_BY[x.by]}${x.by !== 'side'
      ? `, volume ${x.volume.toPrecision(6)}` : ''}`).join('; ')}${shells.length > 10 ? '; ...' : ''})`,
  'heal.shellDisagrees': ({ shell, volume, side }) => `orientShells: shell ${ref(shell)} left as built: its exact `
    + `volume (${volume.toPrecision(6)}) and point classification (${side}) disagree on which way it faces`,
  'heal.shellOrientedBy': (x) => `orientShells: shell ${ref(x.shell)} oriented by ${x.by === 'volume'
    ? `its exact volume alone (point classification unsure: ${x.why ? ORACLE_WHY_WORDS[x.why] : 'unknown'})`
    : `point classification alone (its exact volume unsure: ${x.why ? shellVolumeWhyWords(x.why) : 'unknown'})`}`,
  'heal.shellShares': ({ shell }) => `orientShells: shell ${ref(shell)} faces the wrong way but shares faces with `
    + 'another shell: left as built',
  'heal.tightCaught': ({ faces, fit, tightest }) => `pcurveTight: ${counted(faces.length, 'face', 'faces')} whose bare `
    + 'uses\' projections at the face API\'s tolerance bound almost nothing in (u, v) where their exact feet bound a '
    + `region given p-curves fitted within ${fit} mm${tightest < fit ? `, down to ${p2(tightest)} mm where that `
      + 'collapses them too' : ''}: ${tenOf(faces)}`,
  'heal.tightLeft': ({ faces, fit }) => `pcurveTight: ${counted(faces.length, 'face', 'faces')} whose bare uses' `
    + `projections collapse their loop in (u, v) even fitted within ${fit} mm left as they are: ${tenOf(faces)}`,
  'heal.strayPoles': ({ moves, size, far, span }) => {
    const n = moves.length, curves = new Set(moves.map((m) => m.curve.row)).size;
    const most = moves.reduce((x, m) => Math.max(x, m.out), -Infinity);
    const ex = moves.slice(0, 5).map((m) => `curve ${ref(m.curve)} pole ${m.pole} (${p3(m.out)} mm out)`);
    return `strayPole: ${n} poles of ${curves} curves moved onto their neighbours' common point (each over ${far} x `
      + `the part's size of ${p3(size)} mm outside it, acting on under ${span} of its curve's knot range; up to `
      + `${p3(most)} mm out): ${ex.join(', ')}${n > ex.length ? `, ${n - ex.length} `
        + 'more' : ''}`;
  },
  'heal.trimOvershoot': ({ trimmed, dropped }) => {
    const n = trimmed.length, most = trimmed.reduce((a, t) => Math.max(a, t.moved), -Infinity);
    const ex = trimmed.slice(0, 5).map((t) => `${kindId('face', t.face)}'s ${idOr(t.edges[0])} and `
      + `${idOr(t.edges[1])} at ${idOr(t.vertex)} `
      + `(moved ${p3(t.moved)} mm, tails ${p2(t.tails[0])} and ${p2(t.tails[1])}, tolerance ${p3(t.tolBefore)} -> `
      + `${p3(t.tolAfter)})`);
    return `trimOvershoot: ${counted(n, 'pair', 'pairs')} of consecutive edges crossing near their vertex trimmed at `
      + `the crossing, the vertex moved there, up to ${p3(most)} mm (${ex.join('; ')}${n > ex.length ? `; `
        + `${n - ex.length} more` : ''})${dropped ? `; ${dropped} trimmed uses' p-curves dropped (not at their edge's `
        + 'parameter and not trimmable)' : ''}`;
  },
  'heal.cornerSplit': ({ split, dropped }) => {
    const n = split.length;
    const ex = split.slice(0, 5).map((x) => `${idOr(x.vertex)} between ${kindId('face', x.faces[0] ?? 0)} and `
      + `${kindId('face', x.faces[1] ?? 0)} (corners ${p3(x.moved[0] ?? NaN)} and ${p3(x.moved[1] ?? NaN)} mm from `
      + `it, a new edge ${p3(x.length)} mm long in ${kindId('face', x.faces[2] ?? 0)} and `
      + `${kindId('face', x.faces[3] ?? 0)}, tolerance ${p2(x.tolerance)})`);
    return `cornerSplit: ${counted(n, 'vertex', 'vertices')} standing for two corners split at them, the edges `
      + `crossing there trimmed and the stretch between made a new edge (${ex.join('; ')}${n > ex.length ? `; `
        + `${n - ex.length} more` : ''})${dropped ? `; ${dropped} trimmed uses' p-curves dropped (not at their `
        + `edge's parameter and not trimmable)` : ''}`;
  },
  'heal.looseSide': ({ faces, how }) => {
    const n = faces.length, loose = `looseSide: ${n} loose ${pl(n, 'face', 'faces')} on `;
    switch (how) {
      case 'byNeighbours': return `${loose}spheres or tori whose one loop ran the other way from the side their `
        + `neighbours say (Part 42 puts a face to its loop's left) given that side, ${pl(n, 'its loop',
          'their loops')} reversed: ${tenOf(faces)}`;
      case 'againstSense': return `${loose}surfaces not closed both ways whose loops ran against ${pl(n, 'its',
        'their')} sense (the region they bound the only bounded one there) given that region, ${pl(n, 'its loops',
        'their loops')} reversed: ${tenOf(faces)}`;
      case 'undecided': return `${loose}spheres or tori with one loop left on the side ${pl(n, 'its loop says',
        'their loops say')} (no neighbour with a region of its own decides): ${tenOf(faces)}`;
    }
  },
  'heal.vertexSplit': ({ split }) => {
    const n = split.length;
    const ex = split.slice(0, 5).map((s) => `${idOr(s.vertex)} (${s.added === 1 ? 'a vertex' : `${s.added} vertices`} `
      + `${p3(s.distance)} mm from it at a tolerance of ${p3(s.tolerance)}, for ${s.edges.map(idOr).join(', ')})`);
    return `vertexSplit: ${counted(n, 'vertex', 'vertices')} whose uses meet at points apart, each given a vertex of `
      + `its own: ${ex.join('; ')}${n > 5 ? `; ${n - 5} more` : ''}`;
  },
  'heal.vertexOnEdge': ({ touched, pcurvesDropped }) => {
    const split = touched.filter((t) => t.kind === 'split'), merged = touched.filter((t) => t.kind === 'merged');
    const list = (xs: typeof touched, say: (t: (typeof touched)[number]) => string) => `${xs.slice(0, 5)
      .map((t) => `${kindId('face', t.face)}'s ${say(t)} (${p2(t.gap)} mm)`).join('; ')}${xs.length > 5
        ? `; ${xs.length - 5} `
        + 'more' : ''}`;
    const parts: string[] = [];
    if (split.length) parts.push(`${counted(split.length, 'edge', 'edges')} split at a vertex of another loop of the `
      + `face lying on it (${list(split, (t) => `${idOr(t.other)} at ${idOr(t.vertex)}`)})`);
    if (merged.length) parts.push(`${counted(merged.length, 'pair', 'pairs')} of vertices of two loops of a face at `
      + `one point merged (${list(merged, (t) => `${idOr(t.other)} into ${idOr(t.vertex)}`)})`);
    return `vertexOnEdge: loops of one face meeting at a point to rounding made to share a vertex there: `
      + `${parts.join('; ')}${pcurvesDropped ? `; ${pcurvesDropped} split uses' p-curves dropped (not at their edge's `
        + 'parameter)' : ''}`;
  },
  'heal.poleClose': ({ closed }) => {
    const n = closed.length;
    const list = closed.slice(0, 5).map((c) => `${kindId('face', c.face)} (${kindId('edge', c.edge)}, its ends `
      + `${p2(c.distances[0])} and `
      + `${p2(c.distances[1])} mm from the pole, the lines at most ${p2(Math.max(...c.offSurface))} mm off the `
      + `surface, at a tolerance of ${p2(c.tolerance)} mm)`).join('; ');
    return `poleClose: ${counted(n, 'face', 'faces')} whose one loop was left open at a pole closed through it by `
      + `two lines: ${list}${n > 5 ? `; ${n - 5} more` : ''}`;
  },
  'heal.lineOnVertices': ({ edges }) => `lineOnVertices: ${counted(edges.length, 'edge', 'edges')} whose line lay `
    + `off its faces while its vertices lay on them given the line through its vertices: ${rebuiltList(edges)}`,
  'heal.curveFromFaces': ({ edges }) => `curveFromFaces: ${counted(edges.length, 'edge', 'edges')} whose curve lay `
    + `off its faces while its vertices lay on them given the curve its two faces meet in: ${rebuiltList(edges)}`,
  'heal.edgeSew': ({ sewn, unsewn, apart, joined, made, shells, closed, solids }) => {
    const widest = sewn.reduce((a, x) => Math.max(a, x.gap), 0);
    const ids = (xs: readonly number[]) => `${xs.slice(0, 10).map(idOr).join(', ')}${xs.length > 10 ? ', ...' : ''}`;
    const into = joined.reduce((a, x) => a + x.bodies.length, 0);
    return `edgeSew: ${counted(sewn.length, 'pair', 'pairs')} of free edges sewn (the widest gap ${p2(widest)} mm)`
      + (into ? `, ${counted(into, 'sheet body', 'sheet bodies')} joined into ${joined.length}` : '')
      + (made.length ? `, ${counted(made.length, 'body', 'bodies')} made of loose faces` : '')
      + `; ${counted(shells, 'shell', 'shells')} re-formed, ${closed} closed, ${counted(solids, 'body', 'bodies')} `
      + 'made solids'
      + (unsewn.length ? `; ${counted(unsewn.length, 'edge', 'edges')} left with several candidates: ${ids(unsewn)}`
        : '')
      + (apart.length ? `; ${counted(apart.length, 'pair', 'pairs')} left whose vertices would spread past their `
        + `tolerances: ${ids(apart.map((x) => x[0]))}` : '');
  },
  'heal.surfaceFace': ({ surfaces, faces }) => `surfaceFace: ${counted(surfaces.length, 'bare surface',
    'bare surfaces')} made faces over their natural bounds, to be sewn: ${surfaces.slice(0, 10).map((s, k) => `${idOr(s)} as `
    + `${idOr(faces[k]!)}`).join(', ')}${surfaces.length > 10 ? ', ...' : ''}`,
  'heal.poleEdgeDrop': ({ dropped, vertices, removed }) => {
    const n = dropped.length, list = dropped.slice(0, 10).map((c) => `${idOr(c.edge)} (${p2(c.length)} mm)`).join(', ');
    const faces = removed.length ? `; ${counted(removed.length, 'face', 'faces')} left with no area removed: `
      + `${removed.slice(0, 10).map(idOr).join(', ')}${removed.length > 10 ? ', ...' : ''}` : '';
    return `poleEdgeDrop: ${counted(n, 'edge', 'edges')} on a curve that is one point at a pole of `
      + `${pl(n, 'its', 'their')} faces dropped, ${counted(vertices, 'vertex', 'vertices')} merged: ${list}${n > 10
        ? `; ${n - 10} more` : ''}${faces}`;
  },
  'heal.shortEdgeCollapse': ({ collapsed, vertices, removed }) => {
    const n = collapsed.length, longest = collapsed.reduce((a, c) => Math.max(a, c.length), -Infinity);
    const list = collapsed.slice(0, 10).map((c) => `${idOr(c.edge)} (${p2(c.length)} mm)`).join(', ');
    const faces = removed.length ? `; ${counted(removed.length, 'face', 'faces')} left with no area removed: `
      + `${removed.slice(0, 10).map(idOr).join(', ')}${removed.length > 10 ? ', ...' : ''}` : '';
    return `shortEdgeCollapse: ${counted(n, 'edge', 'edges')} shorter than the tolerance collapsed, `
      + `${counted(vertices, 'vertex', 'vertices')} merged, the longest ${p2(longest)} mm: ${list}${n > 10
        ? `; ${n - 10} more` : ''}${faces}`;
  },
  'heal.loopsSettled': ({ turned, reversed, alone }) => {
    const n = turned.length + reversed.length;
    return `loopSense: ${counted(n, 'face', 'faces')} whose loops ran against ${pl(n, 'its', 'their')} sense (a seam `
      + `use's side or a jump along a pole line, cad-geom's loopSense) settled by ${pl(n, 'its', 'their')} neighbours`
      + (turned.length ? `; turned, the loops agreeing with the neighbours': ${tenOf(turned)}` : '')
      + (reversed.length ? `; loops reversed, the sense kept (the neighbours agreeing with it${alone.length
        ? `, or none to tell: ${tenOf(alone)}` : ''}): ${tenOf(reversed)}` : '');
  },
  'heal.loopsLeft': ({ faces }) => `loopSense: ${counted(faces.length, 'face', 'faces')} whose loops run against `
    + `${pl(faces.length, 'its', 'their')} sense left as built (the neighbours disagree, or none can say and `
    + `the shared edges agree): ${tenOf(faces)}`,
  'heal.boundsCapped': ({ passes, faces }) => `loopSense: still settling faces against their sense after `
    + `${counted(passes, 'pass', 'passes')}, stopped; ${counted(faces.length, 'face', 'faces')} beside the last `
    + `settled not read again, which healing the result may settle: ${tenOf(faces)}`,
  'heal.loopWound': ({ face, winding, edge }) => `loopSense: face ${idOr(face)}'s loops wound ${winding.toFixed(2)} `
    + `times round its surface's period, bounding no region: edge ${idOr(edge)} taken the other way round its curve`,
  'heal.faceLeft': ({ fix, face, why }) => `${fix}: face ${idOr(face)} left (${faceLeftWhy(why)})`,
  'heal.segmentJoin': ({ face, loops, turned, moved, gap, tolerance }) => `segmentJoin: face ${idOr(face)}'s boundary `
    + `segments joined in the order and senses they meet in (${counted(loops, 'loop', 'loops')}, `
    + `${counted(turned, 'use', 'uses')} turned, ${moved} moved; the widest join ${p2(gap)} mm, within `
    + `${p2(tolerance)})`,
  'heal.sliverRemoved': (s) => `sliverCollapse: face ${idOr(s.face)} removed (${p3(s.length)} mm long, `
    + `${p2(s.width)} mm wide at most, its tolerance ${p2(s.tolerance)} mm): edge ${idOr(s.sides[1])} made `
    + `${idOr(s.sides[0])}, ${s.ends.length ? `${s.ends.map(idOr).join(', ')} collapsed` : 'no ends'}; edges' ends `
    + `moved up to ${p2(s.moved)} mm${s.grown !== null && Number.isFinite(s.grown) ? `, ${idOr(s.sides[0])}'s `
      + `tolerance grown to ${p3(s.grown)} mm` : ''}`,
  'heal.flatPieceDropped': ({ faces, area, volume, tolerance }) => `flatPieceDrop: a detached piece of a shell `
    + `whose faces lie on each other, facing opposite ways, within the tolerance (${p2(tolerance)} mm), enclosing no `
    + `volume (${p2(Math.abs(volume))} mm^3 over ${p3(area)} mm^2), dropped: ${counted(faces.length, 'face', 'faces')} `
    + `(${faces.slice(0, 10).map(idOr).join(', ')}${faces.length > 10 ? `, ${faces.length - 10} more` : ''})`,
  'heal.finDropped': ({ faces, root, bands, width, moved, tolerance }) => `finDrop: a fin of faces ${idOr(faces[0])} `
    + `and ${idOr(faces[1])}, lying on each other within the tolerance (${p2(tolerance)} mm), dropped; its root's `
    + `${counted(root.length, 'edge pair', 'edge pairs')} merged (up to ${p2(width)} mm apart, edges' ends moved up `
    + `to ${p2(moved)} mm)${bands.length ? `, ${counted(bands.length, 'band face', 'band faces')} removed with it `
      + `(${bands.slice(0, 10).map(idOr).join(', ')}${bands.length > 10 ? `, ${bands.length - 10} more` : ''})` : ''}`,
  'heal.finLeft': ({ faces, why }) => `finDrop: a fin of faces ${idOr(faces[0])} and ${idOr(faces[1])} left: `
    + finLeftWhy(why),
  'heal.coincidentEdges': ({ merged, removed, pcurvesDropped, part }) => {
    const n = merged.length, longest = merged.reduce((a, m) => Math.max(a, m.length), -Infinity);
    const grown = merged.flatMap((m) => (m.grown !== null && Number.isFinite(m.grown) ? [m.grown] : []));
    const ex = merged.slice(0, 5).map((m) => `${kindId('face', m.face)}'s ${idOr(m.edges[0])} and ${idOr(m.edges[1])} `
      + `(${p3(m.length)} `
      + `mm, within ${p2(m.distance)} of ${p2(m.tolerance)})`);
    const images = merged.filter((m) => m.onImages).length;
    return `coincidentEdges: ${counted(n, 'stretch', 'stretches')} of consecutive edges within their tolerance of `
      + `each other merged, up to ${p3(longest)} mm long (${ex.join('; ')}${n > ex.length ? `; ${n - ex.length} more`
        : ''})`
      + (images ? `; ${images} of them by their images on the face retracing each other (the curves apart)` : '')
      + (grown.length ? `; ${grown.length} merged ${pl(grown.length, 'edge\'s', 'edges\'')} tolerance grown, up to `
        + `${p3(grown.reduce((a, b) => Math.max(a, b), 0))} mm (the part's ${p3(part)})` : '')
      + (removed.length ? `; ${counted(removed.length, 'face', 'faces')} left with no area removed: `
        + `${removed.slice(0, 10).map(idOr).join(', ')}${removed.length > 10 ? ', ...' : ''}` : '')
      + (pcurvesDropped ? `; ${pcurvesDropped} split uses' p-curves dropped (not at their edge's parameter)` : '');
  },
  'heal.tracesKept': (c) => `edgeTolerance: ${c.count} coedges' curves traced onto their surfaces (the grid not `
    + `bounding them within the tolerance) given the trace's p-curve, ${c.grown} of them with their edges' tolerances `
    + `grown to cover it (up to ${p3(c.worst)} mm): ${said(c)}`,
  'heal.tracesBare': (c) => `edgeTolerance: ${c.count} coedges' curves traced onto their surfaces left without a `
    + `p-curve (${traceWhy(c.why)}): ${said(c)}`,
  'heal.tracesStopped': (c) => `edgeTolerance: ${c.count} traces stopped before their curves' ends: ${said(c, (x) =>
    `${coedgeOf(x)} at t = ${x.at.toPrecision(6)} (${x.stop})`)}`,
  'heal.pcurvesMade': (c) => `${c.fix}: ${c.count} p-curves made by projecting their edges' curves (off by up to `
    + `${p3(c.worst)} mm): ${said(c)}`,
  'heal.pcurvesNotMade': (c) => `${c.fix}: ${c.count} coedges left without a p-curve (the projection `
    + `${PCURVE_WHY[c.why]}): `
    + said(c),
  'heal.pcurvesOnPlane': (c) => `pcurveMissingOnPlane: ${c.count} p-curves made on planes, their edges' curves' `
    + `images by the planes' maps (the curves off their planes by up to ${p3(c.worst)} mm): ${said(c)}`,
  'heal.pcurvesNotOnPlane': (c) => `pcurveMissingOnPlane: ${c.count} coedges on planes left without a p-curve `
    + `(${PCURVE_WHY[c.why]}): ${said(c)}`,
  'heal.pcurvesReparam': (c) => `pcurveReparam: ${c.count} p-curves given their edges' curves' parameter (theirs an `
    + `affine function of it): ${said(c)}`,
  'heal.pcurvesToRange': (c) => `pcurveReparam: ${c.count} p-curves' edges' ranges put on their domains `
    + `(apart from them by rounding): ${said(c)}`,
  'heal.pcurvesReparamKind': (c) => `pcurveReparam: ${c.count} p-curves parameterized as an affine function of their `
    + 'edges\' curves not reparameterized (a kind other than a line or B-spline), so replaced where they can be: '
    + said(c),
  'heal.pcurvesUndecided': (c) => `${c.count} written p-curves left past a side of their surfaces' domains (whether `
    + `the surface closes there not evaluated): ${said(c)}`,
  'heal.pcurvesOnDomain': (c) => `${c.fix}: ${c.count} of its p-curves put on their surfaces' domains (poles past a `
    + `side by up to ${p3(c.past)} in (u, v), moving them up to ${p3(c.moved)} mm, which their edges' tolerances `
    + `cover): ${said(c)}`,
  'heal.pcurvesReplaced': (c) => `pcurveReplace: ${c.replaced} p-curves replaced by their edges' curves projected, `
    + `${c.dropped} on planes dropped (the projection nearer: the given ones up to ${p3(c.worstGiven)} mm off, the `
    + `projections up to ${p3(c.worstNew)} mm): ${c.examples.map(coedgeOf).join(', ')}`,
  'heal.pcurvesKept': (c) => `pcurveReplace: ${c.count} p-curves off their edges' curves kept (the projection `
    + `${PCURVE_WHY[c.why]}): ${said(c)}`,
  'heal.pcurvesKeptSmall': (c) => `pcurveReplace: ${c.count} p-curves off their edges' curves by at most `
    + `${p3(c.small)} mm kept (the projection ${PCURVE_WHY[c.why]}): ${said(c)}`,
  'heal.tolerancesGrownSmall': ({ growths, within, factor, growers, afterTopology }) => {
    const top = growths.reduce((a, b) => (b.grown > a.grown ? b : a));
    return `${afterTopology ? AFTER : ''}tolerances grown within ${gmm(within)}: ${grownCounted(growths, growers)}, `
      + `each to ${factor} times what's measured; the largest ${gmm(top.grown)} (${what(top)}, from ${gmm(top.start)})`;
  },
  'heal.tolerancesGrown': ({ growths, factor, errorRatio, sizeShare, size, gapFloor, growers, afterTopology }) => {
    const errors = growths.filter((x) => x.error), gaps = growths.filter((x) => x.gap);
    const gap = gaps.length ? gaps.reduce((a, b) => (b.grown > a.grown ? b : a)) : undefined;
    // The worst: the error with the largest ratio where there's one, else the largest ratio.
    const worst = (errors.length ? errors : growths).reduce((a, b) => (ratio(b) > ratio(a) ? b : a));
    const most = growths.reduce((a, b) => (b.grown - b.start > a.grown - a.start ? b : a));
    return `${afterTopology ? AFTER : ''}tolerances grown: ${grownCounted(growths, growers)}, each to ${factor} `
      + `times what's measured; `
      + `${errors.length ? `${counted(errors.length, 'error', 'errors')} (past ${errorRatio} x its starting tolerance `
        + `and ${sizeShare} x the part's size of ${gmm(size)}), the worst` : 'the largest'} `
      + `${ratio(worst).toPrecision(3)} x its starting tolerance (${what(worst)}: ${gmm(worst.start)} to `
      + `${gmm(worst.grown)}); the largest growth ${gmm(most.grown - most.start)} (${what(most)})`
      + (gap ? `; ${counted(gaps.length, 'covers', 'cover')} a gap (past ${gmm(gapFloor)} and ${errorRatio} x its `
        + `starting tolerance), the largest ${gmm(gap.grown)} (${what(gap)})` : '');
  },
  'heal.failed': (x) => `${'error' in x ? `healing failed (${x.error})` : `healing timed out after ${x.timeoutMs} ms`
    + `${x.cpu ? ' of CPU time' : ''}${x.last !== undefined ? ` (last: ${x.last})` : ''}`}: the model as imported`,
};

/** The fix each healing code is said by, where it's always the same one. */
const HEAL_FIX: Partial<Record<HealCode, string>> = {
  'heal.loopsReversed': 'loopsReversed', 'heal.loopsHeld': 'loopsReversed',
  'heal.facesTurned': 'orientShells', 'heal.edgeTwiceLeft': 'orientShells', 'heal.sensesFlipped': 'orientShells',
  'heal.sensesLeft': 'orientShells', 'heal.shellsTurned': 'orientShells', 'heal.shellDisagrees': 'orientShells',
  'heal.shellOrientedBy': 'orientShells', 'heal.shellShares': 'orientShells', 'heal.tightCaught': 'pcurveTight',
  'heal.tightLeft': 'pcurveTight', 'heal.strayPoles': 'strayPole',
  'heal.trimOvershoot': 'trimOvershoot', 'heal.cornerSplit': 'cornerSplit', 'heal.looseSide': 'looseSide',
  'heal.vertexSplit': 'vertexSplit',
  'heal.vertexOnEdge': 'vertexOnEdge', 'heal.poleClose': 'poleClose', 'heal.shortEdgeCollapse': 'shortEdgeCollapse',
  'heal.poleEdgeDrop': 'poleEdgeDrop', 'heal.edgeSew': 'edgeSew', 'heal.surfaceFace': 'surfaceFace',
  'heal.lineOnVertices': 'lineOnVertices', 'heal.curveFromFaces': 'curveFromFaces',
  'heal.loopsSettled': 'loopSense', 'heal.loopsLeft': 'loopSense', 'heal.loopWound': 'loopSense',
  'heal.boundsCapped': 'loopSense',
  'heal.segmentJoin': 'segmentJoin', 'heal.sliverRemoved': 'sliverCollapse', 'heal.coincidentEdges': 'coincidentEdges',
  'heal.flatPieceDropped': 'flatPieceDrop', 'heal.finDropped': 'finDrop', 'heal.finLeft': 'finDrop',
  'heal.tracesKept': 'edgeTolerance', 'heal.tracesBare': 'edgeTolerance', 'heal.tracesStopped': 'edgeTolerance',
  'heal.pcurvesOnPlane': 'pcurveMissingOnPlane', 'heal.pcurvesNotOnPlane': 'pcurveMissingOnPlane',
  'heal.pcurvesReparam': 'pcurveReparam', 'heal.pcurvesToRange': 'pcurveReparam',
  'heal.pcurvesReparamKind': 'pcurveReparam', 'heal.pcurvesReplaced': 'pcurveReplace',
  'heal.pcurvesKept': 'pcurveReplace', 'heal.pcurvesKeptSmall': 'pcurveReplace',
};

/**
 * The healing fix (cad-heal's HealFix) a diagnostic is said by, from its code and data: undefined for one no single fix
 * says (tolerances grown, healing failed, p-curves left past a domain) and for any other code.
 */
export function healFix(d: { code?: string; data?: unknown }): string | undefined {
  if (!d.code?.startsWith('heal.')) return undefined;
  const fix = (d.data as { fix?: unknown } | undefined)?.fix;
  return typeof fix === 'string' ? fix : HEAL_FIX[d.code as HealCode];
}
