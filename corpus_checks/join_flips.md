# The fallback's 46 holes (path 2)

The record `join_flips.ts` was made to find again, kept here because it had no home: the count lived only in a message between lanes.

## What was found

T5 (sandbox5), on the own-tessellator branch before the 12/10 merge, by its probe `workdir/t5-base/grid/probe_fb.ts <file> <part id>[,...] [profile:target]` in sandbox5's checkout (each part meshed by the chain, tess-kerne then SMLib, under a target; for each face the level leaves without triangles, what each backend returned and what `chooseFace` picks; where it takes the fallback's, the compose replayed to say why the face is left open).

At the fine profile with the manufacturing target, on the demo models: 46 faces (45 in `cr10-printer`, 1 in `race-car`, part #1045696) where SMLib's mesh of the face only warns and is taken, but the composite is in error once composed and joined, so the face is put back, leaving a hole (no triangles in the mesh the user gets).

- Each has exactly one open edge, against one of our neighbour's faces (tess-kerne's).
- `joinEdges` refuses that edge with "a split would turn a triangle over" (`splitFlips`), and the zip can't stitch the face: 27 a band or loop, 18 polylines that don't chain, 1 old points off (zipFaces' reasons as they were then).
- Examples: `cr10-printer` part #458998, faces whose open edges are #257982, #26812 and #274581 (the neighbour face #473848); `race-car` #1045696, edge #522423, neighbour #1045457.

Path 1, in the same classification, was 14 faces where SMLib's own mesh is in error, so the fallback can't take it.

A different case, not among the 46: LMP1 #172427's face #1039664, an SMLib strip with needles about 0.03 mm thick along edge #509262, which splitting at tess-kerne's points turned over whether or not the points were moved first. LMP1 is a local model (`test_corpus/local`), so no check may use it. By hand at 4fc42ea1, with only that part healed, it no longer reproduces: at medium, rendering and manufacturing take tess-kerne's mesh whole, and analysis composes once with no edge refused.

## Since

The join's refusals carry why (`Joined.flips`, `SplitFlipsWhy`: `fanTurns`, `moveTurns`, `twoSplits`, `noTriangle`, for the two ways it tries: the points moved onto the edge, and kept). `join_flips.ts` records every composite the fallback tidies and counts the holes by them; its log is `join_flips.log`.
