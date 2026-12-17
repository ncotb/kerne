// A facet's angle against its surface, bounded over the facet (measure.h).
#include "measure.h"

#include <algorithm>
#include <cmath>

namespace tesskerne {

using cadgeom::Range;
using cadgeom::Status;
using cadgeom::Surface;
using cadgeom::SurfacePoint;
using cadgeom::Vec2;
using cadgeom::Vec3;

bool facetUnitNormal(const Surface& s, Vec2 uv, double sense, Vec3& n) {
  const Status st = s.normal(uv.x, uv.y, n);
  if ((st != Status::ok && st != Status::singular) || !(std::fabs(norm(n) - 1) < 1e-9)) return false;
  n = sense * n;
  return true;
}

bool facetAngle(const Surface& s, double sense, const Vec2 t[3], const Vec3 n[3], Vec3 g, int depth, double limit,
  long& budget, double& upper, double& lower) {
  double corner[3];
  for (int i = 0; i < 3; i++) corner[i] = std::acos(std::clamp(dot(g, n[i]), -1.0, 1.0));
  const double worst = std::max({corner[0], corner[1], corner[2]});
  lower = std::fmax(lower, worst);
  const Range ru{std::min({t[0].x, t[1].x, t[2].x}), std::max({t[0].x, t[1].x, t[2].x})};
  const Range rv{std::min({t[0].y, t[1].y, t[2].y}), std::max({t[0].y, t[1].y, t[2].y})};
  double d1[3], d2[3], bound = INFINITY;
  SurfacePoint q;
  if (s.derivBound(ru, rv, 1, d1) == Status::ok && s.derivBound(ru, rv, 2, d2) == Status::ok &&
    s.eval(0.5 * (ru.lo + ru.hi), 0.5 * (rv.lo + rv.hi), 1, q) == Status::ok) {
    const double nu = d2[0] * d1[1] + d1[0] * d2[1], nv = d2[1] * d1[1] + d1[0] * d2[2];
    const double least = norm(cross(q.du, q.dv)) - 0.5 * (nu * (ru.hi - ru.lo) + nv * (rv.hi - rv.lo));
    if (least > 0 && std::isfinite(nu) && std::isfinite(nv))
      for (int i = 0; i < 3; i++) {
        double reach = 0;
        for (int j = 0; j < 3; j++)
          reach = std::fmax(reach, nu * std::fabs(t[j].x - t[i].x) + nv * std::fabs(t[j].y - t[i].y));
        bound = std::fmin(bound, corner[i] + reach / least);
      }
  }
  // (Not split: within the limit, as deep as allowed, a corner already past it, the face's splits spent, or the
  // excess past what the splits left could halve away.)
  if (!(bound > limit) || depth == kAngleSplits || worst >= limit || budget <= 0 ||
    (std::isfinite(bound) && bound - worst > (limit - worst) * (1 << (kAngleSplits - depth)))) {
    if (!std::isfinite(bound)) return false;
    upper = std::fmax(upper, bound);
    return true;
  }
  budget--;
  const Vec2 m[3] = {0.5 * (t[0] + t[1]), 0.5 * (t[1] + t[2]), 0.5 * (t[2] + t[0])};
  Vec3 mn[3];
  for (int i = 0; i < 3; i++)
    if (!facetUnitNormal(s, m[i], sense, mn[i])) {
      if (!std::isfinite(bound)) return false;
      upper = std::fmax(upper, bound);
      return true;
    }
  const Vec2 pieces[4][3] = {{t[0], m[0], m[2]}, {m[0], t[1], m[1]}, {m[2], m[1], t[2]}, {m[0], m[1], m[2]}};
  const Vec3 normals[4][3] = {{n[0], mn[0], mn[2]}, {mn[0], n[1], mn[1]}, {mn[2], mn[1], n[2]},
    {mn[0], mn[1], mn[2]}};
  bool all = true;
  for (int k = 0; k < 4; k++)
    all = facetAngle(s, sense, pieces[k], normals[k], g, depth + 1, limit, budget, upper, lower) && all;
  return all;
}

} // namespace tesskerne
