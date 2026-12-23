// validateBrep's diagnostic codes: each code's data and the builder of its words. Rows are the tables' rows; `id` is
// the row's source id (0 where it has none). A curve's or surface's problems are kinds, joined in its one diagnostic.

import type { TableName } from './layout.ts';
import type { BrepDiagnostic } from './validate.ts';

/** Why a 2D curve has no form in a face's parameters mapped by a scale or mirror per coordinate. */
export type Curve2Refusal = 'conicUnequalScale' | 'conicMirrored' | 'offsetUnequalScale';

/** A field of a curve's or surface's parameters, said with its value. */
export type GeometryField = 'magnitude' | 'radius' | 'first semi-axis' | 'second semi-axis' | 'focal distance'
  | 'rational' | 'closed' | 'self_intersect' | 'form' | 'sense' | 'master representation' | 'same_sense'
  | 'transition' | 'distance' | 'major radius' | 'minor radius' | 'degenerate' | 'select_outer' | 'u_closed'
  | 'v_closed' | 'usense' | 'vsense' | 'degree' | 'kind';

/** One problem with a curve's or surface's parameters (`dir`: a B-spline surface's 'u' or 'v', where it's one). */
export type GeometryProblem =
  | { kind: 'realsBeyondPool' }
  | { kind: 'intsBeyondPool' }
  | { kind: 'placementOrigin' }
  | { kind: 'placementDirection' }
  | { kind: 'placementAxes' }
  | { kind: 'value'; field: GeometryField; value?: number; dir?: 'u' | 'v' }
  | { kind: 'count'; what: 'segments' | 'points' | 'knots'; value: number; dir?: 'u' | 'v' }
  | { kind: 'poles'; poles: number; degree: number; dir?: 'u' | 'v' }
  | { kind: 'knotsOrder'; dir?: 'u' | 'v' }
  | { kind: 'multiplicities'; dir?: 'u' | 'v' }
  | { kind: 'multiplicitySum'; sum: number; want: number; dir?: 'u' | 'v' }
  | { kind: 'notFinite'; what: 'point' | 'poles' | 'points' | 'axis location' }
  | { kind: 'notUnit'; what: 'direction' | 'reference direction' | 'axis direction' | 'fixed reference' }
  | { kind: 'weights' }
  | { kind: 'counts'; knots: number; poles: number }
  | { kind: 'negativeCounts' }
  | { kind: 'trimNeither'; trim: number }
  | { kind: 'trimPartial'; trim: number }
  | { kind: 'curveRef'; what: 'basis' | 'segment curve' | 'swept curve' | 'directrix'; ref: number; dim?: number;
    want?: number }
  | { kind: 'surfaceRef'; what: 'basis' | 'reference surface'; ref?: number }
  | { kind: 'semiAngle'; value?: number }
  | { kind: 'torusRadii' }
  | { kind: 'selectOuter' }
  | { kind: 'bounds'; values: number[] };

/** A row of a table, by its row and source id (0: none). */
interface At { row: number; id: number }

