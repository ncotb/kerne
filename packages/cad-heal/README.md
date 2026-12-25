# @ncotb/cad-heal

> **Alpha.** Part of [kerne](https://github.com/ncotb/kerne), early and changing: no stable API, no compatibility between versions, and not yet meant for others to depend on. Use it knowing that.

Healing for kerne's B-rep models: a pass making a healed model in the scene, each fix with its diagnostic and opt-out.

**API reference:** [@ncotb/cad-heal](https://ncotb.github.io/kerne/api/modules/_ncotb_cad-heal.html), every exported name with its signature and description, generated from the sources (`npm run api-docs` makes a local copy, which the viewer's dev server serves at `/api/`).

<!--typst-begin-exclude-->
Contents:

* [Install](#install)
* [Dependencies](#dependencies)
* [Documentation](#documentation)
* [What healing is for](#what-healing-is-for)
* [When it runs](#when-it-runs)
* [The pass](#the-pass)
* [The fixes](#the-fixes)
* [API](#api)
* [What healing writes](#what-healing-writes)
* [Diagnostics](#diagnostics)
* [How it compares with OCCT's and SMLib's healers](#how-it-compares-with-occts-and-smlibs-healers)
* [License](#license)
<!--typst-end-exclude-->

## Install

```sh
npm install @ncotb/cad-heal
```

ES modules only; Node 24.6 or later, or a browser through a bundler (Vite with [`@ncotb/vite`](https://www.npmjs.com/package/@ncotb/vite)). The package holds its TypeScript sources beside the JavaScript and declarations it publishes. Two entry points: `@ncotb/cad-heal` (the pass, `src/index.ts`) and `@ncotb/cad-heal/options` (the fixes' names, the defaults and the constants without the geometry, `src/options.ts`: for a host's settings page or flags, importable without loading cad-geom's WebAssembly module).

## Dependencies

- [`cad-brep`](https://github.com/ncotb/kerne/blob/main/packages/cad-brep/README.md): the models it heals and the analysis buffers it writes beside them: reading, writing and hashing them, and outlines of faces.
- [`cad-geom`](https://github.com/ncotb/kerne/blob/main/packages/cad-geom/README.md): the interrogation each fix decides by: projection and inversion, p-curves fitted and checked, points classified on faces.
- [`cad-oracle`](https://github.com/ncotb/kerne/blob/main/packages/cad-oracle/README.md): exact measures and point classification: shells' signed volumes and which side of its shell a face faces, for orienting shells, and judging fixes.
- [`cad-scene`](https://github.com/ncotb/kerne/blob/main/packages/cad-scene/README.md): the scene it heals, the diagnostics it reports with their codes and data, and the pool's errors, meters and part order when healing runs in workers.

## Documentation

This README is the package's documentation for its users: what healing is for, every export, every fix, what it writes and says. The [kerne README](https://github.com/ncotb/kerne#readme) documents the other packages, the tools and the whole architecture. For developers of this package: [`docs/dev-notes.md`](docs/dev-notes.md) (the rules behind each fix, with the alternatives, and what's open) and [`docs/reference-healers.md`](docs/reference-healers.md) (what OCCT's and SMLib's healers do, in detail).

## What healing is for

Files carry defects their CAD systems tolerate: p-curves off their edges or missing, tolerances smaller than the gaps they cover, stray B-spline poles, edges running within their tolerance of each other, vertices standing for two points, loops left open at a pole, shells facing into their material. Healing is a pass on each part's B-rep model (cad-brep's format) that makes a healed model and puts it in the scene in place of the imported one, so every consumer (the tessellators, cad-oracle's measures, the exporters, later B-rep operations) sees the same repairs. Each fix has its diagnostic and its opt-out; healing off leaves every model exactly as imported. What healing derived, and the source's values it replaced, go in the model's analysis buffer, so a healed model can be healed again with other options as if from its source.

![What healing is for](diagrams/what-healing-is-for.svg)

## When it runs

- **step-import's `importStep`** heals at its end, after rigid placements, through `healImported(scene, opts)` (exported by step-import; `sceneFromStep` doesn't heal). Its `ImportOptions.heal` is a `HealSceneOptions`: healing runs where `heal.heal` is true, or where it's absent and `HEAL_BY_DEFAULT` is true; it then calls `healScene(scene, { ...heal, heal: true })`, its progress the import's `healing` phase (`done` and `total` parts with models, `detail` where healing is within a part). `ImportOptions.geomModule` gives cad-geom's module. Its diagnostics join the scene's.
- **`kerne-cli convert`** heals after the import, in the backend's worker pool (or one of its own where nothing is meshed; on its own thread with `-j 0`): `--heal`, `--no-heal`, `--heal-on <fixes>`, `--heal-off <fixes>`, `--heal-fit <mm>`.
- **kerne-gui** heals in its meshing pool's workers, largest part first: **Heal B-reps**, its fixes under **Healing fixes**, and `?heal=`, `?healOn=`, `?healOff=`, `?healFit=` in its address; changing the healing settings heals the models again in place, as they stand, without loading the file again (a fix turned off takes effect on reload).
- **`healPart` and `healScene`** heal whenever called: `HEAL_BY_DEFAULT` is only what importers do unless told.

## The pass

`healPart` runs the fixes turned on in this order (`HEAL_FIXES` lists them in the analysis's bit order, which isn't the run order):

![The pass](diagrams/the-pass.svg)

Steps whose fix is off are skipped; the analysis and the judging measures are written whenever any fix runs.

## The fixes

Each fix is on by default but those in `FIXES_OFF_BY_DEFAULT` (the three pcurveMissing fixes, `shortEdgeCollapse` and `cornerSplit`). `fixes: { name: false }` turns one off, `{ name: true }` one on; `heal: false` turns all off. Source files are under `src/`.

| Fix | Default | Source | What it changes in the model |
|---|---|---|---|
| `strayPole` | on | `fix/poles.ts` | a 3D B-spline's pole lying more than 1,000 x the part's size outside it, inside a span under 1e-4 of the curve's knot range, its neighbours within the tolerance of each other: moved onto its neighbours' midpoint. Any other curve leaving its surface is reported, not repaired |
| `segmentJoin` | on | `fix/join.ts` | a curve-bounded face whose boundary segments (edges without vertices) don't join as the source orders and turns them (cad-brep's rule 10 left them as segments, said at import), but every loop chains by its segments' nearest ends within the part's uncertainty: the uses turned and reordered as they meet, each loop run the way the face's side says where its image in (u, v) tells (the outer loop with the face's sense about the normal, the others against it), then joined as rule 10 joins: a vertex at each join, between the ends, its tolerance the gap; each edge's range its ends' parameters, a trimmed curve's edge on its basis (rows added) |
| `loopSense` | on | `fix/sense.ts` | a face on a surface closed one way (cylinder, cone, sphere, revolution) whose loops wind round the period as no face can bound (twice or more, or once with no pole or apex that way: winding counted in its (u, v), steps between uses at a pole or apex as they are, others the nearest way round; not told where a use's (u, v) lies off its edge, a p-curve pcurveReparam has yet to mend), mended where exactly one edge of it alone, between two vertices on a circle or ellipse, taken the other way round its curve (its sense turned, its range and its use's p-curve dropped) makes them bound one; else left, said; and a face a shell uses whose loops cad-geom's `loopSense` says run against its sense (a seam use's side or a jump along a pole line) settled by its neighbours whose own loops agree with their senses: turned where they use the shared edges the other way, its loops reversed where they use them the same way or none counts and the topology gives no evidence, left where they're mixed or none counts but every shared edge already runs the other way from theirs (`faceBounds`; senses change, loops reverse) |
| `vertexSplit` | on | `fix/split.ts` | a vertex whose uses' joints each agree but fall in groups more than 0.1 x the tolerance apart: a vertex of its own for each group but the one nearest the vertex's point, at the group's curves' ends' mean, the group's edge ends moved to it (vertex rows added) |
| `edgeSew` | on | `fix/sew.ts` | two free edges (each used once in the part) whose ends lie within the larger of their vertices' tolerances of each other's, either way round, and whose midpoints lie within the larger of the edges' tolerances, each the other's only such candidate: made one edge (the lower row, its tolerance grown to cover the other), the other's use moved onto it bare, their vertices merged (refused where a merged vertex would spread past its tolerances or take both ends of an edge, collapsing it); never two edges of one face; an edge with several candidates left (never an edge used three times); then the sheet bodies its sewn edges connect joined into one (the lowest row's, its id kept, the first item naming one of them naming it, the others dropped, as each item is drawn once), the loose faces it connects given a shell and sheet body of their own (a sewn face's item dropped, or made its body's item where no item names the body; an item that held its face's or joined body's id holding its new body's, one with an id of its own keeping it; its unknown bounds made inner where it has an outer one, as STEP's advanced faces' are, so the model says what writing it in a shell says), and those faces' shells re-formed by connectivity, each closed exactly when every edge is used twice in it, a body of one closed shell a solid (rows removed and added); again after the curves' fixes and coincidentEdges, trimOvershoot and vertexOnEdge where they grew a tolerance or gave edges new curves |
| `poleClose` | on | `fix/close.ts` | a face whose one loop is one use of an edge between two vertices within their tolerance of a pole of its surface: closed through the pole by two lines (to a vertex at the pole and back), where both lie within the tolerance of the surface; the pole's vertex shared by every face closed through it, the lines by faces of one shell (vertex, edge and coedge rows added) |
| `poleEdgeDrop` | on | `fix/collapse.ts` | an edge on a curve that is one point (its length within $10^{-9}$ of zero, relative to the point's distance from the origin plus 1 mm), lying within its tolerance of a pole of every face using it (a curve-bounded surface's boundary segment on a curve that is one point at its nose, sewn by edgeSew between two vertices there): collapsed as shortEdgeCollapse collapses one, its uses dropped from their loops and its vertices merged (a closed edge at one vertex too); after poleClose |
| `shortEdgeCollapse` | off | `fix/collapse.ts` | an edge shorter than its tolerance: its uses dropped, its vertices merged (shortest first, only while a merged cluster stays within the tolerance), a loop left with no uses removed and a face left with no loop (rows removed) |
| `sliverCollapse` | on | `fix/sliver.ts` | a face narrower than its tolerance along its whole length and at least 10 x as long as wide: its long sides made one edge, its short ends collapsed to vertices, the face removed; refused where a neighbour's edge end would move past a quarter of its length or a neighbour would cross itself in (u, v) (rows removed) |
| `flatPieceDrop` | on | `fix/flat.ts` | a shell's piece detached from the rest of it (its faces joined to no other of the shell's by an edge), not its largest, closed (each edge used twice in it, once each way), whose faces each lie, at a grid of points inside their loops, within the part's tolerance of a point inside an opposite-facing face of the same piece, and whose signed volume (cad-oracle's flux) is within the tolerance times half its area: dropped, faces, edges and vertices only it uses with it (a slit narrower than the tolerance, whose walls come off the solid once sliverCollapse and coincidentEdges have merged its slivers and edges; rows removed) |
| `finDrop` | on | `fix/fin.ts` | a fin: two faces of one shell sharing an edge used once each way by them and by nothing else (the rim), each lying, at a grid of points inside its loops, within the part's tolerance of a point inside the other whose normal is opposite, and each with edges of its own (the root) that pair up one to one, each pair's ends at vertices within the tolerance of each other and its curves within the tolerance along their length: both faces removed, the second face's root vertices merged into the first's and its root edges' uses made bare uses of their pairs (tolerances grown to cover them), so the shell closes along the root; a loop's spike along a root edge removed, and a face left with only edges it runs there and back (a hole's wall through the fin) removed too (a plate thinner than the tolerance whose rims sliverCollapse removed; rows removed). Left, said with why, where a root edge has no pair or a pair lies apart, an item names a face, the shell would be emptied, or a merged vertex would move an edge's end by more than a quarter of its length |
| `lineOnVertices` | on | `fix/rebuild.ts` | a line edge whose line lies off its faces' surfaces by more than its tolerance (sampled), its vertices on all of them within their tolerances, and its line along its chord (the chord's end within the vertex tolerance of the line through the start): given the line through its vertices, where that lies on every surface within the edge's tolerance (it reaches a line on one face, a seam or a sheet's boundary, and on free-form faces); its sense kept |
| `curveFromFaces` | on | `fix/rebuild.ts` | an edge between exactly two faces on elementary surfaces, off them as above with its vertices on them: given the line or circle the two surfaces meet in, in closed form, through its vertices (two planes not parallel; a plane across a cylinder's, cone's or torus's axis, or any plane with a sphere; two coaxial surfaces of revolution, a sphere's axis any line through its centre), the arc the one on the side the old curve runs, where it lies on both surfaces within the edge's tolerance; its sense kept. An edge both fixes fit (a line between two planes) is lineOnVertices' where that's on and its line lies on the faces |
| `pcurveTight` | on | `fix/tight.ts` | a face whose bare uses' projections at the face API's tolerance collapse its loop in (u, v) while their exact feet bound a region (an area past the shoelace sum's rounding: loops that are lines in (u, v) bound none): those uses given p-curves fitted within `pcurveFitTolerance`, tighter by tens down to 1e-7 mm where that still collapses it |
| `pcurveMissingOnPlane` | off | `fix/plane.ts` | a p-curve for every bare use on a plane: the exact image of its edge's curve by the plane's (u, v) map (lines, B-splines, polylines, conics turning the plane's way; other kinds left bare) |
| `pcurveMissingOnElementary` | off | `curves.ts` | a p-curve for every bare use on a cylinder, cone, sphere or torus: the face API's projection, fitted within `pcurveFitTolerance` where tighter than the edge's tolerance |
| `pcurveMissingOnFreeForm` | off | `curves.ts` | the same on every other surface (B-splines, swept, offset and trimmed surfaces) |
| `pcurveReparam` | on | `fix/reparam.ts` | a source p-curve whose image is right but whose parameter is an affine function of its edge's: rewritten in the edge's parameter, exactly (lines, B-splines); its edge's range set to the domain its p-curves share where rounding leaves them apart, either way (the kept ones', and those the pass writes where healing again would keep them: within the edge's tolerance, or edgeTolerance on), the edge's written p-curves then placed on their surfaces' domains over the range as set |
| `pcurveReplace` | on | `fix/replace.ts` | a source p-curve off its edge's curve (measured both ways): replaced by the projection where that's nearer, by a millionth of the given one's deviation at least, and isn't the p-curve itself to rounding (one written before, its ends off its vertices: a projection fitted again moves by rounding); on a plane dropped instead (a plane's p-curve is exact for every consumer), and made again at once where pcurveMissingOnPlane is on; kept otherwise, with the tolerance grown |
| `pcurveEnds` | on | `fix/ends.ts` | a vertex's and an edge's tolerance grown to bridge the gaps between the source's p-curves' ends (through the surface) and their vertices |
| `edgeTolerance` | on | `fix/tolerance.ts` | an edge's tolerance grown to 1.1 x what's measured: its p-curves' deviation from its curve, or for a bare use its curve's distance from the surface (by the face API's projection, a grid bound, else a trace, whose p-curve is stored where the edge grows) |
| `vertexTolerance` | on | `fix/ends.ts` | a vertex's tolerance grown to 1.1 x the gaps to its edges' curves' ends |
| `coincidentEdges` | on | `fix/coincident.ts` | two consecutive edges of a loop in trouble, leaving their vertex under 0.1 rad apart and within their tolerance of each other for over 10 x it and 0.005 mm (or whose images on the face retrace each other): merged up to where they part, both split there, the stretch one edge shared by the faces that used either, the spike removed, a face left with no area removed (rows added, removed, renumbered); not where a face using one edge and a face using the other are tangent along the stretch (within 0.1 rad) and on its same side (by their loops' winding, whatever their senses say; either side where a face's winding can't be told) but not on each other whole, which the merge would fold onto each other |
| `trimOvershoot` | on | `fix/overshoot.ts` | two consecutive edges of a loop in trouble whose curves cross within the part's uncertainty near their vertex and run on past it: both trimmed at the crossing, their p-curves with them, the vertex moved there and its tolerance measured again |
| `cornerSplit` | off | `fix/corner.ts` | a vertex where four edges meet, standing for two corners of the solid: in two of its faces the two edges cross within the part's uncertainty near it and run on past (trimOvershoot's pairs) but at two crossings apart, each within the vertex's tolerance; split at the crossings (the vertex moved to the first, a new vertex at the second), each pair trimmed at its crossing as trimOvershoot trims, and a line between them a new edge in the other two faces, between their two edges; only where one of those faces' edges past their crossings lie within the part's uncertainty of the line, the line lies within the vertex's tolerance of both those faces, and a crossing face's loop is in trouble; the vertices' tolerances measured again |
| `vertexOnEdge` | on | `fix/touch.ts` | two loops of one face meeting at a point to rounding (1e-6 x the tolerance) without a shared vertex: the edge split at the other loop's vertex, or the two coincident vertices merged |
| `orientShells` | on | `fix/shells.ts` | faces turned whole where a shell uses an edge twice the same way; a face's sense flipped to its loops' where they run against it, its neighbours agree and the loops' 3D winding confirms (where it can't tell, off tori and spheres, more neighbours whose loops run with their senses than against); a solid's closed shell facing the wrong way for its nesting turned, by its exact signed volume and point classification |
| `looseSide` | on | `fix/side.ts` | a loose face (no shell uses it) with one loop on a sphere or torus: its loop reversed where its neighbours' regions put it on the side against Part 42's (its sense kept); a loose face on a surface not closed both ways whose loops run against its sense (the oracle's orientation flag): its loops reversed, the region they bound being its only bounded reading (its sense kept). Only loose faces are measured |

How they interact:

- **Order matters.** vertexSplit runs on the source's tolerances, before vertexTolerance would grow the vertex to cover the gap it splits. edgeSew runs after segmentJoin and vertexSplit, on the source's edges and tolerances, before coincidentEdges, loopSense and orientShells: coincidentEdges merges a free edge into its neighbour in its own face, so its partner across the gap has none (`trj4_k1_top-tc-214.stp` #5699: with coincidentEdges first, free edge #4962 is merged away and #450 left unsewn; with it off, or edgeSew first, they meet with a gap of 0), and the orientation fixes judge each open face alone where sewing makes them shells for orientShells to orient. segmentJoin runs first of the topology fixes, since a curve-bounded face's segments as the source gives them don't chain (no vertex at a join, a segment's sense against its loop's): the other topology fixes work on vertices and the uses meeting at them, and the curves' fixes take a segment's range by its sense. poleClose, shortEdgeCollapse and sliverCollapse run before the curves' fixes so those measure the new lines and merged vertices; lineOnVertices and curveFromFaces last before them, on the vertices as those left them, so pcurveReparam and pcurveReplace measure the uses' p-curves against the new curves. pcurveTight's fits are taken by the curves' walk. coincidentEdges, trimOvershoot, cornerSplit and vertexOnEdge run on the curves' ranges and grown tolerances, in that order, each on the last one's rows; edgeSew then runs again where those or the curves' fixes grew a tolerance or gave edges new curves, sewing the pairs they brought within reach; where any acted (or a use was left bare on an edge the curves' fixes grew: its projection failed at the tolerance before), the uses left bare are given p-curves where their surface's pcurveMissing fix is on, at the tolerances as grown, then every edge's curve's ends and every use's p-curve's ends are measured again (a p-curve's ends past a periodic side read on the period) and tolerances grown by vertexTolerance's and pcurveEnds' rules where those are on (`fix/settle.ts`, said as "after the topology fixes: ..."). Healing leaves no work for itself: the healed model healed again by the same options is the same model but for fresh ids (`corpus_checks/heal_again.ts`). looseSide's neighbours' rule runs after segmentJoin and vertexSplit, before edgeSew, on the faces loose as the part is given: a face sewing puts in a shell is no longer loose, and orientShells, turning it with its shell, keeps whichever side its loop bounds, so a cap whose side looseSide hadn't decided first would stay the cap. orientShells runs on the healed model, and looseSide's rule for loops against their sense after it, on the faces still loose: a face sewn as given has its sense flipped to its loops by orientShells (the same region), where one sewn with its loops reversed would run against its shell for the fixes between (coincidentEdges' folds) and be turned whole.
- **"A loop in trouble"** gates coincidentEdges, trimOvershoot and cornerSplit: the face API sees the loop cross or overlap itself, or the pair crosses in the face's (u, v) away from its vertex. Elsewhere a merge or trim gains nothing and can break the face or a neighbour; a merge that makes another face cross itself more is left, and so is one whose neighbours across the pair are tangent along the stretch on its same side but don't lie on each other whole (tangent there only: merged, they would cover each other there; lying on each other whole, they are a slit, which the merge closes and flatPieceDrop removes).
- **A bare use** (no p-curve) stays bare unless healing changes its edge: where the face API's projection finds its curve within the edge's tolerance, nothing is stored or traced; past it (or where it can't project), the trace's p-curve is stored and the edge grown to cover it. With `edgeTolerance` off, bare uses aren't measured at all. The pcurveMissing fixes store a p-curve for every bare use of their surface kind (independent of each other, so they compose) for consumers that want them all (B-rep operations, experiments).
- **Every p-curve a fix writes** (a trace's or a projection's fit, a reparameterized one) is kept on its surface's domain: where it's past a side of a direction that isn't periodic as consumers read the face (the surface's period, the face API's, or the surface closing there in fact) (a fit overshooting the iso-line it runs along, which the face API and every consumer refuse to evaluate), its poles are clamped onto it (`fix/domain.ts`), where that moves it by at most 10 x its edge's tolerance; the move is covered by the edge's tolerance and reported under that fix.
- **Topology changes** (segmentJoin, vertexSplit, edgeSew, poleClose, poleEdgeDrop, shortEdgeCollapse, sliverCollapse, finDrop, loopSense, coincidentEdges, cornerSplit, vertexOnEdge) add, remove and renumber rows: the analysis is by the healed model's rows, and healing again works on the healed model as it is, like any other.
- **Meshes.** `tessellateScene` (cad-scene) still turns a mesh facing into the material (`orientResult`); on a model whose shells healing oriented, that's a warning naming the backend (`againstHealedMessage`). A face with a tolerance grown past its error limit (`toleranceError`) is meshed by tess-kerne at the tolerance healing started from, its deviation recorded.

## API

### The API

**[The API reference](https://ncotb.github.io/kerne/api/modules/_ncotb_cad-heal.html)** has every exported name with its signature and description, generated from the sources (the options entry, `@ncotb/cad-heal/options`, [its own](https://ncotb.github.io/kerne/api/modules/_ncotb_cad-heal_options.html)).

**Where to start:** [`healScene`](https://ncotb.github.io/kerne/api/functions/_ncotb_cad-heal.healScene.html) heals every part of a scene in place, on this thread or in a pool's workers through [`poolHealer`](https://ncotb.github.io/kerne/api/functions/_ncotb_cad-heal.poolHealer.html); [`healPart`](https://ncotb.github.io/kerne/api/functions/_ncotb_cad-heal.healPart.html) heals one part's model and gives a [`HealedPart`](https://ncotb.github.io/kerne/api/interfaces/_ncotb_cad-heal.HealedPart.html); both take [`HealOptions`](https://ncotb.github.io/kerne/api/interfaces/_ncotb_cad-heal_options.HealOptions.html), each fix on or off by its name. Importers call `healScene` themselves (step-import's `heal` option).

What the package exports, by kind:

- **Healing:** [`healPart`](https://ncotb.github.io/kerne/api/functions/_ncotb_cad-heal.healPart.html) and [`healScene`](https://ncotb.github.io/kerne/api/functions/_ncotb_cad-heal.healScene.html), their results and options ([`HealedPart`](https://ncotb.github.io/kerne/api/interfaces/_ncotb_cad-heal.HealedPart.html), [`HealSceneOptions`](https://ncotb.github.io/kerne/api/interfaces/_ncotb_cad-heal.HealSceneOptions.html)), and their progress, as data with its words ([`HealProgress`](https://ncotb.github.io/kerne/api/types/_ncotb_cad-heal.HealProgress.html), [`healProgressWords`](https://ncotb.github.io/kerne/api/functions/_ncotb_cad-heal.healProgressWords.html), [`HealSceneProgress`](https://ncotb.github.io/kerne/api/interfaces/_ncotb_cad-heal.HealSceneProgress.html)) ([`healPart`](#healpartmodel-opts-module-source-analysis-promisehealedpart), [`healScene`](#healscenescene-opts-module-promisevoid)).
- **Options and fixes:** the options, the fixes' names, those off by default and the names a host's settings take ([`HealOptions`](https://ncotb.github.io/kerne/api/interfaces/_ncotb_cad-heal_options.HealOptions.html), [`HEAL_FIXES`](https://ncotb.github.io/kerne/api/variables/_ncotb_cad-heal_options.HEAL_FIXES.html), [`FIXES_OFF_BY_DEFAULT`](https://ncotb.github.io/kerne/api/variables/_ncotb_cad-heal_options.FIXES_OFF_BY_DEFAULT.html), [`fixesOn`](https://ncotb.github.io/kerne/api/functions/_ncotb_cad-heal_options.fixesOn.html)), the error an unknown name throws ([`UnknownFixError`](https://ncotb.github.io/kerne/api/classes/_ncotb_cad-heal_options.UnknownFixError.html)), and the constants a host reads ([`HEAL_VERSION`](https://ncotb.github.io/kerne/api/variables/_ncotb_cad-heal_options.HEAL_VERSION.html), [`PCURVE_FIT_TOLERANCE`](https://ncotb.github.io/kerne/api/variables/_ncotb_cad-heal_options.PCURVE_FIT_TOLERANCE.html)) ([`HealOptions`](#healoptions-ncotbcad-healoptions), [Constants and helpers](#constants-and-helpers-ncotbcad-healoptions-re-exported-by-ncotbcad-heal)).
- **Workers:** the job a pool runs and the healer that sends parts to it ([`healJob`](https://ncotb.github.io/kerne/api/functions/_ncotb_cad-heal.healJob.html), [`poolHealer`](https://ncotb.github.io/kerne/api/functions/_ncotb_cad-heal.poolHealer.html), [`PartHealer`](https://ncotb.github.io/kerne/api/types/_ncotb_cad-heal.PartHealer.html)), with their limits ([`HEAL_CPU_TIMEOUT_MS`](https://ncotb.github.io/kerne/api/variables/_ncotb_cad-heal.HEAL_CPU_TIMEOUT_MS.html)) ([Workers](#workers)).
- **Lower level:** what healing runs on a model and hosts may run alone ([`compactCurves`](https://ncotb.github.io/kerne/api/functions/_ncotb_cad-heal.compactCurves.html), [`trimsAsBases`](https://ncotb.github.io/kerne/api/functions/_ncotb_cad-heal.trimsAsBases.html), [`traceRows`](https://ncotb.github.io/kerne/api/functions/_ncotb_cad-heal.traceRows.html)) ([Lower level](#lower-level)).

### `healPart(model, opts?, module?, source?, analysis?): Promise<HealedPart>`

Heals one part's model (structured-clonable in and out, for workers). `model` a `BrepData` (cad-brep); `opts` a `HealOptions`; `module` cad-geom's module (default: cad-geom's `init()`; cad-oracle's is loaded by its own `init()` where a fix or the measures need it); `source` the part's `SourceId`, set on every diagnostic; `analysis` the model's analysis, where it has one.

Returns a `HealedPart`: `model` (the healed model, or the one given where nothing changed), `changed` (whether any fix changed it), `state` (`'healed'` a model this call healed, `'kept'` a healed model given back as it was, healed by these options and `HEAL_VERSION` already, `'none'` not a healed one by cad-brep's `healingOf`: no healing row, or one whose fixes are 0), `analysis` (of `model`, tied to it by its hash; absent where no fix ran and the model wasn't a healed one), `diagnostics`, `removedFaces` (the ids of the given model's faces the healed one lacks, ascending: a sliver, a fin, a flat piece removed; absent where none was), and `ms`, the call's wall time in milliseconds on the thread it ran on (outside the model and analysis, which are the same bytes for the same input).

- No fix on and no analysis: the model back unchanged, no analysis, nothing said.
- Healing works on the model it's given, healed before or not, and keeps nothing for undoing itself: a healed model healed with other options is that model healed with them (to start from the file again, reload it). Given a healed model's analysis (its `healing` row) of these same fixes, fit tolerance and `HEAL_VERSION`, the model and analysis come back as they are, nothing said. Otherwise the analysis given never changes the model healing makes; it only carries facts forward that the model alone doesn't show: loose faces whose side an earlier healing settled (`face.turned` bit 8, unless this healing's looseSide decides them), and where orientShells doesn't run, each shell's facing as the earlier healing found it (flipped where it turned the shell; the volume kept only where the shell's faces are unchanged). The part's id counter is never lowered. With healing off, the model and its analysis come back as they are (`state` `'kept'` where it's a healed model).
- Throws (a caller's bug): an analysis of another model (its hash isn't the model's: cad-brep's `BrepFormatError`, code `'otherModel'`), or an unknown fix name in `opts.fixes` (an `UnknownFixError`, its `fix`). Problems in the model are diagnostics, never throws.

### `healScene(scene, opts?, module?): Promise<void>`

Heals every part with a B-rep model in place: `part.brep.model` replaced where it changed, `part.brep.analysis` set, `part.brep.healMs` present exactly where the model is a healed one by `healingOf` (fixes not 0), the time of the healing that made it: set to the part's `ms` where its `state` is `'healed'`, kept where `'kept'` or where a healer elsewhere failed (its model and analysis kept too), deleted where `'none'`, the face materials of the faces its `removedFaces` names dropped (`part.faceMaterials`' and instance overrides' for the part, a list left empty deleted), so none names a face the healed model lacks, and the parts' diagnostics appended to `scene.diagnostics` in the parts' order however many heal at once. With healing off, nothing is visited: every part is reported ready as it is. `opts` a `HealSceneOptions`: `HealOptions` plus

- `healer`: a `PartHealer`, where each part heals (default: `healPart` here, with `module`);
- `concurrency`: parts at once (default 1);
- `order`: `'file'` (default) or `'largest'`, the largest model first (cad-scene's `dispatchOrder`); the result is the same;
- `parts`: only these parts (indices), the rest left as they are and never told ready (default every part with a B-rep model);
- `onPart(done, total)`: told as each part is done;
- `onReady(part)`: told each part's index once it's ready to mesh: at once for those it won't heal, else once healed (its model, analysis and outline set) or its healer failed (as imported). Fed to cad-scene's `partFeed`, read by `tessellateScene`'s `ready`, each part is meshed as soon as it's healed while the others heal (below);
- `signal`: an `AbortSignal` that stops healing: no more parts go out, those healing finish, the healed parts' diagnostics are added, and `healScene` throws its reason.

Each part's healing time is set as `part.work.heal` (cad-scene's `WorkSpan`): from when a worker took its job to its end (a `PartHealer` is given the part's `WorkMeter` as its third argument; `poolHealer` passes it to the pool, which tells it), or the call's time when healed here.

`progress` (`HealSceneOptions`') is told a `HealSceneProgress` (`{part, parts}`) as each part starts, then `{part, parts, at}` from within it, `at` healPart's `HealProgress`; `healSceneProgressWords` says it (`part i of n: <where>`). Healing on this thread throws what `healPart` throws; a part a `healer` fails on (its worker crashed, or past its time limit) keeps its model as it was, with a warning "healing failed (...): the model as imported", or for a time limit (kerne-workers' `PoolError` code `'timeout'` or `'cpuTimeout'`) "healing timed out after N ms [of CPU time] (last: ...): the model as imported". A pool disposed under it (`'disposed'`) stops healing instead of failing the part: `healScene` throws the signal's reason where `signal` stopped it, else that error.

### `HealOptions` (`@ncotb/cad-heal/options`)

| Option | Default | Meaning |
|---|---|---|
| `heal` | true | the master switch; false leaves every model as it is, a healed one and its analysis included (reload the file for the model as imported) |
| `fixes` | each on but `FIXES_OFF_BY_DEFAULT` | `Partial<Record<HealFix, boolean>>`, each fix on or off by its name in `HEAL_FIXES` (aliases aren't taken here) |
| `pcurveFitTolerance` | `PCURVE_FIT_TOLERANCE` | mm: what a p-curve healing makes for a bare use (a trace's, a pcurveMissing fix's) is fitted within where the curve allows and that's tighter than its edge's tolerance, else at the edge's |
| `firstFreshId` | one above every id in the model, and at least the model's counter (`part.nextId`) | the least id a row healing makes (a split edge's second piece and its uses', and the rows it makes from nothing) takes: one above the source file's largest id, so none is another entity's in the file (a STEP writer keeps ids). `healScene` gives the scene's `firstFreshId` (STEP's importer sets it) where this is absent |
| `progress` | none | `(p: HealProgress) => void`, told where healing is: each fix as it starts (`{fix}`), a stage within one (`{fix, stage}`: loopSense's `faceBounds`, orientShells' `faces` and `shells`, at most every `PROGRESS_MS` with `done` and `total` from within), and the stages no one fix's (`curves` every 200 coedges with the face's row and the coedge's and edge's ids, `ranges`, `judging`, `finishing`); consumers read the data, `healProgressWords(p)` gives its words |

### Constants and helpers (`@ncotb/cad-heal/options`, re-exported by `@ncotb/cad-heal`)

- `HEAL_FIXES`: the 18 fix names, in the analysis's bit order (a new fix goes last); `HealFix` their type.
- `FIXES_OFF_BY_DEFAULT`: `pcurveMissingOnPlane`, `pcurveMissingOnElementary`, `pcurveMissingOnFreeForm`, `shortEdgeCollapse`, `cornerSplit`.
- `FIX_ALIASES`: names a host's settings take for several fixes (`pcurveMissing`: the elementary and free-form ones); `fixesNamed(name)` the fixes a typed name means (itself, an alias's, or none for an unknown name).
- `fixesOn(opts)`: the fixes the options turn on, in `HEAL_FIXES` order (none where `heal` is false); throws on an unknown name. `fixesMask(fixes)`: the healing row's bitmask.
- `HEAL_BY_DEFAULT` (true): whether importers heal unless told (step-import, `kerne-cli convert`, kerne-gui).
- `PCURVE_FIT_TOLERANCE` (0.0025 mm): `MESH_FIT` (0.05, tess-kerne's own fraction of the deflection for projecting a bare use) x the fine profile's linear deflection, so a stored p-curve is as good as the mesher's own at every profile.
- `HEAL_VERSION`: bumped whenever the same model and options heal to other bytes, so a model healed by another version is healed again rather than given back.

### Workers

- `healJob(req, progress)`: `healPart` for a worker, run by kerne-workers' pool as the job `{ module: '@ncotb/cad-heal', export: 'healJob' }`, its progress sent as the words and the `HealProgress` (`progress(message, data)`); `req` a `HealRequest` (`model`, `options` without `progress`, `source?`, `analysis?`).
- `poolHealer(pool, module)`: a `PartHealer` running `healJob` in a pool (a `JobRunner`: kerne-workers' `KernePool.run`), `module` the specifier the workers import cad-heal by. Each part is limited to `HEAL_CPU_TIMEOUT_MS` (15 minutes) of its worker thread's CPU time, so a loaded host doesn't change which parts finish, with `HEAL_TIMEOUT_MS` (30 minutes) of wall time as the backstop where there's no thread CPU time (browsers); past either the worker is stopped and the part keeps its model as imported, with a warning naming where healing was. Healing on the caller's own thread has no limit.
- `PartHealer`: `(req: HealRequest, progress: (p: HealProgress) => void) => Promise<HealedPart>`; `PROGRESS_MS` (1000): the least time between progress messages from within a step, which is also when a pool checks the CPU limit.

```ts
import { importStep } from '@ncotb/step-import';
import { poolHealer } from '@ncotb/cad-heal';
import { KernePool } from '@ncotb/kerne-workers';

const pool = new KernePool({ workers: 8 });   // no backend: it only runs jobs
await pool.init();
const { scene } = await importStep(bytes, { heal: { concurrency: 8,
  healer: poolHealer(pool, import.meta.resolve('@ncotb/cad-heal')),
  fixes: { pcurveMissingOnFreeForm: true } } });
pool.dispose();
```

### Lower level

- `compactCurves(model)`: the model without the curve rows nothing references (by the builder's references: edges' curves, p-curves, curve items, swept surfaces' curves, bases and segments), references renumbered (itself where there are none). healPart calls it.
- `trimsAsBases(model)`: cad-brep's rule 4 (`trimAsBasis`) on every use of a model edited in place: `{model, based}`, the model itself where no use takes its basis. healPart calls it last.
- `traceRows(traces)`: the analysis's trace rows from the curves' walk's record, in coedge order.

## What healing writes

The healed model holds the repairs themselves (p-curves made or reparameterized, tolerances grown, edges split and merged, faces turned, poles moved). It's the builder's own model, a fixed point of cad-brep's rules: where healing gives an edge the range a use's trimmed p-curve is trimmed to, the use takes the trim's basis as rule 4 has it (`trimsAsBases`, last), and every curve row nothing references any more (a p-curve healing replaced, the trimmed row `trimsAsBases` stepped past, a dropped face's curves) is dropped (`compactCurves`), so a rebuild (a JSON round trip) gives the same bytes. Its analysis (cad-brep's analysis buffer, `analysis-layout.ts`, tied to the healed model by its SHA-256) holds:

- **per coedge:** `pcurveFrom` (none, given, healed), `deviation` (its p-curve's measured deviation);
- **per edge and vertex:** `toleranceFrom`, `givenTolerance` (before this healing), `toleranceError` (1 where healing grew the tolerance past its error limit: input beyond repair); per edge `rangeFrom`;
- **trace rows:** the coedges healing traced, each with its status, the tolerance traced at, the curve's largest distance from the surface along it, and where and why a trace stopped;
- **per face:** the oracle's measure as judging takes it (cad-oracle's `JUDGE_REL_TOL` and `JUDGE_PROJECT`, recorded in the analysis row): area and error, status, perimeter, flags, boundary bound, method, the flux about its first solid shell's centre; and `turned`, how healing turned it (bit 1 its sense flipped by orientShells, 2 turned whole by orientShells, 4 its loop reversed by looseSide, 8 its side confirmed by looseSide as its loop ran, or settled by an earlier healing and carried: cad-oracle takes 4 or 8 as settled and doesn't flag the face `loose`). A judge given the analysis (cad-scene's fallback judging) reads these instead of measuring again;
- **per shell** (where orientShells ran, or an earlier healing's facing was carried): the signed volume and its error, how the shell faced as given (`facing`, `facingFrom`) and whether this healing turned it;
- **one `healing` row:** the fixes as a bitmask, `pcurveFitTolerance`, `HEAL_VERSION`, how many poles this healing's strayPole moved.

No other copy of the model as imported is kept.

## Diagnostics

Every diagnostic carries the part's `source`. Each fix says a warning per part with its count and up to a few examples (by the model's ids), and an info for what it looked at and left (a face no fit keeps, a shell left as built, a face with no neighbour to tell). The tolerances grown (by `edgeTolerance`, `vertexTolerance`, `pcurveEnds`) are said per part by how far they grew against the tolerance they started from (the part's, else 1e-5 mm or 1e-9 x the part's size where it states none: `fix/growth.ts`):

- an **info** where the grown tolerance is at most max(the part's tolerance, 1e-3 mm);
- an **error** past 5 x its start and past 0.01 x the part's size (its vertices' box diagonal): consumers stop on errors (kerne-gui shows them in a modal);
- a **warning** otherwise.

A source p-curve kept off its edge by at most max(the part's tolerance, 1e-3 mm) both ways is an info too. orientShells says each face or shell it turned (with whether by the volume, the classification or both), a shell its volume and classification disagree on (left as built, a warning), and one decided by one method alone (a warning).

## How it compares with OCCT's and SMLib's healers

Both backends heal on their own before meshing (OCCT on every STEP read and on kerne's native route, SMLib inside its builder): [`docs/reference-healers.md`](docs/reference-healers.md) has each operation. In short:

- **Where it acts.** Theirs act on each backend's own copy, so their repairs show only in their meshes and measures; ours acts on the scene's model, so every consumer, the exporters included, sees the same repairs, each said, with the source's values kept beside them.
- **Orientation.** Both decide a shell's side by one ray, OCCT per shell from inside a face (voids nested by classifying vertices), SMLib from outside the box; neither uses a volume. Ours takes the exact signed volume and point classification (with a second ray) and acts only where they agree or one is unsure, and nests shells to tell outer shells from voids.
- **Tolerances.** OCCT grows tolerances, uncapped in places; SMLib replaces them from measured gaps and a band set by the longest edge. Neither keeps the source's. Ours grows them without a cap too, but says each growth by how far it went and keeps the source's tolerance in the analysis.
- **Topology.** Neither sews (OCCT doesn't on STEP import, SMLib merges only vertices); both drop or squeeze small things (OCCT small wires on loose faces, SMLib degenerate faces and edges), which is how faces go missing from their meshes. Ours sews (edgeSew) and changes topology only by the named fixes above (segmentJoin, edgeSew, coincidentEdges, trimOvershoot, cornerSplit, vertexOnEdge, vertexSplit, poleClose, poleEdgeDrop, sliverCollapse, shortEdgeCollapse; cornerSplit and shortEdgeCollapse off by default), each narrow and said.
- **Missing p-curves.** OCCT recomputes a plane's exactly and projects the rest by interpolating 23 samples, unchecked between them; SMLib recomputes every one, exactly only on planes and iso-lines. Ours leaves a correct bare use bare (the meshers project it themselves) and stores a p-curve only where healing changes the edge or a pcurveMissing fix asks, fitted with its error bounded over the whole range.

## License

AGPL-3.0-only (`LICENSE.txt`). Its source, and the WebAssembly modules' corresponding source, is kerne's repository at the release's tag (`V<version>`): https://github.com/ncotb/kerne/tree/main/packages/cad-heal.
