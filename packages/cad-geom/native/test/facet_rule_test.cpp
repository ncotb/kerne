// facet_rule.h: the crit-angle rule's classes on hand-made triangles, each expectation from the rule's definitions
// (cad-oracle's dev notes), not from the code: a plane's triangles by their sides and height against the floor, a
// sphere's at its poles, folds given and found, a pleat's narrow folds and their slivers, float32's reach, loose
// boundary corners and a mesh's fans' ends.
#include <cad_geom/facet_rule.h>
#include <cad_geom/folds.h>

#include <cmath>
#include <vector>

#include "../src/surface_impl.h"
#include "check.h"

using namespace cadgeom;

namespace {

/** A B-spline surface from raw values: degrees, distinct knots and multiplicities, poles[i][j] (i along u). */
std::unique_ptr<Surface> spline(int p, int q, std::vector<double> uk, std::vector<int> um, std::vector<double> vk,
  std::vector<int> vm, const std::vector<std::vector<Vec3>>& P) {
  int nu = static_cast<int>(P.size()), nv = static_cast<int>(P[0].size());
  std::vector<int32_t> in{p, q, nu, nv, static_cast<int32_t>(uk.size()), static_cast<int32_t>(vk.size()), 0, 0, 0, 0,
    0};
  in.insert(in.end(), um.begin(), um.end());
  in.insert(in.end(), vm.begin(), vm.end());
  std::vector<double> r(uk);
  r.insert(r.end(), vk.begin(), vk.end());
  for (auto& row : P)
    for (Vec3 x : row) r.insert(r.end(), {x.x, x.y, x.z});
  Status s;
  return surfaces::makeBSpline(r.data(), in.data(), s);
}

/** A corner shipped at (x, y, z), a fan's end where `boundary`. */
FacetCorner on(double x, double y, double z = 0, bool boundary = false) {
  FacetCorner c;
  c.shipped = {x, y, z}, c.boundary = boundary;
  return c;
}

/** The rule's class for corners a, b, c, their distances off the surface `off` (NaN: unknown). */
FacetHold hold(const FacetRule& r, FacetCorner a, FacetCorner b, FacetCorner c, std::vector<double> off = {NAN, NAN,
  NAN}) {
  const FacetCorner t[3] = {a, b, c};
  return r.hold(t, [&](int i) { return off[i]; });
}

} // namespace

TEST_CASE("facetRule: the floor max(part tolerance, deflection / 10), the singular radius max(face tolerance, "
  "deflection / 100)") {
  std::vector<double> pr{0, 0, 0, 0, 0, 1, 1, 0, 0};
  auto plane = surfaces::makePlane(pr.data());
  FacetRule r = facetRule(*plane, {-10, 10}, {-10, 10}, 1e-3, 2e-3, 0.1, 0.26, {0, 0, 0}, false);
  CHECK_EQ(r.floor, 0.1 * 0.1);
  CHECK_EQ(r.singularRadius, 2e-3);
  r = facetRule(*plane, {-10, 10}, {-10, 10}, 0.05, 0.5, 0.1, 0.26, {0, 0, 0}, false);
  CHECK_EQ(r.floor, 0.05);
  CHECK_EQ(r.singularRadius, 0.5);
  r = facetRule(*plane, {-10, 10}, {-10, 10}, 1e-6, 1e-6, 1, 0.26, {0, 0, 0}, false);
  CHECK_EQ(r.singularRadius, 0.01);
  CHECK(r.singular.empty() && r.folds.empty());
}

TEST_CASE("a plane's triangles: degenerate, below the floor, thin and held, by their shipped sides and height") {
  std::vector<double> pr{0, 0, 0, 0, 0, 1, 1, 0, 0};
  auto plane = surfaces::makePlane(pr.data());
  const FacetRule r = facetRule(*plane, {-10, 10}, {-10, 10}, 1e-3, 1e-3, 0.1, 0.26, {0, 0, 0}, false);
  // (The floor 0.01.)
  CHECK(hold(r, on(0, 0), on(1, 0), on(0, 1)) == FacetHold::angle);
  CHECK(hold(r, on(0, 0), on(1, 0), on(2, 0)) == FacetHold::degenerate);
  CHECK(hold(r, on(0, 0), on(0, 0), on(0, 1)) == FacetHold::degenerate);
  // Every side under the floor: below it; one side past it, the height under it: thin.
  CHECK(hold(r, on(0, 0), on(0.007, 0), on(0, 0.007)) == FacetHold::subFloor);
  CHECK(hold(r, on(0, 0), on(0.0105, 0), on(0, 0.003)) == FacetHold::thin);
  // Height (twice the area over the longest side) either side of the floor, strictly under it to be thin.
  CHECK(hold(r, on(0, 0), on(1, 0), on(0.5, 0.0099)) == FacetHold::thin);
  CHECK(hold(r, on(0, 0), on(1, 0), on(0.5, 0.0101)) == FacetHold::angle);
  // As shipped: a corner off the plane makes the shipped triangle thick.
  CHECK(hold(r, on(0, 0), on(1, 0), on(0.5, 0.001, 0.05)) == FacetHold::angle);
}

