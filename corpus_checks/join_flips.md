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

## What the holes hide

The fallback's judge doesn't look at crossings between a taken face's triangles and its neighbours': a composite whose taken face overlaps a neighbour is judged by its criteria alone, and taken where they pass.

On `cr10-printer` all 45 holes are one feature in 15 parts: 3 faces around a planar face of 0.0075 mm^2 (perimeter 0.316 mm, about a disc of radius 0.05 mm, the fine profile's deflection). For each, SMLib's triangles of the face taken overlap ours of the small face in the composite before the join: 14 to 31 pairs per face where one triangle's centroid lies inside the other, within the deflection of its plane. That holds whatever why its edges were refused (the 36 with only `fanTurns` and `twoSplits` edges, the 7 with a `moveTurns` edge, the 2 with another skip). The 14 faces taken there and kept (not put back) cross none of their neighbours. In part #458998 and its copies #15093 and #164215, the face taken (#278902, #421378, #432711: B-spline faces lying wholly in the plane x = -19.065) and the small face #473848 are in one plane facing opposite ways: a fold of no angle, the two sides of a sheet of no thickness, not one face covering the other.

On `race-car` there are 6 holes at 3c9b0a02 (the record's #1045696 among them), and none of them is over a deep crossing before the join, while 12 of the 15 faces taken there and kept are: an overlap before the join doesn't make a hole by itself. Four of the 6 are `splitFlips` refusals. Two of those (#1065578 of #172880 and #1060585 of #172768, one face's geometry, refused `fanTurns` with the points moved and `twoSplits` kept) lie over a neighbour facing the other way about 5 degrees off, 0.0001 mm apart: a sharp wedge.

## The decision

The join cuts a split triangle whose fan from its third corner would turn over, or that is split on two sides, as one polygon (its corners and every point on its sides) cut into ears (`earsOf`). It refuses the cut (`cutOverlaps`) only where an ear covers a triangle across the edge, or is covered by one, the two facing the same way (one's centroid inside the other, further than the snap distance from its sides, within the deflection of its plane). Two faces facing opposite ways are the sides of a fold, a sharp wedge or a sheet of no thickness, not an overlap. This is on branch `t2-polygon-fix`, for the next merge after a full-corpus comparison.

On `cr10-printer` and `race-car` at fine:manufacturing it closes 11 of the 51 holes: cr10's 9 above and race-car's 2. Exactly those 5 parts' meshes change; the other 1367 are byte-identical, and no hole is new. The cut of race-car's faces has no open, non-manifold or turned mesh edge and no crossings, and its area of 62.4845 mm^2 lies between tess-kerne's 62.4683 and SMLib's 62.5094 (a B-spline face: no exact area). The cut leaves race-car's #1045696 and one of #1055468's two edges (`fanTurns` both ways), and cr10's other 36 holes (their polygons can't be cut, or a `moveTurns` or other skip besides).

Why the cut leaves race-car's two refused `fanTurns` both ways (found by sandbox3 from a dump of the plan at 8cfe9ded): in each, the triangle split is a needle, and points along its split side, within the deflection of that side, lie past its other side at its sharp corner, so the polygon of its corners and those points crosses itself and has no ears. The points along the edge run in order (no reflex corner, no backtracking); the guard isn't involved.
- #1045696's edge #522423: the triangle is the neighbour's (#1045457, tess-kerne's): a side of 0.1427 mm, its third corner 0.0031 mm over the side's middle (2.5 degrees at its start), and the first point 8.5e-5 mm past the other side, the same whether points are moved or kept.
- #1055468's edge #545287: the triangle is the face's own, planar: a side of 120.4 mm, its third corner beyond the side's end at 0.059 mm (0.016 degrees), the edge's curve bowing 0.017 to 0.034 mm off the chord, so two points lie 0.012 to 0.023 mm past the other side.

No polygon inside one such triangle can be cut. It would take the triangle across the needle's other side, in the same face, cut with it (the two as one polygon), or that diagonal flipped first.

An earlier decision kept cr10's 45 as holes, on the premise that the face taken and the small face face the same way, one covering the other. That premise was wrong, and this decision replaces it.

The alternatives not taken:
- A guard refusing a cut whose triangles cross a triangle across the edge, coincidence within a tolerance included. It would close race-car's 2 and keep cr10's 9: cr10's sheets are 0 apart, race-car's wedge 0.0001 mm. The tolerance would decide between them.
- A guard refusing any cut that covers a triangle across the edge, whichever way the two face. It closes none of the 51.
- Asking SMLib again, at a finer setting, for a face whose triangles cover a neighbour.

## Since

The join's refusals carry why (`Joined.flips`, `SplitFlipsWhy`: `fanTurns`, `moveTurns`, `twoSplits`, `cutOverlaps`, for the two ways it tries: the points moved onto the edge, and kept). `join_flips.ts` records every composite the fallback tidies and counts the holes by them; its log is `join_flips.log` (`demos.txt` at fine and medium x the three targets, by the check at 3c9b0a02, before its crossing columns and its tally of every refusal by why).
