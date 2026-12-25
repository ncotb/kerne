// Tree paths: a node of the scene's tree named by the names from a root down, the grammar kerne-gui's README gives
// (links): each occurrence's name (its own, else its component's), each placed part's (placedName), an empty name as
// `group`, `%`, `/`, `:` and `#` escaped as in URLs, joined by `/`; the k-th sibling of one name (k > 1) `name:k`. A
// node's siblings are its parent component's children (those that don't close a cycle, as `instances` walks them)
// then its part references; the tops, the root parts then the roots (kerne-gui's scene-graph.ts orders its tree so).
// kerne-gui's tree (model.ts) is built in that order and names its nodes by segmentsOf, so a path names the same node
// in the viewer, in a link and in kerne-cli. Paths below a part (`faces/face#12`) are the viewer's own.

import { placedName } from './export.ts';
import type { Occurrence, PartRef, Scene } from './scene.ts';

/** A node of the tree: a component instance (`path`, as `instances` gives it), or a part reference below one. */
export interface TreeNodeRef {
  /** Indices from the top: into `roots`, then into each component's `children`; empty for the root parts. */
  path: number[];
  /** A part reference: its index into the component's `parts` (or `rootParts` where `path` is empty). */
  ref?: number;
}

/**
 * A name as a path segment: `%`, `/`, `:` and `#` escaped as in URLs (`#` so a key's leading `#<id>`, appearance.ts's,
 * is never a name).
 */
export function escapeSegment(name: string): string {
  return name.replace(/[%/:#]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`);
}

/** The segments of siblings named so, in order: each escaped, the k-th of one name (k > 1) with `:k`. */
export function segmentsOf(names: readonly string[]): string[] {
  const seen = new Map<string, number>();
  return names.map((name) => {
    const base = escapeSegment(name);
    const k = (seen.get(base) ?? 0) + 1;
    seen.set(base, k);
    return k > 1 ? `${base}:${k}` : base;
  });
}

/** A node's name in the tree: an empty one `group`, as the viewer shows it. */
const shown = (name: string | undefined) => name || 'group';

/** A parent's children: the nodes, their segments, and each one's place by segment, occurrence index and reference. */
interface Children {
  nodes: TreeNodeRef[];
  segments: string[];
  bySegment: Map<string, number>;
  byChild: Map<number, number>;
  byRef: Map<number, number>;
}

/**
 * A scene's tree paths, each parent's children's segments made once and kept (so naming every node costs the tree's
 * size, not its siblings' squares). The scene mustn't change while one is in use.
 */
export class TreePaths {
  private readonly scene: Scene;
  private readonly kids = new Map<string, Children | undefined>();

  constructor(scene: Scene) {
    this.scene = scene;
  }

  /** The children of the component instance at `path` (the tops for []); undefined if there's none there. */
  private children(path: readonly number[]): Children | undefined {
    const key = path.join('/');
    if (this.kids.has(key)) return this.kids.get(key);
    const c = this.make(path);
    this.kids.set(key, c);
    return c;
  }

  private make(path: readonly number[]): Children | undefined {
    const s = this.scene;
    const nodes: TreeNodeRef[] = [], names: string[] = [];
    const occurrence = (occ: Occurrence, p: number[]) => {
      nodes.push({ path: p });
      names.push(shown(occ.name ?? s.components[occ.component]?.name));
    };
    const parts = (refs: readonly PartRef[]) => refs.forEach((ref, r) => {
      nodes.push({ path: [...path], ref: r });
      names.push(shown(placedName(s, ref)));
    });
    if (!path.length) {
      parts(s.rootParts ?? []);
      s.roots.forEach((occ, i) => occurrence(occ, [i]));
    } else {
      // (The components along the path, so a child that closes a cycle is left out, as instances() leaves it.)
      const onPath = new Set<number>();
      const top = s.roots[path[0]!];
      if (!top) return undefined;
      let component = top.component;
      onPath.add(component);
      for (const i of path.slice(1)) {
        const occ = s.components[component]?.children[i];
        // (A cycle's child is no node, so no path reaches here through one: pathOf and find stop at its parent.)
        if (!occ) return undefined;
        component = occ.component;
        onPath.add(component);
      }
      const comp = s.components[component];
      if (!comp) return undefined;
      comp.children.forEach((occ, i) => { if (!onPath.has(occ.component)) occurrence(occ, [...path, i]); });
      parts(comp.parts);
    }
    const segments = segmentsOf(names);
    const byChild = new Map<number, number>(), byRef = new Map<number, number>();
    nodes.forEach((n, k) => { if (n.ref === undefined) byChild.set(n.path.at(-1)!, k); else byRef.set(n.ref, k); });
    return { nodes, segments, bySegment: new Map(segments.map((g, i) => [g, i])), byChild, byRef };
  }

  /** The node's path; undefined if the scene has no such node. */
  pathOf(node: TreeNodeRef): string | undefined {
    const out: string[] = [];
    for (let d = 0; d < node.path.length; d++) {
      const c = this.children(node.path.slice(0, d)), k = c?.byChild.get(node.path[d]!);
      if (k === undefined) return undefined;
      out.push(c!.segments[k]!);
    }
    if (node.ref !== undefined) {
      const c = this.children(node.path), k = c?.byRef.get(node.ref);
      if (k === undefined) return undefined;
      out.push(c!.segments[k]!);
    }
    return out.length ? out.join('/') : undefined;
  }

  /** The node a path names; undefined if none (a path below a part, `faces/...`, names no node of the scene). */
  find(path: string): TreeNodeRef | undefined {
    let at: number[] = [];
    let found: TreeNodeRef | undefined;
    for (const seg of path.split('/')) {
      if (found?.ref !== undefined) return undefined;
      const c = this.children(at), k = c?.bySegment.get(seg);
      if (k === undefined) return undefined;
      found = c!.nodes[k]!;
      at = found.path;
    }
    return found;
  }
}

/** The node's path (TreePaths, for one node). */
export const pathOf = (scene: Scene, node: TreeNodeRef): string | undefined => new TreePaths(scene).pathOf(node);
/** The node a path names (TreePaths, for one path). */
export const findPath = (scene: Scene, path: string): TreeNodeRef | undefined => new TreePaths(scene).find(path);
