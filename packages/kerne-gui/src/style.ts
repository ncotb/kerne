// The viewer's look, apart from how frames are composed (render.ts): edges on a layer of their own, and the rendering
// settings (docs/dev-notes.md). Kept apart from render.ts, which imports N8AO and postprocessing, so the rest can
// run in Node's tests.

import { DEFAULT_REVEAL_ALPHA } from '@ncotb/cad-scene';
import type { EdgeStyle } from './fat-edges.ts';
import { HATCH_WIDTH, type CapStyle } from './section.ts';
import type { TriangleEdgesMode } from './triangle-edges.ts';

/** The layer edges are drawn on (and only on). */
export const EDGES = 1;
/** The layer the B-rep vertices' dots are drawn on (vertex-points.ts), which the camera shows while Vertices is on. */
export const VERTICES = 2;
/**
 * The layer of ghosts' twins (scene-graph.ts: what isn't revealed while something is), which the camera never shows:
 * render.ts's RevealPass draws it, with the lights (on it too).
 */
export const REVEAL = 3;
/**
 * The layer the meshes with transparent faces are put on for a frame (transparent.ts), which only render.ts's
 * TransparentPass draws, with the lights (on it too).
 */
export const TRANSPARENT = 4;

export interface RenderSettings {
  /** Ambient occlusion. */
  ao: boolean;
  /** How dark, 0 to 10. */
  aoIntensity: number;
  /** Pixels. */
  aoRadius: number;
  aoQuality: 'Performance' | 'Low' | 'Medium' | 'High' | 'Ultra';
  /** Whose ambient occlusion (render.ts): N8AO's, or three.js's GTAO, to compare them. */
  aoMethod: 'n8ao' | 'gtao';
  /** Transparent faces depth-peeled (peel.ts), blended in depth order, rather than sorted per object. */
  peel: boolean;
  /** The most layers a frame peels. */
  peelLayers: number;
  smaa: boolean;
  edges: boolean;
  /** Triangles' edges over the faces (triangle-edges.ts), to inspect the tessellation: none, the selection's, all. */
  triangleEdges: TriangleEdgesMode;
  /** Edges as WebGL lines (one device pixel), or fat lines (fat-edges.ts) `edgeWidth` CSS pixels wide. */
  edgeStyle: EdgeStyle;
  edgeWidth: number;
  /** The model's B-rep vertices as discs in the edges' colour (vertex-points.ts), a little wider than the edges. */
  vertices: boolean;
  /**
   * B-rep parts' mesh-made edges drawn (items.ts's MESH_MADE_EDGES: a tessellator's seams, a bare surface's boundary),
   * grey (scene-graph.ts's MESH_MADE_COLOR); off, only their B-rep edges.
   */
  meshEdges: boolean;
  /**
   * How far the vertices' dots and edges' highlights are drawn toward the camera, in the view's pixels (depth-bias.ts):
   * so the faces they lie on don't cut into them; what's behind a face by less shows through it. No control: 0 by
   * default (vertices popped through nearer faces), a link may still set it.
   */
  depthOffset: number;
  /** Phong shininess of faces. */
  shininess: number;
  /** Phong specular colour of faces, a grey from 0 (none) to 1 (white). */
  specular: number;
  /** The ambient light's intensity, and the headlight's. */
  ambient: number;
  light: number;
  /** How section caps are drawn (section.ts). */
  capStyle: CapStyle;
  /** The caps' hatching lines' width, CSS pixels at half their ink. */
  hatchWidth: number;
  /** The highlight's colour (outline.ts), `#rrggbb`, and its silhouette's width in CSS pixels. */
  highlightColor: string;
  highlightWidth: number;
  /** The selection's tint (selection.ts), `#rrggbb`. */
  selectionColor: string;
  /** Alerts' colour (alerts, Viewer.alerts: failed faces' outlines), `#rrggbb`. */
  alertColor: string;
  /** The opacity of what isn't revealed while something is (model.ts's Reveal), whatever its own. */
  revealAlpha: number;
}

export const DEFAULT_RENDER: RenderSettings = { ao: true, aoIntensity: 5, aoRadius: 32, aoQuality: 'High',
  aoMethod: 'n8ao', peel: true, peelLayers: 8, smaa: true, edges: true, edgeStyle: 'fat', edgeWidth: 1.5,
  vertices: false, meshEdges: false, depthOffset: 0, triangleEdges: 'off',
  shininess: 30, specular: 0.2, ambient: 1, light: 2.5, capStyle: 'parts', hatchWidth: HATCH_WIDTH,
  highlightColor: '#ffe100', highlightWidth: 2.5, selectionColor: '#ff9a2e',
  alertColor: '#ff0000', revealAlpha: DEFAULT_REVEAL_ALPHA };

/**
 * The settings whose defaults depend on the device's class (device.ts), over DEFAULT_RENDER: on phones and tablets
 * thin edges (fat ones cost more than their GPUs spare).
 */
export function renderFor(device: 'phone' | 'tablet' | 'desktop'): Partial<RenderSettings> {
  return device === 'desktop' ? {} : { edgeStyle: 'thin' };
}
