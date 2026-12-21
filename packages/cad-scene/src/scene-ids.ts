// Scene node ids: components, placements (occurrences and part references), parts, materials and layers, one counter
// for all of them (Scene.nextId), so an id names one node whatever its kind. B-rep rows' ids are their part's own
// (cad-brep's ids.ts), not these.

import type { Scene } from './scene.ts';

/** An id-carrying node and where it is in the scene, for validation's words. */
export interface NodeAt {
  /** The node, with its id if it has one. */
  node: { id?: number };
  /** Its path in the scene (`components[3]`): for messages only, never read back. */
  at: string;
}

/**
 * Every node of the scene with where it is, in the order ids are given: materials, layers, parts, then each
 * component with its part references and children, then the roots and the root part references.
 */
export function* sceneNodes(scene: Scene): Generator<NodeAt> {
  for (let i = 0; i < scene.materials.length; i++) yield { node: scene.materials[i]!, at: `materials[${i}]` };
  for (let i = 0; i < scene.layers.length; i++) yield { node: scene.layers[i]!, at: `layers[${i}]` };
  for (let i = 0; i < scene.parts.length; i++) yield { node: scene.parts[i]!, at: `parts[${i}]` };
  for (let i = 0; i < scene.components.length; i++) {
    const c = scene.components[i]!;
    yield { node: c, at: `components[${i}]` };
    for (let k = 0; k < c.parts.length; k++) yield { node: c.parts[k]!, at: `components[${i}].parts[${k}]` };
    for (let k = 0; k < c.children.length; k++) yield { node: c.children[k]!, at: `components[${i}].children[${k}]` };
  }
  for (let i = 0; i < scene.roots.length; i++) yield { node: scene.roots[i]!, at: `roots[${i}]` };
  const rp = scene.rootParts ?? [];
  for (let i = 0; i < rp.length; i++) yield { node: rp[i]!, at: `rootParts[${i}]` };
}

/** Whether an id is one a node may hold: a positive integer below 2^53. */
export const isNodeId = (x: unknown): x is number => Number.isSafeInteger(x) && (x as number) > 0;

/**
 * Drops every repeat of an id among the scene's nodes, the first holder in sceneNodes' order keeping it, so
 * giveSceneIds gives the others fresh ones: for an importer whose file names one node several times (ours, where it
 * makes a pruned component again under each of its placements, every copy holding the ids written for the one).
 * Returns how many were dropped. By a sort of the ids, not a hash per node.
 */
export function dropRepeatedIds(scene: Scene): number {
  const nodes: { id?: number }[] = [];
  for (const { node } of sceneNodes(scene)) if (isNodeId(node.id)) nodes.push(node);
  const order = Uint32Array.from(nodes.keys());
  // (A stable sort: equal ids in scene order, the first the one kept.)
  order.sort((a, b) => nodes[a]!.id! - nodes[b]!.id!);
  let dropped = 0, last = 0;
  for (const k of order) {
    const node = nodes[k]!;
    if (node.id === last) delete node.id, dropped++;
    else last = node.id!;
  }
  return dropped;
}

/**
 * Gives every node without an id the next from the scene's counter, in sceneNodes' order, and raises the counter
 * above every id: what importers and SceneBuilder run last. The counter starts at 1 where the scene has none, and is
 * never lowered. Ids already given are kept (a duplicate among them is validate's to say); one that isn't a valid id
 * (isNodeId) is left for validate too.
 */
export function giveSceneIds(scene: Scene): void {
  let next = isNodeId(scene.nextId) ? scene.nextId : 1;
  for (const { node } of sceneNodes(scene)) if (isNodeId(node.id) && node.id >= next) next = node.id + 1;
  for (const { node } of sceneNodes(scene)) if (node.id === undefined) node.id = next++;
  scene.nextId = next;
}
