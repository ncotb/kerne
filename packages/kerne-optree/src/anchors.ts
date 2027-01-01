// Anchors: records in the text that keep, for a name something refers to, the evidence its maker knew it by, so a
// tree whose makers have no earlier result at hand (a text loaded without its binary) can give the names back.
// `anchor a1.57 key=value ...` anchors a node; `anchor (a1.3 a1.57) at="faces/face#12" key=value ...` something
// below a part (`at`, within the part the names' path reaches). What the pairs mean is the maker's type's to say.

import { problem, type Problem } from './codes.ts';
import { printRef, type Ref, refOf } from './refs.ts';
import { printStatement, str, type Statement, type Value, word } from './syntax.ts';
import type { Optree } from './tree.ts';

/** One anchor. */
export interface Anchor {
  /** The name anchored, or below a part the path of names to the part. */
  names: Ref[];
  /** Below a part: what within it (`faces/face#12`); absent for a node's anchor. */
  at?: string;
  /** The evidence, as its maker's type says it: every pair but `at`, in order. */
  values: [string, Value][];
}

/** The record type of an anchor. */
export const ANCHOR = 'anchor';

/** An anchor record read, or what's wrong with it (`line`: where it stands). */
export function anchorOf(s: Statement, line = 0): Anchor | Problem {
  const bad = (fault: 'name' | 'at'): Problem => problem('optree.badAnchor', { line, fault });
  if (s.args.length !== 1 || s.suppressed) return bad('name');
  const a = s.args[0]!;
  const words = a.kind === 'list' ? a.items : [a];
  const names: Ref[] = [];
  for (const w of words) {
    const ref = w.kind === 'word' ? refOf(w.text) : undefined;
    if (!ref) return bad('name');
    names.push(ref);
  }
  if (!names.length) return bad('name');
  let at: string | undefined;
  const values: [string, Value][] = [];
  for (const [k, v] of s.named) {
    if (k !== 'at') { values.push([k, v]); continue; }
    if (v.kind !== 'string') return bad('at');
    at = v.text;
  }
  if ((a.kind === 'list') !== (at !== undefined)) return bad('at');
  return at !== undefined ? { names, at, values } : { names, values };
}

/** An anchor as its record. */
export function anchorRecord(anchor: Anchor): Statement {
  const names = anchor.names.map((r) => word(printRef(r)));
  const arg: Value = anchor.at !== undefined ? { kind: 'list', items: names } : names[0]!;
  const named: [string, Value][] = anchor.at !== undefined ? [['at', str(anchor.at)]] : [];
  for (const p of anchor.values) named.push(p);
  return { suppressed: false, type: ANCHOR, args: [arg], named };
}

/** The tree's anchors, in the text's order (records that aren't anchors left out). */
export function anchorsOf(optree: Optree): Anchor[] {
  const out: Anchor[] = [];
  for (const r of optree.records) {
    if (r.type !== ANCHOR) continue;
    const a = anchorOf(r);
    if (!('code' in a)) out.push(a);
  }
  return out;
}

/** The operation an anchor is handed to: the maker of the last of its names (a node, or the part it lies in). */
export const anchorMaker = (anchor: Anchor): string => anchor.names[anchor.names.length - 1]!.operation;

/**
 * The tree with these anchors in place of its own, after its other records, in one order (by their records' text),
 * so a save writes the same text for the same anchors. An anchor named twice is written once.
 */
export function withAnchors(optree: Optree, anchors: readonly Anchor[]): Optree {
  const lines = new Map<string, Statement>();
  for (const a of anchors) {
    const r = anchorRecord(a);
    lines.set(printStatement(r), r);
  }
  const sorted = Array.from(lines.keys()).sort();
  const records = optree.records.filter((r) => r.type !== ANCHOR);
  for (const k of sorted) records.push(lines.get(k)!);
  return { ...optree, records };
}
