#include "cad_geom/facet_rule.h"

#include <algorithm>
#include <cmath>

#include "cad_geom/folds.h"

namespace cadgeom {

namespace {

constexpr double kF32 = 0x1p-24, kF64 = 0x1p-53;
/** The surface normal's own error, as a share of |n|. */
constexpr double kNormalError = 1e-9;

/** Whether x lies within r of the polyline F (of a segment, or its point where it has one). */
bool nearPolyline(const std::vector<Vec3>& F, Vec3 x, double r) {
  for (size_t k = 0; k < F.size(); k++) {
    const Vec3 a = F[k], e = k + 1 < F.size() ? F[k + 1] - a : Vec3{0, 0, 0};
    const double l2 = dot(e, e), w = l2 > 0 ? std::clamp(dot(x - a, e) / l2, 0.0, 1.0) : 0;
    if (norm(x - (a + w * e)) <= r) return true;
  }
  return false;
}

} // namespace

FacetHold FacetRule::hold(const FacetCorner c[3], const std::function<double(int)>& off) const {
  const Vec3 p[3] = {c[0].shipped, c[1].shipped, c[2].shipped};
  const double l01 = norm(p[1] - p[0]), l12 = norm(p[2] - p[1]), l20 = norm(p[0] - p[2]);
  const double longest = std::fmax(l01, std::fmax(l12, l20)), twiceArea = norm(cross(p[1] - p[0], p[2] - p[0]));
  if (!(twiceArea > 0) || !(longest > 0)) return FacetHold::degenerate;
  for (const Vec3& s : singular)
    for (int i = 0; i < 3; i++)
      if (norm(p[i] - s) <= singularRadius) return FacetHold::singular;
  if (l01 < floor && l12 < floor && l20 < floor) return FacetHold::subFloor;
  for (const std::vector<Vec3>& F : folds)
    for (int i = 0; i < 3; i++)
      if (nearPolyline(F, p[i], floor)) return FacetHold::nearFold;
  const double height = twiceArea / longest;
  if (!(height < floor)) return FacetHold::angle;
  for (const std::vector<Vec3>& F : narrowFolds)
    for (int i = 0; i < 3; i++)
      if (nearPolyline(F, p[i], floor)) return FacetHold::foldSliver;
  double reach = 0;
  for (int i = 0; i < 3; i++)
    reach = std::fmax(reach, std::fmax(std::fabs(p[i].x), std::fmax(std::fabs(p[i].y), std::fabs(p[i].z))));
  if (height <= kUnresolvedSteps * reach * 0x1p-23 && !(c[0].boundary && c[1].boundary && c[2].boundary))
    return FacetHold::unresolved;
  // (Without an angle (0 or not a number) no loose test: height x tan(0) would take every boundary corner.)
  if (angle > 0) {
    const double tilt = height * std::tan(std::fmin(angle, 0.5 * M_PI - 1e-9));
    for (int i = 0; i < 3; i++)
      if (c[i].boundary && off(i) >= tilt) return FacetHold::loose;
  }
  return FacetHold::thin;
}

FacetRule facetRule(const Surface& s, Range ru, Range rv, double partTol, double faceTol, double deflection,
  double angle, Vec3 origin, bool bspline) {
  FacetRule r;
  r.angle = angle;
  r.floor = std::fmax(partTol, 0.1 * deflection);
  r.singularRadius = std::fmax(faceTol, 1e-2 * deflection);
  std::vector<Singularity> sing;
  s.singularities(sing);
  for (const Singularity& g : sing)
    if (g.kind != Singularity::normalVanishes) r.singular.push_back(g.point - origin);
  if (bspline) {
    r.folds = foldLines(s, ru, rv, faceTol, &r.narrowFolds);
    for (auto* lines : {&r.folds, &r.narrowFolds})
      for (std::vector<Vec3>& L : *lines)
        for (Vec3& x : L) x = x - origin;
  }
  return r;
}

double facetRoundingBound(const Vec3 p[3], double nl) {
  const double r0 = kF32 * norm(p[0]), d1 = r0 + kF32 * norm(p[1]), d2 = r0 + kF32 * norm(p[2]);
  const double l1 = norm(p[1] - p[0]), l2 = norm(p[2] - p[0]);
  return d1 * l2 + l1 * d2 + d1 * d2 + 8 * kF64 * l1 * l2 + kNormalError * nl;
}

} // namespace cadgeom
