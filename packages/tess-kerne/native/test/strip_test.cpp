// strip.h on test models whose widths follow from their geometry: a strip of the plane its own width, every point
// its boundary's, its area and its triangles' facing; one wider than the tolerance, and one whose sides lie within it
// but whose surface bulges between them, not taken; a side crossing the other, taken.
#include "../src/strip.h"

#include <tess_kerne/edges.h>

#include <cad_geom/tolerance.h>

#include <cmath>
#include <cstdio>
#include <memory>
#include <set>
#include <string>
#include <vector>

#include "brep_models.h"
#include "check.h"
#include "tess_models.h"

using namespace tesskerne;
using cadgeom::Vec3;

namespace {

cadgeom::Model load(const char* name) {
  if (const tessfixtures::Model* t = tessfixtures::model(name)) return cadgeom::Model(t->data, t->size);
  const fixtures::Model* f = fixtures::model(name);
  return cadgeom::Model(f ? f->data : nullptr, f ? f->size : 0);
}

/** Face 0's loop as EdgeMesh samples it (deflection d), measured as a strip under the part's tolerance. */
struct Measured {
  double width = NAN;
  std::vector<int32_t> tris;
  std::vector<BoundaryPoint> bp;
};
Measured measure(const char* name, double d) {
  Measured r;
  cadgeom::Model m = load(name);
  if (!m.ok()) return r;
  const cadgeom::Tolerances tols(m);
  cadgeom::Status st;
  std::unique_ptr<cadgeom::Surface> s = closedSurface(m, tols, 0, st);
  EdgeOptions eo;
  eo.deflection = d, eo.angle = 15 * M_PI / 180;
  EdgeMesh em(m, eo);
  const FaceBoundary fb = em.face(0);
  if (!s || fb.loops.size() != 1) return r;
  r.bp = fb.loops[0];
  std::vector<int32_t> L(r.bp.size());
  for (size_t k = 0; k < L.size(); k++) L[k] = static_cast<int32_t>(k);
  r.width = stripUnderTolerance(*s, r.bp, L, tols.part(), r.tris);
  return r;
}

} // namespace

TEST_CASE("a strip of the plane under the tolerance (planeStrip, 0.005 wide under 0.01; planeStripFine, its sides "
  "polylines of 30 and 37 spans): its width 0.005, its triangles every point of its loop's and no other, their area "
  "its 100 x 0.005, each facing the face's way (+z)") {
  for (const char* name : {"planeStrip", "planeStripFine"}) {
    const Measured r = measure(name, 0.1);
    const size_t n = r.bp.size();
    double area = 0;
    bool facing = true;
    std::set<int32_t> used(r.tris.begin(), r.tris.end());
    for (size_t t = 0; t + 2 < r.tris.size(); t += 3) {
      const Vec3 p = r.bp[r.tris[t]].point, q = r.bp[r.tris[t + 1]].point, s = r.bp[r.tris[t + 2]].point;
      const Vec3 nrm = cadgeom::cross(q - p, s - p);
      area += 0.5 * cadgeom::norm(nrm);
      facing = facing && nrm.z > 0;
    }
    const bool ok = std::fabs(r.width - 0.005) < 1e-12 && n >= 4 && r.tris.size() == 3 * (n - 2) &&
      used.size() == n && std::fabs(area - 0.5) < 1e-9 && facing;
    if (!ok)
      std::printf("  %s: width %.12g, %zu points, %zu triangles, %zu used, area %.12g, facing %d\n", name, r.width,
        n, r.tris.size() / 3, used.size(), area, facing);
    CHECK(ok);
    if (std::string(name) == "planeStripFine") CHECK(n >= 60);
  }
}

TEST_CASE("not strips: wider than the tolerance (planeStripWide, 0.05 under 0.02); sides within it whose surface "
  "bulges 0.8 between them (stripTaco); a strip whose far side crosses the near one in (u, v) (planeStripZig, 0.015 "
  "under 0.02): its width between half its amplitude and it") {
  const Measured wide = measure("planeStripWide", 0.1), taco = measure("stripTaco", 0.1);
  const Measured zig = measure("planeStripZig", 0.01);
  if (!std::isnan(wide.width) || !std::isnan(taco.width) || !(zig.width >= 0.0075 && zig.width <= 0.015 + 1e-12))
    std::printf("  wide %.9g, taco %.9g, zig %.9g\n", wide.width, taco.width, zig.width);
  CHECK(std::isnan(wide.width));
  CHECK(std::isnan(taco.width));
  CHECK(zig.width >= 0.0075 && zig.width <= 0.015 + 1e-12);
}
