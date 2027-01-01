// Edits of an optree. Each makes another tree, sharing what it doesn't change, or says why it can't be done; none
// changes the tree given. An edit that would put an operation before one that makes what it names, or after one
// that names what it makes, is refused; deleting or suppressing an operation others need is not (they fail when
// run, and say so).

import { problem, type Problem } from './codes.ts';
import { leaves, orderProblem, refOf, refsIn } from './refs.ts';
import type { Value } from './syntax.ts';
import type { Group, Node, Operation, Optree } from './tree.ts';

/** A place in the tree: before the child of that index in a group, or in the top level where no group is named. */
export interface Place {
  /** The group's id; undefined for the top level. */
  parent?: string;
  /** The index among its children the first node placed takes: 0 to their count. */
  index: number;
}

/** A node found. */
export interface Found {
  /** The node. */
  node: Operation | Group;
  /** Where it stands. */
  place: Place;
}

/** The node of an id and its place, or undefined. */
export function find(optree: Optree, id: string): Found | undefined {
  const walk = (nodes: Node[], parent: string | undefined): Found | undefined => {
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i]!;
      if (n.kind === 'bar') continue;
      if (n.id === id) return { node: n, place: parent === undefined ? { index: i } : { parent, index: i } };
      if (n.kind === 'group') {
        const f = walk(n.children, n.id);
        if (f) return f;
      }
    }
    return undefined;
  };
  return walk(optree.nodes, undefined);
}

/** The ids of the operations in some nodes, groups' included. */
function operationIds(nodes: Node[], into = new Set<string>()): Set<string> {
  for (const n of nodes) {
    if (n.kind === 'operation') into.add(n.id);
    else if (n.kind === 'group') operationIds(n.children, into);
  }
  return into;
}

function hasBar(nodes: Node[]): boolean {
  for (const n of nodes) {
    if (n.kind === 'bar' || (n.kind === 'group' && hasBar(n.children))) return true;
  }
  return false;
}

/** Some nodes without the bar, wherever in them it is. */
function withoutBar(nodes: Node[]): Node[] {
  if (!hasBar(nodes)) return nodes;
  const out: Node[] = [];
  for (const n of nodes) {
    if (n.kind === 'group') out.push({ ...n, children: withoutBar(n.children) });
    else if (n.kind !== 'bar') out.push(n);
  }
  return out;
}

/** The children of `parent` (the top level's where undefined) mapped, every list on the way copied. */
function mapChildren(nodes: Node[], parent: string | undefined, f: (children: Node[]) => Node[] | undefined):
Node[] | undefined {
  if (parent === undefined) return f(nodes);
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i]!;
    if (n.kind !== 'group') continue;
    const children = n.id === parent ? f(n.children) : mapChildren(n.children, parent, f);
    if (!children) continue;
    const out = nodes.slice();
    out[i] = { ...n, children };
    return out;
  }
  return undefined;
}

function placed(optree: Optree, nodes: Node[], at: Place): Optree | Problem {
  const bad = (): Problem => problem('optree.badPlace', { parent: at.parent, index: at.index });
  if (!Number.isInteger(at.index) || at.index < 0) return bad();
  let fits = true;
  const out = mapChildren(optree.nodes, at.parent, (children) => {
    if (at.index > children.length) { fits = false; return undefined; }
    return children.slice(0, at.index).concat(nodes, children.slice(at.index));
  });
  return out && fits ? { ...optree, nodes: out } : bad();
}

/** A node of the tree replaced by others (by none: taken out). */
function swapped(optree: Optree, id: string, by: Node[]): Optree {
  const at = find(optree, id)!.place;
  const nodes = mapChildren(optree.nodes, at.parent,
    (children) => children.slice(0, at.index).concat(by, children.slice(at.index + 1)))!;
  return { ...optree, nodes };
}

const noNode = (id: string): Problem => problem('optree.unknownNode', { id });

/**
 * Nodes put into the tree at a place, in their order. Their ids must be new to the tree (`fresh`, `copies`).
 * Refused where an operation among them would stand on the wrong side of one it needs or that needs it.
 */
export function insert(optree: Optree, nodes: Node[], at: Place): Optree | Problem {
  const out = placed(optree, nodes, at);
  if ('code' in out) return out;
  return orderProblem(out, operationIds(nodes)) ?? out;
}

/**
 * A node taken out of the tree, a group with everything in it. The records that name what its operations make go
 * with it. The bar, where it was inside a group taken out, stays at the group's place.
 */
export function remove(optree: Optree, id: string): Optree | Problem {
  const found = find(optree, id);
  if (!found) return noNode(id);
  const inside = [found.node as Node], gone = operationIds(inside);
  const out = swapped(optree, id, hasBar(inside) ? [{ kind: 'bar' }] : []);
  const records = out.records.filter((r) => {
    const refs = refsIn(r);
    for (let i = 0; i < refs.length; i++) if (gone.has(refs[i]!.operation)) return false;
    return true;
  });
  return records.length === out.records.length ? out : { ...out, records };
}