TEST_CASE("thin triangles: unresolved in float32 at the corners' magnitude unless every corner is a boundary point; "
  "loose where a fan's end is off its surface by its height x tan(angle), none without an angle") {
  std::vector<double> pr{0, 0, 0, 0, 0, 1, 1, 0, 0};
  auto plane = surfaces::makePlane(pr.data());
  FacetRule r = facetRule(*plane, {-2000, 2000}, {-2000, 2000}, 1e-3, 1e-3, 0.1, 0.26, {0, 0, 0}, false);
  // At x about 1000 a float32 step is 2^-14 (6.1e-5): 4 steps of 2^-23 x 1000.5 is 4.8e-4.
  CHECK(hold(r, on(1000, 0), on(1001, 0), on(1000.5, 4e-4)) == FacetHold::unresolved);
  CHECK(hold(r, on(1000, 0), on(1001, 0), on(1000.5, 6e-4)) == FacetHold::thin);
  CHECK(hold(r, on(1000, 0, 0, true), on(1001, 0, 0, true), on(1000.5, 4e-4, 0, true)) == FacetHold::thin);
  CHECK(hold(r, on(1000, 0, 0, true), on(1001, 0, 0, true), on(1000.5, 4e-4)) == FacetHold::unresolved);
  // Height 0.005, tan(0.26) = 0.2660: a fan's end 0.00133 off its surface is loose, 0.0012 not; off but not a fan's
  // end, thin; unknown (NaN), thin.
  const double reach = 0.005 * std::tan(0.26), x = NAN;
  const FacetCorner a = on(0, 0, 0, true), b = on(1, 0, 0, true), e = on(0.5, 0.005, 0, true),
    i = on(0.5, 0.005);
  CHECK(hold(r, a, b, e, {0, 0, 1.01 * reach}) == FacetHold::loose);
  CHECK(hold(r, a, b, e, {1.01 * reach, 0, 0}) == FacetHold::loose);
  CHECK(hold(r, a, b, e, {0, 0, 0.99 * reach}) == FacetHold::thin);
  CHECK(hold(r, a, b, i, {0, 0, 1.01 * reach}) == FacetHold::thin);
  CHECK(hold(r, a, b, e, {x, x, x}) == FacetHold::thin);
  r.angle = 0;
  CHECK(hold(r, a, b, e, {0, 0, 0.1}) == FacetHold::thin);
  r.angle = NAN;
  CHECK(hold(r, a, b, e, {0, 0, 0.1}) == FacetHold::thin);
  // A thick triangle is never loose.
  r.angle = 0.26;
  CHECK(hold(r, a, b, on(0.5, 0.5, 0, true), {1, 1, 1}) == FacetHold::angle);
}

TEST_CASE("a unit sphere's poles: a triangle with a corner within the singular radius of one left out, whatever its "
  "shape; just past it, judged") {
  std::vector<double> sr{0, 0, 0, 0, 0, 1, 1, 0, 0, 1};
  auto sphere = surfaces::makeSphere(sr.data());
  const FacetRule r = facetRule(*sphere, {0, 2 * M_PI}, {-M_PI / 2, M_PI / 2}, 1e-3, 1e-3, 0.1, 0.26, {0, 0, 0},
    false);
  REQUIRE(r.singular.size() == 2u);
  auto at = [](Vec3 p) {
    FacetCorner c;
    c.shipped = p;
    return c;
  };
  const double a = 0.5;
  const Vec3 ring0{std::sin(a), 0, std::cos(a)}, ring1{0, std::sin(a), std::cos(a)};
  CHECK(hold(r, at({0, 0, 1}), at(ring0), at(ring1)) == FacetHold::singular);
  CHECK(hold(r, at({0, 0, -1}), at({-ring0.x, 0, -ring0.z}), at({0, -ring1.y, -ring1.z})) == FacetHold::singular);
  // (The radius max(1e-3, 0.1 / 100) = 1e-3: a corner 0.9e-3 from the pole in, 1.1e-3 out.)
  const double in = 0.9e-3, out = 1.1e-3;
  CHECK(hold(r, at({in, 0, std::sqrt(1 - in * in)}), at(ring0), at(ring1)) == FacetHold::singular);
  CHECK(hold(r, at({out, 0, std::sqrt(1 - out * out)}), at(ring0), at(ring1)) == FacetHold::angle);
  // Within the radius, below the floor too: singular first.
  CHECK(hold(r, at({0, 0, 1}), at({0.005, 0, 1}), at({0, 0.005, 1})) == FacetHold::singular);
}

