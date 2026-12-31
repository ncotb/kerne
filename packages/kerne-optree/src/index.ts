// The operation tree: the ordered, grouped operations a scene is made by.

export { isProblem, problem, PROBLEM_MESSAGES } from './codes.ts';
export type { Problem, ProblemCode, ProblemData, SyntaxFault, ValueFault } from './codes.ts';
export { isKey, isWord, list, num, numberOf, parseLine, printStatement, printValue, sameValue, str, word }
  from './syntax.ts';
export type { Statement, Value } from './syntax.ts';
export { emptyOptree, GROUP_DEPTH, isId, OPTREE_VERSION, parseOptree, printOptree, RECORD_TYPES } from './tree.ts';
export type { Bar, Group, Node, Operation, Optree, Parsed, PrintOptions } from './tree.ts';
export { leaves, needs, orderProblem, printRef, refOf, refsIn, unmet } from './refs.ts';
export type { Leaf, Ref, Unmet } from './refs.ts';
export { change, copies, find, fresh, group, insert, move, moveBar, remove, renameGroup, suppress, ungroup }
  from './edit.ts';
export type { Found, Place } from './edit.ts';
export { IDENTITY, matrixOf, placementOf, stretchMatrix } from './placement.ts';
export type { Placement, Stretch } from './placement.ts';
export { decode, encode, isOperationType, keyOrder, KEY_ORDER } from './operations.ts';
export type { OperationParams, OperationType, Under } from './operations.ts';
export { Executor, graftRunner, Names, structuralRunner } from './run.ts';
export type { ExecutorOptions, Graft, Made, Outcome, Result, RunContext, Runner, Status } from './run.ts';