/**
 * A node moved to a place, a group with everything in it. The place is counted in the tree with the node taken out.
 * Refused where an operation moved would pass one it needs or one that needs it, or a group would go into itself.
 * The bar is not carried: where it was inside a group moved, it stays at the place the group left.
 */
export function move(optree: Optree, id: string, at: Place): Optree | Problem {
  const found = find(optree, id);
  if (!found) return noNode(id);
  const inside = [found.node as Node], carried = withoutBar(inside);
  if (at.parent !== undefined) {
    if (at.parent === id || (found.node.kind === 'group' && find({ ...optree, nodes: found.node.children },
      at.parent))) return problem('optree.intoItself', { id });
  }
  const out = placed(swapped(optree, id, hasBar(inside) ? [{ kind: 'bar' }] : []), carried, at);
  if ('code' in out) return out;
  return orderProblem(out, operationIds(carried)) ?? out;
}

/**
 * The rollback bar moved to a place (counted with the bar taken out), or taken away where no place is given, which
 * runs everything.
 */
export function moveBar(optree: Optree, at?: Place): Optree | Problem {
  const bare = hasBar(optree.nodes) ? { ...optree, nodes: withoutBar(optree.nodes) } : optree;
  return at ? placed(bare, [{ kind: 'bar' }], at) : bare;
}

/**
 * An operation replaced by another of its id (its type, values or suppression edited), in its place. Refused where
 * what it names would put it on the wrong side of an operation it needs.
 */
export function change(optree: Optree, operation: Operation): Optree | Problem {
  const found = find(optree, operation.id);
  if (!found || found.node.kind !== 'operation') return noNode(operation.id);
  const out = swapped(optree, operation.id, [operation]);
  return orderProblem(out, new Set([operation.id])) ?? out;
}

/** A node suppressed or not. */
export function suppress(optree: Optree, id: string, suppressed: boolean): Optree | Problem {
  const found = find(optree, id);
  if (!found) return noNode(id);
  return found.node.suppressed === suppressed ? optree : swapped(optree, id, [{ ...found.node, suppressed }]);
}

/** A group renamed. */
export function renameGroup(optree: Optree, id: string, name: string): Optree | Problem {
  const found = find(optree, id);
  if (!found || found.node.kind !== 'group') return noNode(id);
  return swapped(optree, id, [{ ...found.node, name }]);
}

/** An id the tree hasn't had, for an operation (`a<n>`) or a group (`g<n>`), and the tree that has given it. */
export function fresh(optree: Optree, kind: 'operation' | 'group'): { optree: Optree; id: string } {
  return { optree: { ...optree, nextId: optree.nextId + 1 }, id: (kind === 'group' ? 'g' : 'a') + optree.nextId };
}

/**
 * Nodes that stand next to each other under one parent gathered into a new group in their place, in the tree's
 * order; the bar, where it stands between them, goes in with them.
 */
export function group(optree: Optree, ids: string[], name: string): { optree: Optree; id: string } | Problem {
  const refused = (): Problem => problem('optree.notNeighbours', { ids });
  if (ids.length === 0) return refused();
  const places: Place[] = [];
  for (let i = 0; i < ids.length; i++) {
    const f = find(optree, ids[i]!);
    if (!f) return noNode(ids[i]!);
    if (f.place.parent !== places[0]?.parent && i > 0) return refused();
    places.push(f.place);
  }
  let first = places[0]!.index, last = first;
  for (let i = 1; i < places.length; i++) {
    first = Math.min(first, places[i]!.index);
    last = Math.max(last, places[i]!.index);
  }
  const made = fresh(optree, 'group');
  let ok = true;
  const nodes = mapChildren(made.optree.nodes, places[0]!.parent, (children) => {
    const taken = children.slice(first, last + 1);
    let named = 0;
    for (let i = 0; i < taken.length; i++) if (taken[i]!.kind !== 'bar') named++;
    if (named !== ids.length) { ok = false; return undefined; }
    const g: Group = { kind: 'group', id: made.id, name, suppressed: false, children: taken };
    return children.slice(0, first).concat([g], children.slice(last + 1));
  });
  return nodes && ok ? { optree: { ...made.optree, nodes }, id: made.id } : refused();
}

/** A group taken away, what it held left in its place. A suppressed group's children are left suppressed. */
export function ungroup(optree: Optree, id: string): Optree | Problem {
  const found = find(optree, id);
  if (!found || found.node.kind !== 'group') return noNode(id);
  const g = found.node;
  const children = !g.suppressed ? g.children
    : g.children.map((c) => (c.kind === 'bar' ? c : { ...c, suppressed: true }));
  return swapped(optree, id, children);
}

