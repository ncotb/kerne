// elementary.h's exactlyElementary on rational B-splines built here as writers build them: a half-cylinder as as1's
// (a rational cubic semicircle swept along a line, weights 1, 1/3, 1/3, 1), its weights written to 11 digits, one
// weight off by 1e-6 (refused), the line as a quadratic with a single interior knot (Bezier extraction's insertion);
// a quarter cone, an octant of a sphere (a collapsed row at its pole), a ring torus over two spans of its revolution
// (a double knot); a free form and a polynomial surface (refused). Expectations from the construction: the shape's
// parameters, and the residual against the surface's distance off the shape sampled densely by this file's own
// evaluator (the B-spline toolkit's basis, not the code under test), which it must bound.

#include <cad_geom/elementary.h>
#include <cad_geom/numerics.h>

#include <cmath>
#include <cstdio>
#include <functional>
#include <vector>

#include "check.h"

using namespace cadgeom;

namespace {

/** A B-spline surface as the model's pools hold one (cad-brep's layout). */
struct Spline {
  std::vector<double> reals;
  std::vector<int32_t> ints;
  int p, q, nu, nv;
  std::vector<double> U, V, P, W;
};

Spline spline(int p, int q, std::vector<double> uk, std::vector<int> um, std::vector<double> vk, std::vector<int> vm,
  const std::vector<std::vector<Vec3>>& poles, const std::vector<std::vector<double>>& w) {
  Spline s;
  s.p = p, s.q = q, s.nu = static_cast<int>(poles.size()), s.nv = static_cast<int>(poles[0].size());
  s.ints = {p, q, s.nu, s.nv, static_cast<int32_t>(uk.size()), static_cast<int32_t>(vk.size()), 1, 2, 2, 2, 0};
  for (int x : um) s.ints.push_back(x);
  for (int x : vm) s.ints.push_back(x);
  s.reals.insert(s.reals.end(), uk.begin(), uk.end());
  s.reals.insert(s.reals.end(), vk.begin(), vk.end());
  for (const auto& row : poles)
    for (Vec3 x : row) s.reals.insert(s.reals.end(), {x.x, x.y, x.z}), s.P.insert(s.P.end(), {x.x, x.y, x.z});
  for (const auto& row : w)
    for (double x : row) s.reals.push_back(x), s.W.push_back(x);
  for (size_t i = 0; i < uk.size(); i++)
    for (int k = 0; k < um[i]; k++) s.U.push_back(uk[i]);
  for (size_t i = 0; i < vk.size(); i++)
    for (int k = 0; k < vm[i]; k++) s.V.push_back(vk[i]);
  return s;
}

/** The surface at (u, v), by the toolkit's basis functions. */
Vec3 at(const Spline& s, double u, double v) {
  const int su = bspline::findSpan(s.p, s.U, s.nu, u), sv = bspline::findSpan(s.q, s.V, s.nv, v);
  std::vector<double> Nu(s.p + 1), Nv(s.q + 1);
  bspline::basis(su, u, s.p, s.U, Nu.data());
  bspline::basis(sv, v, s.q, s.V, Nv.data());
  Vec3 x{};
  double w = 0;
  for (int i = 0; i <= s.p; i++)
    for (int j = 0; j <= s.q; j++) {
      const int k = (su - s.p + i) * s.nv + (sv - s.q + j);
      const double c = Nu[i] * Nv[j] * s.W[k];
      x = x + c * Vec3{s.P[3 * k], s.P[3 * k + 1], s.P[3 * k + 2]}, w += c;
    }
  return (1 / w) * x;
}

/** The largest of off(S(u, v)) over a 201 x 201 grid of the domain. */
double sampledOff(const Spline& s, const std::function<double(Vec3)>& off) {
  double worst = 0;
  const double u0 = s.U.front(), u1 = s.U.back(), v0 = s.V.front(), v1 = s.V.back();
  for (int i = 0; i <= 200; i++)
    for (int j = 0; j <= 200; j++)
      worst = std::fmax(worst, off(at(s, u0 + (u1 - u0) * i / 200, v0 + (v1 - v0) * j / 200)));
  return worst;
}

Elementary of(const Spline& s) { return exactlyElementary(s.reals.data(), s.ints.data()); }

/** as1's half-cylinder: radius 5 about the z axis, z from 200 (u = lo) to 0, the semicircle through y = -5. */
Spline halfCylinder(double third, double lo = 9.9800399e-4, double hi = 200.000998004) {
  auto row = [](double z) {
    return std::vector<Vec3>{{-5, 0, z}, {-5, -10, z}, {5, -10, z}, {5, 0, z}};
  };
  const std::vector<double> w{1, third, third, 1};
  return spline(1, 3, {lo, hi}, {2, 2}, {0, 30}, {4, 4}, {row(200), row(0)}, {w, w});
}

double offCylinder(Vec3 x, Vec3 c, Vec3 a, double r) {
  const Vec3 d = x - c;
  return std::fabs(norm(d - dot(d, a) * a) - r);
}

bool parallel(Vec3 a, Vec3 b, double tol) { return norm(cross(a, b)) <= tol && std::fabs(norm(a) - 1) <= tol; }

} // namespace

