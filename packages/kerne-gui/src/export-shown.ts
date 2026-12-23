// The viewer's hiding and opacity for an export (Export's "Apply the viewer's hiding and opacity"): its node model's
// overrides by path (NodeModel.overrides, which started from the file's own hiding: model.ts) through cad-scene's
// appearanceEdits, as kerne-cli convert's --appearance applies a saved appearance, so the same overrides make the same
// file on either side. What the scene can't say is said instead: a face hidden in a placement still shown, triangle
// edges.

import { appearanceEdits, type AppearanceEntry, type Diagnostic, type InstanceOverride, type Material,
  type Scene } from '@ncotb/cad-scene';
import type { NodeModel } from './model.ts';
import type { SceneGraph } from './scene-graph.ts';
import { DEFAULT_RENDER } from './style.ts';

export interface ShownEdits {
  /** Materials to add after the scene's (indices from its count on). */
  materials: Material[];
  /** The scene's overrides to use instead of its own. */
  overrides: InstanceOverride[];
  /** What couldn't be written (appearanceEdits' diagnostics but its notes). */
  warnings: Diagnostic[];
}

/** The node model's overrides as an appearance's entries (Save Appearance... writes them). */
export const appearanceOf = (nodes: NodeModel): AppearanceEntry[] =>
  nodes.overrides().map(({ path, ...o }) => ({ node: path, ...o }));

/** The scene's overrides and added materials that make an export draw as the viewer does. */
export function shownEdits(scene: Scene, nodes: NodeModel, graph: SceneGraph,
  revealAlpha = DEFAULT_RENDER.revealAlpha): ShownEdits {
  // (The meshes drawn, the scene graph's.)
  const e = appearanceEdits(scene, appearanceOf(nodes), { revealAlpha, meshOf: (p) => graph.meshes.get(p) });
  return { materials: e.materials, overrides: e.overrides,
    warnings: e.diagnostics.filter((d) => d.severity !== 'info') };
}
