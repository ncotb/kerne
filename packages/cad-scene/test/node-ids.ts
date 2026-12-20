// Scene node ids for the importers' round-trip tests: a scene numbered as no importer would number it (descending,
// with gaps, the counter far above), and its ids by what each node is, so a scene read back compares with it however
// its arrays came out ordered.

import { sceneNodes, type Scene } from '../src/index.ts';

/** `s` with every node numbered from the top down in steps of 7 (the first 1000), its counter 5000. */
export function numbered(s: Scene): Scene {
  let id = 1000;
  for (const { node } of sceneNodes(s)) node.id = (id -= 7);
  s.nextId = 5000;
  return s;
}

/**
 * Each node's id by what it is: components and parts by name, a component's placements and children in order, the
 * roots and root parts in order, materials by index; and the counter.
 */
export function idsOf(s: Scene): Record<string, unknown> {
  const byName = <T extends { name: string; id?: number }>(xs: T[]) =>
    Object.fromEntries(xs.map((x) => [x.name, x.id]));
  return { nextId: s.nextId, components: byName(s.components), parts: byName(s.parts),
    placements: Object.fromEntries(s.components.map((c) => [c.name, c.parts.map((r) => r.id)])),
    children: Object.fromEntries(s.components.map((c) => [c.name, c.children.map((o) => o.id)])),
    roots: s.roots.map((o) => o.id), rootParts: (s.rootParts ?? []).map((r) => r.id),
    materials: s.materials.map((m) => m.id) };
}
