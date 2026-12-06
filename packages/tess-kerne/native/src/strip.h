// A face narrower than the part's tolerance zipped between two sides of its loop (part.h's
// PartOptions::fanUnderTolerance; packages/tess-kerne/docs/dev-notes.md). Internal to tess-kerne.
#pragma once

#include <tess_kerne/edges.h>

#include <cad_geom/surface.h>

#include <cstddef>
#include <cstdint>
#include <vector>

namespace tesskerne {

/** A strip's corners: a loop of more isn't looked at (each pair is tried as its ends). */
constexpr size_t kStripCorners = 12;

/**
 * part.h's PartOptions::fanUnderTolerance's strip: the loop L (indices into bp) split at two of its corners (a junction
 * of two edges) into two sides, each from one corner to the other, zipped from one end to the other (each step the
 * shorter diagonal; an ear at each end), the triangles in the loop's sense, into `tris`. Its width: the farthest any
 * point of a side lies from the other, measured to the other side's segments its zip joins it to and their neighbours
 * (a side's nearest point elsewhere isn't looked for: a strip whose zip strays is no strip). Taken where that's within
 * tol and the surface midway along each rung in (u, v) lies within tol of the rung; of the corners' pairs, the one of
 * least width. Returns the width, NaN where no pair is taken. Corners past kStripCorners: none.
 */
double stripUnderTolerance(const cadgeom::Surface& s, const std::vector<BoundaryPoint>& bp,
  const std::vector<int32_t>& L, double tol, std::vector<int32_t>& tris);

} // namespace tesskerne
