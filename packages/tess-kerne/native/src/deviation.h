// A flat triangle's deviation from its surface at its barycentric lattice (part.cpp's deviationWithin). Internal to
// tess-kerne.
#pragma once

#include <cad_geom/surface.h>

#include <cstddef>

namespace tesskerne {

/** What latticeWithin did, for tests: local feet tried, global inversions run. */
struct LatticeCounts {
  size_t local = 0, global = 0;
};

/**
 * Whether the flat triangle p (its corners' (u, v) uv) is within `limit` of s at its barycentric lattice of order 4:
 * each lattice point is within where the surface at its lattice (u, v) is (an upper bound on its distance), else where
 * its local foot from there converged within (any point of the surface within the limit proves it), else where the
 * global inversion over s's domain (to `tol`) finds it within. False at the first point that isn't.
 */
inline bool latticeWithin(const cadgeom::Surface& s, const cadgeom::Vec3 p[3], const cadgeom::Vec2 uv[3], double limit,
  double tol, LatticeCounts* counts = nullptr) {
  const cadgeom::SurfaceDomain D = s.domain();
  for (int i = 0; i <= 4; i++)
    for (int j = 0; i + j <= 4; j++) {
      const double wa = i / 4.0, wb = j / 4.0, wc = (4 - i - j) / 4.0;
      const cadgeom::Vec3 x = wa * p[0] + wb * p[1] + wc * p[2];
      cadgeom::Vec2 q = wa * uv[0] + wb * uv[1] + wc * uv[2];
      cadgeom::SurfacePoint sp;
      if (s.eval(q.x, q.y, 0, sp) == cadgeom::Status::ok && norm(x - sp.p) <= limit) continue;
      if (counts) counts->local++;
      const cadgeom::LocalFoot lf = cadgeom::localFoot(s, x, q);
      if (lf.status == cadgeom::Status::ok && lf.distance <= limit) continue;
      if (counts) counts->global++;
      const cadgeom::SurfaceInversion inv = cadgeom::invertSurface(s, x, D.u, D.v, tol, &q, nullptr, true);
      if (inv.status != cadgeom::Status::ok || inv.distance > limit) return false;
    }
  return true;
}

} // namespace tesskerne
