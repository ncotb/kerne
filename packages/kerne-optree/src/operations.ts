// The operation types that change a scene's structure, as typed parameters: each read from an operation's values
// and written back as them. What a type does to a scene is the executor's; `import`, whose options are the
// importers' and healing's, is defined with them.

import { problem, type Problem, type ValueFault } from './codes.ts';
import type { Placement, Stretch } from './placement.ts';
import { printRef, refOf, type Ref } from './refs.ts';
import { list, num, numberOf, str, word, type Value } from './syntax.ts';
import type { Operation } from './tree.ts';

/** Where a placement goes: a component something made, or the scene's root. */
export type Under = Ref | 'root';

/** Each structural operation's parameters, by its type's name. */
export interface OperationParams {
  /** An empty component, placed nowhere: `<id>.1`. */
  component: { name: string };
  /** A component or part placed under a component or the root: the occurrence or part reference is `<id>.1`. */
  instantiate: { of: Ref; under: Under; placement: Placement; name?: string };
  /** A node named anew. */
  rename: { node: Ref; name: string };
  /** A node taken out: a placement alone, a definition with every placement of it. */
  remove: { node: Ref };
  /** A placement moved under another component or the root, with its placement there. */
  reparent: { node: Ref; under: Under; placement: Placement };
  /** A placement given another transform: the whole of it, not a difference. */
  move: { node: Ref; placement: Placement };
  /** A copy of a part with a stretch baked in, `<id>.1`, and the part references that place the copy from then on. */
  stretch: { part: Ref; stretch: Stretch; to: Ref[] };
  /** A placement pointed at another definition: a part reference at a part, an occurrence at a component. */
  retarget: { node: Ref; to: Ref };
}

/** A structural operation type's name. */
export type OperationType = keyof OperationParams;

/** The order each type's keys are written in. */
export const KEY_ORDER: { [T in OperationType]: readonly string[] } = {
  component: [], instantiate: ['under', 't', 'r', 'name'], rename: [], remove: [], reparent: ['under', 't', 'r'],
  move: ['t', 'r'], stretch: ['mirror', 'scale', 'm', 'to'], retarget: [],
};

/** Whether a name is a structural operation type's. */
export const isOperationType = (type: string): type is OperationType => Object.hasOwn(KEY_ORDER, type);

/** The key order of any type, for `printOptree`: none for a type that isn't one of these. */
export const keyOrder = (type: string): readonly string[] => (isOperationType(type) ? KEY_ORDER[type] : []);

/** An operation's parameters read, or why its values are not its type's. */
type Reader = { op: Operation; used: Set<string>; fault?: Problem };

function bad(r: Reader, at: string, fault: ValueFault): undefined {
  r.fault ??= problem('optree.badOperation', { operation: r.op.id, type: r.op.type, at, fault });
  return undefined;
}
function key(r: Reader, k: string): Value | undefined {
  r.used.add(k);
  for (const [name, v] of r.op.named) if (name === k) return v;
  return undefined;
}
function refAt(r: Reader, v: Value | undefined, at: string): Ref | undefined {
  if (v === undefined) return bad(r, at, 'missing');
  const ref = v.kind === 'word' ? refOf(v.text) : undefined;
  return ref ?? bad(r, at, 'notName');
}
function stringAt(r: Reader, v: Value | undefined, at: string): string | undefined {
  if (v === undefined) return bad(r, at, 'missing');
  return v.kind === 'string' ? v.text : bad(r, at, 'notString');
}
function numbersAt(r: Reader, v: Value | undefined, at: string, count: number): number[] | undefined {
  if (v === undefined) return undefined;
  if (v.kind !== 'list' || v.items.length !== count) return bad(r, at, 'notNumber');
  const out: number[] = [];
  for (const item of v.items) {
    const n = numberOf(item);
    if (n === undefined) return bad(r, at, 'notNumber');
    out.push(n);
  }
  return out;
}
function placementAt(r: Reader): Placement {
  const t = numbersAt(r, key(r, 't'), 't', 3), rot = numbersAt(r, key(r, 'r'), 'r', 4);
  if (rot && !(Math.hypot(rot[0]!, rot[1]!, rot[2]!) > 0)) bad(r, 'r', 'zeroAxis');
  const p: Placement = { t: (t as [number, number, number] | undefined) ?? [0, 0, 0] };
  if (rot) p.r = rot as [number, number, number, number];
  return p;
}
function underAt(r: Reader): Under {
  const v = key(r, 'under');
  if (v === undefined || (v.kind === 'word' && v.text === 'root')) return 'root';
  return refAt(r, v, 'under') ?? 'root';
}
function stretchAt(r: Reader): Stretch | undefined {
  const mirror = key(r, 'mirror'), scale = key(r, 'scale'), m = key(r, 'm');
  const given = (mirror ? 1 : 0) + (scale ? 1 : 0) + (m ? 1 : 0);
  if (given !== 1) return bad(r, 'stretch', given ? 'conflict' : 'missing');
  if (mirror) {
    const a = mirror.kind === 'word' ? mirror.text : '';
    return a === 'x' || a === 'y' || a === 'z' ? { kind: 'mirror', axis: a } : bad(r, 'mirror', 'unknown');
  }
  if (scale) {
    const one = numberOf(scale);
    if (one !== undefined) return { kind: 'scale', factor: one };
    const three = numbersAt(r, scale, 'scale', 3);
    return three && { kind: 'scales', factors: three as [number, number, number] };
  }
  const nine = numbersAt(r, m, 'm', 9);
  return nine && { kind: 'matrix', m: nine };
}