/** Each code's data. */
export interface BrepDiagnosticData {
  /** The part's uncertainty neither NaN (none) nor positive and finite. */
  'brep.uncertainty': { value: number };
  /** A curve of a dimension other than 2 or 3 (`kind` its kind's name, where it has one). */
  'brep.curveDimension': At & { kind?: string; dim: number };
  /** A curve's or surface's parameters breaking the format's rules or Part 42's. */
  'brep.geometry': At & { table: 'curve' | 'surface'; kind?: string; problems: GeometryProblem[] };
  /** A tolerance neither NaN (none) nor finite and at least 0. */
  'brep.tolerance': At & { table: TableName; value: number };
  /** A range neither both NaN nor both finite. */
  'brep.range': At & { table: TableName; range: [number, number] };
  /** A vertex's point not finite. */
  'brep.vertexPoint': At;
  /** An edge's curve not a 3D curve. */
  'brep.edgeCurve': At & { curve: number };
  /** A reference out of its table's range (`ref` the table referred to, `index` the reference). */
  'brep.refOutOfRange': At & { table: TableName; ref: string; index: number };
  /** An edge with one vertex only. */
  'brep.edgeOneVertex': At;
  /** An edge with neither a curve nor vertices, used without a p-curve (`used`) or not used. */
  'brep.edgeUndefined': At & { used: boolean };
  /** A field's value out of its range. */
  'brep.field': At & { table: TableName; field: 'same_sense' | 'orientation' | 'bound' | 'kind' | 'declared';
    value: number };
  /** A coedge's p-curve not a 2D curve. */
  'brep.pcurve': At & { curve: number };
  /** A parent's children (`child` rows `first` on, `count` of them) out of range. */
  'brep.childrenOutOfRange': At & { table: TableName; child: TableName; first: number; count: number };
  /** A parent's child (row `index`) already another's. */
  'brep.childOwned': At & { table: TableName; child: TableName; index: number };
  /** An edge loop with `count` coedges, under 1. */
  'brep.loopEmpty': At & { count: number };
  /** An edge loop's coedge (row) ends at a vertex (row) other than the one the next starts at. */
  'brep.loopOpen': At & { coedge: number; end: number; start: number };
  /** A vertex loop not one vertex in range. */
  'brep.vertexLoop': At & { vertex: number; count: number };
  /** A row no parent holds. */
  'brep.orphan': { table: 'coedge' | 'loop' | 'faceUse' | 'member'; row: number };
  /** A face with `count` outer bounds (Part 42 allows one). */
  'brep.outerBounds': At & { count: number };
  /** A face whose outer loop isn't first. */
  'brep.outerNotFirst': At;
  /** A shell in `pieces` pieces not sharing edges. */
  'brep.shellPieces': At & { pieces: number };
  /** A shell declared closed or open that its edges say isn't. */
  'brep.shellClosed': At & { declared: 'closed' | 'open' };
  /** A sheet of one closed shell. */
  'brep.sheetClosed': At;
  /** A body with no members. */
  'brep.bodyEmpty': At;
  /** A solid's shell (row) not closed. */
  'brep.solidOpenShell': At & { shell: number };
  /** A body's open shells (rows) sharing an edge (row). */
  'brep.shellsShare': At & { shells: [number, number]; edge: number };
  /** A point item whose point (at `at` in the item pool) is out of range or not finite. */
  'brep.itemPoint': At & { at: number };
  /** A copy without an id or without a source id. */
  'brep.copyIds': { row: number };
  /** A copy's id given twice. */
  'brep.copyIdTwice': { row: number; id: number };
  /** A copy's path out of the pool's range. */
  'brep.copyPath': { row: number; first: number; count: number };
  /** A copy's path with an instance without an id. */
  'brep.copyPathId': { row: number };
  /** A copy whose id no row has. */
  'brep.copyWithoutRow': { row: number; id: number };
  /**
   * An id two rows of the part have (`firstTable`'s row `first` the earlier, in ID_TABLES' then row order; an item
   * carrying the id of the row it refers to is none).
   */
  'brep.duplicateId': { table: TableName; row: number; id: number; firstTable: TableName; first: number };
  /** A row without an id (every row has one: its source's, or a fresh one, cad-brep's ids.ts). */
  'brep.noId': { table: TableName; row: number };
  /** An id (a copy's id or source too) not below the model's counter, `next` (`part.nextId`; layout.ts). */
  'brep.idPastCounter': { table: TableName; row: number; id: number; next: number };
  /** Past the cap: how many more. */
  'brep.more': { count: number };
  /** The builder's: a curve-bounded face (its source id, 0: none) whose boundary's segments don't meet within the
   * uncertainty, left as segments. */
  'brep.faceSegmentsApart': { id: number };
  /** The builder's: a curve-bounded face (its source id) with a segment of no ends of its own, left as segments. */
  'brep.faceSegmentNoEnds': { id: number };
  /** The builder's: an edge (its source id) running across its closed curve's junction, split there into two. */
  'brep.edgeSplitAtJunction': { id: number };
  /** The builder's: an edge (its source id) on a closed curve whose vertex (`point`) the curve passes within the
   * closing distance at two parameters (`params`), left as it is (not placed at the junction nor split there). */
  'brep.edgeEndAmbiguous': { id: number; point: number[]; params: [number, number] };
  /** The builder's: a trimmed curve whose trim (1 or 2) is a point (`point`) its basis passes within the uncertainty
   * at two parameters (`params`), read as its basis untrimmed. */
  'brep.trimAmbiguous': At & { trim: 1 | 2; point: number[]; params: [number, number] };
  /** The builder's: copies past id 2^32 - 1 left without ids. */
  'brep.copiesWithoutIds': Record<string, never>;
  /** The builder's: an item (its source id and kind) placed by a transform that isn't a similarity (a non-uniform
   * scale or a shear), left out. */
  'brep.itemNotSimilarity': { id: number; kind: string };
  /** The builder's: an instance (its source id and kind) of an item left out, left out. */
  'brep.instanceOfLeftOut': { id: number; kind: string };
  /** A copy's: a 2D curve (the source's row and id) with no form under the copy's map, left out. */
  'brep.curve2Refused': At & { why: Curve2Refusal };
  /** A copy's: a swept surface (the source's row and id) under a mirror, left out with its faces. */
  'brep.sweptMirrored': At & { kind: string };
}

