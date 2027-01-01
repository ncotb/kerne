// Appearance overrides as the optree's text keeps them: one `appearance` line a node, after the tree.
//
//   appearance a1.57 hidden
//   appearance (a1.3 a1.57) transparent at="faces/face#12" alpha=0.25 reveal=no
//
// The node is the stable names of the placements from a root down to it (one name written bare, several as a list),
// so the optree's own rules see what operations a line depends on; `at`, what names a detail below a part. A slot
// that is true is written as its name alone, false as `name=no`, a number as it is, a string quoted, a list of
// those as a list. A slot holding anything else, or named by what is no key of the language, is not written.

import { isKey, list, num, numberOf, printRef, refOf, str, word, type Statement, type Value }
  from '@ncotb/kerne-optree';
import type { Json, Override, OverrideChange } from './types.ts';

/** The record type's name. */
export const APPEARANCE_RECORD = 'appearance';

/** A key split: its leading stable names, and what follows them. */
function split(key: string): { names: string[]; detail: string } {
  const names: string[] = [];
  let from = 0;
  while (from < key.length) {
    let to = key.indexOf('/', from);
    if (to < 0) to = key.length;
    const name = key.slice(from, to), ref = refOf(name);
    // (Only a name in the form it is printed in: the key must read back the same.)
    if (!ref || printRef(ref) !== name) break;
    names.push(name);
    from = to + 1;
  }
  return { names, detail: key.slice(Math.min(from, key.length)) };
}

function valueOf(v: Json): Value | undefined {
  if (typeof v === 'boolean') return word(v ? 'yes' : 'no');
  if (typeof v === 'number') return Number.isFinite(v) ? num(v) : undefined;
  if (typeof v === 'string') return str(v);
  if (!Array.isArray(v)) return undefined;
  const items: Value[] = [];
  for (let i = 0; i < v.length; i++) {
    const item = valueOf(v[i]!);
    if (!item) return undefined;
    items.push(item);
  }
  return list(items);
}

function jsonOf(v: Value): Json | undefined {
  if (v.kind === 'string') return v.text;
  if (v.kind === 'list') {
    const out: Json[] = [];
    for (let i = 0; i < v.items.length; i++) {
      const item = jsonOf(v.items[i]!);
      if (item === undefined) return undefined;
      out.push(item);
    }
    return out;
  }
  if (v.text === 'yes') return true;
  if (v.text === 'no') return false;
  return numberOf(v);
}

/**
 * Overrides as records, in the order of their keys (so the same overrides give the same lines however they were
 * made), each one's slots in the order of their names. A key that starts with no stable name is not written.
 */
export function recordsOf(overrides: Iterable<[string, Override]>): Statement[] {
  const sorted = Array.from(overrides).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const out: Statement[] = [];
  for (const [key, override] of sorted) {
    const { names, detail } = split(key);
    if (!names.length) continue;
    const args: Value[] = [names.length === 1 ? word(names[0]!) : list(names.map(word))];
    const named: [string, Value][] = detail ? [['at', str(detail)]] : [];
    for (const slot of Object.keys(override).sort()) {
      if (!isKey(slot) || slot === 'at') continue;
      const v = override[slot]!;
      if (v === true) args.push(word(slot));
      else {
        const value = valueOf(v);
        if (value) named.push([slot, value]);
      }
    }
    out.push({ suppressed: false, type: APPEARANCE_RECORD, args, named });
  }
  return out;
}

/** The overrides some records write, a later line's for a node in place of an earlier one's; others passed over. */
export function overridesOf(records: readonly Statement[]): OverrideChange[] {
  const out = new Map<string, Override>();
  for (const r of records) {
    const node = r.args[0];
    if (r.type !== APPEARANCE_RECORD || !node) continue;
    const names = node.kind === 'list' ? node.items : [node];
    let key = '', ok = names.length > 0;
    for (let i = 0; i < names.length && ok; i++) {
      const n = names[i]!;
      if (n.kind !== 'word' || !refOf(n.text)) ok = false;
      else key += (i ? '/' : '') + n.text;
    }
    if (!ok) continue;
    const override: Override = {};
    for (let i = 1; i < r.args.length; i++) {
      const flag = r.args[i]!;
      if (flag.kind === 'word' && isKey(flag.text)) override[flag.text] = true;
    }
    for (const [k, v] of r.named) {
      if (k === 'at') {
        if (v.kind === 'string' && v.text) key += '/' + v.text;
        continue;
      }
      const j = jsonOf(v);
      if (j !== undefined) override[k] = j;
    }
    out.delete(key);
    out.set(key, override);
  }
  return Array.from(out);
}
