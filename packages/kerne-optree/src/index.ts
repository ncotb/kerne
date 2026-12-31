// The operation tree: the ordered, grouped operations a scene is made by.

export { isProblem, problem, PROBLEM_MESSAGES } from './codes.ts';
export type { Problem, ProblemCode, ProblemData, SyntaxFault } from './codes.ts';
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
