// What an operation names and what that makes it need: a value `<id>.<number>` names something the operation of
// that id makes, whatever the types of either, so the rules of order need no knowledge of any operation type.

import { problem, type Problem } from './codes.ts';
import type { Statement, Value } from './syntax.ts';
import type { Node, Operation, Optree } from './tree.ts';

/** The name of something an operation makes. */
export interface Ref {
  /** The id of the operation that makes it. */
  operation: string;
  /** Its number within what that operation makes, from 1. */
  number: number;
}

const REF = /^([a-z][a-z0-9]*)\.([1-9][0-9]*)$/;

/** The name a word writes, or undefined where it writes none. */
export function refOf(text: string): Ref | undefined {
  const m = REF.exec(text);
  if (!m) return undefined;
  const number = Number(m[2]);
  return Number.isSafeInteger(number) ? { operation: m[1]!, number } : undefined;
}

/** A name as its word. */
export const printRef = (ref: Ref): string => `${ref.operation}.${ref.number}`;

function collect(v: Value, into: Ref[]): void {
  if (v.kind === 'word') {
    const r = refOf(v.text);
    if (r) into.push(r);
  } else if (v.kind === 'list') for (let i = 0; i < v.items.length; i++) collect(v.items[i]!, into);
}

/** Every name in an operation's or a record's values, in order, repeats included. Strings name nothing. */
export function refsIn(s: Pick<Statement, 'args' | 'named'>): Ref[] {
  const out: Ref[] = [];
  for (let i = 0; i < s.args.length; i++) collect(s.args[i]!, out);
  for (let i = 0; i < s.named.length; i++) collect(s.named[i]![1], out);
  return out;
}

/** The ids of the operations an operation names something of, each once, itself left out. */
export function needs(operation: Operation): string[] {
  const refs = refsIn(operation), out: string[] = [];
  for (let i = 0; i < refs.length; i++) {
    const id = refs[i]!.operation;
    if (id !== operation.id && !out.includes(id)) out.push(id);
  }
  return out;
}

/** An operation where it stands in the tree's order. */
export interface Leaf {
  /** The operation. */
  operation: Operation;
  /** Whether it runs: above the bar, and neither it nor a group around it suppressed. */
  runs: boolean;
  /** Whether it is below the bar. */
  rolledBack: boolean;
  /** Whether it or a group around it is suppressed. */
  suppressed: boolean;
}

/** The tree's operations in the order they run: depth first, children in their order. */
export function leaves(nodes: Node[]): Leaf[] {
  const out: Leaf[] = [];
  let below = false;
  const walk = (list: Node[], suppressed: boolean): void => {
    for (const n of list) {
      if (n.kind === 'bar') below = true;
      else if (n.kind === 'group') walk(n.children, suppressed || n.suppressed);
      else {
        const s = suppressed || n.suppressed;
        out.push({ operation: n, runs: !below && !s, rolledBack: below, suppressed: s });
      }
    }
  };
  walk(nodes, false);
  return out;
}

/** An operation that runs and names something of one that doesn't run before it. */
export interface Unmet {
  /** The operation that runs. */
  operation: string;
  /** The operation it names something of. */
  needs: string;
  /** Why that one doesn't serve: not in the tree, not run (suppressed or below the bar), or after it. */
  why: 'missing' | 'notRun' | 'after';
}

/** The operations that run and cannot find what they name, in the tree's order. */
export function unmet(optree: Optree): Unmet[] {
  const all = leaves(optree.nodes), at = new Map<string, number>(), out: Unmet[] = [];
  for (let i = 0; i < all.length; i++) at.set(all[i]!.operation.id, i);
  for (let i = 0; i < all.length; i++) {
    if (!all[i]!.runs) continue;
    const wants = needs(all[i]!.operation);
    for (let k = 0; k < wants.length; k++) {
      const p = at.get(wants[k]!);
      const why = p === undefined ? 'missing' : p > i ? 'after' : all[p]!.runs ? undefined : 'notRun';
      if (why) out.push({ operation: all[i]!.operation.id, needs: wants[k]!, why });
    }
  }
  return out;
}

/**
 * Whether some operations stand where the order allows: each after every operation in the tree that makes what it
 * names, and before every one that names what it makes. Operations among `placed` are not checked against each
 * other, and one naming an operation the tree lacks is let stand (it fails when run).
 * @returns the first rule broken, in the tree's order, or undefined.
 */
export function orderProblem(optree: Optree, placed: ReadonlySet<string>): Problem | undefined {
  const all = leaves(optree.nodes), at = new Map<string, number>();
  for (let i = 0; i < all.length; i++) at.set(all[i]!.operation.id, i);
  for (let i = 0; i < all.length; i++) {
    const op = all[i]!.operation, wants = needs(op), mine = placed.has(op.id);
    for (let k = 0; k < wants.length; k++) {
      const p = at.get(wants[k]!);
      if (p === undefined || p < i || mine === placed.has(wants[k]!)) continue;
      return mine ? problem('optree.needs', { operation: op.id, needs: wants[k]! })
        : problem('optree.neededBy', { operation: wants[k]!, neededBy: op.id });
    }
  }
  return undefined;
}