/** A BrepDiagnostic's code: validateBrep's, the builder's and a copy's. */
export type BrepDiagnosticCode = keyof BrepDiagnosticData;

const name = (t: string, x: At) => `${t} ${x.row}${x.id ? ` (#${x.id})` : ''}`;
const kinded = (t: string, x: At & { kind?: string }) => `${name(t, x)}${x.kind ? ` (${x.kind})` : ''}`;
const pre = (dir?: 'u' | 'v') => (dir ? `${dir} ` : '');

/** A curve's or surface's problem in words. */
function problemWords(p: GeometryProblem): string {
  switch (p.kind) {
    case 'realsBeyondPool': return 'reals beyond its pool';
    case 'intsBeyondPool': return 'integers beyond its pool';
    case 'placementOrigin': return 'a placement origin not finite';
    case 'placementDirection': return 'a placement direction not of unit length';
    case 'placementAxes': return 'a placement\'s axis and x direction not orthogonal';
    case 'value': return `${pre(p.dir)}${p.field} ${p.value}`;
    case 'count': return `${p.value} ${pre(p.dir)}${p.what}`;
    case 'poles': return `${p.poles} ${pre(p.dir)}poles for degree ${p.degree}`;
    case 'knotsOrder': return `${pre(p.dir)}knots not finite and increasing`;
    case 'multiplicities': return `${pre(p.dir)}multiplicities out of range`;
    case 'multiplicitySum': return `${pre(p.dir)}multiplicities sum to ${p.sum}, not poles + degree + 1 = ${p.want}`;
    case 'notFinite': return `${p.what} not finite`;
    case 'notUnit': return `${p.what} not of unit length`;
    case 'weights': return 'weights not positive';
    case 'counts': return `${p.knots} knots, ${p.poles} poles`;
    case 'negativeCounts': return 'negative counts';
    case 'trimNeither': return `trim ${p.trim} with neither a parameter nor a point`;
    case 'trimPartial': return `trim ${p.trim}'s point partly given`;
    case 'curveRef': return p.dim === undefined ? `${p.what} ${p.ref} not an earlier curve`
      : `${p.what} ${p.ref} is ${p.dim}D, not ${p.want}D`;
    case 'surfaceRef': return `${p.what} ${p.ref} not an earlier surface`;
    case 'semiAngle': return `semi-angle ${p.value} (radians)`;
    case 'torusRadii': return 'degenerate with the major radius not under the minor';
    case 'selectOuter': return 'select_outer on a torus not degenerate';
    case 'bounds': return `bounds ${p.values.join(', ')}`;
  }
}

const CURVE2_REFUSAL: Record<Curve2Refusal, string> = {
  conicUnequalScale: 'a conic in (u, v) under an unequal scale',
  conicMirrored: 'a conic in (u, v) that a mirror would run the other way round',
  offsetUnequalScale: 'a 2D offset curve under an unequal scale',
};
/** A source's curve or surface: by id where it has one, else by row. */
const source = (t: string, x: At) => `${t}${x.id ? ` #${x.id}` : ` ${x.row}`}`;
const sid = (id: number) => (id ? ` (#${id})` : '');
const item = (x: { id: number; kind: string }) => `item${x.id ? ` #${x.id}` : ''} (${x.kind})`;

const ORPHAN = { coedge: 'in no edge loop', loop: 'in no face', faceUse: 'in no shell', member: 'in no body' } as const;

/** Each code's words from its data. */
export const BREP_MESSAGES: { [C in BrepDiagnosticCode]: (data: BrepDiagnosticData[C]) => string } = {
  'brep.uncertainty': (x) => `part: uncertainty ${x.value}`,
  'brep.curveDimension': (x) => `${kinded('curve', x)}: dimension ${x.dim}`,
  'brep.geometry': (x) => `${kinded(x.table, x)}: ${x.problems.map(problemWords).join('; ')}`,
  'brep.tolerance': (x) => `${name(x.table, x)}: tolerance ${x.value}`,
  'brep.range': (x) => `${name(x.table, x)}: range ${x.range[0]}, ${x.range[1]}`,
  'brep.vertexPoint': (x) => `${name('vertex', x)}: point not finite`,
  'brep.edgeCurve': (x) => `${name('edge', x)}: curve ${x.curve} not a 3D curve`,
  'brep.refOutOfRange': (x) => `${name(x.table, x)}: ${x.ref} ${x.index} out of range`,
  'brep.edgeOneVertex': (x) => `${name('edge', x)}: one vertex only`,
  'brep.edgeUndefined': (x) => `${name('edge', x)}: neither a curve nor vertices, and `
    + `${x.used ? 'a use without a p-curve' : 'no use'}`,
  'brep.field': (x) => `${name(x.table, x)}: ${x.field} ${x.value}`,
  'brep.pcurve': (x) => `${name('coedge', x)}: p-curve ${x.curve} not a 2D curve`,
  'brep.childrenOutOfRange': (x) => `${name(x.table, x)}: ${x.child}s ${x.first} to ${x.first + x.count - 1} out of `
    + 'range',
  'brep.childOwned': (x) => `${name(x.table, x)}: ${x.child} ${x.index} already belongs to another`,
  'brep.loopEmpty': (x) => `${name('loop', x)}: ${x.count} coedges`,
  'brep.loopOpen': (x) => `${name('loop', x)}: coedge ${x.coedge} ends at vertex ${x.end}, the next starts at `
    + `${x.start}`,
  'brep.vertexLoop': (x) => `${name('loop', x)}: vertex ${x.vertex} (count ${x.count})`,
  'brep.orphan': (x) => `${x.table} ${x.row}: ${ORPHAN[x.table]}`,
  'brep.outerBounds': (x) => `${name('face', x)}: ${x.count} outer bounds (Part 42 allows one)`,
  'brep.outerNotFirst': (x) => `${name('face', x)}: its outer loop not first`,
  'brep.shellPieces': (x) => `${name('shell', x)}: ${x.pieces} pieces not sharing edges`,
  'brep.shellClosed': (x) => `${name('shell', x)}: ${x.declared}, but its edges say otherwise`,
  'brep.sheetClosed': (x) => `${name('body', x)}: a sheet of one closed shell (a solid)`,
  'brep.bodyEmpty': (x) => `${name('body', x)}: no members`,
  'brep.solidOpenShell': (x) => `${name('body', x)}: shell ${x.shell} not closed`,
  'brep.shellsShare': (x) => `${name('body', x)}: open shells ${x.shells[0]} and ${x.shells[1]} share edge ${x.edge}`,
  'brep.itemPoint': (x) => `${name('item', x)}: point at ${x.at}`,
  'brep.copyIds': (x) => `copy ${x.row}: no id or no source id`,
  'brep.copyIdTwice': (x) => `copy ${x.row}: id #${x.id} given twice`,
  'brep.copyPath': (x) => `copy ${x.row}: path ${x.first}, ${x.count} out of range`,
  'brep.copyPathId': (x) => `copy ${x.row}: a path with an instance without an id`,
  'brep.copyWithoutRow': (x) => `copy ${x.row}: id #${x.id} is no row's`,
  'brep.duplicateId': (x) => `${x.table} ${x.row}: id #${x.id}, as ${x.firstTable} ${x.first}`,
  'brep.noId': (x) => `${x.table} ${x.row}: no id`,
  'brep.idPastCounter': (x) => `${x.table} ${x.row}: id #${x.id} not below the counter, ${x.next}`,
  'brep.more': (x) => `and ${x.count} more`,
  'brep.faceSegmentsApart': (x) => 'a curve-bounded face whose boundary\'s segments don\'t meet within the uncertainty '
    + `(left as segments)${sid(x.id)}`,
  'brep.faceSegmentNoEnds': (x) => 'a curve-bounded face with a segment of no ends of its own (an unbounded curve, '
    + `untrimmed: left as segments)${sid(x.id)}`,
  'brep.edgeSplitAtJunction': (x) => 'an edge running across its closed curve\'s junction, split there into two edges'
    + sid(x.id),
  'brep.edgeEndAmbiguous': (x) => `an edge whose vertex at (${x.point.join(', ')}) its closed curve passes twice, `
    + `at ${x.params[0]} and ${x.params[1]}: left as it is${sid(x.id)}`,
  'brep.trimAmbiguous': (x) => `${source('curve', x)}: trim ${x.trim} at (${x.point.join(', ')}), which its basis `
    + `passes twice, at ${x.params[0]} and ${x.params[1]}: read as its basis untrimmed`,
  'brep.copiesWithoutIds': () => 'copies past id 2^32 - 1 left without ids',
  'brep.itemNotSimilarity': (x) => `${item(x)}: a transform that isn't a similarity (a non-uniform scale or a shear, `
    + 'which a B-rep can\'t hold exactly), left out',
  'brep.instanceOfLeftOut': (x) => `${item(x)}: an instance of an item left out, left out`,
  'brep.curve2Refused': (x) => `${source('curve', x)}: ${CURVE2_REFUSAL[x.why]}, left out (its coedges without a `
    + 'p-curve)',
  'brep.sweptMirrored': (x) => `${source('surface', x)} (${x.kind}): a swept surface under a mirror (its profile's `
    + 'frame changes hands), left out with its faces',
};

/** A diagnostic of a code, its words made from its data. */
export const brepDiagnostic = <C extends BrepDiagnosticCode>(severity: BrepDiagnostic['severity'], code: C,
  data: BrepDiagnosticData[C]): BrepDiagnostic => ({ severity, message: brepMessage(code, data), code, data });

/** A diagnostic of one code, its data that code's. */
export type CodedBrepDiagnostic<C extends BrepDiagnosticCode> = BrepDiagnostic
  & { code: C; data: BrepDiagnosticData[C] };

/** Whether a diagnostic is of a code (narrowing its data to that code's). */
export const brepHasCode = <C extends BrepDiagnosticCode>(x: BrepDiagnostic, code: C): x is CodedBrepDiagnostic<C> =>
  x.code === code;

/** A code's words from its data. */
export const brepMessage = <C extends BrepDiagnosticCode>(code: C, data: BrepDiagnosticData[C]): string =>
  (BREP_MESSAGES[code] as (d: BrepDiagnosticData[C]) => string)(data);