/**
 * A structural operation's parameters read from its values: `undefined` where its type is not one of these, a
 * problem (`optree.badOperation`: which value, and what is wrong with it) where its values are not its type's.
 */
export function decode(op: Operation): { [T in OperationType]: { type: T; params: OperationParams[T] } }[OperationType]
  | Problem | undefined {
  if (!isOperationType(op.type)) return undefined;
  const r: Reader = { op, used: new Set() };
  const args = (count: number): void => { if (op.args.length > count) bad(r, 'values', 'unknown'); };
  let out: { type: OperationType; params: unknown };
  switch (op.type) {
    case 'component':
      args(1);
      out = { type: op.type, params: { name: stringAt(r, op.args[0], 'name') } };
      break;
    case 'instantiate': {
      args(1);
      const name = key(r, 'name');
      const params: Partial<OperationParams['instantiate']> = { of: refAt(r, op.args[0], 'of'), under: underAt(r),
        placement: placementAt(r) };
      if (name !== undefined) params.name = stringAt(r, name, 'name');
      out = { type: op.type, params };
      break;
    }
    case 'rename':
      args(2);
      out = { type: op.type, params: { node: refAt(r, op.args[0], 'node'), name: stringAt(r, op.args[1], 'name') } };
      break;
    case 'remove':
      args(1);
      out = { type: op.type, params: { node: refAt(r, op.args[0], 'node') } };
      break;
    case 'reparent':
      args(1);
      out = { type: op.type, params: { node: refAt(r, op.args[0], 'node'), under: underAt(r),
        placement: placementAt(r) } };
      break;
    case 'move':
      args(1);
      out = { type: op.type, params: { node: refAt(r, op.args[0], 'node'), placement: placementAt(r) } };
      break;
    case 'stretch': {
      args(1);
      const to: Ref[] = [], v = key(r, 'to');
      if (v !== undefined) {
        if (v.kind !== 'list') bad(r, 'to', 'notName');
        else for (const item of v.items) { const ref = refAt(r, item, 'to'); if (ref) to.push(ref); }
      }
      out = { type: op.type, params: { part: refAt(r, op.args[0], 'part'), stretch: stretchAt(r), to } };
      break;
    }
    case 'retarget':
      args(2);
      out = { type: op.type, params: { node: refAt(r, op.args[0], 'node'), to: refAt(r, op.args[1], 'to') } };
      break;
  }
  for (const [k] of op.named) if (!r.used.has(k)) bad(r, k, 'unknown');
  return r.fault ?? (out as ReturnType<typeof decode>);
}

const ref = (r: Ref): Value => word(printRef(r));
const numbers = (ns: readonly number[]): Value => list(ns.map(num));

function placementPairs(p: Placement): [string, Value][] {
  const out: [string, Value][] = [];
  if (p.t[0] !== 0 || p.t[1] !== 0 || p.t[2] !== 0) out.push(['t', numbers(p.t)]);
  if (p.r) out.push(['r', numbers(p.r)]);
  return out;
}
const underPairs = (u: Under): [string, Value][] => (u === 'root' ? [] : [['under', ref(u)]]);

/**
 * A structural operation of an id from its parameters, as `decode` reads it back: what is the default (the root, no
 * translation, no rotation) is left out.
 */
export function encode<T extends OperationType>(id: string, type: T, params: OperationParams[T], suppressed = false):
Operation {
  const p = params as OperationParams[OperationType];
  let args: Value[] = [], named: [string, Value][] = [];
  if (type === 'component') args = [str((p as OperationParams['component']).name)];
  else if (type === 'instantiate') {
    const q = p as OperationParams['instantiate'];
    args = [ref(q.of)];
    named = underPairs(q.under).concat(placementPairs(q.placement));
    if (q.name !== undefined) named.push(['name', str(q.name)]);
  } else if (type === 'rename') {
    const q = p as OperationParams['rename'];
    args = [ref(q.node), str(q.name)];
  } else if (type === 'remove') args = [ref((p as OperationParams['remove']).node)];
  else if (type === 'reparent') {
    const q = p as OperationParams['reparent'];
    args = [ref(q.node)];
    named = underPairs(q.under).concat(placementPairs(q.placement));
  } else if (type === 'move') {
    const q = p as OperationParams['move'];
    args = [ref(q.node)];
    named = placementPairs(q.placement);
  } else if (type === 'stretch') {
    const q = p as OperationParams['stretch'], s = q.stretch;
    args = [ref(q.part)];
    named = [s.kind === 'mirror' ? ['mirror', word(s.axis)] : s.kind === 'scale' ? ['scale', num(s.factor)]
      : s.kind === 'scales' ? ['scale', numbers(s.factors)] : ['m', numbers(s.m)]];
    if (q.to.length) named.push(['to', list(q.to.map(ref))]);
  } else {
    const q = p as OperationParams['retarget'];
    args = [ref(q.node), ref(q.to)];
  }
  return { kind: 'operation', id, type, suppressed, args, named };
}
