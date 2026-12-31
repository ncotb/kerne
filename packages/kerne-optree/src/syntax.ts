// One line of the optree's text: a type, then values and `key=value` pairs, read without knowing any operation type
// (so a type this build doesn't know is kept as it was written) and printed in one canonical form.

import { problem, type Problem, type SyntaxFault } from './codes.ts';

/**
 * A value: a bare word (an id, a reference, a number, a keyword), a quoted string, or a bracketed list of values.
 * What a word means is its operation type's to say.
 */
export type Value = { kind: 'word'; text: string } | { kind: 'string'; text: string }
  | { kind: 'list'; items: Value[] };

/** A line read: its type, its values in order, its `key=value` pairs in order. */
export interface Statement {
  /** Whether the line starts with `-`: the node is suppressed. */
  suppressed: boolean;
  /** The line's first word. */
  type: string;
  /** The values after the type that have no key. */
  args: Value[];
  /** The `key=value` pairs, as written. */
  named: [string, Value][];
}

/** How deep lists may nest: text from anywhere must not overflow the stack. */
const LIST_DEPTH = 16;

const isWordChar = (c: number): boolean => (c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x5a)
  || (c >= 0x61 && c <= 0x7a) || c === 0x5f || c === 0x2e || c === 0x3a || c === 0x2f || c === 0x2b || c === 0x2d;
const isLetter = (c: number): boolean => (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a);
const isSpace = (c: number): boolean => c === 0x20 || c === 0x09;

/** Whether a text can be written as a bare word. */
export function isWord(text: string): boolean {
  if (text.length === 0) return false;
  for (let i = 0; i < text.length; i++) if (!isWordChar(text.charCodeAt(i))) return false;
  return true;
}

/** Whether a text can be a key: a letter, then letters, digits and hyphens. */
export function isKey(text: string): boolean {
  if (text.length === 0 || !isLetter(text.charCodeAt(0))) return false;
  for (let i = 1; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (!(isLetter(c) || (c >= 0x30 && c <= 0x39) || c === 0x2d)) return false;
  }
  return true;
}

/**
 * A word value.
 * @throws RangeError where the text has a character no word has (a caller's bug: use `str`).
 */
export function word(text: string): Value {
  if (!isWord(text)) throw new RangeError(`not a word: ${JSON.stringify(text)}`);
  return { kind: 'word', text };
}

/** A string value. */
export const str = (text: string): Value => ({ kind: 'string', text });

/** A list value. */
export const list = (items: Value[]): Value => ({ kind: 'list', items });

/**
 * A number as a word: the shortest digits that read back as the same number.
 * @throws RangeError where it isn't finite.
 */
export function num(n: number): Value {
  if (!Number.isFinite(n)) throw new RangeError('not a finite number');
  return { kind: 'word', text: n === 0 ? '0' : String(n) };
}

const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;

/** The number a word value writes, or undefined where it isn't a word or writes none. */
export function numberOf(v: Value | undefined): number | undefined {
  if (v?.kind !== 'word' || !NUMBER.test(v.text)) return undefined;
  const n = Number(v.text);
  return Number.isFinite(n) ? n : undefined;
}

