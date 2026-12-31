// The viewer's hiding and opacity for an export (Export's "Apply the viewer's hiding and opacity"): its node model's
// overrides by path (NodeModel.overrides, which started from the file's own hiding: model.ts) through kerne-pipeline's
// shownEditsOf (cad-scene's appearanceEdits), the meshes the scene graph draws.

import type { AppearanceEntry, Scene } from '@ncotb/cad-scene';
import { shownEditsOf, type ShownEdits } from '@ncotb/kerne-pipeline/shown';
import type { NodeModel } from './model.ts';
import type { SceneGraph } from './scene-graph.ts';
import { DEFAULT_RENDER } from './style.ts';

export type { ShownEdits };

/** The node model's overrides as an appearance's entries (Save Appearance... writes them). */
export const appearanceOf = (nodes: NodeModel): AppearanceEntry[] =>
  nodes.overrides().map(({ path, ...o }) => ({ node: path, ...o }));

/** The scene's overrides and added materials that make an export draw as the viewer does. */
export function shownEdits(scene: Scene, nodes: NodeModel, graph: SceneGraph,
  revealAlpha = DEFAULT_RENDER.revealAlpha): ShownEdits {
  return shownEditsOf(scene, appearanceOf(nodes), (p) => graph.meshes.get(p), revealAlpha);
}