TEST_CASE("exactlyElementary: as1's half-cylinder, its radius, axis and a residual bounding its distance off") {
  const Spline s = halfCylinder(1.0 / 3);
  const Elementary e = of(s);
  REQUIRE(e.kind == Elementary::Kind::cylinder);
  CHECK_NEAR(e.radius, 5, 0, 1e-12);
  CHECK(parallel(e.axis, {0, 0, 1}, 1e-12));
  CHECK_NEAR(offCylinder({0, 0, 77}, e.centre, e.axis, 0), 0, 0, 1e-11);
  const double sampled = sampledOff(s, [&](Vec3 x) { return offCylinder(x, {0, 0, 0}, {0, 0, 1}, 5); });
  if (!(e.residual >= sampled && e.residual <= 1e-11))
    std::printf("  residual %.3g, sampled %.3g\n", e.residual, sampled);
  CHECK(e.residual >= sampled);
  CHECK(e.residual <= 1e-11);
}

TEST_CASE("exactlyElementary: weights written to 11 digits (0.33333333333): the cylinder, its residual above the "
  "distance off and within the limit") {
  const Spline s = halfCylinder(0.33333333333);
  const Elementary e = of(s);
  REQUIRE(e.kind == Elementary::Kind::cylinder);
  CHECK_NEAR(e.radius, 5, 0, 1e-9);
  const double sampled = sampledOff(s, [&](Vec3 x) { return offCylinder(x, {0, 0, 0}, {0, 0, 1}, 5); });
  if (!(sampled > 1e-12 && e.residual >= sampled && e.residual <= kElementaryResidual * 5))
    std::printf("  residual %.3g, sampled distance off the exact cylinder %.3g\n", e.residual, sampled);
  // (The weights' error, 3.3e-12 relative, takes the semicircle about 1e-11 of its radius off: seen by sampling.)
  CHECK(sampled > 1e-12);
  CHECK(e.residual >= sampled);
  CHECK(e.residual <= kElementaryResidual * 5);
}

TEST_CASE("exactlyElementary: one weight off by 1e-6 or by 1e-8 is no cylinder (refused): the surface past "
  "kElementaryResidual of the radius off it") {
  for (double by : {1e-6, 1e-8}) {
    Spline s = halfCylinder(1.0 / 3);
    // The second row's second weight (pole (-5, -10, 0)).
    s.reals[2 + 2 + 3 * 8 + 5] += by;
    s.W[5] += by;
    const double sampled = sampledOff(s, [&](Vec3 x) { return offCylinder(x, {0, 0, 0}, {0, 0, 1}, 5); });
    CHECK(sampled > kElementaryResidual * 5);
    CHECK(of(s).kind == Elementary::Kind::none);
  }
}