TEST_CASE("folds: a triangle with a corner within the floor of one left out, thick or thin; the folds a B-spline's "
  "box holds found (bspline), none asked for otherwise") {
  std::vector<double> pr{0, 0, 0, 0, 0, 1, 1, 0, 0};
  auto plane = surfaces::makePlane(pr.data());
  FacetRule r = facetRule(*plane, {-10, 10}, {-10, 10}, 1e-3, 1e-3, 0.1, 0.26, {0, 0, 0}, false);
  r.folds = {{{0, 2, 0}, {1, 2, 0}}};
  // (The floor 0.01: a corner 0.0095 from the fold's segment in, 0.0105 out; beyond its end, from its point.)
  CHECK(hold(r, on(0.5, 2.0095), on(0.5, 3), on(1.5, 3)) == FacetHold::nearFold);
  CHECK(hold(r, on(0.5, 2.0105), on(0.5, 3), on(1.5, 3)) == FacetHold::angle);
  CHECK(hold(r, on(1.0095, 2), on(2, 3), on(1.5, 3)) == FacetHold::nearFold);
  CHECK(hold(r, on(1.0105, 2), on(2, 3), on(1.5, 3)) == FacetHold::angle);
  CHECK(hold(r, on(0, 2.005), on(1, 2.005), on(0.5, 2.009)) == FacetHold::nearFold);
  // A cusp's line (folds_test's cusp(0) at v = 0.5): a B-spline's fold found, as 3D points; not on a plane's asking.
  const double bv[4] = {-1, -1.0 / 3, 1.0 / 3, 1}, bv2[4] = {1, -1.0 / 3, -1.0 / 3, 1}, bv3[4] = {-1, 1, -1, 1};
  std::vector<std::vector<Vec3>> P(2);
  for (int i = 0; i < 2; i++)
    for (int j = 0; j < 4; j++) P[i].push_back({static_cast<double>(i), bv2[j], bv3[j]});
  (void)bv;
  auto cusp = spline(1, 3, {0, 1}, {2, 2}, {0, 1}, {4, 4}, P);
  REQUIRE(cusp);
  const Vec3 origin{10, 20, 30};
  const FacetRule c = facetRule(*cusp, {0, 1}, {0, 1}, 1e-3, 1e-3, 0.1, 0.26, origin, true);
  REQUIRE(c.folds.size() == 1u);
  // (The cusp's line is the x axis, z = 0: minus the origin.)
  for (const Vec3& x : c.folds[0]) CHECK(std::fabs(x.y + 20) < 1e-6 && std::fabs(x.z + 30) < 1e-6);
  CHECK(facetRule(*cusp, {0, 1}, {0, 1}, 1e-3, 1e-3, 0.1, 0.26, origin, false).folds.empty());
  // A fold no deeper than the face's tolerance left to foldNormal: the cusp's runs back for ever, so it stays.
  CHECK_EQ(facetRule(*cusp, {0, 1}, {0, 1}, 1e-3, 10, 0.1, 0.26, origin, true).folds.size(), 1u);
}

