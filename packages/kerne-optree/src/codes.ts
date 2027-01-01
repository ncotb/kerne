// What is wrong with an optree's text, and why an edit was refused: a code and data, which logic reads, and the one
// place their words are made.

/** What a line's syntax got wrong. */
export type SyntaxFault = 'unterminatedString' | 'badEscape' | 'unexpectedCharacter' | 'unclosedList' | 'strayClose'
  | 'missingValue' | 'noType' | 'repeatedKey' | 'tooDeep';

/** What an operation's value got wrong for its type. */
export type ValueFault = 'missing' | 'notName' | 'notNumber' | 'notString' | 'unknown' | 'conflict' | 'zeroAxis';

/**
 * Why a name resolves to nothing: its maker ran and gave that number, which nothing has now (`lost`: the maker made
 * it no more); it was made and an operation since removed it (`removed`, `by` that operation); its maker is
 * suppressed, below the bar or failed (`waiting`); its maker ran and never gave that number, or runs only after the
 * name is needed (`never`); no operation of the tree has its maker's id (`absent`: the repair is the operation put
 * back, not another name).
 */
export type Unresolved = 'lost' | 'removed' | 'waiting' | 'never' | 'absent';

/** Each problem's data, by its code. Lines and columns count from 1. */
export interface ProblemData {
  /** A line that isn't in the language. */
  'optree.syntax': { line: number; column: number; fault: SyntaxFault };
  /** The first line isn't the header (`kerne <version>`). */
  'optree.noHeader': { line: number };
  /** A version this build doesn't read. */
  'optree.version': { line: number; version: string; reads: number };
  /** An operation or group with no id, or one that isn't an id. */
  'optree.badId': { line: number; type: string };
  /** An id a node above has. */
  'optree.repeatedId': { line: number; id: string };
  /** A group with no name, or more than a name. */
  'optree.badGroup': { line: number; id: string };
  /** An `end` with no group open. */
  'optree.strayEnd': { line: number };
  /** Groups still open at the end of the text. */
  'optree.unclosedGroup': { id: string };
  /** A second rollback bar. */
  'optree.repeatedBar': { line: number };
  /** A line that may only stand outside every group (a record). */
  'optree.notAtTop': { line: number; type: string };
  /**
   * An anchor record that isn't one: its value not a name or a list of names (`name`), or `at` not a string, missing
   * after a list, or given after one name (`at`).
   */
  'optree.badAnchor': { line: number; fault: 'name' | 'at' };
  /** Groups nested deeper than the language allows. */
  'optree.tooDeep': { line: number; limit: number };
  /**
   * An operation whose values are not its type's: `at`, the key (or `values`, the ones with no key; or the
   * parameter's name) that is wrong.
   */
  'optree.badOperation': { operation: string; type: string; at: string; fault: ValueFault };
  /** No node of that id. */
  'optree.unknownNode': { id: string };
  /** An edit's argument (`at`: which) that should be a name (`a1.57`) and isn't: `text`, as given. */
  'optree.notName': { at: string; text: string };
  /** A place that isn't one: no such group, or an index outside its children. */
  'optree.badPlace': { parent: string | undefined; index: number };
  /** A group moved into itself. */
  'optree.intoItself': { id: string };
  /** Nodes to group that aren't neighbours under one parent. */
  'optree.notNeighbours': { ids: string[] };
  /** `operation` would come before `needs`, which makes something it names. */
  'optree.needs': { operation: string; needs: string };
  /** `operation` would come after `neededBy`, which names something it makes. */
  'optree.neededBy': { operation: string; neededBy: string };
  /** An operation of a type this build can't run. */
  'optree.unknownType': { operation: string; type: string };
  /** An operation names something (`name`, as written) that is nothing now, and why (`by`: the remover). */
  'optree.unresolved': { operation: string; name: string; why: Unresolved; by?: string };
  /** A stretch is to switch something (`name`) that isn't a part's placement. */
  'optree.notPartRef': { operation: string; name: string };
  /**
   * An operation whose work must be done before a run isn't ready: not done yet (`notImported`), its source not to
   * be had (`noSource`), or done and failed (`failed`, what it said in the outcome's diagnostics).
   */
  'optree.notReady': { operation: string; type: string; why: 'notImported' | 'noSource' | 'failed' };
  /** The scene's editor refused an operation's edit: its problem, as it gave it. */
  'optree.refused': { operation: string; type: string; edit: { code: string; data: unknown; message: string } };
}

/** A problem's code. */
export type ProblemCode = keyof ProblemData;