TEST_CASE("exactlyElementary: the generator as a quadratic with a single interior knot (inserted to cut its "
  "patches)") {
  // u: z from 0 to 60 through poles at z 0, 10, 40, 60 (collinear: the line, unevenly), knot 0.3 once.
  std::vector<std::vector<Vec3>> poles;
  std::vector<std::vector<double>> w;
  for (double z : {0.0, 10.0, 40.0, 60.0}) {
    poles.push_back({{-5, 0, z}, {-5, -10, z}, {5, -10, z}, {5, 0, z}});
    w.push_back({1, 1.0 / 3, 1.0 / 3, 1});
  }
  const Spline s = spline(2, 3, {0, 0.3, 1}, {3, 1, 3}, {0, 1}, {4, 4}, poles, w);
  const Elementary e = of(s);
  REQUIRE(e.kind == Elementary::Kind::cylinder);
  CHECK_NEAR(e.radius, 5, 0, 1e-12);
  CHECK(e.residual <= 1e-11);
}

TEST_CASE("exactlyElementary: a quarter cone, semi-angle 45 degrees, radius 2 at z = 0 to 5 at z = 3") {
  const double h = std::sqrt(0.5);
  auto row = [](double r, double z) {
    return std::vector<Vec3>{{r, 0, z}, {r, r, z}, {0, r, z}};
  };
  const Spline s = spline(1, 2, {0, 1}, {2, 2}, {0, 1}, {3, 3}, {row(2, 0), row(5, 3)}, {{1, h, 1}, {1, h, 1}});
  const Elementary e = of(s);
  REQUIRE(e.kind == Elementary::Kind::cone);
  CHECK_NEAR(e.second, M_PI / 4, 0, 1e-12);
  CHECK(parallel(e.axis, {0, 0, 1}, 1e-12));
  // The radius at the centre, which is on the z axis: 2 + its height.
  CHECK_NEAR(e.centre.x, 0, 0, 1e-12);
  CHECK_NEAR(e.centre.y, 0, 0, 1e-12);
  CHECK_NEAR(e.radius, 2 + e.centre.z, 0, 1e-12);
  const double sampled = sampledOff(s, [&](Vec3 x) { return std::fabs(std::hypot(x.x, x.y) - (2 + x.z)) * h; });
  CHECK(e.residual >= sampled);
  CHECK(e.residual <= 1e-11);
}

TEST_CASE("exactlyElementary: a cone whose net reaches past its apex (its generator a quadratic, the middle pole on "
  "the far nappe, the surface itself on the near one) refused: its radius not bounded above 0 by the net") {
  // The cone rho = z about the z axis; u: z(t) = 0.5 (1 - t)^2 - 0.4 t (1 - t) + 3 t^2, at least 0.37 > 0, through
  // the pole at z = -0.2 (radius -0.2: the far nappe's point); v: a quarter turn.
  const double h = std::sqrt(0.5);
  auto row = [](double z) {
    return std::vector<Vec3>{{z, 0, z}, {z, z, z}, {0, z, z}};
  };
  const Spline s = spline(2, 2, {0, 1}, {3, 3}, {0, 1}, {3, 3}, {row(0.5), row(-0.2), row(3)},
    {{1, h, 1}, {1, h, 1}, {1, h, 1}});
  const double sampled = sampledOff(s, [](Vec3 x) { return std::fabs(std::hypot(x.x, x.y) - x.z); });
  CHECK(sampled <= 1e-12);
  CHECK(of(s).kind == Elementary::Kind::none);
}

TEST_CASE("exactlyElementary: an octant of a sphere, radius 4 about (1, 2, 3), its pole a collapsed row") {
  const double h = std::sqrt(0.5), R = 4;
  const Vec3 c{1, 2, 3};
  // u: the quarter of the equator's direction (x to y); v: from the equator up to the pole.
  const Vec3 dirs[3] = {{1, 0, 0}, {1, 1, 0}, {0, 1, 0}};
  const double rho[3] = {R, R, 0}, z[3] = {0, R, R}, wv[3] = {1, h, 1}, wu[3] = {1, h, 1};
  std::vector<std::vector<Vec3>> poles(3);
  std::vector<std::vector<double>> w(3);
  for (int i = 0; i < 3; i++)
    for (int j = 0; j < 3; j++) poles[i].push_back(c + Vec3{rho[j] * dirs[i].x, rho[j] * dirs[i].y, z[j]}),
      w[i].push_back(wu[i] * wv[j]);
  const Spline s = spline(2, 2, {0, 1}, {3, 3}, {0, 1}, {3, 3}, poles, w);
  const Elementary e = of(s);
  REQUIRE(e.kind == Elementary::Kind::sphere);
  CHECK_NEAR(e.radius, R, 0, 1e-12);
  CHECK(norm(e.centre - c) <= 1e-12);
  const double sampled = sampledOff(s, [&](Vec3 x) { return std::fabs(norm(x - c) - R); });
  CHECK(e.residual >= sampled);
  CHECK(e.residual <= 1e-11);
}

