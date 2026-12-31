// The scene editor's problems (edit.ts): each code's data and the builder of its message, part of the one union in
// codes.ts. Ids are scene node ids (scene-ids.ts), not the model's: their words name them without `#`, which
// names a model's entities (named.ts).

/** A scene node's kind, as the editor names it. */
export type SceneNodeKind = 'component' | 'part' | 'occurrence' | 'partRef' | 'material' | 'layer';

/** Each scene edit problem's data. */
export interface EditDiagnosticData {
  /** No node the edit could act on has the id: never given, removed, or under or placing a removed definition. */
  'edit.notFound': { id: number };
  /** The node is of another kind than the edit acts on: its kind, and the kinds it takes there. */
  'edit.wrongKind': { id: number; kind: SceneNodeKind; wanted: SceneNodeKind[] };
  /** Placing component `component` under `under` (ids) would make a component contain itself. */
  'edit.cycle': { component: number; under: number };
  /** A placement's transform that isn't a rotation and a translation (its 16 numbers, column-major). */
  'edit.notRigid': { transform: number[] };
  /** A stretch that isn't an invertible linear map, no translation (its 16 numbers, column-major). */
  'edit.notStretch': { stretch: number[] };
}

/** Each scene edit code's message from its data. */
export const EDIT_MESSAGES: { readonly [C in keyof EditDiagnosticData]: (data: EditDiagnosticData[C]) => string } = {
  'edit.notFound': ({ id }) => `no node ${id} to edit`,
  'edit.wrongKind': ({ id, kind, wanted }) => `node ${id} is a ${kind}, not a ${wanted.join(' or ')}`,
  'edit.cycle': ({ component, under }) => `component ${component} under node ${under}: a component containing itself`,
  'edit.notRigid': () => 'a placement that isn\'t a rotation and a translation',
  'edit.notStretch': () => 'a stretch that isn\'t an invertible linear map without translation',
};
