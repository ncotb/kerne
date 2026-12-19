// Folds inside a face: curves where its surface's S_u x S_v passes through zero and the normal turns back, the
// parameterization smooth across them. A knife edge (S_u and S_v parallel, both nonzero: two sheets meeting at a
// narrow wedge) or a collapse (one of them vanishing: the sheet running back on itself, often in pairs bounding a
// doubled strip). Unlike creases.h's C0 lines they follow no iso-line, so each is a polyline in (u, v).
#pragma once

#include <functional>
#include <vector>

#include "surface.h"

namespace cadgeom {

/**
 * A fold: its crossings in (u, v), in order along it (each where the signed Jacobian (S_u x S_v) . n changes sign
 * on a grid edge, to within uvTol); `knife` where most of them have S_u and S_v parallel (sin of their angle under
 * 1e-2) with neither under a tenth of the other, else a collapse; `turn` the largest angle (rad) between the unit
 * normals at a crossing's grid edge's ends; `length` its polyline's length in 3D; `depth` how far the sheet runs back
 * past it: the largest, over its crossings, of the 3D distance to the nearest other crossing along the same grid line
 * (the reversed stretch's far side, on this fold or another), 0 where none has one (a single fold, the sheet never
 * coming back).
 */
struct Fold {
  std::vector<Vec2> uv;
  bool knife = false;
  double turn = 0, length = 0, depth = 0;
};

/**
 * The folds of s over ru x rv (finite: a face's (u, v) box). A grid over the box, its lines the surface's breaks
 * and each span cut evenly (at least 64 and at most 512 intervals a direction); a grid edge whose ends' unit normals
 * are more than 90 degrees apart is crossed where the signed Jacobian against the first end's normal changes sign,
 * found by bisection to within uvTol, and kept where S_u x S_v there is under 1e-2 of the larger of |S_u|^2 and
 * |S_v|^2 (a C0 crease's normal jumps with neither vanishing: creases.h's, not a fold) and not on a pole or apex line
 * the surface reports (singularities(): a sphere's pole, a cone's apex, a spindle torus's). The crossings are joined
 * across the grid's cells into polylines (a cell crossed on four edges paired the shorter way), and cut to the runs
 * `inside` (n points' sides: 0 in, 1 out, 2 on the boundary) puts in the face. Sampled, not certain: a fold that
 * crosses a grid edge twice (a band narrower than the spacing) or none is missed.
 */
std::vector<Fold> findFolds(const Surface& s, Range ru, Range rv,
  const std::function<void(const Vec2*, int, int*)>& inside, const std::function<double(Vec2)>& uvTol);

/**
 * The folds of s over its face's (u, v) box ru x rv (finite) as 3D polylines, the surface's points at their crossings
 * (findFolds, every point of the box counted in): each kept unless it's a band no deeper than the face's tolerance
 * (0 < depth <= faceTol), which foldNormal covers; those go to `narrow` where given. What a triangle within the
 * refinement floor of is exempt from its normals, in tess-kerne's criteria and in the crit-angle rule (facet_rule.h,
 * a thin one by the narrow ones too).
 */
std::vector<std::vector<Vec3>> foldLines(const Surface& s, Range ru, Range rv, double faceTol,
  std::vector<std::vector<Vec3>>* narrow = nullptr);

/**
 * The surface's normal at (u, v) at the tolerance's scale: where it is reversed (past 90 degrees) against the
 * surface's on both sides about `tol` away in 3D along u or along v, those two agreeing with each other, the point is
 * in a fold narrower than the tolerance (LMP1 #172427's #1039663, a B-spline pleat running back 3.2e-3 mm, its normal
 * reversed over a strip of it) and the normal is the mean of those sides' instead, `folded` true. Each side found from
 * a step of tol / |S_u| (or |S_v|), halved or doubled up to 8 times towards tol in 3D, never past a quarter of a
 * period; where the domain is bounded, a side past its edge is the edge's point, nearer (a pleat at a face's edge has
 * it), and a point on the edge has no side that way, the direction not counting. A tight fillet's two sides face
 * apart, so it isn't one; nor is a crease, whose sides face apart too, nor a tube thinner than the tolerance.
 */
Status foldNormal(const Surface& s, double u, double v, double tol, Vec3& n,
  bool* folded = nullptr);

} // namespace cadgeom
