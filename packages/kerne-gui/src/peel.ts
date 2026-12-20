// Depth-peeled transparency (docs/plans/2026-12-12-depth-peeling-plan.md; after Garrett Johnson's
// three-depthpeeling-demo, MIT, and NVIDIA's "Order Independent Transparency"): the transparent faces drawn after the
// frame's first render (transparent.ts) in layers, front to back, each the nearest of what's left, and blended in
// that order whatever order three.js draws them in. A layer is the TRANSPARENT layer drawn into a target of its own
// with a float depth texture, overwriting (no blending) and depth tested, so each pixel keeps its nearest fragment;
// a fragment is discarded behind the opaque frame's depth and, after the first layer, at or in front of the previous
// layer's depth (two targets alternate). Each layer is then added under what's accumulated (premultiplied, front to
// back: acc += (1 - acc.a) * a * rgb), and the accumulation laid over the frame (rgb = acc + (1 - acc.a) * frame).
// How many layers: an occlusion query on each says whether it drew anything, answered a frame or two later (polled
// without drawing). A frame peels as deep as the last answer needed plus one, to see whether there's more; where that
// last layer still drew something, the viewer is asked for another frame (`onMore`), up to the Maximum layers. While
// the view moves (the camera's frames one after another: `motion`), the layers also follow the frames' pace: one fewer
// while frames come slower than 45 ms apart, one more while they keep the 30 a second the viewer draws at most; once
// they stop, one more frame with the whole depth (`onMore` again). Only the view's moving does: a frame with the view
// as it was (a tap, the pointer's hover, a selection) has the whole depth however close after the last, or the
// picture would flicker between the two depths where it hasn't moved (every part transparent, a slow phone).
// The discards are a patch on the transparent materials' fragment shaders (`peelPatched`), put on a material the
// first frame it's peeled, inert unless PEEL.peelOn is set, so the same materials draw as before elsewhere. Works in
// linear colour, before the output pass, as TransparentPass.

import * as THREE from 'three';
import { FullScreenQuad, Pass } from 'three/addons/postprocessing/Pass.js';
import { TRANSPARENT } from './style.ts';
import type { TransparentFaces } from './transparent.ts';

/**
 * How much nearer than the previous layer a fragment must be to be peeled again, in window depth: coplanar faces of
 * two transparent parts peel as one (the second lost), rather than flickering between layers.
 */
const PEEL_EPSILON = 1e-6;

/** Frames further apart than this while the view moves: one layer fewer. */
const SLOW_MS = 45;
/** Frames this close while it moves (the 30 a second the viewer draws at most, and a little): one layer more. */
const PACED_MS = 36;
/** Moving frames further apart than this aren't one run's (the pace isn't taken from the gap). */
const MOTION_GAP_MS = 250;

/** A peeled frame's queries, a layer each, and whether it was drawn still (its answer then may ask for more). */
interface Asked {
  queries: WebGLQuery[];
  still: boolean;
}

/** The peel's uniforms, shared by every patched material (set before each layer: three uploads them per render). */
const PEEL = {
  peelOn: { value: 0 },
  peelFirst: { value: 1 },
  peelNear: { value: null as THREE.Texture | null },
  peelOpaque: { value: null as THREE.Texture | null },
  peelSize: { value: new THREE.Vector2(1, 1) },
};

const PEEL_DECLARATIONS = `uniform float peelOn;
uniform float peelFirst;
uniform sampler2D peelNear;
uniform sampler2D peelOpaque;
uniform vec2 peelSize;
`;

const PEEL_TEST = `void main() {
  if (peelOn > 0.5) {
    vec2 peelUv = gl_FragCoord.xy / peelSize;
    if (gl_FragCoord.z > texture2D(peelOpaque, peelUv).r) discard;
    if (peelFirst < 0.5 && gl_FragCoord.z <= texture2D(peelNear, peelUv).r + ${PEEL_EPSILON.toExponential()}) discard;
  }
`;

/** Puts the peel's discards on a material's fragment shader (once; after any patch of its own). */
export function peelPatched(m: THREE.Material): void {
  if (m.userData.peel) return;
  m.userData.peel = true;
  const own = m.onBeforeCompile.bind(m), key = m.customProgramCacheKey.bind(m);
  m.onBeforeCompile = (shader, renderer) => {
    own(shader, renderer);
    Object.assign(shader.uniforms, PEEL);
    // (The first `void main() {`: the shader's own.)
    shader.fragmentShader = PEEL_DECLARATIONS + shader.fragmentShader.replace('void main() {', PEEL_TEST);
  };
  m.customProgramCacheKey = () => `${key()}|peel`;
  m.needsUpdate = true;
}

/** A full-screen quad blending a texture into the target drawn to (no depth). */
function quad(fragmentShader: string, blend: { src: THREE.BlendingDstFactor; dst: THREE.BlendingDstFactor }):
  FullScreenQuad {
  return new FullScreenQuad(new THREE.ShaderMaterial({
    uniforms: { map: { value: null } },
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: `uniform sampler2D map; varying vec2 vUv; void main() { ${fragmentShader} }`,
    blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: blend.src, blendDst: blend.dst,
    blendSrcAlpha: blend.src, blendDstAlpha: blend.dst, depthTest: false, depthWrite: false, transparent: true }));
}

