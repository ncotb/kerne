// 2D geometry in a face's (u, v): curve-curve and self-intersection, a point against loops, loops' orientation and
// nesting, for exact 2D curves (Curve with dim() 2). Results say "on", "tangent" and "overlapping" where the geometry
// does, within the tolerance given, in the curves' own (u, v) units (packages/cad-geom/docs/dev-notes.md). Periodic
// directions: a loop on a cylinder or torus may wind around a period, so classification
// takes the periods and unwraps.
#pragma once

#include <vector>

#include "curve.h"
#include "result.h"
#include "vec.h"

namespace cadgeom {

/** A piece of a loop: a 2D curve over a parameter range, run forward or reversed. */
struct LoopPiece {
  const Curve* curve = nullptr;
  Range range;
  bool reversed = false;
};

/** A closed loop in (u, v): pieces end to end (each one's end at the next one's start, within the tolerance). */
struct Loop2 {
  std::vector<LoopPiece> pieces;
};

/**
 * What the loops' (u, v) domain needs from the surface they're on: its periods (0: not periodic), and its pole
 * lines, the iso-lines u = c (poleU) or v = c (poleV) where the surface collapses to a point (a cone's apex, a
 * sphere's poles, a revolution's profile meeting the axis; Surface::singularities' poles and apexes). A loop that
 * jumps along a pole line (a degenerate edge the canonical model leaves out) is closed by that line's segment, and a
 * point on it within the face is "on". Without them a cone's apex jump and a band's loop closing around the period
 * look the same.
 */
struct Periods {
  double u = 0, v = 0;
  std::vector<double> poleU, poleV;
};

/**
 * The periods a loop that meets a pole takes off its winding: a loop closed along a pole line bounds a region the
 * pole line is on, so it doesn't wind around the period along it. `winding` is what the loop's pieces and junctions
 * sum to in (u, v); in each direction periodic (its period above 0) and `along` (a pole line runs that way), the
 * whole periods nearest it, else 0. geom2d's addLoop takes them off its first closure along a pole line, the
 * mesher's chain off its coedges after its first pole junction.
 */
Vec2 poleUnwind(Vec2 winding, double periodU, double periodV, bool alongU, bool alongV);

/** Two curves meeting at a point: parameters on each, the point, whether they touch without crossing there. */
struct Crossing {
  double ta = 0, tb = 0;
  Vec2 p;
  bool tangent = false;
};

/** Two curves coinciding within the tolerance over a stretch: the ranges on each, and whether they run the same way. */
struct Overlap {
  Range a, b;
  bool sameDirection = true;
};

struct Intersections2 {
  Status status = Status::unsupported;
  std::vector<Crossing> crossings;
  std::vector<Overlap> overlaps;
};

/**
 * Where a over ra and b over rb meet, within tol: isolated crossings and tangencies, and overlap intervals. Within tol
 * points are one, so every contact is a stretch; it's a crossing or tangency when the curves' own angle and curvature
 * difference where they're nearest would separate them by tol / 2 at one of its ends (the stretch only the
 * tolerance's blur of a point), and an overlap when they don't (they coincide there; longer than tol on both).
 */
Intersections2 intersect2(const Curve& a, Range ra, const Curve& b, Range rb, double tol);

/**
 * A map from (u, v) to 3D (a face's surface) and the tolerance there, through which selfIntersectCurve and
 * selfIntersect2 judge their contacts: a surface's stretch can differ by orders of magnitude between directions (a
 * B-spline parameterized unevenly, beside a pole), so a (u, v) tolerance taken at one stretch calls an arc that never
 * leaves the tolerance in 3D a crossing. `at` false where the surface can't be evaluated (the contact then judged in
 * (u, v) alone).
 */
struct Lift {
  double tol = 0;
  virtual bool at(Vec2 uv, Vec3& p) const = 0;
  virtual ~Lift() = default;
};

/**
 * Where c over r meets itself, within tol (as selfIntersect2 judges a loop's piece against itself): pieces of under a
 * quarter turn intersected pairwise, neighbours only across a corner (where they may fold back), their shared end not a
 * contact. A contact is one only where the arc between its two passages strays more than 2 tol from it (an overlap:
 * the run from its start round to its end), and, where `whole` (c over r is a loop of its own, its ends one point), so
 * does the arc the other way, through its ends: else the curve never left the point but by its own blur (a turn back
 * within the tolerance, a closure's ends passing each other within it). ta and tb are c's parameters. With a `lift`,
 * the two passages must also lie within its tolerance in 3D, and the strays are measured in 3D against twice it.
 */
Intersections2 selfIntersectCurve(const Curve& c, Range r, double tol, bool whole, const Lift* lift = nullptr);

/**
 * Where a loop meets itself away from its pieces' shared ends (ta, tb as piece index + parameter fraction), a piece
 * crossing, touching or folding back onto itself included. With a `lift`, each contact's passages must lie within its
 * tolerance in 3D, and a piece's contacts with itself are judged as selfIntersectCurve's.
 */
Intersections2 selfIntersect2(const Loop2& loop, double tol, const Lift* lift = nullptr);

/** The signed area a loop encloses (positive counterclockwise), with its error estimate. */
Estimate signedArea2(const Loop2& loop);

/** A point against the region the loops bound (outer counterclockwise, holes clockwise, as a face's in (u, v)). */
Side classify2(const std::vector<Loop2>& loops, Vec2 p, Periods periods, double tol, Status& status);
/**
 * The polylines classify2 and nest2 have made of loops' pieces for their boxes and on tests (not intersect2's own),
 * counted for tests; never reset.
 */
extern long boundaryPolylines;
/**
 * The polylines classify2's rays have made of loops' pieces (kept for a point's rays and copies, and a batch's
 * points), counted for tests; never reset.
 */
extern long rayPolylines;
/**
 * The deviation the on test's polylines are made to at tolerance tol: tol rounded down to a power of 2 (tol itself if
 * not positive, infinity infinity), so points at nearby tolerances share them, none coarser than its own tolerance
 * asks.
 */
double onPolylineDelta(double tol);

/**
 * classify2 of n points, each at its own tolerance (tol[i]), what doesn't depend on the point made once for them all
 * (the pieces' boxes, and their polylines at each onPolylineDelta of the tolerances asked).
 */
void classify2(const std::vector<Loop2>& loops, const Vec2* p, const double* tol, int n, Periods periods, Side* sides,
  Status* statuses);

/**
 * Each loop's parent: the index of the smallest loop that contains it, or -1 (outermost); where the loops wind
 * around a period instead of enclosing (a band's two boundaries) both are -1 and `status` is Status::ok.
 */
std::vector<int> nest2(const std::vector<Loop2>& loops, Periods periods, double tol, Status& status);

/**
 * Points against closed polylines (each loop its vertices, its last joined back to its first) by the even-odd rule:
 * in (0), out (1), or on (2: within `near` of a segment, measured from the segment's nearest point). The segments
 * indexed once in bands of y, each in every band its y range widened by `near` meets, so a point tests its band's
 * alone; the same answers as testing every segment, for many points against long loops.
 */
class PolylineSides {
public:
  PolylineSides(const std::vector<std::vector<Vec2>>& loops, double near);
  int side(Vec2 p) const;

private:
  int bandOf(double y) const;
  std::vector<std::pair<Vec2, Vec2>> segs_;
  std::vector<std::vector<int>> bands_;
  double near_ = 0, lo_ = 0, height_ = 0;
};

} // namespace cadgeom
