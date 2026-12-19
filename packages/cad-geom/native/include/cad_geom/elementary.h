// Rational B-spline surfaces that are exactly a cylinder, a cone, a sphere or a torus (as writers export those: a
// cylinder as a rational cubic semicircle swept along a line), proven so: a candidate fitted to the surface's points
// and normals, then the candidate's implicit equation in homogeneous coordinates, F(X, W), substituted into each
// Bezier patch of the surface's homogeneous net. That gives a polynomial patch of degree (2p, 2q) (a torus's, quartic,
// (4p, 4q)) whose Bernstein coefficients bound it: all of them within eps of 0 proves every point of the surface within
// a distance of the elementary surface that eps, the weights and the candidate's size give (Elementary::residual).
// What the proof covers: every point of the B-spline lies within `residual` of the elementary surface (the cone's
// nappe the patch is on). Its converse, that the part of the elementary surface the patch covers lies within
// `residual` of it, holds as the B-spline is a parameterization of that part moved by at most `residual`.
#pragma once

#include <cstdint>

#include "model.h"
#include "vec.h"

namespace cadgeom {

/** A surface found exactly elementary, with the most any of its points lies off it. */
struct Elementary {
  enum class Kind : uint8_t { none, cylinder, cone, sphere, torus };
  Kind kind = Kind::none;
  /**
   * A point on the axis (the sphere's and the torus's centre; the cone's at `radius` from its axis, the apex the
   * other way along `axis`); for a sphere `axis` is (0, 0, 1) and means nothing.
   */
  Vec3 centre, axis;
  /**
   * The cylinder's or the sphere's radius, the cone's at `centre` (it grows as tan(second) along `axis`), the torus's
   * major radius.
   */
  double radius = 0;
  /** The cone's semi-angle in radians (0 < it < pi / 2), the torus's minor radius; 0 otherwise. */
  double second = 0;
  /**
   * An upper bound on the distance from any point of the surface to the elementary surface (mm): the Bernstein
   * coefficients' largest, their rounding's bound added, through the weights and the shape's size. At most
   * kElementaryResidual times the shape's size; infinite where kind is none.
   */
  double residual = 0;
};

/**
 * The largest residual accepted, relative to the shape's size (the cylinder's or sphere's radius, the cone's least
 * over the surface, the torus's minor radius): above the rounding's bound on a shape's own net (about 1e-12 of it; a
 * thin torus's, which grows as (R / r)^2, past it from R / r of about 100) and a weight rounded to 11 digits's (a
 * third so: about 3e-11), far below a weight that's off (by 1e-6: about 1e-7).
 */
constexpr double kElementaryResidual = 1e-9;

/**
 * Surface `row` of the model as an elementary surface, where it's a rational B-spline that is exactly one (within
 * kElementaryResidual); kind none otherwise (any other kind of surface, a polynomial B-spline, one that isn't, or
 * one whose candidate can't be found).
 */
Elementary exactlyElementary(const Model& m, int row);

/** As above, for a B-spline surface given as the model's pools hold one (its reals and ints: cad-brep's layout). */
Elementary exactlyElementary(const double* reals, const int32_t* ints);

} // namespace cadgeom
