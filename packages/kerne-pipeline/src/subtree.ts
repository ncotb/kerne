// A node of a scene's tree alone (Open File Subtree..., subtree=, a node's Export...): cad-scene's subScene of the
// node its tree path names (cad-scene's tree-paths.ts), in its own frame; undefined where the tree has none there.

import { subScene, TreePaths, type Scene } from '@ncotb/cad-scene';

/** The node `path` names alone, with what's beneath it, in its own frame; undefined where the tree has none there. */
export function subtreeOf(scene: Scene, path: string): Scene | undefined {
  const node = new TreePaths(scene).find(path);
  return node && subScene(scene, node);
}
