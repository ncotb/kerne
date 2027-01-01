/**
 * A shared CAD session without I/O: the state every client holds, the commands that change it, the events all
 * clients apply in one order, undo and redo, and what a joining client is sent.
 *
 * @module
 */
export * from './types.ts';
export * from './codes.ts';
export { parseCommand } from './parse.ts';
export { applyEvent, canonical, digest, emptyShared, joinEvents, Replica, sameJson, sceneDigest, type Applied,
  type Shared } from './shared.ts';
export type { BlobStore, ClientMessage, Pipeline, ServerMessage, WorkHost } from './wire.ts';
export { APPEARANCE_RECORD, overridesOf, recordsOf } from './records.ts';
export { applyEdits, goneKeys, isEditFault, operationsOf, runLines, sameRun, type EditFault } from './tree-edit.ts';
export { Session, type Accepted, type SessionOptions } from './session.ts';