/** A line read: the statement, or undefined for a line that is blank or only a comment, or what is wrong with it. */
export function parseLine(text: string, line: number): Statement | undefined | Problem {
  let i = 0;
  const fail = (fault: SyntaxFault, at = i): Problem => problem('optree.syntax', { line, column: at + 1, fault });
  const skip = (): void => { while (i < text.length && isSpace(text.charCodeAt(i))) i++; };
  const atComment = (): boolean => text.charCodeAt(i) === 0x23;
  const readWord = (): string => {
    const from = i;
    while (i < text.length && isWordChar(text.charCodeAt(i))) i++;
    return text.slice(from, i);
  };
  const readString = (): string | Problem => {
    const from = i++;
    let out = '';
    for (;;) {
      if (i >= text.length) return fail('unterminatedString', from);
      const c = text[i++];
      if (c === '"') return out;
      if (c !== '\\') { out += c; continue; }
      const e = text[i++];
      if (e === '"' || e === '\\') out += e;
      else if (e === 'n') out += '\n';
      else if (e === 't') out += '\t';
      else if (e === 'u' && /^[0-9a-fA-F]{4}$/.test(text.slice(i, i + 4))) {
        out += String.fromCharCode(parseInt(text.slice(i, i + 4), 16));
        i += 4;
      } else return fail('badEscape', i - 2);
    }
  };
  const readValue = (depth: number): Value | Problem => {
    const c = text.charCodeAt(i);
    if (c === 0x22) {
      const s = readString();
      return typeof s === 'string' ? { kind: 'string', text: s } : s;
    }
    if (c === 0x28) {
      if (depth >= LIST_DEPTH) return fail('tooDeep');
      const from = i++;
      const items: Value[] = [];
      for (;;) {
        skip();
        if (i >= text.length) return fail('unclosedList', from);
        if (text.charCodeAt(i) === 0x29) { i++; return { kind: 'list', items }; }
        const v = readValue(depth + 1);
        if ('code' in v) return v;
        items.push(v);
      }
    }
    if (c === 0x29) return fail('strayClose');
    if (!isWordChar(c)) return fail('unexpectedCharacter');
    return { kind: 'word', text: readWord() };
  };

  skip();
  if (i >= text.length || atComment()) return undefined;
  let suppressed = false;
  if (text.charCodeAt(i) === 0x2d && isLetter(text.charCodeAt(i + 1))) { suppressed = true; i++; }
  if (!isLetter(text.charCodeAt(i))) return fail('noType');
  const type = readWord();
  const args: Value[] = [];
  const named: [string, Value][] = [];
  for (;;) {
    const before = i;
    skip();
    if (i >= text.length || atComment()) break;
    if (i === before) return fail('unexpectedCharacter');
    const from = i;
    const v = readValue(0);
    if ('code' in v) return v;
    if (v.kind === 'word' && text.charCodeAt(i) === 0x3d && isKey(v.text)) {
      i++;
      if (i >= text.length || isSpace(text.charCodeAt(i))) return fail('missingValue');
      const value = readValue(0);
      if ('code' in value) return value;
      for (let k = 0; k < named.length; k++) if (named[k]![0] === v.text) return fail('repeatedKey', from);
      named.push([v.text, value]);
    } else args.push(v);
  }
  return { suppressed, type, args, named };
}

function printString(text: string): string {
  let out = '"';
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 0x22) out += '\\"';
    else if (c === 0x5c) out += '\\\\';
    else if (c === 0x0a) out += '\\n';
    else if (c === 0x09) out += '\\t';
    else if (c >= 0x20 && c <= 0x7e) out += text[i];
    else out += '\\u' + c.toString(16).padStart(4, '0');
  }
  return out + '"';
}

/** A value as the language writes it. */
export function printValue(v: Value): string {
  if (v.kind === 'word') return v.text;
  if (v.kind === 'string') return printString(v.text);
  let out = '(';
  for (let i = 0; i < v.items.length; i++) out += (i ? ' ' : '') + printValue(v.items[i]!);
  return out + ')';
}

/**
 * A statement as its line, with no indentation or comment: `-` where suppressed, the type, the values, then the
 * pairs, those whose keys `order` names first and in its order, the others after as they stand.
 */
export function printStatement(s: Statement, order: readonly string[] = []): string {
  let out = (s.suppressed ? '-' : '') + s.type;
  for (let i = 0; i < s.args.length; i++) out += ' ' + printValue(s.args[i]!);
  const rank = (key: string): number => { const k = order.indexOf(key); return k < 0 ? order.length : k; };
  const pairs = s.named.map((p, at) => ({ p, at })).sort((a, b) => rank(a.p[0]) - rank(b.p[0]) || a.at - b.at);
  for (let i = 0; i < pairs.length; i++) out += ` ${pairs[i]!.p[0]}=${printValue(pairs[i]!.p[1])}`;
  return out;
}

/** Whether two values are the same. */
export function sameValue(a: Value, b: Value): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind !== 'list') return a.text === (b as { text: string }).text;
  const other = (b as { items: Value[] }).items;
  if (a.items.length !== other.length) return false;
  for (let i = 0; i < a.items.length; i++) if (!sameValue(a.items[i]!, other[i]!)) return false;
  return true;
}
