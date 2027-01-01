// The optree: operations in order, grouped; the rollback bar among them; and the text they are saved as, one node a
// line. The text is read without knowing any operation type and written in one canonical form, so that a saved
// tree's text changes only where the tree did.

import { ANCHOR, anchorOf } from './anchors.ts';
import { problem, type Problem } from './codes.ts';
import { numberOf, parseLine, printStatement, str, word, type Statement, type Value } from './syntax.ts';

/** A leaf: one operation. What its values mean is its type's to say (the type may be one this build lacks). */
export interface Operation {
  /** Which kind of node. */
  kind: 'operation';
  /** Its id, unique in the tree; what it makes is named `<id>.<number>`. */
  id: string;
  /** Its type's name. */
  type: string;
  /** Whether it is suppressed: kept, and not run. */
  suppressed: boolean;
  /** Its values with no key, after the id. */
  args: Value[];
  /** Its `key=value` pairs. */
  named: [string, Value][];
}

/** An inner node: operations and groups under a name. It runs nothing itself. */
export interface Group {
  /** Which kind of node. */
  kind: 'group';
  /** Its id, unique in the tree. */
  id: string;
  /** Its name. */
  name: string;
  /** Whether it is suppressed, and everything in it with it. */
  suppressed: boolean;
  /** What it holds, in order. */
  children: Node[];
}

/** The rollback bar: the operations after it, in the tree's order, are not run. At most one in a tree. */
export interface Bar {
  /** Which kind of node. */
  kind: 'bar';
}

/** A node of the tree. */
export type Node = Operation | Group | Bar;

/** An optree and what is saved in its text beside it. Treated as immutable: edits make another (edit.ts). */
export interface Optree {
  /** The text's format version. */
  version: number;
  /** The number the next id made takes (`a<n>`, `g<n>`): above every number an id in the tree ends in. */
  nextId: number;
  /** The top-level nodes, in order. A tree with no bar runs everything. */
  nodes: Node[];
  /** The lines after the tree that are not operations (appearance overrides, anchors), as read. */
  records: Statement[];
}

/** The format version this build reads and writes. */
export const OPTREE_VERSION = 1;

/** How deep groups may nest: text from anywhere must not overflow the stack of what walks the tree. */
export const GROUP_DEPTH = 64;

/** The types of line that are records, kept after the tree: not operations, and with no id. */
export const RECORD_TYPES: readonly string[] = ['appearance', ANCHOR];

const ID = /^[a-z][a-z0-9]*$/;

/** Whether a text can be a node's id: a lower-case letter, then lower-case letters and digits. */
export const isId = (text: string): boolean => ID.test(text);

/** An empty tree. */
export const emptyOptree = (): Optree => ({ version: OPTREE_VERSION, nextId: 1, nodes: [], records: [] });

/** The number an id ends in, or 0. */
function idNumber(id: string): number {
  const m = /(\d+)$/.exec(id);
  const n = m ? Number(m[1]) : 0;
  return Number.isSafeInteger(n) ? n : 0;
}

/** A text read. `optree` holds whatever could be read; it is the text's tree only where `problems` is empty. */
export interface Parsed {
  /** The tree. */
  optree: Optree;
  /** What is wrong with the text, in the order found. */
  problems: Problem[];
}

