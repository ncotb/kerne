// The operation tree's text and edits: everything but the executor, so a client (kerne-session, the viewer's
// connection worker) gets the tree without cad-scene. Nothing here may import run.ts or cad-scene
// (test/text.test.ts).

export { isProblem, problem, PROBLEM_MESSAGES } from './codes.ts';
export type { Problem, ProblemCode, ProblemData, SyntaxFault, Unresolved, ValueFault } from './codes.ts';
export { ANCHOR, anchorMaker, anchorOf, anchorRecord, anchorsOf, withAnchors } from './anchors.ts';
export type { Anchor } from './anchors.ts';
export { isKey, isWord, list, num, numberOf, parseLine, printStatement, printValue, sameValue, str, word }
  from './syntax.ts';
export type { Statement, Value } from './syntax.ts';
export { emptyOptree, GROUP_DEPTH, isId, OPTREE_VERSION, parseOptree, printOptree, RECORD_TYPES } from './tree.ts';
export type { Bar, Group, Node, Operation, Optree, Parsed, PrintOptions } from './tree.ts';
export { leaves, needs, orderProblem, printRef, refOf, refsIn, unmet } from './refs.ts';
export type { Leaf, Ref, Unmet } from './refs.ts';
export { change, copies, find, fresh, group, insert, move, moveBar, refer, remove, renameGroup, suppress,
  ungroup } from './edit.ts';
export type { Found, Place } from './edit.ts';
export { Names } from './names.ts';
export type { Made } from './names.ts';
export { IDENTITY, matrixOf, placementOf, stretchMatrix } from './placement.ts';
export type { Placement, Stretch } from './placement.ts';
export { decode, encode, isOperationType, keyOrder, KEY_ORDER } from './operations.ts';
export type { OperationParams, OperationType, Under } from './operations.ts';
