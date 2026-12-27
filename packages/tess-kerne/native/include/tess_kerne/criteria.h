// What decides a face's mesh, behind one interface so the surfaces' lane can replace it in one file
// (native/src/criteria.cpp): mesh2d.h's SizeField (the metric in (u, v) and whether a triangle is good enough in 3D)
// plus the spacing the face's edges need for its triangles to be.
#pragma once

#include <algorithm>
#include <cmath>
#include <memory>
#include <vector>

#include "cad_geom/folds.h"
#include "cad_geom/interval.h"
#include "cad_geom/model.h"
#include "cad_geom/surface.h"
#include "tess_kerne/mesh2d.h"

namespace tesskerne {

/** A request's deflections, as cad-scene's profiles give them. */
struct Deflections {
  /** The largest distance between the mesh and the surface (or curve), in model units. */
  double linear = 0.1;
  /** The largest angle between the surface's normals at a triangle's corners (a curve's chord and tangent), radians. */
  double angular = 0.26;
  /**
   * The size metric's stretch, its long size over its short, at most this; 0: as the curvature has it. A face meshed
   * again at a capped stretch (PartOptions::retryStretch) has its criteria made with it.
   */
  double stretchCap = 0;
  /**
   * The longest a shipped triangle's edge may be, in model units (mm); 0: no limit. The size metric's principal sizes
   * are at most maxEdge / sqrt 2, since the mesher accepts an edge up to sqrt 2 in its metric; edges are sampled no
   * farther apart than maxEdge (EdgeOptions::maxSpacing). Callers give it as a fraction of partSize (cad-geom's
   * part_size.h).
   */
  double maxEdge = 0;
  /**
   * On a face narrower than the deflection, but a plane (SurfaceCriteria::setBoundaryLoops), the size metric's size in
   * 3D, every way, at most this times its width (not below the refinement floor); 0: not held. PartOptions::
   * retryNarrowSize, for a face retried far over its patch.
   */
  double narrowSize = 0;
  /**
   * The size metric's size in 3D, every way, at most this times the face's width (SurfaceCriteria::setBoundaryLoops;
   * not below the refinement floor), measured along the surface rather than straight across (across a seam, from
   * one use to the other, the width is the way round); on any face, a plane too; 0: not held.
   * PartOptions::elementaryWidthSize.
   */
  double widthSize = 0;
  /**
   * A triangle thinner than the refinement floor (its height across its longest edge), exempt from the angle between
   * its facet and its corners' normals (refining it would go below the floor), stays exempt only while its facet
   * tilts against each corner's normal by at most this times `angular`: past it, refused as any facet tilted past the
   * angle. A tilted facet adds area by 1 / cos of its tilt; bounding the thin ones keeps a face's mesh near its patch's
   * area, triangle by triangle. 0: exempt whatever its tilt.
   */
  double thinTilt = 2;
  /**
   * A triangle the deviation's sample or bound refuses (not a closed form's, which is exact) taken by the surface's
   * distance itself, by inversion at seven points (as near a pole), within the deflection: on a B-spline whose rows
   * bunch, the parametric deviation the sample and the bound measure is mostly along the surface, not off it, and
   * refining for it runs to the point cap. Not a triangle with a corner on a boundary point more than the deflection
   * off the surface (setBoundaryPoints), which keeps the strict test, nor one with the surface's normal at a foot
   * past the angle from its facet (a narrow ridge or groove its corners' normals don't see: the distance alone isn't
   * the shape). False: the strict test everywhere but near a pole.
   */
  bool byInversion = true;
};

/**
 * The refinement floor, max(the part's tolerance, 0.1 x the deflection): edges are sampled no finer than it and no span
 * whose chord is within it is split, whatever asks (EdgeMesh; the mesher told so, Domain2::frozen), a triangle whose
 * patch is no larger is accepted outright (SurfaceCriteria, SizeField::belowFloor), and the mesher's angle-only
 * refinement stops at it (mesh2d.h). Below it nothing a mesh shows changes, and refinement chases rounding.
 */
inline double refinementFloor(double partTolerance, double deflection) {
  return std::max(partTolerance, 0.1 * deflection);
}

/**
 * A facet (its corners' cross product) turned against a normal: past 90 degrees from it, however little. The
 * criteria refuse a facet so against any corner's normal (above the refinement floor; below it a pole's fans only);
 * PartMesher fails a face whose triangle is so against its corners' mean normal (PartOptions::failTurnedOver).
 */
inline bool facetAgainst(cadgeom::Vec3 facet, cadgeom::Vec3 normal) { return cadgeom::dot(facet, normal) < 0; }

/** How thin a triangle is for its output's facet not to show which way it faces (thinnerThanShipped), in float32
 * steps at its corners' distance from the output's origin. */
constexpr double kUnresolvedSteps = 4;

/**
 * Whether triangle p is too thin for its float32 output to show which way it faces: at most kUnresolvedSteps float32
 * steps high (twice its area over its longest side) at its corners' largest coordinate from `origin`. Such a facet
 * faces as its corners round. False for a triangle with no extent.
 */
inline bool thinnerThanShipped(const cadgeom::Vec3 p[3], const double origin[3]) {
  using cadgeom::norm;
  const double longest = std::max({norm(p[1] - p[0]), norm(p[2] - p[1]), norm(p[0] - p[2])});
  if (!(longest > 0)) return false;
  double reach = 0;
  for (int i = 0; i < 3; i++)
    reach = std::max({reach, std::fabs(p[i].x - origin[0]), std::fabs(p[i].y - origin[1]),
      std::fabs(p[i].z - origin[2])});
  return norm(cadgeom::cross(p[1] - p[0], p[2] - p[0])) / longest <= kUnresolvedSteps * reach * 0x1p-23;
}

/** The points along a face's boundary its width is measured at (SurfaceCriteria::setBoundaryLoops). */
constexpr int kWidthSamples = 128;

/** One face's criteria; the surface outlives it. */
/**
 * Why SurfaceCriteria refuses a triangle, its first check in accept()'s order that fails: the deviation by a closed
 * form (a sphere's, a cone's, a torus's), by sampling (its centroid and sides' middles at their barycentric (u, v)),
 * by the surface's derivative bounds over its (u, v) box, by inversion near a pole (deviationNearPole, the fallback
 * where both overstate); else a corner's normal against the facet's (normalFacet) or two corners' normals apart
 * (normalSpread), past the angle.
 */
enum class Refusal : uint8_t {
  none, deviationClosedForm, deviationSampled, deviationBounded, deviationNearPole, normalFacet, normalSpread
};
constexpr int kRefusalKinds = 7;

class SurfaceCriteria : public SizeField {
public:
  /**
   * The largest 3D span on this face's edges (EdgeMesh's faceSpacing): how narrow the triangles next to its boundary
   * must be for the deflections.
   */
  virtual double edgeSpacing() const = 0;
  /**
   * The graded grid's metric at p (bilinear between its nodes, without the point's own curvature): sqrt(det M), the
   * metric's area per unit area of (u, v). 0 where the criteria keep no grid.
   */
  virtual double gridDensity(cadgeom::Vec2 p) const {
    (void)p;
    return 0;
  }
  /**
   * The graded grid's metric at p (bilinear between its nodes, as gridDensity's); 0 where the criteria keep no grid.
   */
  virtual Metric2 gridMetric(cadgeom::Vec2 p) const {
    (void)p;
    return {0, 0, 0};
  }
  /**
   * A crease inside the face: the iso-line u = at (isoU) or v = at where its normal jumps; a point within `near` of it
   * in that coordinate (the face's (u, v) tolerance: a boundary point there is the loop's) is on it.
   */
  struct Crease {
    bool isoU;
    double at, near;
  };
  /** The face's creases, for the normals: a triangle's corner on one takes its normal from the triangle's side. */
  virtual void setCreases(std::vector<Crease> lines) = 0;
  /** A boundary point the output has: its (u, v), its own 3D point, and how far off the surface its model allows. */
  struct OwnPoint {
    cadgeom::Vec2 uv;
    cadgeom::Vec3 point;
    /** The largest of the part's tolerance, its edge's and at an edge's end its vertex's (as cad-oracle's judge). */
    double tolerance = 0;
  };
  /**
   * The boundary's own 3D points by their (u, v) (an edge's curve points, which its faces share and the mesh outputs):
   * a triangle is also refused as turned over when its facet with these at its corners where it has them, as the
   * output has it, faces against the mean of its corners' normals (the part's own check of its output, whatever their
   * tolerance). The other tests, the deviation and the normals' angles, stay judged on the surface's points, so a
   * boundary off its surface isn't refused for being where the model put it; but the deviation's limit is the
   * deflection less what the sag and a corner's distance from the surface together would put past the part's
   * deviation check (max(d, the face's tolerance)), where that distance is under it. Their tolerances are for
   * tiltedPastTolerance. None by default.
   */
  virtual void setBoundaryPoints(const std::vector<OwnPoint>& points) { (void)points; }
  /**
   * For the record only (FaceMesh::tiltedPastTolerance), never a refusal: the triangle's facet, with its corners as
   * cad-oracle's judge takes them (the boundary's own point where it lies off the surface past its tolerance,
   * setBoundaryPoints, else the surface's), past the angular deflection from a corner's normal, where a corner
   * lies off the surface past its tolerance; not a triangle thinner than the refinement floor (its side alone judged),
   * nor one within the face's tolerance of a pole or apex (as cad-oracle's judge). (Refinement can't mend such a
   * tilt: thinning the triangle along the boundary tilts it more.)
   */
  virtual bool tiltedPastTolerance(const cadgeom::Vec2 tri[3]) const { (void)tri; return false; }
  /**
   * Its memos of the surface's points and normals freed, each made again to the same bits when next asked: a part
   * holds every face's criteria through its rounds, and each face's memos (up to a million points each) add up.
   */
  virtual void dropMemos() const {}
  /**
   * Deflections::thinTilt's bound on (the default) or off for this face's later judgements (PartOptions::
   * thinTiltBudget); its memos dropped, verdicts made under the other setting not reused.
   */
  virtual void setThinTilt(bool on) { (void)on; }
  /** A boundary point in a loop's order: its (u, v), its own 3D point, whether a model edge's sample. */
  struct LoopPoint {
    cadgeom::Vec2 uv;
    cadgeom::Vec3 point;
    bool edge;
  };
  /**
   * The face's loops as the mesher has them (mesh2d.h's Domain2: the face on each loop's left), for its width: the
   * median, over kWidthSamples points spaced evenly by 3D length along the model edges' segments, of the 3D distance
   * across to the boundary, from each along the direction in (u, v) square to its segment in 3D, into the face, to
   * the first model edge's segment it meets (a cut's or pole line's are neither sources nor ends; a ray meeting none,
   * as across a period or into a pole, is infinitely wide). On a face narrower than the deflection, with
   * Deflections::narrowSize, the metric's size held to it (bug30014 #61091's #125217, a curved strip 0.01 mm wide,
   * its triangles fanned along its length 0.06 mm off it, the mesh's area 12 x the face's). Measured at the first
   * call only (PartMesher's, at the criteria's first meshing). None by default.
   */
  virtual void setBoundaryLoops(const std::vector<std::vector<LoopPoint>>& loops) { (void)loops; }
  /** The width setBoundaryLoops measured (INFINITY where none was, or no loop had a model edge's segment). */
  virtual double width() const { return INFINITY; }
  /**
   * Where the output's positions go as float32 minus this point (PartOptions::outputOrigin): the turned-over tests
   * judge each facet with its corners so rounded, as shipped, so refinement mends a facet the rounding alone turns.
   * None by default (in double).
   */
  virtual void setOutputOrigin(const double origin[3]) { (void)origin; }
  /**
   * Whether accept() has bounded every triangle's deviation from the surface it judged so far (by derivative bounds
   * or a distance function) rather than sampling it: false for the kinds it samples (extrusions, revolutions,
   * offsets) and wherever a bound wasn't available (near a cone's apex).
   */
  virtual bool bounded() const = 0;
  /**
   * The deviation half of accept() alone: the surface within `linear` of the triangle, its normals not judged. For a
   * fan at an apex-like pole (poles.h), where the normal's limit depends on the way to the point and no normal is
   * there to hold a triangle's to.
   */
  virtual bool acceptDeviation(const cadgeom::Vec2 tri[3]) const = 0;
  /**
   * accept() for a smooth pole's fan (poles.h): its facet held to the angle however thin (a thinner triangle's isn't,
   * only refused turned against a corner's normal: criteria.cpp's normalsRefusal).
   */
  virtual bool acceptFan(const cadgeom::Vec2 tri[3]) const = 0;
  /**
   * Why accept() (normals true; acceptFan(), fan true too) or acceptDeviation() refuses the triangle; Refusal::none
   * where it doesn't.
   */
  virtual Refusal refusal(const cadgeom::Vec2 tri[3], bool normals = true, bool fan = false) const = 0;
  /**
   * An upper bound on how far the flat triangle on the surface's points at its corners strays from the surface (a
   * sphere's or a distance function's closed form, else the derivative bounds over its (u, v) box, or with `pieces`
   * over its pieces, tighter and dearer, as accept() has them); false where there is none (the surface's kind
   * sampled, a bound failing, a corner not evaluated). For PartOptions::checkDeviation's check, which measures
   * only where this doesn't settle it.
   */
  virtual bool deviationBound(const cadgeom::Vec2 tri[3], double& out, bool pieces = true) const = 0;
  /**
   * Whether the triangle, accepted, is accepted only by inversion (Deflections::byInversion): the deviation's sample
   * or bound refuses it, away from a pole. For the count (FaceMesh::byInversion); false while invertedAny() is false.
   */
  virtual bool acceptedByInversion(const cadgeom::Vec2 tri[3]) const { (void)tri; return false; }
  /** Whether any triangle was accepted by inversion (Deflections::byInversion) so far. */
  virtual bool invertedAny() const { return false; }
  /** The surface's evaluations its inversions took so far (near a pole and Deflections::byInversion): for tests. */
  virtual size_t inversionSteps() const { return 0; }
  /**
   * The face's apex-like points other than its poles' (vanishingCorners with a spread past the angle): a triangle
   * with a corner within the face's tolerance of one isn't taken as turned as shipped by the part's flip and collapse
   * passes (part.cpp's turnedAsShipped; no normal there to judge a facet by), which would otherwise move the points
   * there. The criteria judge it as anywhere: the normals do turn past the angle across a triangle that spans enough
   * of the way round it, at any size. The part's facing check doesn't count a triangle turned only as shipped in the
   * pinch zone round one (FaceMesh::turnedInPinch).
   */
  virtual const std::vector<cadgeom::Vec3>& apexes() const {
    static const std::vector<cadgeom::Vec3> none;
    return none;
  }
  /**
   * The surface's normal at uv at the tolerance's scale (foldNormal, at the criteria's tolerance): in a fold narrower
   * than it, the fold's sides' normal; `folded` says so. The criteria accept a fold's sliver by it (thinner than the
   * refinement floor, a corner in a fold) where its normals would refuse it; PartMesher ships these at the vertices a
   * facet is against.
   */
  virtual cadgeom::Status scaleNormal(cadgeom::Vec2 uv, cadgeom::Vec3& n, bool& folded) const {
    (void)uv, (void)n;
    folded = false;
    return cadgeom::Status::unsupported;
  }
  // metric(p): the first fundamental form over h^2, h the 3D size the deflections allow there.
  // accept(tri): the surface within `linear` of the triangle at sampled points (its centroid, its edges' middles),
  // and the surface's normals at its corners within `angular` of one another and of the triangle's own normal.
};

/** cad-geom's foldNormal (folds.h), which the criteria take a fold's sliver by. */
using cadgeom::foldNormal;

/**
 * The crossings of the surface's breaks (its knots, its domain's ends) within the face's (u, v) box (`uv`, widened by
 * 1% of its size each way; at most 64 breaks each way, else none) where a partial all but vanishes without the
 * surface collapsing there (no pole or apex within `tol` of it): |S_u| or |S_v| under 1e-3 x its typical size, the
 * median of its magnitudes over a 5 x 5 grid inside the box. There the normal turns within a sliver of (u, v) round
 * the point and the curvature from the derivatives is 1 / that partial (bug29979_firetherm_12 #14259's B-spline,
 * |S_u| 3.5e-4 at its corner against 0.3 to 5 inside: its expected triangles 265 where 29 do, refinement chasing the
 * grid's sizes into the corner, its slivers there turned): the criteria's grid node nearest one takes a neighbour's
 * metric, as on a pole's line. Their (u, v) and 3D points, and the normals' spread round each (radians): the most
 * between the surface's normals a hundred-thousandth of the box from it, every way into the domain. Where that's past
 * the angle the point is apex-like (a fuselage tail's B-spline, its last two poles of the last row one: the normal's
 * limit there turns 90 degrees with the way to it): SurfaceCriteria::apexes.
 */
struct VanishingCorner {
  cadgeom::Vec2 uv;
  cadgeom::Vec3 point;
  double spread = 0;
};
std::vector<VanishingCorner> vanishingCorners(const cadgeom::Surface& s, cadgeom::Box2 uv, double tol);

/**
 * Face f's criteria, on its surface over `uv` (the box of its boundary in (u, v), for the bounds); null with
 * Status::unsupported where they can't be made.
 */
std::unique_ptr<SurfaceCriteria> makeCriteria(const cadgeom::Model& m, int f, const cadgeom::Surface& s,
  cadgeom::Box2 uv, const Deflections& d, cadgeom::Status& status);

} // namespace tesskerne
