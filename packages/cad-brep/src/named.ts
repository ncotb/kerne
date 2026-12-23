// The entities a diagnostic names, read from its code's data (never its words): what a viewer selects or lists for
// it. One extractor per code, the record exhaustive over BrepDiagnosticCode, so a code without one fails to
// typecheck. Ids are the model's (source ids, unique: cad-brep's README); a row without one (id 0) names nothing.

import type { TableName } from './layout.ts';
import type { BrepDiagnosticCode, BrepDiagnosticData } from './validate-codes.ts';

/** What kind of entity an id names; `entity` where the data doesn't say. */
export type NamedKind = 'curve' | 'surface' | 'vertex' | 'edge' | 'coedge' | 'loop' | 'face' | 'shell' | 'body'
  | 'item' | 'point' | 'entity';

/** An entity a diagnostic names: its kind and id. */
export interface Named {
  /** What kind of entity it is. */
  kind: NamedKind;
  /** Its source id (never 0). */
  id: number;
}

const KINDS: ReadonlySet<string> = new Set<NamedKind>(['curve', 'surface', 'vertex', 'edge', 'coedge', 'loop', 'face',
  'shell', 'body', 'item', 'point']);

/** A table's rows as a kind of entity (`entity` for the tables that hold no entities of a kind of their own). */
export const tableKind = (t: TableName | string): NamedKind => (KINDS.has(t) ? t as NamedKind : 'entity');

/** The named entity of a kind and id, or none where the id is 0 (no id). */
export const named = (kind: NamedKind, id: number): Named[] => (id ? [{ kind, id }] : []);

const at = (kind: NamedKind) => (x: { id: number }) => named(kind, x.id);
const none = () => [];

/** Each code's entities. */
export const BREP_NAMED: { readonly [C in BrepDiagnosticCode]: (data: BrepDiagnosticData[C]) => Named[] } = {
  'brep.uncertainty': none,
  'brep.curveDimension': at('curve'),
  'brep.geometry': (x) => named(x.table, x.id),
  'brep.tolerance': (x) => named(tableKind(x.table), x.id),
  'brep.range': (x) => named(tableKind(x.table), x.id),
  'brep.vertexPoint': at('vertex'),
  'brep.edgeCurve': at('edge'),
  'brep.refOutOfRange': (x) => named(tableKind(x.table), x.id),
  'brep.edgeOneVertex': at('edge'),
  'brep.edgeUndefined': at('edge'),
  'brep.field': (x) => named(tableKind(x.table), x.id),
  'brep.pcurve': at('coedge'),
  'brep.childrenOutOfRange': (x) => named(tableKind(x.table), x.id),
  'brep.childOwned': (x) => named(tableKind(x.table), x.id),
  'brep.loopEmpty': at('loop'),
  'brep.loopOpen': at('loop'),
  'brep.vertexLoop': at('loop'),
  'brep.orphan': none,
  'brep.outerBounds': at('face'),
  'brep.outerNotFirst': at('face'),
  'brep.shellPieces': at('shell'),
  'brep.shellClosed': at('shell'),
  'brep.sheetClosed': at('body'),
  'brep.bodyEmpty': at('body'),
  'brep.solidOpenShell': at('body'),
  'brep.shellsShare': at('body'),
  'brep.itemPoint': at('item'),
  'brep.copyIds': none,
  'brep.copyIdTwice': at('entity'),
  'brep.copyWithoutRow': at('entity'),
  'brep.copyPath': none,
  'brep.copyPathId': none,
  'brep.duplicateId': (x) => named(tableKind(x.table), x.id),
  'brep.noId': none,
  'brep.idPastCounter': (x) => named(tableKind(x.table), x.id),
  'brep.more': none,
  'brep.faceSegmentsApart': at('face'),
  'brep.faceSegmentNoEnds': at('face'),
  'brep.edgeSplitAtJunction': at('edge'),
  'brep.edgeEndAmbiguous': at('edge'),
  'brep.trimAmbiguous': at('curve'),
  'brep.copiesWithoutIds': none,
  'brep.itemNotSimilarity': at('item'),
  'brep.instanceOfLeftOut': at('item'),
  'brep.curve2Refused': at('curve'),
  'brep.sweptMirrored': at('surface'),
};

/** The entities a diagnostic of `code` with `data` names, in the order its data gives them. */
export function brepNamed<C extends BrepDiagnosticCode>(code: C, data: BrepDiagnosticData[C]): Named[] {
  return (BREP_NAMED[code] as (x: BrepDiagnosticData[C]) => Named[])(data);
}
