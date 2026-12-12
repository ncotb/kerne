// The model's transparent faces kept out of the frame's first render (N8AO's, or the plain one) and drawn after it
// (render.ts's TransparentPass), so ambient occlusion is that of the opaque frame: none on transparent faces, and the
// opaque surfaces behind them darkened as their own geometry says. A frame: `hide` before the composer runs (every
// visible transparent face material hidden; the meshes carrying one put on the TRANSPARENT layer), `show` once the
// first render is done, `drawing(true)` for the pass's own render (only that layer, with those meshes' opaque
// materials hidden, so their opaque faces keep the AO already drawn on them), `drawing(false)` after, which also takes
// the meshes off the layer. Materials are shared between meshes: each is set once, and only the meshes on the layer
// are drawn while the opaque ones are hidden.

import * as THREE from 'three';
import { TRANSPARENT } from './style.ts';

/** Whether a material is one this module moves out of the first render (not the vertices' dots: vertex-points.ts). */
function transparentFace(m: THREE.Material): boolean {
  return m.visible && m.transparent && !m.userData.dots;
}

/** The transparent faces under a root (the model's display group), hidden and drawn as the file's comment says. */
export class TransparentFaces {
  private readonly root: () => THREE.Object3D | undefined;
  /** The transparent materials hidden for the first render. */
  private hidden: THREE.Material[] = [];
  /** The frame's transparent face materials (shown again or not), until `drawing(false)`. */
  private frameMaterials: THREE.Material[] = [];
  /** The opaque materials of the meshes drawn by the pass, hidden while it draws. */
  private opaque: THREE.Material[] = [];
  /** Hidden by `drawing(true)`, back by `drawing(false)`. */
  private opaqueHidden = false;
  /** The meshes on the TRANSPARENT layer this frame. */
  private marked: THREE.Object3D[] = [];

  constructor(root: () => THREE.Object3D | undefined) {
    this.root = root;
  }

  /** Before the frame's first render: the transparent face materials hidden, their meshes marked. */
  hide(): void {
    this.restore();
    const root = this.root();
    if (!root) return;
    const transparent = new Set<THREE.Material>(), opaque = new Set<THREE.Material>();
    root.traverse((o) => {
      if (!(o as THREE.Mesh).isMesh) return;
      const m = (o as THREE.Mesh).material;
      const ms = Array.isArray(m) ? m : [m];
      if (!ms.some(transparentFace)) return;
      o.layers.enable(TRANSPARENT);
      this.marked.push(o);
      for (const x of ms) if (x.visible) (transparentFace(x) ? transparent : opaque).add(x);
    });
    this.hidden = [...transparent];
    this.frameMaterials = this.hidden;
    this.opaque = [...opaque];
    for (const x of this.hidden) x.visible = false;
  }

  /** After the first render: the transparent face materials shown again. */
  show(): void {
    for (const x of this.hidden) x.visible = true;
    this.hidden = [];
  }

  /** The pass's own render: the marked meshes' opaque materials hidden (true), or shown again and the marks off. */
  drawing(on: boolean): void {
    if (on) {
      for (const x of this.opaque) x.visible = false;
      this.opaqueHidden = true;
      return;
    }
    if (this.opaqueHidden) for (const x of this.opaque) x.visible = true;
    this.opaqueHidden = false;
    for (const o of this.marked) o.layers.disable(TRANSPARENT);
    this.marked = [];
    this.opaque = [];
    this.frameMaterials = [];
  }

  /** The frame's transparent face materials (render.ts's PeelPass sets their state for its layers). */
  materials(): readonly THREE.Material[] {
    return this.frameMaterials;
  }

  /** Everything as it was (after a frame, whatever happened in it). */
  restore(): void {
    this.show();
    this.drawing(false);
  }
}
