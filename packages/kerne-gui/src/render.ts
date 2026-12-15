// The rendering style, after the sibling cadrender prototype (docs/dev-notes.md): Phong faces, ambient occlusion by
// N8AO (with postprocessing, which it imports), SMAA antialiasing, and the faces' edges. Frames are composed by
// three.js's EffectComposer: N8AO's pass renders the scene and darkens it, SMAA smooths it; without AO, a plain render
// pass and the output pass (colour space) stand in. AO by three.js's GTAO instead (`aoMethod`, to compare the two):
// the plain render, then FrameGtao darkening it from that render's depth, then the output pass.
//
// The AO radius is in screen pixels: CAD models are viewed at every scale. Edges are on a layer of their own (EDGES,
// style.ts), so showing them is the camera's business, apart from each node's own hidden flag. Transparent faces are
// drawn after the frame's first render (TransparentPass, transparent.ts): that render, N8AO's, sees the opaque frame
// alone, so its AO is none on transparent faces and right on what's behind them; then the transparent faces over it,
// sorted back to front by three.js (whole objects), depth tested against the first render's depth but not writing
// their own (so none hides another; depth peeling, peel.ts, draws them in true order instead). N8AO's own
// transparency mode stays off: it picks objects by `material.transparent`, which our face meshes' material arrays
// lack, and with flags put on the arrays it still changed nothing (its depth comparison never matched ours).
//
// Reveal (model.ts): while something is revealed, the frame is composed without what isn't (the ghosts), so N8AO
// darkens only what's drawn as it is; then RevealPass draws the ghosts (the REVEAL layer: their twins, scene-graph.ts)
// over it, in two draws: their nearest depth alone (no colour; depth tested and written against what's there, N8AO's
// depth copied in first), then their colour at Reveal alpha, blended, only where a ghost is that nearest (depth equal),
// so a pixel blends one ghost layer however many lie in front of what's revealed. It works in linear colour, before
// the output pass (N8AO's own gamma correction off meanwhile).

import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { FullScreenQuad, Pass } from 'three/addons/postprocessing/Pass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { SMAAPass } from 'three/addons/postprocessing/SMAAPass.js';
import { N8AOPass } from 'n8ao';
import { DEFAULT_RENDER, EDGES, REVEAL, TRANSPARENT, type RenderSettings } from './style.ts';
import type { PeelPass } from './peel.ts';
import type { TransparentFaces } from './transparent.ts';

/** What RevealPass needs of the viewer: placing the ghosts' twins, and setting their materials for each draw. */
export interface Ghosts {
  place(): void;
  pass(depth: boolean): void;
}

/** A quad writing a depth texture's depth into the target drawn to (no colour). */
function depthCopy(): FullScreenQuad {
  return new FullScreenQuad(new THREE.ShaderMaterial({
    uniforms: { depth: { value: null } },
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: 'uniform sampler2D depth; varying vec2 vUv; ' +
      'void main() { gl_FragDepth = texture2D(depth, vUv).r; gl_FragColor = vec4(0.0); }',
    colorWrite: false, depthWrite: true, depthTest: true, depthFunc: THREE.AlwaysDepth }));
}

/**
 * The transparent faces over the frame (the file's comment, transparent.ts), into the frame read (no swap): the first
 * render's depth copied in where it isn't the frame's own (N8AO's), then the TRANSPARENT layer drawn, blended.
 */
export class TransparentPass extends Pass {
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.Camera;
  readonly faces: TransparentFaces;
  /** The depth the frame was drawn with, where it isn't the frame's own (N8AO's). */
  depth?: () => THREE.Texture | undefined;
  private readonly copy = depthCopy();

  constructor(scene: THREE.Scene, camera: THREE.Camera, faces: TransparentFaces) {
    super();
    this.scene = scene;
    this.camera = camera;
    this.faces = faces;
    this.needsSwap = false;
  }

  override render(renderer: THREE.WebGLRenderer, _write: THREE.WebGLRenderTarget, read: THREE.WebGLRenderTarget):
    void {
    const { scene, camera } = this;
    const autoClear = renderer.autoClear, background = scene.background, mask = camera.layers.mask;
    this.faces.show();
    const saved = this.faces.materials().map((m) => ({ m, depthWrite: m.depthWrite }));
    renderer.setRenderTarget(read);
    renderer.autoClear = false;
    scene.background = null;
    try {
      const d = this.depth?.();
      if (d) {
        (this.copy.material as THREE.ShaderMaterial).uniforms.depth!.value = d;
        this.copy.render(renderer);
      }
      camera.layers.set(TRANSPARENT);
      this.faces.drawing(true);
      // (Depth not written: sorted per object, a transparent part drawn before one behind it would otherwise hide it
      // there, which then pops back as the view turns and the order flips; unwritten, it's blended in, the order
      // wrong at worst.)
      for (const s of saved) s.m.depthWrite = false;
      renderer.render(scene, camera);
    } finally {
      for (const s of saved) s.m.depthWrite = s.depthWrite;
      this.faces.drawing(false);
      camera.layers.mask = mask;
      scene.background = background;
      renderer.autoClear = autoClear;
    }
  }
}

