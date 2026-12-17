// part_size.h's partSize on cad-brep's test models, against each part's box worked out from how the model is built
// (packages/cad-brep/test/models.ts): every one here is reached by a sample (a box's corners, a circle's quarter
// points, a sphere's poles), so the diagonal is exact. tess-kerne's tests cover the harder faces (seams, caps, bands
// on a torus, edges without ranges) on its own models.

#include <cad_geom/part_size.h>

#include <cmath>
#include <cstdio>

#include "brep_models.h"
#include "check.h"

using namespace cadgeom;

TEST_CASE("partSize: the diagonal of each test model's box") {
  // cube: (0, 0, 0) to (1, 1, 1). withVoid: (0, 0, 0) to (4, 4, 4), its void inside. seamCylinder: radius 2, z 0 to 5.
  // spheres: a whole unit sphere at the origin, a half one at (10, 0, 0), its equator out to x = 11. cone: its base
  // circle, radius 1 at z = 0, down to its apex at (0, 0, -1), and a surface item, a torus about the z axis of major
  // radius 1 and minor 3, out to 4 from the axis and 3 from its plane (its whole domain).
  const struct {
    const char* name;
    double size;
  } cases[] = {{"cube", std::sqrt(3.0)}, {"withVoid", std::sqrt(48.0)}, {"seamCylinder", std::sqrt(57.0)},
    {"spheres", std::sqrt(152.0)}, {"cone", std::sqrt(164.0)}};
  for (const auto& c : cases) {
    const fixtures::Model* f = fixtures::model(c.name);
    REQUIRE(f != nullptr);
    const Model m(f->data, f->size);
    REQUIRE(m.ok());
    const double got = partSize(m);
    if (!(std::fabs(got - c.size) <= 1e-9 * c.size))
      std::printf("  %s: partSize %.12g, expected %.12g\n", c.name, got, c.size);
    CHECK(std::fabs(got - c.size) <= 1e-9 * c.size);
  }
}