function renamed(v: Value, ids: ReadonlyMap<string, string>): Value {
  if (v.kind === 'list') return { kind: 'list', items: v.items.map((x) => renamed(x, ids)) };
  if (v.kind !== 'word') return v;
  const r = refOf(v.text), to = r && ids.get(r.operation);
  return to ? { kind: 'word', text: `${to}.${r.number}` } : v;
}

/**
 * Every word in an operation's values (lists included) that is the name `from`, written `to`: the edit a repair is,
 * pointing each reference to a name at another. Whole names only: a string, a word that merely contains `from`, and
 * the records are left as they are (a host rewrites its own keys). Refused where `from` or `to` isn't a name
 * (`optree.notName`), or where an operation rewritten would stand before the one that makes `to`, as `change`
 * refuses. Where nothing names `from`, or `from` is `to`, the tree itself.
 */
export function refer(optree: Optree, from: string, to: string): Optree | Problem {
  if (!refOf(from)) return problem('optree.notName', { at: 'from', text: from });
  if (!refOf(to)) return problem('optree.notName', { at: 'to', text: to });
  if (from === to) return optree;
  const changed = new Set<string>();
  // (Each returns what it was given where nothing in it changes, so the new tree shares it.)
  const value = (v: Value): Value => {
    if (v.kind === 'word') return v.text === from ? { kind: 'word', text: to } : v;
    if (v.kind !== 'list') return v;
    let items: Value[] | undefined;
    for (let i = 0; i < v.items.length; i++) {
      const x = value(v.items[i]!);
      if (x !== v.items[i]) (items ??= v.items.slice())[i] = x;
    }
    return items ? { kind: 'list', items } : v;
  };
  const nodes = (list: Node[]): Node[] => {
    let out: Node[] | undefined;
    for (let i = 0; i < list.length; i++) {
      const n = list[i]!;
      let m: Node = n;
      if (n.kind === 'group') {
        const children = nodes(n.children);
        if (children !== n.children) m = { ...n, children };
      } else if (n.kind === 'operation') {
        let args: Value[] | undefined, named: [string, Value][] | undefined;
        for (let k = 0; k < n.args.length; k++) {
          const x = value(n.args[k]!);
          if (x !== n.args[k]) (args ??= n.args.slice())[k] = x;
        }
        for (let k = 0; k < n.named.length; k++) {
          const [key, v] = n.named[k]!, x = value(v);
          if (x !== v) (named ??= n.named.slice())[k] = [key, x];
        }
        if (args || named) {
          m = { ...n, ...(args ? { args } : {}), ...(named ? { named } : {}) };
          changed.add(n.id);
        }
      }
      if (m !== n) (out ??= list.slice())[i] = m;
    }
    return out ?? list;
  };
  const out = nodes(optree.nodes);
  if (out === optree.nodes) return optree;
  // Each operation rewritten after the one making `to` (an operation naming what it makes itself refused, as
  // orderProblem refuses it); none making it: the name is unresolved when run, as `change` allows. (Not
  // orderProblem: it passes two operations of its set in either order, which a move keeps and this doesn't.)
  const maker = refOf(to)!.operation, all = leaves(out);
  let at = -1;
  for (let i = 0; i < all.length; i++) if (all[i]!.operation.id === maker) at = i;
  if (at >= 0) {
    for (let i = 0; i <= at; i++) {
      const id = all[i]!.operation.id;
      if (changed.has(id)) return problem('optree.needs', { operation: id, needs: maker });
    }
  }
  return { ...optree, nodes: out };
}

/**
 * Copies of nodes under ids the tree hasn't had, ready to insert: what a copy names of another copy's making is
 * renamed with it, what it names outside them is kept. The bar is not copied.
 */
export function copies(optree: Optree, nodes: Node[]): { optree: Optree; nodes: Node[] } {
  const ids = new Map<string, string>();
  let tree = optree;
  const number = (list: Node[]): void => {
    for (const n of list) {
      if (n.kind === 'bar') continue;
      const made = fresh(tree, n.kind);
      tree = made.optree;
      ids.set(n.id, made.id);
      if (n.kind === 'group') number(n.children);
    }
  };
  const copy = (list: Node[]): Node[] => {
    const out: Node[] = [];
    for (const n of list) {
      if (n.kind === 'bar') continue;
      const id = ids.get(n.id)!;
      if (n.kind === 'group') out.push({ ...n, id, children: copy(n.children) });
      else {
        out.push({ ...n, id, args: n.args.map((v) => renamed(v, ids)),
          named: n.named.map(([k, v]): [string, Value] => [k, renamed(v, ids)]) });
      }
    }
    return out;
  };
  number(nodes);
  return { optree: tree, nodes: copy(nodes) };
}
