# Plan: edge curves rebuilt from their vertices and faces

Written 2026-12-14 on t2-heal-backlog (from t2-current-model 0c21e985), for the lead's review before building. It covers two entries of cad-heal's backlog (`packages/cad-heal/docs/dev-notes.md`): "a line moved onto its vertices" (bug25415) and "an edge's curve rebuilt as its faces' intersection" (bug28444). In both, an edge's 3D curve is far off the faces it bounds, while its vertices lie on every one of them. Today edgeTolerance covers the gap by growing the edge's tolerance to the gap's size, so the mesher follows a curve that's wrong by up to that much.

<!--typst-begin-exclude-->
Contents:

* [What the two parts show (measured)](#what-the-two-parts-show-measured)
* [How many edges fit (measured)](#how-many-edges-fit-measured)
* [The repair](#the-repair)
* [Choices for the user](#choices-for-the-user)
* [Steps](#steps)
* [Tests and checks](#tests-and-checks)
<!--typst-end-exclude-->

## What the two parts show (measured)

Single-file probes (`workdir/grown_edges.ts` in this worktree: each part healed by default, every edge whose tolerance healing grew past 5 x its given tolerance and 10 x the part's uncertainty, with its curve, its faces' surfaces, its vertices' distances from each and the curve's distance from each surface along its range):

- **bug25415 #418** (uncertainty 1e-5 mm): six line edges, each between two planes, each exactly parallel to its chord (0.00015 degrees) and off both its vertices by the same distance: #79 by 3.02 mm (2.39 mm off both planes), #23, #39, #110 and #134 by about 0.56 mm, #194 by 0.0028 mm. Both vertices of each are on both planes (within 9e-6 mm). Healing grows five of them past the error limit (`toleranceError`, said as an error), the sixth to 0.003 mm.
- **bug28444 #7107** (uncertainty 0.005 mm): one edge, #5288, a B-spline between a sphere and a cylinder, its ends on its vertices, off both surfaces by 0.93 mm at mid-span (0.665 mm at the quarters). Both vertices are on both surfaces. The sphere is centred on the cylinder's axis with its radius, so their intersection is a circle through both vertices. Healing grows the tolerance to 1.02 mm, under the error limit, so nothing is flagged.
- **bug26451's three parts** (the other error-level growths in heal_effect's log): a different case. Their edges lie on one free-form face that is itself only approximately through them (0.005-0.03 mm), vertices included, so neither repair applies. They stay as they are.

## How many edges fit (measured)

`workdir/grown_corpus.ts` in this worktree (healing as at 0c21e985), run 2026-12-14 over `test_corpus/third_party.txt` (517 files, 3258 B-rep parts, 8 min) and `test_corpus/demos.txt` (29 files, 3408 parts, 13 min), no file failing. Every edge healing grows past 5 x its given tolerance is classed: (L) applies, (I) applies (by its surfaces), or neither, and why; its gap is the curve's largest distance from its faces' surfaces over 9 points of its range.

| | third_party | demos |
|---|---|---|
| edges grown past 5 x | 7905 | 4313 |
| (L) only | 86 | 0 |
| (L) and (I) | 6 (bug25415's) | 0 |
| (I) only | 245 | 84 |
| neither: a vertex off a face | 4351 | 1043 |
| neither: vertices on the faces, no rule | 3217 | 3186 |

- **(I) by surface pair:** third_party plane-cylinder across the axis 206, plane-plane 24, cylinder-sphere coaxial 6 (bug28444's one and nist_ctc_04's), plane-cone 4, cone-torus 3, cylinder-torus 1, plane-torus 1; demos plane-cylinder 68, plane-cone 8, plane-plane 7, plane-sphere 1. Every (I) edge's curve is a B-spline.
- **(L) only by surface:** lines on one surface (cone 37, cylinder 34, torus 4, B-spline 3) and on two (cylinder and plane 6, two cylinders 2): one surface means a seam or a sheet's boundary, which (I) can't reach.
- **Gaps of the repairable edges (421):** under 0.01 mm 408 (third_party 325, demos 83); 0.01-0.1 mm 7; 0.1-1 mm 5; 1 mm or more 1 (bug25415's #79). Against the given tolerance: under 10 x 93, 10-100 x 241, 100-1000 x 52, 1000 x or more 35.
- **Past the error limit (`toleranceError`):** 15 edges in all, all in third_party. The 5 repairable ones are bug25415's (L and I); the other 10 are bug26451's, on one free-form face, so neither rule applies.
- **Neither, elementary curves:** 1079 of the edges no rule reaches have a line, circle or ellipse: 713 with a vertex off a face, 366 with both vertices on (pairs outside the rules, such as oblique planes and cylinders, or curves on one free-form face). The rest are B-splines, mostly between free-form faces.

So the repairs reach 3% of the grown edges. Almost all of those gaps are already small (97% under 0.01 mm), and only bug25415 and bug28444 have gaps near a millimetre.

## The repair

An edge qualifies where all of these hold:
- each of its vertices is on every face's surface that uses the edge, within the vertex's tolerance;
- its curve is off at least one of those surfaces by more than the edge's given tolerance (what edgeTolerance would otherwise grow it to cover);
- a replacement curve through both vertices exists, by one of the rules below, and lies on every one of the edge's surfaces within the given tolerance.

The edge's curve is then replaced, its range set from the vertices, and its uses' p-curves made again from the new curve. Its tolerance stays as given. A diagnostic per part lists the edges with how far each curve was off.

Two rules for the replacement:
- **(L) The line through the vertices:** for a line edge parallel to its chord (within an angle), the line through its start vertex along the chord, its direction's sense kept. This needs no surface intersection, so it also reaches a line used by one face (a sheet's boundary) or on a free-form face.
- **(I) The faces' intersection:** for an edge between two elementary faces whose surfaces meet in a line or a circle through both vertices, the piece of that curve between them (the arc on the side the old curve runs). The pairs in closed form:
  - plane and plane (a line);
  - a plane perpendicular to the axis of a cylinder, cone, sphere or torus (circles), and a sphere with any plane;
  - two coaxial surfaces of revolution (cylinder, cone, sphere, torus: circles).
  
  Oblique plane-cylinder ellipses and other pairs are left out until a measurement shows them.

## Choices for the user

One at a time, through the lead:

1. **One fix or two.** Two (both new fixes, at the end of `HEAL_FIXES`): `lineOnVertices` (L) and `curveFromFaces` (I), each turned off on its own, with (L) reaching lines that (I) can't (one face, free-form faces). Or one fix, `curveFromFaces`, with (I) alone: plane-plane covers bug25415's six edges, at the cost of the lines (L) alone would reach.
2. **On by default or opt-in.** On: every consumer gets curves that agree with their faces and vertices; the model's geometry moves, by up to the gap (3 mm on bug25415). Off: today's results by default, and the gap stays covered by a grown tolerance (past the error limit on bug25415).
3. **The gate.** "Off by more than the given tolerance" fixes every such edge, tiny gaps included (bug25415's #194 at 0.0028 mm). The other choice is a floor, such as past `GROWTH` x 10 of the given tolerance, which leaves the small gaps to edgeTolerance as today.

## Steps

Decided by the user on 2026-12-15: two fixes, on by default, the gate at the edge's tolerance with no floor. Built on t2-edge-curves (`packages/cad-heal/src/fix/rebuild.ts`, the intersections in it rather than a file of their own; the rule as built in cad-heal's dev notes); the corpus checks' logs wait for T5's queue.

1. **Measure:** done ("How many edges fit"); the choices go to the user.
2. **The intersections:** closed-form line and circle intersections of the elementary pairs above, in TypeScript in cad-heal (`src/intersect.ts`). Unit tests against points sampled on both surfaces.
3. **The fix(es):** detection, replacement, the uses' p-curves made again, the diagnostic codes in cad-scene's `heal-codes.ts`, `HEAL_VERSION` bumped, and `RowsFrom` unchanged (no rows change).
4. **Docs:** cad-heal's README (fixes, diagnostics), dev notes (the rule, its alternatives, the two backlog entries removed), the CHANGELOG.

## Tests and checks

- Fixtures: a box with one edge's line moved parallel off its chord; a cylinder capped by a sphere with the circular edge replaced by its chord's B-spline (bug28444's shape); controls where a vertex is off a face (no fix), and where the intersection doesn't pass through both vertices (no fix).
- Healed models canonical, idempotent, and composed as heal_again checks them; healing again doesn't fix again.
- Planted bugs: the gate's comparison, the arc's side, the sense of the line's direction, a vertex check left out, the p-curves not made again.
- The corpus: heal_effect and heal_again regenerated; bug25415's error-level growths gone; meshes on both parts compared before and after (the oracle's areas of the faces along each edge).
