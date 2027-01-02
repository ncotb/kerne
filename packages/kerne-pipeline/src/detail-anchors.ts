// The anchors of details below a part: `anchor (a1.3 a1.9) at="faces/face#12" key=value ...`, the evidence cad-scene's
// detailEvidence writes of a detail a key holds (its module's header says each value), so a text loaded without its
// binary finds the details again (matchAnchoredDetails). Numbers as the text writes any (the shortest digits that read
// back the same); what the evidence computed is already rounded there. A value missing or not of its kind makes the
// anchor bad: its detail is found as one with no anchor (unanchored), and the load says so (import.badAnchor).

import type { DetailEvidence } from '@ncotb/cad-scene';
import { type Anchor, anchorMaker, list, num, numberOf, type Ref, str, type Value, word }
  from '@ncotb/kerne-optree/text';

/** The evidence's values in the order an anchor writes them: each key, and what kind of value it is. */
const KEYS: [keyof DetailEvidence & string, 'number' | 'string' | 'word' | 'numbers' | 'strings' | 'flag'][] = [
  ['tol', 'number'], ['pid', 'string'], ['surf', 'word'], ['sh', 'string'], ['sv', 'number'], ['nv', 'number'],
  ['ne', 'number'], ['vs', 'numbers'], ['in', 'numbers'], ['nf', 'numbers'], ['crv', 'word'], ['ends', 'numbers'],
  ['mid', 'numbers'], ['fs', 'strings'], ['p', 'numbers'], ['item', 'flag'], ['ch', 'string'], ['kept', 'flag'],
];
/** The list values that are points, three numbers each. */
const POINTS = new Set(['vs', 'in', 'nf', 'ends', 'mid', 'p']);

/** The anchor of a detail's evidence, below the part `names` reach (a key's names, the part's last). */
export function evidenceAnchor(names: readonly Ref[], e: DetailEvidence): Anchor {
  const values: [string, Value][] = [];
  const record = e as unknown as Record<string, unknown>;
  for (const [key, kind] of KEYS) {
    const v = record[key];
    if (v === undefined) continue;
    if (kind === 'number') values.push([key, num(v as number)]);
    else if (kind === 'string') values.push([key, str(v as string)]);
    else if (kind === 'word') values.push([key, word(v as string)]);
    else if (kind === 'numbers') values.push([key, list((v as number[]).map((x) => num(x)))]);
    else if (kind === 'strings') values.push([key, list((v as string[]).map((x) => str(x)))]);
    else if (v === true) values.push([key, word('yes')]);
  }
  return { names: [...names], at: e.detail, values };
}

/** A detail anchor's evidence read, or the first key whose value is missing or not of its kind. */
export function readEvidence(a: Anchor): DetailEvidence | { bad: string } {
  const e: Record<string, unknown> = { detail: a.at };
  const given = new Map(a.values);
  for (const [key, kind] of KEYS) {
    const v = given.get(key);
    if (v === undefined) {
      if (key === 'tol') return { bad: key };
      continue;
    }
    if (kind === 'number') {
      const n = numberOf(v);
      if (n === undefined) return { bad: key };
      e[key] = n;
    } else if (kind === 'string' || kind === 'word') {
      if (v.kind !== (kind === 'string' ? 'string' : 'word')) return { bad: key };
      e[key] = v.text;
    } else if (kind === 'numbers') {
      if (v.kind !== 'list') return { bad: key };
      const xs = v.items.map((x) => numberOf(x));
      if (xs.some((x) => x === undefined) || (POINTS.has(key) && xs.length % 3 !== 0)) return { bad: key };
      e[key] = xs as number[];
    } else if (kind === 'strings') {
      if (v.kind !== 'list' || v.items.some((x) => x.kind !== 'string')) return { bad: key };
      e[key] = v.items.map((x) => (x as { text: string }).text);
    } else {
      if (v.kind !== 'word' || v.text !== 'yes') return { bad: key };
      e[key] = true;
    }
  }
  return e as unknown as DetailEvidence;
}

/** An anchor below a part, with the part's stable name (its names' last). */
export const anchorPart = (a: Anchor): string => {
  const last = a.names[a.names.length - 1]!;
  return `${last.operation}.${last.number}`;
};

/**
 * An import's detail anchors among `anchors` read: each part's evidence by its stable name, in the anchors' order,
 * and the bad ones (the part, the detail, the first bad key).
 */
export function detailEvidenceOf(operation: string, anchors: readonly Anchor[]): {
  evidence: Map<string, DetailEvidence[]>; bad: { part: string; detail: string; key: string }[] } {
  const evidence = new Map<string, DetailEvidence[]>(), bad: { part: string; detail: string; key: string }[] = [];
  for (const a of anchors) {
    if (a.at === undefined || anchorMaker(a) !== operation) continue;
    const part = anchorPart(a), e = readEvidence(a);
    if ('bad' in e) { bad.push({ part, detail: a.at, key: e.bad }); continue; }
    const l = evidence.get(part);
    if (l) l.push(e);
    else evidence.set(part, [e]);
  }
  return { evidence, bad };
}
