# Depth-peeled transparency

Plan, 2026-12-12. Order-independent transparency for the viewer by depth peeling, as an option in Settings, Lighting; whether it's on by default is decided by measuring it as it's built. It applies to faces made transparent by their file's alpha or by an alpha override, not to reveal mode's ghosts. It costs next to nothing when nothing is transparent, and a slow frame never holds the camera back.

The reference is Garrett Johnson's [three-depthpeeling-demo](https://github.com/gkjohnson/three-depthpeeling-demo) (MIT), after NVIDIA's "Order Independent Transparency" paper. The implementation here is our own, built differently in the ways [What changes from the demo](#what-changes-from-the-demo) lists; the dev notes credit both.

<!--typst-begin-exclude-->
Contents:

* [What exists](#what-exists)
* [The design](#the-design)
* [What changes from the demo](#what-changes-from-the-demo)
* [Decided (the user, 2026-12-12)](#decided-the-user-2026-12-12)
* [Steps](#steps)
* [Checks and measurements](#checks-and-measurements)
* [Not in this plan](#not-in-this-plan)
<!--typst-end-exclude-->

## What exists

- **Transparency today:**
  - Face materials are `MeshPhongMaterial`s cached per colour and alpha (`scene-graph.ts`, `material`). A mesh's faces are geometry groups with a material array, so one mesh can mix opaque and transparent faces.
  - Transparent materials write depth and draw front faces only, sorted by three.js per object. So a transparent part drawn first hides transparent parts behind it, and a part's far walls never show.
  - The viewer rescans for visible transparent materials when materials change (`drawNow`, `transparencyStale`) and tells n8ao (`Composer.setTransparent`).
- **The pipeline:**
  - The renderer has no MSAA and has a stencil buffer (`viewer.ts`).
  - The composer (`render.ts`) renders into a half-float target with depth and stencil. Its passes run in this order: n8ao (or a plain `RenderPass`), then `RevealPass` while revealing, `OutputPass`, `SMAAPass`, and the highlight silhouette.
  - The whole scene is drawn by one render inside the first pass: faces, thin edges, section caps (stencil, `renderOrder` 1000+) and markers.
  - Fat edges are their own group, and the gnomon is drawn to the canvas after the composer.
  - Section planes are the renderer's global clipping planes.
- **Reveal:** ghosts are twin meshes on layer `REVEAL`, outside `display`. `RevealPass` copies the beauty depth into the read buffer (n8ao's, or the target's own), then blends one ghost layer per pixel with a depth-only pass and an equal-depth colour pass.
- **The frame loop:**
  - `Frames` draws only on change, at most 30 a second, and keeps going while `draw()` says it isn't finished.
  - Camera flights compute each frame's pose from `performance.now()`, so a slow frame is followed by the pose for the current time.
  - `TrackballControls` runs without inertia, so pointer input queued during a slow frame is applied together at the next update.
  - There's no frame timing or adaptive quality yet.
- **Settings:** a boolean is a field of `RenderSettings` with its `DEFAULT_RENDER` (`style.ts`), a control in the Lighting folder (`ui.ts`), stored by its path (`settings-store.ts`), and pinned in `test/control-keys.txt`. It can be a URL flag (`view-state.ts`, `FLAGS`). Defaults can differ by device (`Viewer.render`).

## The design

**A peel pass** (`PeelPass`, `src/peel.ts`), after the first pass and before `RevealPass`:

1. **The opaque frame.** The first pass draws everything except transparent faces: before it renders, the cached transparent face materials are set `visible = false` (a handful of toggles, not a walk over meshes), and restored after. Its depth then bounds the peel. The depth comes from n8ao's beauty depth, or from a depth texture on the composer's target when AO is off; `RevealPass` already reads both.
2. **The peel.** Only transparent faces are drawn, with the opaque materials, edges, caps, markers and other groups hidden for the pass. Each layer is a render of those faces into a layer target with its own float depth texture. A fragment is discarded unless it lies in front of the opaque depth and behind the previous layer's depth (by an epsilon). Two layer targets alternate; the first layer reads a near depth cleared to 0, so it needs no program of its own.
3. **Accumulation, front to back.** Each layer is blended into one half-float accumulation target as soon as it's drawn, with the "under" operator on premultiplied colour: `acc.rgb += (1 - acc.a) * a * rgb`, `acc.a += (1 - acc.a) * a`. Three targets in all, whatever the number of layers.
4. **The composite.** The accumulation is laid over the opaque frame in the read buffer (`rgb = acc.rgb + (1 - acc.a) * opaque`). `RevealPass`, `OutputPass`, SMAA and the silhouette then run as now, so the result is antialiased and colour-managed like the rest.

**The shader:**

- Only the transparent face materials get the peel patch. It's an `onBeforeCompile` on our own Phong materials with one define and two uniforms (the near and opaque depth textures), so swapping textures between layers sets uniform values: no `needsUpdate`, no recompile.
- The test runs first in `main`, before lighting.
- Transparent faces stay front-face only, as now (decided below).

**Layers and responsiveness:**

- **Maximum layers:** a setting, default 5 (the demo's default).
- **When to stop peeling:** a layer that draws nothing ends the peel. An occlusion query answers that only in a later frame, so each frame peels the depth the previous frames needed plus one, up to the maximum, and asks for one more frame if the last layer still drew something.
- **While the camera moves or flies:** the number of layers is chosen from the last frames' measured peel time, so a frame stays near 33 ms (at least one layer: the nearest transparent surfaces are always right).
- **Once it stops:** one full frame peels to the maximum or until a layer is empty.

**Little cost with nothing transparent.** The pass is in the composer only while the setting is on and the transparency scan finds a visible transparent face material (`Composer.set`, as reveal's pass is added). Otherwise there are no extra targets and no extra renders: the only cost is the scan that already runs. The targets are allocated on the first peeled frame, resized with the canvas, and freed when the setting goes off.

**The camera after a slow frame.** Already as asked: flights take the pose for the current time, and dragging applies all input queued so far. A check keeps it so (below).

**Unchanged:**

- **Ambient occlusion** sees only the opaque frame, peeling on or off (step 0), so it's no longer computed through transparent faces; n8ao's `transparencyAware` stays off.
- **Reveal:** ghosts aren't in the peel, and `RevealPass` runs after it.
- **Section planes** clip the peel as they clip everything.
- **Picking, the id pass and the silhouette:** they treat transparent faces as opaque, as now.
- **The gnomon** is drawn after the composer.
- **Screenshots** draw and read in one task, as now.

**Selection tints.** A selected face's overlay is a transparent material: it's peeled with the faces, its patch the same.

**Ambient occlusion with peeling off.** n8ao has a transparency mode (`transparencyAware`), but it doesn't work for our faces, and nothing on our side makes it work:

- **What it does:** it renders the transparent objects that write depth into a target of its own. Where one is the nearest surface, it fades the AO by the surface's transparency. It picks those objects by `obj.material.transparent && obj.material.depthWrite`. On our face meshes `material` is an array, so it finds none.
- **What didn't help (measured in the browser check, then reverted):** giving each face mesh's material array those two flags. n8ao then draws our faces into its target (45,093 pixels on `as1-clear`), but the composed frame doesn't change by a pixel, even at opacity 0.05 and with its stencil off. The fade applies only where that target's depth equals the scene's exactly, which never holds here. The other route, flagging the arrays as not writing depth, darkens the frame instead.
- **The change, without patching n8ao:** the opaque-only first pass of step 2, with peeling off too. n8ao renders and darkens the opaque frame only. Then a `TransparentPass` draws the transparent faces as three.js does today (sorted, blended), depth-tested against n8ao's beauty depth into the read buffer, as `RevealPass` draws the ghosts.

  The result: AO no longer drawn on transparent faces, and correct on the opaque surfaces behind them. n8ao's transparency mode is never turned on, which also saves its two extra scene renders per frame.
- **Turning off n8ao's own detection:** n8ao detects transparency itself every frame (a traversal of the scene) until `transparencyAware` is first changed. The flag is changed once at construction to turn that detection off.

## What changes from the demo

- **Compositing:** the demo keeps every layer in its own target and composites back to front. Here, front to back into one target: three targets instead of N + 3, and peeling can stop when a layer is empty.
- **Precision:** the demo's layers are 8-bit sRGB; here half float, as our composer.
- **Antialiasing:** the demo has none (its targets have no MSAA); here SMAA after the composite.
- **Layer count:** the demo peels a fixed number of layers every frame; here adaptive, stopping when a layer is empty.
- **Materials:** the demo replaces every material by a `MeshStandardMaterial` subclass and sets `needsUpdate` on each per layer; here our Phong materials get the patch, and layers change only uniform values.
- **Program keys:** the demo's cache key relies on `Number(texture)` being `NaN`; here an explicit define.

## Decided (the user, 2026-12-12)

- **Back faces:** transparent faces stay front-face only (no far walls shown); a closed part costs one layer per crossing, not two.
- **Maximum layers:** exposed as a setting, default 5.
- **The folder:** Settings, Lighting (since renamed Rendering, its key still `Lighting`): **Depth-peeled transparency** (a checkbox) and **Maximum layers** (a number).
- **Defaults** (after step 5's measurements, the dev notes): on, Maximum layers 8 on every device (first 4 on desktops and 3 on phones and tablets; raised once it was clear the depth costs only still frames, which are one-offs); frames one after another, whatever draws them (the pointer's hover too), count as moving, so they drop toward one layer, with a whole-depth frame after.
- **The benchmark:** a viewer feature, About's rendering benchmark, covering rendering in general (AO, SMAA, edges, transparency), not only peeling.

## Steps

0. **AO with peeling off:**
   - n8ao's detection turned off at construction;
   - the opaque-only first pass, then `TransparentPass` (above), whenever something transparent shows and peeling is off;
   - browser checks: a transparent face's AO is gone (its pixels the same with AO on and off), the AO of the opaque surface behind it is kept, and the transparent faces still blend in the same order as before.

   This is step 2's first pass, so step 2 below then only adds the peel.
1. **Measure today's cost.** Frame times with transparency as it is, on an Apple M4 desktop and a phone, for:
   - `as1` made transparent at its root;
   - the bicycle with half its parts transparent;
   - a large demo model made transparent.

   Record them with `node scripts/host.ts`'s line, as every timing is.
2. **The peel on step 0's first pass:** with peeling on, `PeelPass` in place of `TransparentPass`.
3. **The peel pass:**
   - **Pass:** the targets, the shader patch and the alternating layers.
   - **Compositing:** the accumulation and the composite.
   - **Wiring:** the pass inserted only when the setting is on and something transparent shows.
   - **Settings:** the two settings and their keys in `control-keys.txt`, plus a URL flag (`&peel=1`).
4. **Adaptive layers:** the occlusion queries, the time per layer, the budget while moving and the full frame when still. The frame loop keeps drawing (`draw()` returns true) until the full frame is done.
5. **Measure:** the same models and hosts as step 1, peeling on at 1 to 8 layers, while moving and still. That gives the defaults: on or off, and per device class.
6. **Docs:** the dev notes' Rendering section (the pass, its order, the zero-cost rule, the credit), the README's settings list, the CHANGELOG.

**Time-sliced rendering** (peeling a few layers per task and yielding between them, interrupted when the camera moves) only if step 5 shows the main thread stalling on draw submission:

- What makes it possible: the composer already renders off screen and copies to the canvas only at its end, so the canvas keeps showing the last finished frame meanwhile. Any camera change already sets the flags that would interrupt it.
- What makes it costly: the gnomon's SMAA copy, pixel reads and screenshots assume a frame drawn in one task, so they'd force a full frame first.
- What it can't help: a GPU-bound frame (WebGL commands are queued, not waited for).

If it's needed, it becomes its own plan.

**When.** It's decoupled from the lanes and the roadmap's library work (the Lead, 2026-12-12), so it runs on the viewer's branch before wave 1:

- **Overlap:** the only overlap is the viewer agent's own wave-1 work, the mesh-formats plan's step D and target-always's viewer step, which touch `ui.ts`, `viewer.ts` and `view-state.ts` too. Those are done one after another in the branch, not interleaved.
- **Pausing:** when the kerne-cli rename lands, peeling pauses wherever it is for the mesh-formats plan's step A (three.js JSON removed), which merges right after the rename.
- **The patch's key:** the peel patch is keyed off the material (its transparency), not off how meshes are built, so the mesh-slots plan's rework of the viewer's meshes (its step 6) needn't carry it.

## Checks and measurements

- **Browser check (SwiftShader, pixels):**
  - two overlapping transparent planes of known colours give the same pixels in either draw order, matching the "under" blend computed by hand;
  - a transparent part in front of another transparent part shows the one behind it (sorted blending hides it);
  - with no transparency, or the setting off, the peel pass isn't in the composer and no peel target exists;
  - the layer count stops at the maximum and at an empty layer;
  - reveal and section planes look as before with peeling on;
  - the existing `rendering` check, which reads `sortObjects` and the n8ao flag, gets a peeling case.
- **The camera after a slow frame:** with the fake clock of the `camera flights` check, a draw that advances it by 300 ms is followed by the pose for the new time.
- **Planted bugs:** for each check (for example a wrong epsilon, a reversed blend, a skipped layer, the pass left in with nothing transparent).
- **Measurements:** steps 1 and 5, recorded in the dev notes with the host line.

## Not in this plan

- **Weighted blended transparency:** one approximate pass, a possible fallback while moving if adaptive layers aren't fast enough.
- **Dual depth peeling:** half the passes, but it needs float blending (`EXT_float_blend`), not on every browser.
- **Transparent edges and curves:** they stay opaque, as now.
- **Back faces of transparent faces:** decided against for now.
