// The raw instance model: Part 21 values exactly as written, with no schema knowledge. See README.md.

import { STEP_DIAGNOSTIC_MESSAGES, type StepDiagnosticCode, type StepDiagnosticData } from './codes.ts';

/**
 * A Part 21 value exactly as written, tagged by its kind `k`. Lists are canonical (`makeList`): a non-empty list of
 * reals, of ints (none a bigint) or of references only is `reals`, `ints` or `refs`, never `list`.
 */
export type Value =
  | { k: 'int'; v: number | bigint }
  | { k: 'real'; v: number }
  | { k: 'str'; v: string } // decoded Unicode
  | { k: 'enum'; v: string } // without the dots; includes booleans and logicals: T, F, U
  | { k: 'ref'; v: number } // #12
  | { k: 'bin'; v: string } // hex digits; the first digit is the count of unused bits
  | { k: 'unset' } // $
  | { k: 'derived' } // *
  | { k: 'list'; v: Value[] } // a list that isn't one of the three below, including the empty list
  | { k: 'reals'; v: number[] | Float64Array } // a non-empty list of reals only
  | { k: 'ints'; v: number[] | Int32Array | Float64Array } // a non-empty list of ints only, none of them a bigint
  | { k: 'refs'; v: number[] | Uint32Array } // a non-empty list of references only
  | { k: 'typed'; type: string; v: Value }; // LENGTH_MEASURE(5.)

/** The list kinds. */
export type ListValue = Extract<Value, { k: 'list' | 'reals' | 'ints' | 'refs' }>;

/**
 * Lists of at least this many numbers or references are stored in typed arrays; shorter ones in plain arrays, which
 * V8 already stores unboxed and which are cheaper to create. Storage is not part of a value's meaning.
 */
export const TYPED_ARRAY_MIN = 16;

/**
 * The canonical value for a list: `reals`, `ints` or `refs` when every element is of that kind (and no int is a
 * bigint), else `list`. The parser and the JSON loader produce only canonical lists, so two models of the same data
 * are deeply equal.
 */
export function makeList(items: Value[]): ListValue {
  const n = items.length;
  if (n === 0) return { k: 'list', v: items };
  const k = items[0]!.k;
  if (k !== 'real' && k !== 'int' && k !== 'ref') return { k: 'list', v: items };
  // Whether every int fits an Int32Array, or every ref a Uint32Array; else a Float64Array holds them unchanged (even
  // invalid ones, which the writers then reject).
  let fits = true;
  for (let i = 0; i < n; i++) {
    const e = items[i]!;
    if (e.k !== k) return { k: 'list', v: items };
    if (k === 'int') {
      const x = e.v as number | bigint;
      if (typeof x === 'bigint') return { k: 'list', v: items };
      if ((x | 0) !== x) fits = false;
    } else if (k === 'ref' && (e.v as number) >>> 0 !== e.v) {
      fits = false;
    }
  }
  if (n < TYPED_ARRAY_MIN) {
    const a = new Array<number>(n);
    for (let i = 0; i < n; i++) a[i] = (items[i] as { v: number }).v;
    return { k: k === 'real' ? 'reals' : k === 'int' ? 'ints' : 'refs', v: a } as ListValue;
  }
  const a = k === 'real' || !fits ? new Float64Array(n) : k === 'int' ? new Int32Array(n) : new Uint32Array(n);
  for (let i = 0; i < n; i++) a[i] = (items[i] as { v: number }).v;
  return { k: k === 'real' ? 'reals' : k === 'int' ? 'ints' : 'refs', v: a } as ListValue;
}

/** A list's elements as values, whatever its kind. */
export function listItems(v: ListValue): Value[] {
  if (v.k === 'list') return v.v;
  const k = v.k === 'reals' ? 'real' : v.k === 'ints' ? 'int' : 'ref';
  return Array.from(v.v as ArrayLike<number>, (x) => ({ k, v: x }) as Value);
}

/** One entity record: a simple instance's body, a partial of a complex instance, or a header entity. */
export interface EntityRecord {
  /** The entity's name, uppercase. */
  type: string;
  /** Its parameters in the order written. */
  attrs: Value[];
}

/** A decoded data instance: simple, with one record's type and attributes, or complex, with its partial records. */
export type Instance =
  | { id: number; type: string; attrs: Value[] } // simple: #1=TYPE(...)
  | { id: number; parts: EntityRecord[] }; // complex: #1=(A(...)B(...))

/** A diagnostic's severity, from `error` down to `info`. */
export type Severity = 'error' | 'warning' | 'info';

/** A problem in the input, with a code and its data; problems in input are diagnostics, never throws. */
export interface Diagnostic {
  /** How bad it is. */
  severity: Severity;
  /** For people; logic tests `code` and reads `data`, never this. */
  message: string;
  /** Byte offset in the input, when known. */
  offset?: number;
  /** Instance id, when the problem belongs to one instance. */
  id?: number;
  /** What it says, for code (as cad-scene's codes.ts): every parser diagnostic has one (codes.ts). */
  code: StepDiagnosticCode;
  /** The code's data. */
  data: StepDiagnosticData[StepDiagnosticCode];
}

/** A diagnostic with a code: its message made from its data. */
export type StepCodedDiagnostic<C extends StepDiagnosticCode = StepDiagnosticCode> = { [K in C]: {
  severity: Severity;
  message: string;
  offset?: number;
  id?: number;
  code: K;
  data: StepDiagnosticData[K];
} }[C];

/** A diagnostic of `code` with `data`, its message the code's (a place added by the caller where it has one). */
export function stepCoded<C extends StepDiagnosticCode>(severity: Severity, code: C, data: StepDiagnosticData[C]):
  StepCodedDiagnostic<C> {
  const message = (STEP_DIAGNOSTIC_MESSAGES as Record<StepDiagnosticCode, (d: unknown) => string>)[code](data);
  return { severity, message, code, data } as unknown as StepCodedDiagnostic<C>;
}

/** Whether `d` has code `code` (its `data` then that code's). */
export function stepHasCode<C extends StepDiagnosticCode>(d: { code?: StepDiagnosticCode }, code: C):
  d is StepCodedDiagnostic<C> {
  return d.code === code;
}

/** What a malformed instance's decoding met: a ParseError's `code`. */
export type ParseErrorCode = 'emptyComplex' | 'textAfterList' | 'unterminatedComment' | 'expectedChar'
  | 'textAfterEnd' | 'expectedDigits' | 'expectedKeyword' | 'expectedCommaOrParen' | 'unterminatedString'
  | 'invalidBinaryDigit' | 'unterminatedBinary' | 'invalidEnumeration' | 'unexpectedEnd' | 'unexpectedChar'
  | 'expectedNumber';

/** A malformed instance: what was met (`code`) and where (`offset`, a byte); the message is for people. */
export class ParseError extends Error {
  /** Byte offset in the input where decoding failed. */
  readonly offset: number;
  /** What was met, for code to test; the message is for people. */
  readonly code: ParseErrorCode;
  constructor(message: string, offset: number, code: ParseErrorCode) {
    super(`${message} at byte ${offset}`);
    this.name = 'ParseError';
    this.offset = offset;
    this.code = code;
  }
}
