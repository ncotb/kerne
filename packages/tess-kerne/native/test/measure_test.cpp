// measure.h's facetAngle on single triangles of a torus, a B-spline bump and a sphere: its upper bound at least, and
// its samples at most, the angle between the facet's normal and the surface's at dense samples of the triangle in
// (u, v) (the same definition, worked out here point by point, not by the bound); none claimed near a sphere's pole,
// where |n| vanishes.
#include "../src/measure.h"

#include <cad_geom/surface.h>

#include <algorithm>
#include <cmath>
#include <memory>

#include "check.h"
#include "part_common.h"

using namespace tesskerne;
using cadgeom::Status;
using cadgeom::Surface;
using cadgeom::SurfacePoint;
using cadgeom::Vec2;
using cadgeom::Vec3;

namespace {

/** Model `name`'s face f's surface. */
std::unique_ptr<Surface> surfaceOf(const cadgeom::Model& m, int f) {
  Status st;
  return cadgeom::makeSurface(m, m.faceSurface(f), st);
}

/** The facet through the surface's points at t's corners: its unit normal. */
Vec3 facetNormal(const Surface& s, const Vec2 t[3]) {
  SurfacePoint p[3];
  for (int i = 0; i < 3; i++) s.eval(t[i].x, t[i].y, 0, p[i]);
  const Vec3 g = cross(p[1].p - p[0].p, p[2].p - p[0].p);
  return (1 / norm(g)) * g;
}

/** The angle between g and the surface's normal, at t's corners (`corners`) and over a barycentric grid of 48. */
double dense(const Surface& s, const Vec2 t[3], Vec3 g, double& corners) {
  double worst = 0;
  corners = 0;
  for (int i = 0; i <= 48; i++)
    for (int j = 0; i + j <= 48; j++) {
      const double a = i / 48.0, b = j / 48.0;
      const Vec2 x = a * t[0] + b * t[1] + (1 - a - b) * t[2];
      Vec3 n;
      CHECK(facetUnitNormal(s, x, 1, n));
      const double ang = std::acos(std::clamp(dot(g, n), -1.0, 1.0));
      worst = std::max(worst, ang);
      if ((i == 48 && j == 0) || (i == 0 && j == 48) || (i == 0 && j == 0)) corners = std::max(corners, ang);
    }
  return worst;
}

} // namespace

/**
 * facetAngle's checks on triangle t of model `name`'s face 0 at `limit`: true, its bound at least the dense worst,
 * its samples at most that and at least its corners'; `split` how many splits it took.
 */
void checkTriangle(const char* name, const Vec2 t[3], double limit, double& worst, double& corners, double& upper,
  long& split) {
  const cadgeom::Model m = load(name);
  const std::unique_ptr<Surface> s = surfaceOf(m, 0);
  REQUIRE(s);
  const Vec3 g = facetNormal(*s, t);
  worst = dense(*s, t, g, corners);
  Vec3 n[3];
  for (int i = 0; i < 3; i++) REQUIRE(facetUnitNormal(*s, t[i], 1, n[i]));
  long budget = 1000;
  double lower = 0;
  upper = 0;
  CHECK(facetAngle(*s, 1, t, n, g, 0, limit, budget, upper, lower));
  CHECK(upper >= worst - 1e-12);
  CHECK(lower <= worst + 1e-12);
  CHECK(lower >= corners - 1e-12);
  split = 1000 - budget;
}

TEST_CASE("facetAngle: its bound at least, its samples at most, the dense worst; on a torus within the angle and "
  "past it; on bumpPatch where the triangle's middle turns further than its corners, split to be bounded") {
  double worst, corners, upper;
  long split;
  const Vec2 small[3] = {{0.1, 0.2}, {0.15, 0.2}, {0.12, 0.26}};
  for (const double limit : {double(INFINITY), 2.0, 0.01}) checkTriangle("torusOuterHalf", small, limit, worst,
    corners, upper, split);
  // (Its centre (0.75, 2.5), its corners 0.5 from it: a slope of the bump, the facet turned 0.386 from the surface at
  // its corners and 0.407 inside. Unsplit its bound fails (|n| not bounded away from 0 over its box); two splits
  // bound it.)
  Vec2 bump[3];
  for (int i = 0; i < 3; i++) {
    const double a = M_PI / 3 + i * 2 * M_PI / 3;
    bump[i] = {0.75 + 0.5 * std::cos(a), 2.5 + 0.5 * std::sin(a)};
  }
  checkTriangle("bumpPatch", bump, 3.0, worst, corners, upper, split);
  CHECK(worst > corners + 0.01);
  CHECK(split > 0);
}

TEST_CASE("facetAngle beside a sphere's pole: no bound claimed (|n| not bounded away from 0), its corners sampled") {
  const cadgeom::Model m = load("spheres");
  const std::unique_ptr<Surface> s = surfaceOf(m, 0);
  REQUIRE(s);
  const double top = 0.5 * M_PI;
  const Vec2 t[3] = {{0, top - 0.3}, {0.5, top - 0.3}, {0.25, top}};
  const Vec3 g = facetNormal(*s, t);
  Vec3 n[3];
  for (int i = 0; i < 3; i++) REQUIRE(facetUnitNormal(*s, t[i], 1, n[i]));
  long budget = 1000;
  double upper = 0, lower = 0;
  CHECK(!facetAngle(*s, 1, t, n, g, 0, 0.01, budget, upper, lower));
  double corners = 0;
  for (int i = 0; i < 3; i++) corners = std::max(corners, std::acos(std::clamp(dot(g, n[i]), -1.0, 1.0)));
  CHECK(lower >= corners - 1e-12);
  CHECK(upper == 0);
}
