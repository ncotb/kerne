// The crit-angle rule every backend's mesh is judged by, cad-oracle's mesh judge and tess-kerne's own measure alike:
// which triangles a face's angle takes, which it takes only where turned over, and which it leaves out and why. The
// rule's reasons and its alternatives are in cad-oracle's docs/dev-notes.md. It reads only the surface and the mesh as
// shipped, so every caller classes a mesh alike. Points here are relative to the part's origin, as a mesh ships them.
#pragma once

#include <cstdint>
#include <functional>
#include <vector>

#include "interval.h"
#include "surface.h"

namespace cadgeom {

/** How the rule takes a triangle's facet: the face's angle (`angle`), only where turned over (`thin`), or not. */
enum class FacetHold : uint8_t {
  angle,      ///< judged against the face's angle
  thin,       ///< thinner than the floor: counted only where turned over (past 90 degrees) beyond its rounding
  degenerate, ///< no area as shipped
  singular,   ///< a corner within the singular radius of a pole or an apex: judged by distance alone
  subFloor,   ///< every side within the floor
  nearFold,   ///< a corner within the floor of a fold
  foldSliver, ///< thin, with a corner within the floor of a narrow fold (a band no deeper than the face's tolerance)
  unresolved, ///< thin past what float32 resolves at the corners' magnitude, a corner not at a fan's end
  loose,      ///< thin, a fan's end off the surface (to its nearest point) by height x tan(angle) or more
};

/**
 * A triangle's corner: as shipped (the float32 position, minus the origin, in double) and whether it's at a fan's end
 * in the face's mesh (fanEnds: on its boundary, where an edge's sample may lie off the surface within its tolerance).
 */
struct FacetCorner {
  Vec3 shipped;
  bool boundary = false;
};

/**
 * Which of a face's n vertices are at a fan's end: around a vertex inside a closed fan the triangles' next corners
 * and previous corners are the same set, so their sum and XOR cancel; at a fan's end (the mesh's boundary, a seam's
 * copy) they don't. A vertex on a non-manifold or inconsistently wound fan reads as an end too. `corner(k)` is the
 * vertex (0 to n - 1) of the triangles' k-th corner, k < 3 x triangles.
 */
template <class Corner> std::vector<uint8_t> fanEnds(int64_t triangles, int n, Corner corner) {
  std::vector<int64_t> sum(n, 0);
  std::vector<uint32_t> bits(n, 0);
  for (int64_t t = 0; t < triangles; t++)
    for (int c = 0; c < 3; c++) {
      const int a = corner(3 * t + c), next = corner(3 * t + (c + 1) % 3), prev = corner(3 * t + (c + 2) % 3);
      sum[a] += next - prev, bits[a] ^= static_cast<uint32_t>(next) ^ static_cast<uint32_t>(prev);
    }
  std::vector<uint8_t> end(n);
  for (int v = 0; v < n; v++) end[v] = sum[v] != 0 || bits[v] != 0;
  return end;
}

/** The thin test's float32 margin: a facet within this many float32 steps of the corners' magnitude is unresolved. */
constexpr double kUnresolvedSteps = 4;

/**
 * The rule for one face (facetRule): the refinement floor, the face's angle, the radius round a pole or apex within
 * which a corner is singular, those points, the surface's folds and its narrow folds (3D polylines), all minus the
 * origin.
 */
struct FacetRule {
  double floor = 0, angle = 0, singularRadius = 0;
  std::vector<Vec3> singular;
  std::vector<std::vector<Vec3>> folds, narrowFolds;
  /**
   * How the rule takes the triangle with these corners, the first that applies in the enum's order after thin.
   * `off(i)` is corner i's distance from its nearest point on the surface (NaN where unknown: not loose), asked only
   * of a thin triangle's fan ends, and only with an angle.
   */
  FacetHold hold(const FacetCorner c[3], const std::function<double(int)>& off) const;
};

/**
 * The rule for a face of s, its (u, v) box ru x rv, the part's and the face's tolerances, the linear deflection and
 * the angle the mesh was made for (0 or NaN: none, no loose test), the part's origin. The floor is max(partTol,
 * deflection / 10), the singular radius max(faceTol, deflection / 100); `bspline` searches the box for folds
 * (foldLines, the narrow ones apart).
 */
FacetRule facetRule(const Surface& s, Range ru, Range rv, double partTol, double faceTol, double deflection,
  double angle, Vec3 origin, bool bspline);

/**
 * A bound on the error of n . N for the facet n of the shipped corners p (minus the origin) and a unit normal N: the
 * corners' float32 rounding (each within 2^-24 of its magnitude), the double arithmetic of the products and the
 * normal's own error (1e-9 of |n|). A thin facet is turned over only where n . N is below minus this.
 */
double facetRoundingBound(const Vec3 p[3], double nl);

} // namespace cadgeom