/** The ghosts over the frame (the file's comment), into the frame read (no swap). */
export class RevealPass extends Pass {
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.Camera;
  private readonly ghosts: Ghosts;
  /** The depth the frame was drawn with, where it isn't the frame's own (N8AO's). */
  depth?: () => THREE.Texture | undefined;
  private readonly copy = depthCopy();

  constructor(scene: THREE.Scene, camera: THREE.Camera, ghosts: Ghosts) {
    super();
    this.scene = scene;
    this.camera = camera;
    this.ghosts = ghosts;
    this.needsSwap = false;
  }

  override render(renderer: THREE.WebGLRenderer, _write: THREE.WebGLRenderTarget, read: THREE.WebGLRenderTarget):
    void {
    const { scene, camera } = this;
    const autoClear = renderer.autoClear, background = scene.background, mask = camera.layers.mask;
    renderer.setRenderTarget(read);
    renderer.autoClear = false;
    scene.background = null;
    try {
      const d = this.depth?.();
      if (d) {
        (this.copy.material as THREE.ShaderMaterial).uniforms.depth!.value = d;
        this.copy.render(renderer);
      }
      this.ghosts.place();
      camera.layers.set(REVEAL);
      this.ghosts.pass(true);
      renderer.render(scene, camera);
      this.ghosts.pass(false);
      renderer.render(scene, camera);
    } finally {
      camera.layers.mask = mask;
      scene.background = background;
      renderer.autoClear = autoClear;
    }
  }
}

/** GTAO's samples a pixel, and its denoiser's, for each of N8AO's quality modes. */
const GTAO_SAMPLES: Record<RenderSettings['aoQuality'], [number, number]> = { Performance: [8, 8], Low: [12, 12],
  Medium: [16, 16], High: [24, 16], Ultra: [32, 16] };

/**
 * three.js's GTAO darkening the frame from the frame's own depth (the plain render's, before it), its normals made
 * from that depth: so it sees what the frame shows (the section caps, drawn through the stencil, and the cuts), where
 * its own render of the scene with one material for all would lose the caps' stencil. The composer's buffers swap
 * from frame to frame, so the depth is the read buffer's, taken each frame. The radius is in screen pixels (`pixels`,
 * as N8AO's), made a length in the world each frame from the orthographic camera, and the depth beyond which a sample
 * is ignored (`thickness`) that length too. Not GTAO's own screen-space radius: it measures its pixels from the
 * frustum's centre, which the pan and the tree's side of the view move off the axis (setViewOffset), giving a radius
 * too large, or negative (the AO inverted), that changes as the view pans and zooms.
 */
export class FrameGtao extends GTAOPass {
  /** The radius, in the pass's pixels. */
  pixels = 32;
  /** The depth of the frame it last darkened (for the passes after it: TransparentPass, RevealPass, the peel). */
  frameDepth?: THREE.DepthTexture;

  override render(renderer: THREE.WebGLRenderer, write: THREE.WebGLRenderTarget, read: THREE.WebGLRenderTarget,
    delta: number, mask: boolean): void {
    const d = read.depthTexture ?? undefined;
    if (d && d !== this.depthTexture) {
      const type = this.gtaoMaterial.defines.NORMAL_VECTOR_TYPE;
      this.setGBuffer(d);
      // (Normals from the depth now, not from a render of its own: the shaders built again, once.)
      if (this.gtaoMaterial.defines.NORMAL_VECTOR_TYPE !== type) {
        this.gtaoMaterial.needsUpdate = true;
        this.pdMaterial.needsUpdate = true;
      }
    }
    this.frameDepth = d;
    const cam = this.camera as THREE.OrthographicCamera;
    if (cam.isOrthographicCamera) {
      const radius = (cam.top - cam.bottom) / cam.zoom / this.height * this.pixels;
      this.gtaoMaterial.uniforms.radius!.value = radius;
      this.gtaoMaterial.uniforms.thickness!.value = radius;
    }
    super.render(renderer, write, read, delta, mask);
  }
}

/** The composer and its passes, set from the settings. */
export class Composer {
  private readonly composer: EffectComposer;
  private readonly n8ao: N8AOPass;
  private readonly gtao: FrameGtao;
  private readonly plain: RenderPass;
  private readonly output: OutputPass;
  private readonly smaa: SMAAPass;
  private settings: RenderSettings = { ...DEFAULT_RENDER };
  private readonly camera: THREE.Camera;
  /** A pass after all the others (the highlights' silhouette: outline.ts), drawn while it's enabled. */
  private final?: Pass;
  /** The ghosts' pass, while something is revealed (`setReveal`). */
  private reveal?: RevealPass;
  /** The transparent faces' pass, while any show (`setTransparent`). */
  private transparent?: TransparentPass;
  /** The transparent faces peeled in its place, with Depth-peeled transparency on (`setPeel`). */
  private peel?: PeelPass;
  /** Copies N8AO's depth into the frame (the peel's, for the ghosts after it). */
  private readonly depthCopier = depthCopy();

