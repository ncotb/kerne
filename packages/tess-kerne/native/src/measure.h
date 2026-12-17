// A facet's angle against its surface, bounded over the facet (PartMesher's measureFaces: the worst angle each face
// reports). Internal to tess-kerne.
#pragma once

#include <cad_geom/vec.h>
#include <cad_geom/surface.h>

namespace tesskerne {

/** Deepest facetAngle splits a triangle in (u, v): 4^3 pieces. */
constexpr int kAngleSplits = 3;

/** The surface's normal at uv, turned by `sense`, where it has a unit one (a pole's limit included). */
bool facetUnitNormal(const cadgeom::Surface& s, cadgeom::Vec2 uv, double sense, cadgeom::Vec3& n);

/**
 * Over the (u, v) triangle t (its corners' unit normals n, the surface's turned by `sense`), the angle between the unit
 * facet normal g and the surface's normal at each point of t: the corners' (and any split's) into `lower` (samples, a
 * lower bound), and where it can be bounded, an upper bound into `upper` (true). From any corner i a point x of the
 * triangle is reached in (u, v) within it, the normal turning at most |dN| <= |dn| / |n| (n = S_u x S_v; N's change is
 * dn's across N over |n|), |dn| <= |n_u| |du| + |n_v| |dv| with |n_u| <= |S_uu| |S_v| + |S_u| |S_uv| and |n_v| <=
 * |S_uv| |S_v| + |S_u| |S_vv| over the triangle's box (Surface::derivBound), and |n| at least its value at the box's
 * centre less the most it changes from there: the angle at x within the least over i of angle_i plus that turn's most
 * to a corner (the turn convex in x). Where that is past `limit` and splitting can bring it within (each split about
 * halves the turn), the triangle's four pieces at its sides' (u, v) midpoints, to kAngleSplits deep from `depth`,
 * `budget` the splits left (each takes one). False where some piece has no bound (its derivative bounds or normals
 * failing, or |n| not bounded away from 0: near a pole).
 */
bool facetAngle(const cadgeom::Surface& s, double sense, const cadgeom::Vec2 t[3], const cadgeom::Vec3 n[3],
  cadgeom::Vec3 g, int depth, double limit, long& budget, double& upper, double& lower);

} // namespace tesskerne
