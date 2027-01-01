// What is wrong with a saved fragment or part entry: a code and data, which logic reads, and the one place their
// words are made.

import type { BlobErrorCode } from './blobs.ts';

/** What was wrong with bytes read back: the blob's own fault, or what it held. */
export type BytesFault = BlobErrorCode | 'version' | 'shape' | 'model' | 'analysis';

/** Each problem's data, by its code. */
export interface FragmentProblemData {
  /** A fragment's or a part entry's bytes that can't be read (`what` says which). */
  'fragment.badBytes': { what: 'fragment' | 'entry'; fault: BytesFault };
  /** A fragment's part whose geometry's key the store hasn't. */
  'fragment.partMissing': { part: number; key: string };
  /** A part entry's bytes whose SHA-256 isn't the key they were given under. */
  'fragment.keyMismatch': { key: string; actual: string };
}

/** A problem's code. */
export type FragmentProblemCode = keyof FragmentProblemData;

/** A problem: its code, its data, and the words for people (made from the data, never read back). */
export type FragmentProblem = { [C in FragmentProblemCode]: { code: C; data: FragmentProblemData[C];
  message: string } }[FragmentProblemCode];

const FAULT_WORDS: Record<BytesFault, string> = { magic: 'not a blob', truncated: 'cut short',
  header: 'a broken header', arrayType: 'an array of a type blobs don\'t hold',
  reservedKey: 'a value blobs can\'t hold', bigEndian: 'a big-endian host', version: 'a version this doesn\'t read',
  shape: 'not what is written there', model: 'a B-rep model that doesn\'t open',
  analysis: 'an analysis that doesn\'t open' };

/** Each code's words. */
export const FRAGMENT_PROBLEM_MESSAGES: { [C in FragmentProblemCode]: (data: FragmentProblemData[C]) => string } = {
  'fragment.badBytes': (d) => `a ${d.what === 'entry' ? 'part entry' : 'fragment'} that can't be read: `
    + FAULT_WORDS[d.fault],
  'fragment.partMissing': (d) => `part ${d.part}'s geometry ${d.key} isn't in the store`,
  'fragment.keyMismatch': (d) => `a part entry given as ${d.key} hashes to ${d.actual}`,
};

/** A problem of a code, its words made. */
export function fragmentProblem<C extends FragmentProblemCode>(code: C, data: FragmentProblemData[C]):
  FragmentProblem {
  return { code, data, message: FRAGMENT_PROBLEM_MESSAGES[code](data) } as FragmentProblem;
}

/** Whether a result is a problem, of that code where one is given (its data then typed). */
export function isFragmentProblem<C extends FragmentProblemCode>(r: unknown, code?: C):
  r is Extract<FragmentProblem, { code: C }> {
  const c = (r as { code?: unknown } | null | undefined)?.code;
  return typeof c === 'string' && Object.hasOwn(FRAGMENT_PROBLEM_MESSAGES, c) && (code === undefined || c === code);
}