  constructor(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, width: number,
    height: number) {
    this.camera = camera;
    // Render targets with a stencil buffer, which the section caps need (N8AO's too), and their depth a texture, the
    // opaque frame's depth for the peel without N8AO (peel.ts).
    const depthTexture = new THREE.DepthTexture(width, height, THREE.UnsignedInt248Type);
    depthTexture.format = THREE.DepthStencilFormat;
    this.composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(width, height,
      { type: THREE.HalfFloatType, depthBuffer: true, stencilBuffer: true, depthTexture }));
    this.n8ao = new N8AOPass(scene, camera, width, height);
    this.n8ao.configuration.stencil = true;
    // N8AO's transparency mode stays off (it can't handle our face meshes: TransparentPass instead). Until the flag is
    // first changed N8AO looks for transparency itself, a traversal of the scene every frame: changed now, and back.
    this.n8ao.configuration.transparencyAware = true;
    this.n8ao.configuration.transparencyAware = false;
    this.gtao = new FrameGtao(scene, camera, width, height);
    this.plain = new RenderPass(scene, camera);
    this.output = new OutputPass();
    this.smaa = new SMAAPass();
    this.set(this.settings);
  }

  set(s: RenderSettings): void {
    this.settings = { ...s };
    for (const p of [...this.composer.passes]) this.composer.removePass(p);
    // (With the transparent faces or the ghosts, the output pass after them in both cases: N8AO's gamma correction
    // off. N8AO's depth copied in by the first of them; the transparent faces' own depth then kept for the ghosts.)
    const over = !!this.transparent || !!this.reveal;
    this.n8ao.configuration.gammaCorrection = !over;
    const n8ao = s.ao && s.aoMethod === 'n8ao', gtao = s.ao && s.aoMethod === 'gtao';
    const beauty = n8ao ? () => (this.n8ao as unknown as { beautyRenderTarget: THREE.WebGLRenderTarget })
      .beautyRenderTarget.depthTexture ?? undefined : gtao ? () => this.gtao.frameDepth : undefined;
    if (this.transparent) this.transparent.depth = beauty;
    if (this.reveal) this.reveal.depth = this.transparent ? undefined : beauty;
    if (this.peel) {
      this.peel.depth = beauty;
      this.peel.layers = s.peelLayers;
      if (!s.peel) this.peel.dispose();
    }
    this.composer.addPass(n8ao ? this.n8ao : this.plain);
    if (gtao) this.composer.addPass(this.gtao);
    if (this.transparent) this.composer.addPass(s.peel && this.peel ? this.peel : this.transparent);
    if (this.reveal) this.composer.addPass(this.reveal);
    if (!n8ao || over) this.composer.addPass(this.output);
    if (s.smaa) this.composer.addPass(this.smaa);
    if (this.final) this.composer.addPass(this.final);
    const c = this.n8ao.configuration;
    this.n8ao.setQualityMode(s.aoQuality);
    c.intensity = s.aoIntensity;
    c.screenSpaceRadius = true;
    c.aoRadius = s.aoRadius;
    c.distanceFalloff = 0.2;
    // (GTAO's radius set by FrameGtao each frame; its intensity an exponent, as N8AO's.)
    const [samples, denoise] = GTAO_SAMPLES[s.aoQuality];
    this.gtao.pixels = s.aoRadius;
    this.gtao.updateGtaoMaterial({ screenSpaceRadius: false, scale: s.aoIntensity, samples });
    this.gtao.updatePdMaterial({ samples: denoise });
    if (s.edges) this.camera.layers.enable(EDGES);
    else this.camera.layers.disable(EDGES);
  }

  /** The last pass (after SMAA, so its lines are its own antialiasing's). */
  setFinal(pass: Pass): void {
    this.final = pass;
    this.set(this.settings);
  }

  /** The ghosts drawn over the frame (something revealed), or not. */
  setReveal(pass: RevealPass | undefined): void {
    if (pass === this.reveal) return;
    this.reveal = pass;
    this.set(this.settings);
  }

  /** The pass that peels the transparent faces in TransparentPass's place, with Depth-peeled transparency on. */
  setPeel(pass: PeelPass): void {
    this.peel = pass;
    pass.copyDepth = (renderer, depth) => {
      (this.depthCopier.material as THREE.ShaderMaterial).uniforms.depth!.value = depth;
      this.depthCopier.render(renderer);
    };
    this.set(this.settings);
  }

  /** The transparent faces drawn after the first render, while any show (`pass`), or not. */
  setTransparent(pass: TransparentPass | undefined): void {
    if (pass === this.transparent) return;
    this.transparent = pass;
    this.set(this.settings);
  }

  setSize(width: number, height: number, pixelRatio: number): void {
    this.composer.setPixelRatio(pixelRatio);
    this.composer.setSize(width, height);
  }

  render(): void {
    const faces = this.transparent?.faces;
    faces?.hide();
    try {
      this.composer.render();
    } finally {
      faces?.restore();
    }
  }
}