/** A problem: its code, its data, and the words for people (made from the data, never read back). */
export type Problem = { [C in ProblemCode]: { code: C; data: ProblemData[C]; message: string } }[ProblemCode];

const VALUE_WORDS: Record<ValueFault, string> = { missing: 'is missing', notName: 'does not name something made',
  notNumber: 'is not the numbers it takes', notString: 'is not a string', unknown: 'is not one it takes',
  conflict: 'is given more than one way', zeroAxis: 'has an axis of no length' };

const FAULT_WORDS: Record<SyntaxFault, string> = {
  unterminatedString: 'a string with no closing quote', badEscape: 'an escape that is not one',
  unexpectedCharacter: 'a character that cannot stand here', unclosedList: 'a list with no closing bracket',
  strayClose: 'a closing bracket with no list open', missingValue: 'a key with no value', noType: 'no operation named',
  repeatedKey: 'a key given twice', tooDeep: 'lists nested too deep',
};

const UNRESOLVED_WORDS: Record<Unresolved, string> = { lost: 'is made no more', removed: 'was removed',
  waiting: 'waits for its maker, which did not run', never: 'was never made',
  absent: 'is of an operation not in the tree' };

/** Each code's words. */
export const PROBLEM_MESSAGES: { [C in ProblemCode]: (data: ProblemData[C]) => string } = {
  'optree.syntax': (d) => `line ${d.line}, column ${d.column}: ${FAULT_WORDS[d.fault]}`,
  'optree.noHeader': (d) => `line ${d.line}: the text does not start with "kerne" and its version`,
  'optree.version': (d) => `line ${d.line}: version ${d.version} is not one this build reads (${d.reads})`,
  'optree.badId': (d) => `line ${d.line}: ${d.type} has no id`,
  'optree.repeatedId': (d) => `line ${d.line}: the id ${d.id} is taken`,
  'optree.badGroup': (d) => `line ${d.line}: the group ${d.id} takes a name and nothing else`,
  'optree.strayEnd': (d) => `line ${d.line}: an end with no group open`,
  'optree.unclosedGroup': (d) => `the group ${d.id} is not ended`,
  'optree.repeatedBar': (d) => `line ${d.line}: a second rollback bar`,
  'optree.notAtTop': (d) => `line ${d.line}: ${d.type} cannot stand inside a group`,
  'optree.badAnchor': (d) => `line ${d.line}: an anchor ${d.fault === 'name' ? 'names no name'
    : 'needs at="..." after a list of names, and only there'}`,
  'optree.tooDeep': (d) => `line ${d.line}: groups nested deeper than ${d.limit}`,
  'optree.badOperation': (d) => `${d.type} ${d.operation}: ${d.at} ${VALUE_WORDS[d.fault]}`,
  'optree.unknownNode': (d) => `no node ${d.id}`,
  'optree.notName': (d) => `${d.at}: ${JSON.stringify(d.text)} is not a name`,
  'optree.badPlace': (d) => `no place ${d.index} in ${d.parent ?? 'the tree'}`,
  'optree.intoItself': (d) => `the group ${d.id} cannot go into itself`,
  'optree.notNeighbours': (d) => `not neighbours in one group: ${d.ids.join(', ')}`,
  'optree.needs': (d) => `${d.operation} must come after ${d.needs}, which makes what it names`,
  'optree.neededBy': (d) => `${d.operation} must come before ${d.neededBy}, which names what it makes`,
  'optree.unknownType': (d) => `${d.operation}: ${d.type} is not an operation this build runs`,
  'optree.unresolved': (d) => `${d.operation}: ${d.name} ${UNRESOLVED_WORDS[d.why]}${d.by ? ` by ${d.by}` : ''}`,
  'optree.notPartRef': (d) => `${d.operation}: ${d.name} is not a part's placement`,
  'optree.notReady': (d) => `${d.type} ${d.operation}: ${d.why === 'notImported' ? 'not imported yet'
    : d.why === 'noSource' ? 'its source is not at hand' : 'the import failed'}`,
  'optree.refused': (d) => `${d.type} ${d.operation}: ${d.edit.message}`,
};

/** A problem of a code, its words made. */
export function problem<C extends ProblemCode>(code: C, data: ProblemData[C]): Problem {
  return { code, data, message: PROBLEM_MESSAGES[code](data) } as Problem;
}

/** Whether a result is a problem, of that code where one is given (its data then typed). */
export function isProblem<C extends ProblemCode>(r: unknown, code?: C): r is Extract<Problem, { code: C }> {
  const c = (r as { code?: unknown } | null | undefined)?.code;
  return typeof c === 'string' && c in PROBLEM_MESSAGES && (code === undefined || c === code);
}
