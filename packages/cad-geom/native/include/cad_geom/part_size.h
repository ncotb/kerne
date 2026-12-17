// A part's size, the length tess-kerne's longest edge's limit is a fraction of (its Deflections::maxEdge;
// crit-longest-edge in packages/cad-scene/README.md): one definition, so tess-kerne's meshing and a target judging
// any backend's mesh by that limit (the module's cg_model_part_size) take the same size. An estimate, within about
// 10 % of the box of a mesh of the part either way on the corpus: a face's interior is sampled coarsely, from (u, v)
// ranges found without the mesher's placement of its boundary; for a limit that is itself a fraction picked by rule,
// agreeing matters, not exactness.
#pragma once

#include "model.h"

namespace cadgeom {

/**
 * The diagonal of the part's box: its vertices; each edge's curve at 9 points over its range (where it has none, its
 * vertices' parameters on the curve); and each face's surface on a 9 x 9 grid over its loops' (u, v) box (the box of
 * its coedges' p-curves at 9 points each over their ranges, or, for a coedge without both, of its edge's points'
 * nearest feet, found locally), over the surface's domain where the face has no loops. Where a face's loops wind round
 * a periodic direction and the other isn't periodic (a sphere's cap), its box reaches the domain's side the face lies
 * toward. The model's surface items (a geometric set's surfaces) count as faces without loops, over their surfaces'
 * domains. Faces on unbounded surfaces (planes, cylinders, cones, extrusions) are taken as bounded by their edges, and
 * add nothing without loops. The (u, v) box can reach past a trimmed face's own patch, which only makes the size a
 * little larger. Point items don't count. 0 for a part with none of these.
 */
double partSize(const Model& m);

} // namespace cadgeom
