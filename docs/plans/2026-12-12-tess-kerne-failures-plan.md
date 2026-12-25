# Plan: tess-kerne's remaining failures

Written 2026-12-12 by the Lead, at the user's request: a round of work on the faces tess-kerne still leaves to the fallback, by failure family. The baseline is the appendix of [`2026-12-12-roadmap-plan.md`](2026-12-12-roadmap-plan.md) (the corpus's 120 faces, the demos' 49), to be refreshed on the small items' integration tree before this starts. The goal is the user's: no failed faces on files from modern CAD systems, a small defect accepted to keep a face, non-manifoldness never (tess-kerne's dev notes, "A face kept with a small defect").

<!--typst-begin-exclude-->
Contents:

* [The families](#the-families)
* [Step 0: the set and the probes](#step-0-the-set-and-the-probes)
* [Step 1: time](#step-1-time)
* [Step 2: boundaries crossing themselves in (u, v)](#step-2-boundaries-crossing-themselves-in-u-v)
* [Step 3: winding loops with no cut](#step-3-winding-loops-with-no-cut)
* [Step 4: the small families](#step-4-the-small-families)
* [How each fix is checked](#how-each-fix-is-checked)
* [Lanes and order](#lanes-and-order)
* [Decisions for the user](#decisions-for-the-user)
<!--typst-end-exclude-->

## The families

| Family | Corpus faces | Demo faces | Where |
|---|---|---|---|
| a part over its CPU limit | 76 (3 parts) | 0 | `as1_motor.step` #1070 (76.7 m across), `bm2_ec_exhaust-A.stp` #9 (2.6 m), `bug28366_fuselage.stp` #368 (no faces as imported) |
| the boundary crossing itself in (u, v) | 23 | 27 | B-splines mostly (`Median_cx-fs01_bicycle`, `cr10-printer`), some planes, a torus, a cylinder |
| winding loops with no cut away from a pole | 3 | 19 | cylinders (`ftc-23511-decode`, `Checking_Fixture_Clamping`, `aquarium`) |
| the boundary coincident or through its own point | 9 | 3 | planes, B-splines, a sphere |
| edge loops all within the tolerance of a pole | 0 | 3 | B-splines in `ftc-23511-decode` |
| a seam's side unsettled | 3 | 0 | a sphere, a torus |
| planes without extent, an edge not sampled, no triangles | 6 | 0 | planes |

The first three are 90% of the faces; the rest are one to a few cases each.

## Step 0: the set and the probes

- **The refreshed list:** `coverage_corpus` and `kerne_models` on the integration tree (queued overnight), which replaces the table above; the small items (the off-domain projection, clamped B-splines, the clamp, the fins, the join in file units) may already have taken some.
- **A failure set for fast iteration:** a list of (file, part) with each failing face's cause, and a small runner meshing only those parts with tess-kerne alone, printing each face's status and cause (a corpus check of its own, say `kerne_failures.ts`, with a committed log: the before and after of every step in this plan). Minutes, not the corpus's hours, so a lane can run it at its desk when the host is otherwise idle (one heavy runner at a time still).
- **Per face, a probe:** each failing face exported as a small model (cad-brep JSON of the face with its edges and their neighbours) and, where its cause is in (u, v), a picture of its boundary in (u, v) (an SVG of the loops, the crossing marked). The fix's unit test is built from what the probe shows, never from the corpus file (tests can't use the corpus).
- **Against the others:** whether OCCT and SMLib mesh each face (coverage_corpus says), and how far their meshes are from the surface; a face both fail is likely bad input, and goes to healing rather than the mesher.

## Step 1: time

- **Profile each timed-out part** with `countRounds` and per-face timing (the progress reporter's phases): which faces, which phase (criteria, meshing, splitting), and whether the split rounds converge (fewer segments asked each round) or cycle.
- **as1_motor #1070:** under rendering, the floor (0.77 mm here) may be enough: T5 measures it in its slot. Under manufacturing and analysis the part keeps medium's 0.1 mm on 76 m: whether it should mesh at all within the limit is decision 1.
- **bm2_ec_exhaust-A #9:** an ordinary size, so its time is tess-kerne's own: likely a few faces whose split rounds don't converge. The fix follows the profile: a round that asks the same segments as the last stops them; or a face's work bounded by its expected count (the cap's estimate, already computed), coarser where reached, said in a warning (as caps are).
- **bug28366_fuselage #368:** no faces as imported; find where its faces come from (healing? a shell the importer reads late?) before anything else.
- **A growth test** for whatever changes: work counted, not wall time (CLAUDE.md's scale rules).

## Step 2: boundaries crossing themselves in (u, v)

What exists: `stepOverTangles` (a curve crossing itself), the uses fitted again at their tolerance after the rounds, `repairTouches` (`loop_index.h`), healing's segment joins; cad-heal's dev notes list "near-tangent faces left" (two edges leaving a vertex under 2 degrees apart) as the open case.

Each face is classified by its probe first, into:
- (a) **sampling:** the curves don't cross, their polygons do (two near-tangent edges sampled at different points). Fix in tess-kerne: sample both edges at matching parameters near the tangency, or move the crossing samples apart along their curves until the polygons clear, within the refinement floor; refuse where the curves come closer than the part's tolerance.
- (b) **the p-curve and the 3D curve disagreeing:** the p-curve crosses where the projection wouldn't. The off-domain projection may already take some; the rest by preferring the projection where the p-curve's distance from the 3D curve exceeds the edge's tolerance (cad-geom's face API, as t1-offdomain did for off-domain ones).
- (c) **the input truly crossing:** the curves cross beyond tolerance in 3D (a bad trim). To healing: near-tangent stretches merged (cad-heal's open item), or the face split at the crossing; the mesher fails these honestly until then.

The order: (a) and (b) in the mesher and the face API; (c) only after counting how many are left.

## Step 3: winding loops with no cut

The rule today (`edges.h`): a face whose loops wind round a period gets a pseudo-edge along an iso-line, at the period's start or in the widest gap. It fails where no iso-line crosses each winding loop once away from a pole: a wavy boundary on a cylinder, the gaps between loops not lining up. Classify by probe, then:
- **a cut that isn't an iso-line:** a polyline cut in (u, v) from loop to loop through the face's interior (found by a sweep over the loops' segments, sub-quadratic), crossing each winding loop once;
- or **two cuts**, splitting the face into two that each wind less;
- the 3D seam the cut makes is meshed like any other pseudo-edge (no new rules for joining).

## Step 4: the small families

Each its own case, one probe and one fix:
- **through its own point or coincident:** likely healing's (`vertexOnEdge` and the coincident-edge rules cover the common shapes): check why they didn't fire.
- **loops within the tolerance of a pole:** a face smaller than the tolerance at a pole: meshed as a fan to the pole, or removed by healing as a sliver (its area tells which).
- **a seam's side unsettled:** the neighbours don't decide which side of the seam a coedge is on: settle by the coedge's 3D direction against the surface's derivative.
- **planes without extent, an edge not sampled, no triangles:** six faces, read one by one.

## How each fix is checked

- A unit test from the probe (a small model built in the test), the face failing before and meshing after, its mesh judged by the target's criteria (`crit-distance`, `crit-manifold`, `crit-turned`): a face kept must meet the rules for a kept face, not just have triangles.
- Planted bugs for each new rule.
- The failure set before and after (step 0's log), then `kerne_models` and `coverage_corpus` on the whole lists: no face that meshed before may fail or get worse (a regression check by face).
- OCCT's mesh of the same face where it has one, compared by area and distance.

## Lanes and order

- **sandbox3** (tess-kerne native): steps 2 (a), 3, 4's mesher cases.
- **sandbox4** (healing): step 2 (c) and step 4's healing cases, and the fuselage's missing faces.
- **a9:** step 1 (the profile, then the fix), since it built the budgets.
- **T5:** step 0 (the set, the runner, the probes), then the corpus checks of each step.
- **sandbox3 or T5:** step 2 (b) in cad-geom's face API.

Step 0 first; then steps 1-4 in parallel, each merging when it passes. The round is the roadmap's wave 4.

## Decisions for the user

1. **Huge parts under manufacturing and analysis** (as1_motor #1070: 76 m at 0.1 mm): (a) mesh them at the asked deflection whatever the time, the CPU limit raised for parts above a size; (b) a size-relative floor for those targets too, larger than rendering's (each target's own factor); (c) leave them to the fallback and the memory budget as now. Decided (the user, 2026-12-25): (a), mesh at the asked deviation, the CPU limit raised for parts above a size, the part's memory budget still applying; rendering keeps its floor. The fuselage (`bug28366_fuselage` #368) is the same case: a 63 m part in feet, about 322 s of CPU and 9.9 M triangles at medium, healed or not.
2. **Where this round goes:** decided (the user, 2026-12-12): late in the roadmap, its wave 4, after the slots and what builds on them.
3. **Bad input that crosses in 3D** (step 2 (c)): (a) healing splits or merges it, a diagnostic and an opt-out as every fix; (b) the mesher meshes it anyway as `meshCurls` does (the crossing covered twice), a warning; (c) it stays a failure for the fallback.