TEST_CASE("a pleat's narrow folds (tess-kerne's pleatStrip: x'(v) = 0 at v = (4.12 +/- sqrt(0.1648)) / 8.24): apart "
  "from the folds where no deeper than the face's tolerance; a thin triangle with a corner within the floor of one "
  "left out, a thick one or one away from it not") {
  const double sec[4][2] = {{0, 0}, {1.02, 0}, {-0.02, 0.0005}, {1, 0.0005}};
  std::vector<std::vector<Vec3>> P(2);
  for (int i = 0; i < 2; i++)
    for (auto& s : sec) P[i].push_back({0.6 * s[0], 190.0 * i, s[1]});
  auto pleat = spline(1, 3, {0, 1}, {2, 2}, {0, 1}, {4, 4}, P);
  REQUIRE(pleat);
  const double v0 = (4.12 - std::sqrt(0.1648)) / 8.24, v1 = (4.12 + std::sqrt(0.1648)) / 8.24;
  SurfacePoint q0, q1;
  REQUIRE(pleat->eval(0.5, v0, 0, q0) == Status::ok && pleat->eval(0.5, v1, 0, q1) == Status::ok);
  // (The sheet runs back from one fold to the other: each one's depth their distance apart.)
  const double depth = norm(q1.p - q0.p);
  REQUIRE(depth > 1e-4);
  const FacetRule n = facetRule(*pleat, {0, 1}, {0, 1}, 1e-3, 2 * depth, 0.1, 0.26, {0, 0, 0}, true);
  CHECK(n.folds.empty());
  REQUIRE(n.narrowFolds.size() == 2u);
  for (const auto& L : n.narrowFolds) {
    REQUIRE(!L.empty());
    const double x = std::fabs(L[0].x - q0.p.x) < std::fabs(L[0].x - q1.p.x) ? q0.p.x : q1.p.x;
    for (const Vec3& p : L) CHECK(std::fabs(p.x - x) < 1e-5);
  }
  CHECK(std::fabs(n.narrowFolds[0][0].x - n.narrowFolds[1][0].x) > 0.5 * std::fabs(q1.p.x - q0.p.x));
  const FacetRule d = facetRule(*pleat, {0, 1}, {0, 1}, 1e-3, 0.5 * depth, 0.1, 0.26, {0, 0, 0}, true);
  CHECK(d.narrowFolds.empty());
  CHECK_EQ(d.folds.size(), 2u);
  auto at = [&](double u, double v) {
    SurfacePoint q;
    REQUIRE(pleat->eval(u, v, 0, q) == Status::ok);
    return on(q.p.x, q.p.y, q.p.z);
  };
  // (The floor max(1e-3, 0.1 / 10) = 0.01; u runs 190 along y, v about 0.6 across x.)
  CHECK(hold(n, at(0.5, 0.5), at(0.51, 0.5), at(0.505, 0.5001)) == FacetHold::foldSliver);
  CHECK(hold(n, at(0.5, 0.2), at(0.51, 0.2), at(0.505, 0.2001)) == FacetHold::thin);
  CHECK(hold(n, at(0.5, 0.5), at(0.51, 0.5), at(0.505, 0.7)) == FacetHold::angle);
  // A narrow fold given: within the floor in, just past it out.
  FacetRule g = facetRule(*pleat, {0, 1}, {0, 1}, 1e-3, 1e-3, 0.1, 0.26, {0, 0, 0}, false);
  g.narrowFolds = {{{0, 2, 0}, {1, 2, 0}}};
  CHECK(hold(g, on(0, 2.0095), on(1, 2.0095), on(0.5, 2.0195)) == FacetHold::foldSliver);
  CHECK(hold(g, on(0, 2.0105), on(1, 2.0105), on(0.5, 2.0195)) == FacetHold::thin);
  CHECK(hold(g, on(0, 2.005), on(1, 2.005), on(0.5, 2.5)) == FacetHold::angle);
}

TEST_CASE("fanEnds: a closed fan's centre not an end, its rim and an open fan's every vertex ends, a reversed "
  "triangle's corners ends, two apart whose sums cancel") {
  // A hexagon's fan round vertex 0, closed; then with one triangle left out; then with one wound the other way.
  std::vector<int> t;
  for (int k = 0; k < 6; k++) t.insert(t.end(), {0, 1 + k, 1 + (k + 1) % 6});
  auto ends = [](const std::vector<int>& T, int n) {
    return fanEnds(static_cast<int64_t>(T.size() / 3), n, [&](int64_t k) { return T[k]; });
  };
  std::vector<uint8_t> e = ends(t, 7);
  CHECK(!e[0]);
  for (int v = 1; v < 7; v++) CHECK(e[v]);
  std::vector<int> open(t.begin() + 3, t.end());
  CHECK(ends(open, 7)[0]);
  std::vector<int> flip = t;
  std::swap(flip[1], flip[2]);
  CHECK(ends(flip, 7)[0]);
  // Two triangles apart at vertex 0 whose sides' sum cancels, (1 - 3) + (4 - 2): their XOR doesn't.
  CHECK(ends({0, 1, 3, 0, 4, 2}, 5)[0]);
}