/** An optree's text read. Blank lines, indentation and comments (`#` to the line's end) mean nothing. */
export function parseOptree(text: string): Parsed {
  const optree = emptyOptree();
  const problems: Problem[] = [];
  const open: { group: Group; into: Node[] }[] = [];
  const ids = new Set<string>();
  let into = optree.nodes, header = false, bar = false, highest = 0, stop = false;
  const takeId = (v: Value | undefined, type: string, line: number): string | undefined => {
    if (v?.kind !== 'word' || !isId(v.text)) {
      problems.push(problem('optree.badId', { line, type }));
      return undefined;
    }
    if (ids.has(v.text)) { problems.push(problem('optree.repeatedId', { line, id: v.text })); return undefined; }
    ids.add(v.text);
    highest = Math.max(highest, idNumber(v.text));
    return v.text;
  };
  let from = 0;
  for (let line = 1; from <= text.length && !stop; line++) {
    let to = text.indexOf('\n', from);
    if (to < 0) to = text.length;
    const raw = text.charCodeAt(to - 1) === 0x0d ? text.slice(from, to - 1) : text.slice(from, to);
    from = to + 1;
    const s = parseLine(raw, line);
    if (s === undefined) continue;
    if ('code' in s) { problems.push(s); continue; }
    if (!header) {
      header = true;
      const version = s.type === 'kerne' && s.args.length === 1 ? numberOf(s.args[0]!) : undefined;
      if (version === undefined) { problems.push(problem('optree.noHeader', { line })); }
      else if (version !== OPTREE_VERSION) {
        problems.push(problem('optree.version', { line, version: String(version), reads: OPTREE_VERSION }));
        stop = true;
      }
      if (version !== undefined) {
        for (let k = 0; k < s.named.length; k++) {
          if (s.named[k]![0] === 'next') optree.nextId = Math.max(1, Math.floor(numberOf(s.named[k]![1]) ?? 1));
        }
        continue;
      }
    }
    if (s.type === 'end') {
      const top = open.pop();
      if (!top) problems.push(problem('optree.strayEnd', { line }));
      else into = top.into;
    } else if (s.type === 'rollback') {
      if (bar) problems.push(problem('optree.repeatedBar', { line }));
      else { bar = true; into.push({ kind: 'bar' }); }
    } else if (RECORD_TYPES.includes(s.type)) {
      const a = s.type === ANCHOR ? anchorOf(s, line) : undefined;
      if (open.length) problems.push(problem('optree.notAtTop', { line, type: s.type }));
      else if (a && 'code' in a) problems.push(a);
      else optree.records.push(s);
    } else if (s.type === 'group') {
      const id = takeId(s.args[0]!, s.type, line);
      if (id === undefined) continue;
      if (open.length >= GROUP_DEPTH) {
        problems.push(problem('optree.tooDeep', { line, limit: GROUP_DEPTH }));
        stop = true;
        continue;
      }
      const name = s.args[1];
      if (s.args.length !== 2 || name?.kind !== 'string' || s.named.length) {
        problems.push(problem('optree.badGroup', { line, id }));
      }
      const group: Group = { kind: 'group', id, name: name?.kind === 'string' ? name.text : '',
        suppressed: s.suppressed, children: [] };
      into.push(group);
      open.push({ group, into });
      into = group.children;
    } else {
      const id = takeId(s.args[0]!, s.type, line);
      if (id === undefined) continue;
      into.push({ kind: 'operation', id, type: s.type, suppressed: s.suppressed, args: s.args.slice(1),
        named: s.named });
    }
  }
  if (!header) problems.push(problem('optree.noHeader', { line: 1 }));
  for (let k = open.length - 1; k >= 0; k--) problems.push(problem('optree.unclosedGroup', { id: open[k]!.group.id }));
  optree.nextId = Math.max(optree.nextId, highest + 1);
  return { optree, problems };
}

/** What printing may be told. */
export interface PrintOptions {
  /** The order an operation type's keys are written in; keys it doesn't name follow as they stand. */
  order?: (type: string) => readonly string[];
  /** A comment to end an operation's line with (the tree paths of what it names): for readers, never read back. */
  comment?: (operation: Operation) => string | undefined;
}

/** A comment's text made safe for one ASCII line. */
function commentText(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    out += c >= 0x20 && c <= 0x7e ? text[i] : '\\u' + c.toString(16).padStart(4, '0');
  }
  return out;
}

/** An optree as its text: the header, a line a node with two spaces a level, then the records. */
export function printOptree(optree: Optree, options: PrintOptions = {}): string {
  const lines: string[] = [`kerne ${optree.version} next=${optree.nextId}`];
  const walk = (nodes: Node[], indent: string): void => {
    for (const n of nodes) {
      if (n.kind === 'bar') lines.push(indent + 'rollback');
      else if (n.kind === 'group') {
        lines.push(indent + printStatement({ suppressed: n.suppressed, type: 'group', args: [word(n.id), str(n.name)],
          named: [] }));
        walk(n.children, indent + '  ');
        lines.push(indent + 'end');
      } else {
        const args: Value[] = [word(n.id)];
        for (let k = 0; k < n.args.length; k++) args.push(n.args[k]!);
        const comment = options.comment?.(n);
        lines.push(indent + printStatement({ suppressed: n.suppressed, type: n.type, args, named: n.named },
          options.order?.(n.type)) + (comment ? '  # ' + commentText(comment) : ''));
      }
    }
  };
  walk(optree.nodes, '');
  for (let i = 0; i < optree.records.length; i++) lines.push(printStatement(optree.records[i]!));
  return lines.join('\n') + '\n';
}
