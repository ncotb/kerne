// The viewer's hiding and opacity for an export (Export's "Apply the viewer's hiding and opacity"): appearance entries
// (each node's override by its path, below parts too: `faces/face#7`) through cad-scene's appearanceEdits, as
// kerne-cli convert's --appearance applies a saved appearance, so the same overrides make the same file on either
// side. What the scene can't say is said instead: a face hidden in a placement still shown, triangle edges. The page
// gives its node model's overrides (kerne-gui's export-shown.ts), a server its session's (pipeline.ts).

import { appearanceEdits, type AppearanceEntry, type Diagnostic, DEFAULT_REVEAL_ALPHA, type InstanceOverride,
  type Material, type Mesh, type Scene } from '@ncotb/cad-scene';

/** What an export writes in place of the scene's own appearance. */
export interface ShownEdits {
  /** Materials to add after the scene's (indices from its count on). */
  materials: Material[];
  /** The scene's overrides to use instead of its own. */
  overrides: InstanceOverride[];
  /** What couldn't be written (appearanceEdits' diagnostics but its notes). */
  warnings: Diagnostic[];
}

/**
 * The scene's overrides and added materials that make an export draw as `entries` say, `meshOf` each part's mesh drawn
 * (whose faces the entries below a part name), `revealAlpha` what a revealed node's ghosts are drawn at.
 */
export function shownEditsOf(scene: Scene, entries: AppearanceEntry[], meshOf: (part: number) => Mesh | undefined,
  revealAlpha = DEFAULT_REVEAL_ALPHA): ShownEdits {
  const e = appearanceEdits(scene, entries, { revealAlpha, meshOf });
  return { materials: e.materials, overrides: e.overrides,
    warnings: e.diagnostics.filter((d) => d.severity !== 'info') };
}