namespace {
/**
 * A ring torus about the z axis through (1, 2, 3), R 10, r 3: u half a turn in two quarter spans, v a quarter. With
 * `knot`, u a quarter turn with a single knot inserted at 0.37 (by the B-spline toolkit's insertKnot on the unit
 * circle's quarter): a knot of multiplicity 1 along a circle, which Bezier extraction must insert to the degree.
 */
Spline torus(double R, double r, bool knot = false) {
  const double h = std::sqrt(0.5);
  const Vec3 c{1, 2, 3};
  std::vector<Vec3> dirs{{1, 0, 0}, {1, 1, 0}, {0, 1, 0}, {-1, 1, 0}, {-1, 0, 0}};
  std::vector<double> wu{1, h, 1, h, 1};
  if (knot) {
    BSpline q;
    q.degree = 2, q.dim = 3, q.rational = true, q.knots = {0, 0, 0, 1, 1, 1};
    q.poles = {1, 0, 0, 1, 1, 1, 0, h, 0, 1, 0, 1};
    REQUIRE(bspline::insertKnot(q, 0.37, 1) == Status::ok);
    dirs.clear(), wu.clear();
    for (int i = 0; i < q.poleCount(); i++)
      dirs.push_back({q.poles[4 * i], q.poles[4 * i + 1], q.poles[4 * i + 2]}), wu.push_back(q.poles[4 * i + 3]);
  }
  const int nu = static_cast<int>(dirs.size());
  // The tube's quarter from its outer equator up: (R + r, 0), (R + r, r), (R, r).
  const double rho[3] = {R + r, R + r, R}, z[3] = {0, r, r}, wv[3] = {1, h, 1};
  std::vector<std::vector<Vec3>> poles(nu);
  std::vector<std::vector<double>> w(nu);
  for (int i = 0; i < nu; i++)
    for (int j = 0; j < 3; j++) poles[i].push_back(c + Vec3{rho[j] * dirs[i].x, rho[j] * dirs[i].y, z[j]}),
      w[i].push_back(wu[i] * wv[j]);
  return knot ? spline(2, 2, {0, 0.37, 1}, {3, 1, 3}, {0, 1}, {3, 3}, poles, w)
              : spline(2, 2, {0, 1, 2}, {3, 2, 3}, {0, 1}, {3, 3}, poles, w);
}
} // namespace

TEST_CASE("exactlyElementary: a ring torus, R 10, r 3, over two spans of its revolution; over a quarter with a "
  "single knot") {
  for (bool knot : {false, true}) {
    const Spline s = torus(10, 3, knot);
    const Elementary e = of(s);
    REQUIRE(e.kind == Elementary::Kind::torus);
    CHECK_NEAR(e.radius, 10, 0, 1e-11);
    CHECK_NEAR(e.second, 3, 0, 1e-11);
    CHECK(parallel(e.axis, {0, 0, 1}, 1e-12));
    CHECK(norm(e.centre - Vec3{1, 2, 3}) <= 1e-11);
    const double sampled = sampledOff(s, [](Vec3 x) {
      const Vec3 d = x - Vec3{1, 2, 3};
      return std::fabs(std::hypot(std::hypot(d.x, d.y) - 10, d.z) - 3);
    });
    CHECK(e.residual >= sampled);
    CHECK(e.residual <= 1e-9);
  }
}

TEST_CASE("exactlyElementary: refused: a free form (a pole moved), a polynomial surface") {
  Spline s = torus(10, 3);
  // The middle pole (u 2, v 1) moved 0.5 outward.
  const int k = 2 * 3 + 1;
  s.reals[3 + 2 + 3 * k + 1] += 0.5;
  CHECK(of(s).kind == Elementary::Kind::none);
  Spline poly = halfCylinder(1.0 / 3);
  poly.ints[6] = 0;
  CHECK(of(poly).kind == Elementary::Kind::none);
}