/** The transparent faces peeled (the file's comment), into the frame read (no swap). */
export class PeelPass extends Pass {
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.Camera;
  readonly faces: TransparentFaces;
  /** The most layers a frame peels (Maximum layers). */
  layers = 5;
  /** Called when a still frame's answer says there's more to peel than it did: the viewer draws again. */
  onMore?: () => void;
  /** How many layers the latest answer found something in (Infinity before any). */
  private needed = Infinity;
  /** The layers a frame peels while the camera moves, by the frames' pace. */
  private movingLayers = Infinity;
  private moving = false;
  /** When the last frame was drawn, for the pace. */
  private lastFrame = -Infinity;
  /** The whole depth's frame after a run of frames, once they stop. */
  private stillTimer?: ReturnType<typeof setTimeout>;
  /** Frames whose answers haven't come. */
  private asked: Asked[] = [];
  private polling = false;
  private gl?: WebGL2RenderingContext;
  /** How many layers the last frame peeled (the browser check reads it). */
  peeled = 0;
  /** The opaque frame's depth: N8AO's where it drew the frame, else the frame's own (`read.depthTexture`). */
  depth?: () => THREE.Texture | undefined;
  /** Copies N8AO's depth into the frame, for what's drawn after (the ghosts), as TransparentPass does. */
  copyDepth?: (renderer: THREE.WebGLRenderer, depth: THREE.Texture) => void;
  /** The two layers' targets, alternating, and the accumulation; made on the first frame peeled. */
  private targets?: { layers: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget]; acc: THREE.WebGLRenderTarget };
  // (Under: the layer, premultiplied, weighted by what's still uncovered.)
  private readonly under = quad('vec4 c = texture2D(map, vUv); gl_FragColor = vec4(c.rgb * c.a, c.a);',
    { src: THREE.OneMinusDstAlphaFactor, dst: THREE.OneFactor });
  // (Over: the accumulation, premultiplied, over the frame.)
  private readonly over = quad('gl_FragColor = texture2D(map, vUv);',
    { src: THREE.OneFactor, dst: THREE.OneMinusSrcAlphaFactor });

  constructor(scene: THREE.Scene, camera: THREE.Camera, faces: TransparentFaces) {
    super();
    this.scene = scene;
    this.camera = camera;
    this.faces = faces;
    this.needsSwap = false;
  }

  /**
   * The frame about to be drawn, at `now`: `moving` where its view isn't the last frame's (the camera moved or flies).
   * Only moving frames peel fewer layers than the whole depth, by their pace (the file's comment).
   */
  motion(moving: boolean, now: number): void {
    const gap = now - this.lastFrame;
    this.lastFrame = moving ? now : -Infinity;
    if (moving && gap < MOTION_GAP_MS) {
      if (gap > SLOW_MS) this.movingLayers = Math.max(1, Math.min(this.movingLayers, this.peeled) - 1);
      else if (gap < PACED_MS) this.movingLayers = Math.min(this.layers, this.movingLayers + 1);
    }
    this.moving = moving;
  }


  /** Another frame, asked of the viewer (`onMore`), drawn still: it's the peel's, not a run's. */
  private again(): void {
    this.lastFrame = -Infinity;
    this.onMore?.();
  }

  /** The next frame a still one (the whole depth), however close after the last (bench.ts's timed frames). */
  still(): void {
    this.moving = false;
    this.lastFrame = -Infinity;
  }

  /** How many layers this frame peels. */
  private layerCount(): number {
    const deep = Math.min(this.layers, this.needed + 1);
    return Math.max(1, this.moving ? Math.min(deep, this.movingLayers) : deep);
  }

  /** The answers that have come, oldest first: the layers needed, and whether a still frame wants another. */
  private poll(): void {
    const gl = this.gl;
    if (!gl) return;
    let more = false;
    while (this.asked.length) {
      const a = this.asked[0]!;
      if (!gl.getQueryParameter(a.queries.at(-1)!, gl.QUERY_RESULT_AVAILABLE)) break;
      this.asked.shift();
      // (Layers past the first empty one are empty too.)
      let drew = 0;
      a.queries.forEach((q, k) => {
        if (drew === k && gl.getQueryParameter(q, gl.QUERY_RESULT)) drew++;
        gl.deleteQuery(q);
      });
      // (Every layer drew: as deep at least, maybe deeper; a frame peeling fewer while moving can't say less. One that
      // didn't found the depth.)
      this.needed = drew < a.queries.length ? drew : Math.max(this.needed, drew);
      more = a.still && drew === a.queries.length && drew < this.layers;
    }
    if (more) this.again();
  }

  /** Polls without drawing until every answer has come. */
  private pollSoon(): void {
    if (this.polling) return;
    this.polling = true;
    const tick = () => {
      this.poll();
      if (this.asked.length) requestAnimationFrame(tick);
      else this.polling = false;
    };
    requestAnimationFrame(tick);
  }

  /** The targets at the frame's size. */
  private targetsFor(width: number, height: number): NonNullable<PeelPass['targets']> {
    if (!this.targets) {
      const layer = () => new THREE.WebGLRenderTarget(width, height, { type: THREE.HalfFloatType, depthBuffer: true,
        depthTexture: new THREE.DepthTexture(width, height, THREE.FloatType) });
      this.targets = { layers: [layer(), layer()], acc: new THREE.WebGLRenderTarget(width, height,
        { type: THREE.HalfFloatType, depthBuffer: false }) };
    }
    for (const t of [...this.targets.layers, this.targets.acc]) {
      t.setSize(width, height);
      // (A layer's depth is read as the next one's near depth before its own target is set up again: allocated then,
      // at the size its image says, for good (three.js gives depth textures immutable storage). That size the
      // target's, or the framebuffer's attachments differ: FRAMEBUFFER_INCOMPLETE_DIMENSIONS after a resize.)
      if (t.depthTexture) Object.assign(t.depthTexture.image, { width, height });
    }
    return this.targets;
  }

  /** Frees the targets (peeling off). */
  override dispose(): void {
    if (this.targets) for (const t of [...this.targets.layers, this.targets.acc]) t.dispose();
    this.targets = undefined;
    for (const a of this.asked) for (const q of a.queries) this.gl?.deleteQuery(q);
    this.asked = [];
    this.needed = Infinity;
    this.movingLayers = Infinity;
    clearTimeout(this.stillTimer);
  }

  override render(renderer: THREE.WebGLRenderer, _write: THREE.WebGLRenderTarget, read: THREE.WebGLRenderTarget):
    void {
    const { scene, camera } = this;
    const opaque = this.depth?.() ?? read.depthTexture;
    this.faces.show();
    if (!opaque) return;
    const t = this.targetsFor(read.width, read.height);
    const gl = this.gl = renderer.getContext() as WebGL2RenderingContext;
    this.poll();
    const count = this.layerCount();
    const queries: WebGLQuery[] = [];
    const materials = this.faces.materials();
    const saved = materials.map((m) => ({ m, blending: m.blending, depthWrite: m.depthWrite }));
    const autoClear = renderer.autoClear, background = scene.background, mask = camera.layers.mask;
    const clearColor = renderer.getClearColor(new THREE.Color()), clearAlpha = renderer.getClearAlpha();
    try {
      for (const m of materials) {
        peelPatched(m);
        m.blending = THREE.NoBlending;
        m.depthWrite = true;
      }
      renderer.autoClear = false;
      scene.background = null;
      renderer.setClearColor(0x000000, 0);
      renderer.setRenderTarget(t.acc);
      renderer.clear(true, false, false);
      camera.layers.set(TRANSPARENT);
      this.faces.drawing(true);
      PEEL.peelOn.value = 1;
      PEEL.peelOpaque.value = opaque;
      PEEL.peelSize.value.set(read.width, read.height);
      for (let i = 0; i < count; i++) {
        const [target, near] = i % 2 ? [t.layers[1], t.layers[0]] : t.layers;
        PEEL.peelFirst.value = i === 0 ? 1 : 0;
        PEEL.peelNear.value = near.depthTexture;
        renderer.setRenderTarget(target);
        renderer.clear(true, true, false);
        const q = gl.createQuery();
        queries.push(q);
        gl.beginQuery(gl.ANY_SAMPLES_PASSED_CONSERVATIVE, q);
        try {
          renderer.render(scene, camera);
        } finally {
          gl.endQuery(gl.ANY_SAMPLES_PASSED_CONSERVATIVE);
        }
        (this.under.material as THREE.ShaderMaterial).uniforms.map!.value = target.texture;
        renderer.setRenderTarget(t.acc);
        this.under.render(renderer);
      }
      PEEL.peelOn.value = 0;
      this.peeled = count;
      this.asked.push({ queries: queries.splice(0), still: !this.moving });
      this.pollSoon();
      // (A frame with fewer layers than the whole depth: the whole depth once the frames stop.)
      clearTimeout(this.stillTimer);
      if (this.moving && count < Math.min(this.layers, this.needed + 1)) {
        this.stillTimer = setTimeout(() => this.again(), MOTION_GAP_MS);
      }
      this.faces.drawing(false);
      renderer.setRenderTarget(read);
      if (this.depth?.() && this.copyDepth) this.copyDepth(renderer, opaque);
      (this.over.material as THREE.ShaderMaterial).uniforms.map!.value = t.acc.texture;
      this.over.render(renderer);
    } finally {
      // (A frame that failed: its queries unasked.)
      for (const q of queries) gl.deleteQuery(q);
      PEEL.peelOn.value = 0;
      PEEL.peelNear.value = null;
      PEEL.peelOpaque.value = null;
      this.faces.drawing(false);
      for (const s of saved) {
        s.m.blending = s.blending;
        s.m.depthWrite = s.depthWrite;
      }
      camera.layers.mask = mask;
      scene.background = background;
      renderer.setClearColor(clearColor, clearAlpha);
      renderer.autoClear = autoClear;
    }
  }
}
