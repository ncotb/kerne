#include "strip.h"

#include <algorithm>
#include <cmath>
#include <utility>

namespace tesskerne {

using namespace cadgeom;

double stripUnderTolerance(const cadgeom::Surface& s, const std::vector<BoundaryPoint>& bp,
  const std::vector<int32_t>& L, double tol, std::vector<int32_t>& tris) {
  const int n = static_cast<int>(L.size());
  std::vector<int> corners;
  for (int k = 0; k < n; k++) {
    const BoundaryPoint &p = bp[L[k]], &q = bp[L[(k + 1) % n]];
    if (p.kind != BoundaryPoint::edgeSample && p.kind != BoundaryPoint::pseudoSample) return NAN;
    // (The junction is the earlier edge's last sample.)
    if (p.edgeIndex != q.edgeIndex) corners.push_back(k);
  }
  if (corners.size() < 2 || corners.size() > kStripCorners || !(tol > 0)) return NAN;
  auto segDist = [](Vec3 p, Vec3 a, Vec3 b) {
    const Vec3 ab = b - a;
    const double l2 = dot(ab, ab), t = l2 > 0 ? std::fmax(0.0, std::fmin(1.0, dot(p - a, ab) / l2)) : 0.0;
    return norm(p - (a + t * ab));
  };
  double best = INFINITY;
  std::vector<int32_t> t;
  std::vector<std::pair<int, int>> rungs;
  for (size_t x = 0; x < corners.size(); x++)
    for (size_t y = x + 1; y < corners.size(); y++) {
      const int ca = corners[x], cb = corners[y], np = cb - ca + 1, nq = n - (cb - ca) + 1;
      if (np < 3 || nq < 3) continue;
      auto P = [&](int i) { return L[(ca + i) % n]; };
      auto Q = [&](int j) { return L[((ca - j) % n + n) % n]; };
      // Each side's points' spans of the other side joined to them (the ends' own points shared: none).
      std::vector<int> pLo(np, nq), pHi(np, -1), qLo(nq, np), qHi(nq, -1);
      auto link = [&](int i, int j) {
        pLo[i] = std::min(pLo[i], j), pHi[i] = std::max(pHi[i], j), qLo[j] = std::min(qLo[j], i),
          qHi[j] = std::max(qHi[j], i);
      };
      t.clear(), rungs.clear();
      t.insert(t.end(), {Q(1), P(0), P(1)});
      int i = 1, j = 1;
      link(i, j), rungs.push_back({i, j});
      double width = 0;
      // (A side's point once the zip has passed it: its distance to the other side's segments about its span.)
      auto widthOf = [&](bool ofP, int k) {
        const int lo = ofP ? pLo[k] : qLo[k], hi = ofP ? pHi[k] : qHi[k], m = ofP ? nq : np;
        const Vec3 p = bp[ofP ? P(k) : Q(k)].point;
        double w = INFINITY;
        for (int e = std::max(0, lo - 1); e <= std::min(m - 2, hi); e++)
          w = std::fmin(w, segDist(p, bp[ofP ? Q(e) : P(e)].point, bp[ofP ? Q(e + 1) : P(e + 1)].point));
        return w;
      };
      while ((i < np - 2 || j < nq - 2) && width <= tol && width < best) {
        const bool alongP = j >= nq - 2 || (i < np - 2 &&
          norm(bp[P(i + 1)].point - bp[Q(j)].point) <= norm(bp[P(i)].point - bp[Q(j + 1)].point));
        if (alongP) t.insert(t.end(), {P(i), P(i + 1), Q(j)}), width = std::fmax(width, widthOf(true, i)), i++;
        else t.insert(t.end(), {Q(j + 1), Q(j), P(i)}), width = std::fmax(width, widthOf(false, j)), j++;
        link(i, j), rungs.push_back({i, j});
      }
      if (!(width <= tol && width < best)) continue;
      width = std::fmax(width, std::fmax(widthOf(true, np - 2), widthOf(false, nq - 2)));
      if (!(width <= tol && width < best)) continue;
      t.insert(t.end(), {P(np - 2), P(np - 1), Q(nq - 2)});
      // The surface between: midway along each rung in (u, v), within tol of the rung.
      bool flat = true;
      for (size_t r = 0; r < rungs.size() && flat; r++) {
        const BoundaryPoint &a = bp[P(rungs[r].first)], &b = bp[Q(rungs[r].second)];
        cadgeom::SurfacePoint sp;
        const Vec2 mid = 0.5 * (a.uv + b.uv);
        flat = s.eval(mid.x, mid.y, 0, sp) == Status::ok && segDist(sp.p, a.point, b.point) <= tol;
      }
      if (!flat) continue;
      best = width, tris = t;
    }
  return std::isfinite(best) ? best : NAN;
}

} // namespace tesskerne
