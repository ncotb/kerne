// part.h on whole parts cut from real models (the cut('*.cbr') fixtures in models.ts, each a corpus file's faces
// round a defect: a cusp, a fold, a curl, a pole's run, a touch within a tolerance), checked as part_test.cpp checks
// its synthetic ones, by what a part's mesh must be, from the model alone. Apart from part_test.cpp so each binary
// stays well within the test runner's time limit under the sanitizers.

#include <cad_geom/predicates.h>
#include <algorithm>
#include "part_common.h"

/**
 * Pairs of a face's boundary segments of two different edges that lie on one line in (u, v) (orient2d exactly 0) and
 * overlap along it by more than a point: what repairTouches' crossing test can't see.
 */
static int collinearOverlaps(const FaceBoundary& fb) {
  int n = 0;
  for (size_t l = 0; l < fb.loops.size(); l++)
    for (size_t i = 0; i < fb.loops[l].size(); i++) {
      const auto& L = fb.loops[l];
      const BoundaryPoint &a = L[i], &b = L[(i + 1) % L.size()];
      if (b.edgeIndex < 0) continue;
      for (size_t k = l; k < fb.loops.size(); k++)
        for (size_t j = k == l ? i + 1 : 0; j < fb.loops[k].size(); j++) {
          const auto& M = fb.loops[k];
          const BoundaryPoint &c = M[j], &d = M[(j + 1) % M.size()];
          if (d.edgeIndex < 0 || d.edgeIndex == b.edgeIndex) continue;
          if (cadgeom::orient2d(a.uv, b.uv, c.uv) != 0 || cadgeom::orient2d(a.uv, b.uv, d.uv) != 0) continue;
          const Vec2 u = b.uv - a.uv;
          const double tc = cadgeom::dot(c.uv - a.uv, u), td = cadgeom::dot(d.uv - a.uv, u);
          n += std::min(cadgeom::dot(u, u), std::max(tc, td)) > std::max(0.0, std::min(tc, td));
        }
    }
  return n;
}
TEST_CASE("a cusp on a side of the domain (sideCusp): two edges' uses clamped onto u = 1, out to their vertex along "
  "one and back along the other, collinear and interleaving, within the tolerance in 3D: one laid beside the other "
  "inside the face, no collinear overlap left by repairTouches at the first sampling or after the rounds, the face "
  "meshed; so in a strip narrower than the tolerance (sideCuspNarrow), after the rounds; none laid outside the domain "
  "where the loop crosses itself (sideCuspShort, left failed); bug31251_Albatros #832 unhealed "
  "(albatrosCollinearSide), its uses past the tolerance in 3D, judged on the surface: meshed, its cusp off the side") {
  // (sideCusp's moved run: points whose 3D x is past 1, their (u, v) off the side, inside, where none was. Albatros's
  // two curves are 0.08 to 0.9 um apart under a tolerance of 1e-5 mm, collinear only through the clamping: judged by
  // their 3D points it was left with 40, 92 and 374 overlaps after the rounds, and failed.)
  for (double d : {0.1, 0.01, 0.002}) {
    for (const char* name : {"sideCusp", "sideCuspNarrow", "sideCuspShort"}) {
      const bool full = !std::strcmp(name, "sideCusp"), meshed = std::strcmp(name, "sideCuspShort") != 0;
      cadgeom::Model m = load(name);
      REQUIRE(m.ok());
      EdgeOptions eo;
      eo.deflection = d;
      EdgeMesh em(m, eo);
      const FaceBoundary fb = em.face(0);
      PartMesher pm(m, options(d, 0.26));
      const FaceMesh& fm = pm.face(0);
      const FaceBoundary last = pm.edges().face(0);
      int inside = 0, outside = 0;
      for (const FaceBoundary* b : {&fb, &last})
        for (const auto& L : b->loops)
          for (const BoundaryPoint& q : L) inside += q.point.x > 1 && q.uv.x < 1, outside += q.uv.x > 1;
      const int first = collinearOverlaps(fb), after = collinearOverlaps(last);
      const bool ok = (!full || first == 0) && (!meshed || (after == 0 && inside > 0)) && outside == 0 &&
        (fm.status == cadgeom::Status::ok) == meshed;
      if (!ok)
        std::printf("  %s d %g: overlaps %d then %d, %d inside, %d outside, status %d (%s)\n", name, d, first, after,
          inside, outside, static_cast<int>(fm.status), fm.cause.c_str());
      CHECK(ok);
    }
    // (Albatros's cusp on u = 1 for v in 2.58e-4 to 3.33e-4: judged on the surface, its moved points off the side.)
    cadgeom::Model a = load("albatrosCollinearSide");
    REQUIRE(a.ok());
    PartMesher pa(a, options(d, 0.26));
    const FaceBoundary al = pa.edges().face(0);
    int off = 0;
    for (const auto& L : al.loops)
      for (const BoundaryPoint& q : L) off += q.uv.y >= 2.5e-4 && q.uv.y <= 3.4e-4 && q.uv.x < 1;
    const int alOverlaps = collinearOverlaps(al);
    if (pa.face(0).status != cadgeom::Status::ok || alOverlaps || !off)
      std::printf("  albatrosCollinearSide d %g: status %d (%s), overlaps %d, %d off the side\n", d,
        static_cast<int>(pa.face(0).status), pa.face(0).cause.c_str(), alOverlaps, off);
    CHECK(pa.face(0).status == cadgeom::Status::ok);
    CHECK_EQ(alOverlaps, 0);
    CHECK(off > 0);
  }
}
TEST_CASE("cusps on a side looked for once per junction, not per pair (EdgeMesh::sideCuspLooks): on aquarium's ribbon "
  "split by the rounds (ribbonCut), its two sides collinear on u = 0 in some 1900 pairs over 9000 points, at most "
  "four passes x its junctions; sideCusp's one cusp looked at") {
  for (const char* name : {"sideCusp", "ribbonCut"}) {
    const bool ribbon = !std::strcmp(name, "ribbonCut");
    cadgeom::Model m = load(name);
    REQUIRE(m.ok());
    PartOptions o = options(0.01, 15 * M_PI / 180);
    o.fanUnderTolerance = false;
    PartMesher pm(m, o);
    (void)pm.face(0);
    const EdgeMesh& em = pm.edges();
    const uint64_t before = em.sideCuspLooks();
    const FaceBoundary fb = em.face(0);
    const uint64_t looks = em.sideCuspLooks() - before;
    uint64_t junctions = 0;
    for (const auto& L : fb.loops)
      for (size_t q = 0; q < L.size(); q++) junctions += L[q].edgeIndex != L[(q + 1) % L.size()].edgeIndex;
    const int pairs = collinearOverlaps(fb);
    if (looks > 4 * junctions || (ribbon ? pairs < 1000 : looks < 1))
      std::printf("  %s: %llu looks, %llu junctions, %d collinear pairs\n", name,
        static_cast<unsigned long long>(looks), static_cast<unsigned long long>(junctions), pairs);
    CHECK(looks <= 4 * junctions);
    if (ribbon) CHECK(pairs >= 1000);
    else CHECK(looks >= 1);
  }
}
/** The interior samples where an edge's polyline turns back past 90 degrees in 3D. */
static int turnsBack(const EdgeSamples& s) {
  int n = 0;
  for (size_t k = 1; k + 1 < s.points.size(); k++)
    n += cadgeom::dot(s.points[k] - s.points[k - 1], s.points[k + 1] - s.points[k]) < 0;
  return n;
}
TEST_CASE("an edge whose curve folds back on itself in 3D, a Z (foldedEdgePair, foldedEdgeCut): the fold's samples "
  "dropped where the chord bridging them is within the deflection, so neither face meshes the fold's pocket; a single "
  "turn back kept (pastEndPair)") {
  // (foldedEdgePair's shared polyline (0, 0), (0.6, 0), (0.4, 0.0002), (1, 0) on a plane: both turns go, the chord
  // 0.0002 from the fold; at d = 0.0001 kept.)
  cadgeom::Model m = load("foldedEdgePair");
  REQUIRE(m.ok());
  EdgeOptions eo;
  eo.deflection = 0.1;
  EdgeMesh em(m, eo);
  CHECK_EQ(em.edge(0).points.size(), 2u);
  eo.deflection = 0.0001;
  EdgeMesh fine(m, eo);
  CHECK_EQ(fine.edge(0).points.size(), 4u);
  {
    PartMesher pm(m, options(0.1, 0.26));
    for (int f = 0; f < 2; f++) CHECK(pm.face(f).status == cadgeom::Status::ok);
    CHECK(sharedEdges(m, pm, "foldedEdgePair") == 0);
    CHECK(overUsedSides(pm, 2) == 0);
  }
  // (pastEndPair: the curve's sample at 1.003 past the end vertex, a single turn back, kept: it crosses nothing, and
  // dropped, a split round would add it again.)
  {
    cadgeom::Model p = load("pastEndPair");
    REQUIRE(p.ok());
    eo.deflection = 0.1;
    EdgeMesh ep(p, eo);
    const EdgeSamples& s = ep.edge(0);
    CHECK_EQ(s.points.size(), 4u);
    CHECK_EQ(turnsBack(s), 1);
  }
  // (rpbp #2700's edge #22464, a B-spline: its samples 33 to 36 went forward, back and forward again, each face
  // filling the pocket with the same triangle, wound the other way.)
  cadgeom::Model c = load("foldedEdgeCut");
  REQUIRE(c.ok());
  for (double edgeAngle : {-1.0, 7.5 * M_PI / 180}) {
    PartOptions o = options(0.1, 15 * M_PI / 180);
    o.minAngle = 10 * M_PI / 180;
    o.edgeAngle = edgeAngle;
    PartMesher pm(c, o);
    for (int f = 0; f < c.faces(); f++) CHECK(pm.face(f).status == cadgeom::Status::ok);
    CHECK(sharedEdges(c, pm, "foldedEdgeCut") == 0);
    CHECK(overUsedSides(pm, c.faces()) == 0);
    int back = 0;
    for (int e = 0; e < pm.edges().edgeCount(); e++) back += turnsBack(pm.edges().edge(e));
    CHECK(back == 0);
  }
}
TEST_CASE("a curl (curlCut: a loop crossing itself in 3D, its curl inside the rest): meshed as its two loops with "
  "meshCurls, watertight, no side over-used, flagged; refused without") {
  for (bool on : {true, false})
    for (int v = 0; v < 4; v++) {
      const double d = v & 1 ? 0.02 : 0.1;
      cadgeom::Model m = load("curlCut");
      REQUIRE(m.ok());
      PartOptions o = options(d, 15 * M_PI / 180);
      o.minAngle = 10 * M_PI / 180;
      o.meshCurls = on;
      if (v & 2) o.edgeAngle = 7.5 * M_PI / 180, o.flipShape = true;
      PartMesher pm(m, o);
      const uint32_t* id = m.u32(CBR_FACE_ID);
      for (int f = 0; f < m.faces(); f++) {
        const FaceMesh& fm = pm.face(f);
        const bool curl = id[f] == 10152 || id[f] == 10172;
        if (fm.curled != (on && curl) || (fm.status == cadgeom::Status::ok) != (on || !curl))
          std::printf("  curlCut %s at %d: #%u status %d (%s), curled %d\n", on ? "on" : "off", v, id[f],
            static_cast<int>(fm.status), fm.cause.c_str(), fm.curled ? 1 : 0);
        CHECK(fm.curled == (on && curl));
        CHECK((fm.status == cadgeom::Status::ok) == (on || !curl));
        if (!on && curl) CHECK(fm.cause.find("crossing itself") != std::string::npos);
        // (The segment across its two samples, no edge's, frozen: no split asked of it, none dropped.)
        if (fm.curled) CHECK(fm.splitsDropped == 0);
      }
      CHECK(sharedEdges(m, pm, "curlCut") == 0);
      CHECK(overUsedSides(pm, m.faces()) == 0);
    }
}
TEST_CASE("a plane with a slit its loop runs out and back (slitCut), under the analysis target's longest edge (0.05 "
  "x the part's size) and none: every span of its edges a triangle's side, the slit's on both sides") {
  cadgeom::Model m = load("slitCut");
  REQUIRE(m.ok());
  for (double rel : {0.0, 0.05, 0.02}) {
    PartOptions o = options(0.1, 15 * M_PI / 180);
    o.minAngle = 10 * M_PI / 180;
    o.d.maxEdge = rel * partSize(m);
    PartMesher pm(m, o);
    CHECK(pm.face(0).status == cadgeom::Status::ok);
    if (sharedEdges(m, pm, "slitCut") != 0) std::printf("  slitCut at %g x the part's size\n", rel);
    CHECK(sharedEdges(m, pm, "slitCut") == 0);
  }
}
TEST_CASE("a face whose one loop lies within the part's tolerance of a pole (poleLoopsCut): its loop kept, fanned "
  "from its sample at the pole (fanUnderTolerance), watertight with its neighbours; failed without the fan") {
  for (bool on : {true, false}) {
    cadgeom::Model m = load("poleLoopsCut");
    REQUIRE(m.ok());
    PartOptions o = options(0.1, 15 * M_PI / 180);
    o.minAngle = 10 * M_PI / 180;
    o.fanUnderTolerance = on;
    PartMesher pm(m, o);
    const uint32_t* id = m.u32(CBR_FACE_ID);
    std::vector<Vec3> apexes;
    for (int f = 0; f < m.faces(); f++) {
      const FaceMesh& fm = pm.face(f);
      const bool pole = id[f] == 1311 || id[f] == 1312;
      if ((fm.status == cadgeom::Status::ok) != (on || !pole) || fm.fannedUnderTolerance != (on && pole))
        std::printf("  poleLoopsCut %s: #%u status %d (%s), fanned %d\n", on ? "on" : "off", id[f],
          static_cast<int>(fm.status), fm.cause.c_str(), fm.fannedUnderTolerance ? 1 : 0);
      CHECK((fm.status == cadgeom::Status::ok) == (on || !pole));
      CHECK(fm.fannedUnderTolerance == (on && pole));
      CHECK(pm.edges().face(f).loopAtPole == pole);
      if (!(on && pole) || fm.triangles.empty()) continue;
      // (Every triangle has the loop's sample at the pole, the vertex the two lines share, as a corner.)
      const Vec3 apex = fm.points[fm.triangles[0]];
      apexes.push_back(apex);
      for (size_t t = 0; t + 2 < fm.triangles.size(); t += 3) {
        bool has = false;
        for (int k = 0; k < 3; k++) has = has || norm(fm.points[fm.triangles[t + k]] - apex) == 0;
        CHECK(has);
      }
    }
    if (on) {
      CHECK(apexes.size() == 2 && norm(apexes[0] - apexes[1]) == 0);
      CHECK(sharedEdges(m, pm, "poleLoopsCut") == 0);
      CHECK(overUsedSides(pm, m.faces()) == 0);
    }
  }
}
TEST_CASE("a cut crossing an edge inside another face's pole ring (ringCut, ringCutB: a cylinder's whole circles "
  "through a sphere's pole, the cut's first crossing in the span the ring empties): made again outside every ring, "
  "each face meshed, watertight, no edge sample inside a ring") {
  for (const char* name : {"ringCut", "ringCutB"}) {
    cadgeom::Model m = load(name);
    REQUIRE(m.ok());
    PartMesher pm(m, options(0.1, 15 * M_PI / 180));
    const uint32_t* id = m.u32(CBR_FACE_ID);
    for (int f = 0; f < m.faces(); f++) {
      const FaceMesh& fm = pm.face(f);
      if (fm.status != cadgeom::Status::ok)
        std::printf("  %s: #%u status %d (%s)\n", name, id[f], static_cast<int>(fm.status), fm.cause.c_str());
      CHECK(fm.status == cadgeom::Status::ok);
    }
    CHECK(sharedEdges(m, pm, name) == 0);
    // (A ring's span is one chord to its pole, every face's fan and boundary alike: no sample inside it.)
    int rings = 0, inside = 0;
    for (int e = 0; e < pm.edges().edgeCount(); e++) {
      const EdgeSamples& s = pm.edges().edge(e);
      for (const cadgeom::Range& g : s.rings) {
        rings++;
        for (double t : s.t) inside += t > g.lo && t < g.hi;
      }
    }
    CHECK(rings > 0);
    CHECK_EQ(inside, 0);
  }
}
TEST_CASE("an edge across a closed B-spline's junction (junctionCut's row 17), split there by the builder: each half's "
  "range running as its sameSense says, sampled the short way round (10.6 mm), every face meshed, watertight") {
  cadgeom::Model m = load("junctionCut");
  REQUIRE(m.ok());
  PartMesher pm(m, options(0.1, 15 * M_PI / 180));
  double along = 0;
  for (int e = 0; e < m.edges(); e++) {
    const cadgeom::Range r = m.edgeRange(e);
    if (!std::isnan(r.lo) && !std::isnan(r.hi)) CHECK(m.edgeSameSense(e) ? r.hi > r.lo : r.hi < r.lo);
    // (The halves: row 17 and the last row, the junction their shared vertex.)
    if (e != 17 && e != m.edges() - 1) continue;
    const std::vector<Vec3>& p = pm.edges().edge(e).points;
    for (size_t i = 1; i < p.size(); i++) along += norm(p[i] - p[i - 1]);
  }
  CHECK(along > 10.5);
  CHECK(along < 10.7);
  for (int f = 0; f < m.faces(); f++) CHECK(pm.face(f).status == cadgeom::Status::ok);
  CHECK(sharedEdges(m, pm, "junctionCut") == 0);
}
TEST_CASE("a loop down a seam edge to a sphere's pole and back up it (poleSeam: the two uses between other coedges; "
  "poleSeamB: where the loop closes), the pole's u on one use -2.4e-16: a whole period along the pole between them, "
  "each hemisphere meshed, its area 2 pi r^2 less its chords', watertight") {
  for (const char* name : {"poleSeam", "poleSeamB"}) {
    cadgeom::Model m = load(name);
    REQUIRE(m.ok());
    REQUIRE(m.faces() == 2);
    PartMesher pm(m, options(0.1, 15 * M_PI / 180));
    const uint32_t* id = m.u32(CBR_FACE_ID);
    for (int f = 0; f < m.faces(); f++) {
      const FaceMesh& fm = pm.face(f);
      if (fm.status != cadgeom::Status::ok)
        std::printf("  %s: #%u status %d (%s)\n", name, id[f], static_cast<int>(fm.status), fm.cause.c_str());
      CHECK(fm.status == cadgeom::Status::ok);
      const double r = id[f] == 2765 ? 10 : id[f] == 2792 ? 9 : id[f] == 1588 ? 59 : 60, want = 2 * M_PI * r * r;
      double area = 0;
      for (size_t t = 0; t + 2 < fm.triangles.size(); t += 3) {
        const Vec3 a = fm.points[fm.triangles[t]], b = fm.points[fm.triangles[t + 1]];
        area += 0.5 * norm(cadgeom::cross(b - a, fm.points[fm.triangles[t + 2]] - a));
      }
      // (Chords inside the sphere: under its area, by at most about the deflection over the radius.)
      if (!(area < want && area > want * (1 - 2.5 * 0.1 / r)))
        std::printf("  %s: #%u area %.9g want %.9g\n", name, id[f], area, want);
      CHECK(area < want);
      CHECK(area > want * (1 - 2.5 * 0.1 / r));
    }
    CHECK(sharedEdges(m, pm, name) == 0);
  }
}
TEST_CASE("an edge ending just past a sphere's pole where the loop's next edge starts, at the end of the pole's run "
  "(poleVertex): that edge's nearest approach, the vertex, keeps the pole's ring inside it; every face meshed, "
  "watertight") {
  cadgeom::Model m = load("poleVertex");
  REQUIRE(m.ok());
  PartMesher pm(m, options(0.1, 15 * M_PI / 180));
  const uint32_t* id = m.u32(CBR_FACE_ID);
  for (int f = 0; f < m.faces(); f++) {
    const FaceMesh& fm = pm.face(f);
    if (fm.status != cadgeom::Status::ok)
      std::printf("  poleVertex: #%u status %d (%s)\n", id[f], static_cast<int>(fm.status), fm.cause.c_str());
    CHECK(fm.status == cadgeom::Status::ok);
  }
  CHECK(sharedEdges(m, pm, "poleVertex") == 0);
}
/**
 * sharedEdges at shipped positions (float32 less `origin`: two points that ship as one are one). Each edge's samples
 * in each face that meshed, the consecutive ones that aren't one point joined by a triangle's side; the faces with an
 * edge failing, counted. A scan of each face's points per sample: for small fixtures only.
 */
static int sharedEdgesShipped(const cadgeom::Model& m, const PartMesher& pm, const char* what, const Vec3& origin) {
  auto one = [&](const Vec3& a, const Vec3& b) { return shipsAsOne(a, b, origin); };
  int bad = 0;
  for (auto& [e, fs] : edgeFaces(m)) {
    const EdgeSamples& s = pm.edges().edge(e);
    for (int f : fs) {
      const FaceMesh& fm = pm.face(f);
      if (fm.status != cadgeom::Status::ok) continue;
      std::set<std::pair<int, int>> sides;
      for (size_t t = 0; t + 2 < fm.triangles.size(); t += 3)
        for (int k = 0; k < 3; k++) {
          const int a = fm.triangles[t + k], b = fm.triangles[t + (k + 1) % 3];
          sides.insert({std::min(a, b), std::max(a, b)});
        }
      std::vector<std::vector<int>> at(s.points.size());
      for (size_t i = 0; i < s.points.size(); i++)
        for (size_t j = 0; j < fm.points.size(); j++)
          if (one(s.points[i], fm.points[j])) at[i].push_back(static_cast<int>(j));
      int missing = 0, unjoined = 0;
      for (size_t i = 0; i < s.points.size(); i++) {
        if (at[i].empty()) {
          missing++;
          continue;
        }
        if (i + 1 >= s.points.size() || one(s.points[i], s.points[i + 1]) || at[i + 1].empty()) continue;
        bool joined = false;
        for (int a : at[i])
          for (int b : at[i + 1]) joined = joined || sides.count({std::min(a, b), std::max(a, b)});
        if (!joined) unjoined++;
      }
      if (missing || unjoined) {
        std::printf("  %s: edge %d in face %d: %d samples missing, %d spans no triangle's side (shipped)\n", what, e,
          f, missing, unjoined);
        bad++;
      }
    }
  }
  return bad;
}
TEST_CASE("a pole's run of loop points at several points in 3D (poleRunFtc: B-spline rows collapsed to a point, "
  "micro-edges into it; poleRunTori: apex rows, two edges' samples 5e-5 mm apart at one (u, v), Far 5.4e4 mm off, "
  "Turned so two differ in z alone, Half at half size; poleRunSphere): "
  "each face meshed, with an output origin (the model's box centre) and without (0), every point its neighbours have "
  "there its own as shipped (float32 less the origin), watertight so, no triangle of zero area as shipped") {
  // (exact: no two of a run's samples ship as one, so watertight by exact position too, each pole an edge sample's
  // own numbers. The tori's apexes have two samples of different edges 8.5e-6 mm apart at 255 mm: apart as shipped
  // about the box centre, so each a point of the face.)
  struct Case {
    const char* name;
    std::vector<uint32_t> faces;
    bool exact, rows;
  };
  const Case cases[] = {{"poleRunFtc", {843866, 843873, 843909, 843971}, true, true},
    {"poleRunTori", {1078955}, false, false}, {"poleRunToriFar", {1078955}, false, false},
    {"poleRunToriTurned", {1078955}, false, false}, {"poleRunToriHalf", {1078955}, false, false},
    {"poleRunSphere", {1063635}, true, false}};
  for (const auto& [name, faces, exact, rows] : cases)
  for (const bool centred : {true, false}) {
    cadgeom::Model m = load(name);
    REQUIRE(m.ok());
    PartOptions o = options(0.1, 15 * M_PI / 180);
    o.edgeAngle = 7.5 * M_PI / 180;
    // (The output's origin as a part's is, near its middle: the box centre of the model's vertices.)
    Vec3 origin{0, 0, 0};
    if (centred) {
      Vec3 lo{INFINITY, INFINITY, INFINITY}, hi{-INFINITY, -INFINITY, -INFINITY};
      const double* vp = m.f64(CBR_VERTEX_POINT);
      for (int v = 0; v < m.vertices(); v++)
        lo = {std::fmin(lo.x, vp[3 * v]), std::fmin(lo.y, vp[3 * v + 1]), std::fmin(lo.z, vp[3 * v + 2])},
        hi = {std::fmax(hi.x, vp[3 * v]), std::fmax(hi.y, vp[3 * v + 1]), std::fmax(hi.z, vp[3 * v + 2])};
      origin = {0.5 * (lo.x + hi.x), 0.5 * (lo.y + hi.y), 0.5 * (lo.z + hi.z)};
      o.outputOrigin[0] = origin.x, o.outputOrigin[1] = origin.y, o.outputOrigin[2] = origin.z;
    }
    PartMesher pm(m, o);
    const uint32_t* id = m.u32(CBR_FACE_ID);
    int found = 0;
    for (int f = 0; f < m.faces(); f++) {
      if (std::find(faces.begin(), faces.end(), id[f]) == faces.end()) continue;
      found++;
      const FaceMesh& fm = pm.face(f);
      if (fm.status != cadgeom::Status::ok)
        std::printf("  %s: #%u status %d (%s)\n", name, id[f], static_cast<int>(fm.status), fm.cause.c_str());
      CHECK(fm.status == cadgeom::Status::ok);
      // (Zero area as shipped: two corners one point as shipped, or the three on one line in double.)
      int flat = 0;
      for (size_t t = 0; t + 2 < fm.triangles.size(); t += 3) {
        const Vec3 &a = fm.points[fm.triangles[t]], &b = fm.points[fm.triangles[t + 1]],
          &c = fm.points[fm.triangles[t + 2]];
        auto same = [&](const Vec3& p, const Vec3& q) { return shipsAsOne(p, q, origin); };
        if (same(a, b) || same(b, c) || same(c, a) || !(norm(cadgeom::cross(b - a, c - a)) > 0)) flat++;
      }
      if (flat) std::printf("  %s: #%u %d triangles of zero area\n", name, id[f], flat);
      CHECK_EQ(flat, 0);
      // (Consistently wound: no directed side used twice, so the fan's closing triangles turn as their fan does.)
      std::set<std::pair<int32_t, int32_t>> directed;
      int twice = 0;
      for (size_t t = 0; t + 2 < fm.triangles.size(); t += 3)
        for (int k = 0; k < 3; k++)
          if (!directed.insert({fm.triangles[t + k], fm.triangles[t + (k + 1) % 3]}).second) twice++;
      if (twice) std::printf("  %s: #%u %d directed sides used twice\n", name, id[f], twice);
      CHECK_EQ(twice, 0);
      // A side of the surface's domain collapsed to one point (a B-spline's row, found by evaluating the surface
      // along each side; the ftc faces', each reaching its row): that point a point of the face, the fan's pole the
      // surface's own, not a sample beside it.
      if (!rows) continue;
      cadgeom::Status st;
      auto sf = cadgeom::makeSurface(m, m.faceSurface(f), st);
      REQUIRE(sf);
      const cadgeom::SurfaceDomain D = sf->domain();
      for (int side = 0; side < 4; side++) {
        Vec3 q[5];
        bool ok = true;
        for (int k = 0; k < 5; k++) {
          const double w = k / 4.0;
          const double u = side < 2 ? (side ? D.u.hi : D.u.lo) : D.u.lo + w * (D.u.hi - D.u.lo);
          const double v = side < 2 ? D.v.lo + w * (D.v.hi - D.v.lo) : (side == 3 ? D.v.hi : D.v.lo);
          cadgeom::SurfacePoint sp;
          ok = ok && sf->eval(u, v, 0, sp) == cadgeom::Status::ok;
          q[k] = sp.p;
        }
        double spread = 0;
        for (int k = 1; k < 5; k++) spread = std::max(spread, norm(q[k] - q[0]));
        if (!ok || spread > 1e-9) continue;
        double nearest = INFINITY;
        for (const Vec3& p : fm.points) nearest = std::min(nearest, norm(p - q[0]));
        if (!(nearest <= 1e-9)) std::printf("  %s: #%u collapsed side %d's point %.3g from the mesh\n", name, id[f],
          side, nearest);
        CHECK(nearest <= 1e-9);
      }
    }
    CHECK_EQ(found, static_cast<int>(faces.size()));
    CHECK(sharedEdgesShipped(m, pm, name, origin) == 0);
    if (exact) CHECK(sharedEdges(m, pm, name) == 0);
  }
}
TEST_CASE("a sphere's pole run with an edge sample 0.12 mm from the pole, within the part's uncertainty (0.2) of it "
  "(poleRunSphere #1063635): the fan's pole the sphere's own, that sample a point of the face too") {
  cadgeom::Model m = load("poleRunSphere");
  REQUIRE(m.ok());
  PartOptions o = options(0.1, 15 * M_PI / 180);
  o.edgeAngle = 7.5 * M_PI / 180;
  PartMesher pm(m, o);
  const uint32_t* id = m.u32(CBR_FACE_ID);
  int f = -1;
  for (int k = 0; k < m.faces(); k++) if (id[k] == 1063635) f = k;
  REQUIRE(f >= 0);
  const FaceMesh& fm = pm.face(f);
  REQUIRE(fm.status == cadgeom::Status::ok);
  // The sphere's south pole: its centre less its radius (10) along its axis (z), as the file gives them; the sample
  // beside it, edge #563685's, 0.1228 mm off along y.
  const Vec3 pole{58.3908365114008, 480.351963503235, 186.504525381638 - 10};
  double nearest = INFINITY;
  int beside = 0;
  for (const Vec3& p : fm.points) {
    nearest = std::min(nearest, norm(p - pole));
    if (norm(p - pole) > 0.1 && norm(p - pole) < 0.13) beside++;
  }
  CHECK(nearest <= 1e-9);
  CHECK(beside > 0);
}
TEST_CASE("a loop turning straight back along one line in (u, v) (spikeCut): its point on its next-but-one segment "
  "moved off the line, the face meshed, watertight with its neighbour") {
  cadgeom::Model m = load("spikeCut");
  REQUIRE(m.ok());
  PartOptions o = options(0.1, 7.5 * M_PI / 180);
  o.minAngle = 10 * M_PI / 180;
  PartMesher pm(m, o);
  const uint32_t* id = m.u32(CBR_FACE_ID);
  for (int f = 0; f < m.faces(); f++) {
    const FaceMesh& fm = pm.face(f);
    // (No loop point left on one line with its neighbours, its segments there running back over each other.)
    int spikes = 0;
    for (const auto& L : pm.edges().face(f).loops)
      for (size_t i = 0; i < L.size(); i++) {
        const Vec2 a = L[(i + L.size() - 1) % L.size()].uv, v = L[i].uv, c = L[(i + 1) % L.size()].uv;
        spikes += cadgeom::orient2d(a, v, c) == 0 && cadgeom::dot(v - a, c - v) < 0;
      }
    if (fm.status != cadgeom::Status::ok || spikes)
      std::printf("  spikeCut: #%u status %d (%s), spikes %d, repaired %d, turned %d\n", id[f],
        static_cast<int>(fm.status), fm.cause.c_str(), spikes, fm.foldsRepaired, fm.defectTurned);
    CHECK(fm.status == cadgeom::Status::ok);
    CHECK_EQ(spikes, 0);
    // (#18168's tight p-curves cross where the edges' looser fits lay apart: its uses fitted again so,
    // EdgeMesh::loosen.)
    if (fm.loosened != (id[f] == 18168)) std::printf("  spikeCut: #%u loosened %d\n", id[f], fm.loosened ? 1 : 0);
    CHECK(fm.loosened == (id[f] == 18168));
    // (Each face's sliver between the spike's two runs, its corners the edges' samples, is in 3D the other's
    // reversed: #18168's faces against its surface, and the side across it is used by both faces twice, the one
    // side used more than twice and each of its two ways more than once.)
    CHECK_EQ(fm.defectTurned, id[f] == 18168 ? 1 : 0);
  }
  CHECK(sharedEdges(m, pm, "spikeCut") == 0);
  CHECK_EQ(overUsedSides(pm, m.faces()), 3);
}
TEST_CASE("slivers whose sides cross in (u, v) within the tolerance in 3D (pinchCut): a run moved beside the other "
  "side by its 3D feet on it, each point's surface within the tolerance of its point, the faces meshed") {
  // (The feet in (u, v) put a run's points along the length, a unit of u spanning it: their surface past the
  // tolerance, no run moved, the faces failed.)
  cadgeom::Model m = load("pinchCut");
  REQUIRE(m.ok());
  PartMesher pm(m, options(0.1, 15 * M_PI / 180));
  const uint32_t* id = m.u32(CBR_FACE_ID);
  const cadgeom::Tolerances tols(m);
  REQUIRE(m.faces() == 2);
  std::set<int> leftOut;
  for (int f = 0; f < m.faces(); f++) {
    const FaceMesh& fm = pm.face(f);
    cadgeom::Status st;
    auto s = cadgeom::makeSurface(m, m.faceSurface(f), st);
    REQUIRE(s);
    // (Independently: no two of a loop's segments crossing in (u, v), and every point's surface within its tolerance
    // of its 3D point, the larger of the face's and its edge's: a vertex's foot is its own, #1039840's start of
    // #509668 0.243 off under that edge's 0.291.)
    int crossings = 0, off = 0;
    for (const auto& L : pm.edges().face(f).loops) {
      const size_t n = L.size();
      for (size_t i = 0; i < n; i++) {
        cadgeom::SurfacePoint q;
        const double within = std::max(tols.face(f), L[i].edgeIndex >= 0 && L[i].edgeIndex < m.edges() ?
          tols.edge(L[i].edgeIndex) : 0.0);
        off += s->eval(L[i].uv.x, L[i].uv.y, 0, q) != cadgeom::Status::ok ||
          !(cadgeom::norm(q.p - L[i].point) <= within);
        for (size_t j = i + 2; j < n; j++) {
          if (i == 0 && j == n - 1) continue;
          const Vec2 a = L[i].uv, b = L[(i + 1) % n].uv, c = L[j].uv, d = L[(j + 1) % n].uv;
          const double o1 = cadgeom::orient2d(a, b, c), o2 = cadgeom::orient2d(a, b, d);
          const double o3 = cadgeom::orient2d(c, d, a), o4 = cadgeom::orient2d(c, d, b);
          crossings += ((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) && ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0));
        }
      }
    }
    if (fm.status != cadgeom::Status::ok || crossings || off)
      std::printf("  pinchCut: #%u status %d (%s), crossings %d, off %d\n", id[f], static_cast<int>(fm.status),
        fm.cause.c_str(), crossings, off);
    CHECK(fm.status == cadgeom::Status::ok);
    CHECK_EQ(crossings, 0);
    CHECK_EQ(off, 0);
    // (#1039871 twisted mid-length: its triangles there turned, as the model has it, past the limits; #1039840's
    // pinch none, its sides one curve by the tolerance where they cross, uncrossed.)
    CHECK(fm.defectPastLimits == (id[f] == 1039871));
    CHECK((fm.defectTurned > 0) == (id[f] == 1039871));
    // (Each face's short end edge lies wholly at the pole, its use left out, the jump filled along the pole line:
    // found as the face's one edge with no sample in its boundary.)
    CHECK(pm.edges().face(f).droppedPoleUses);
    std::set<int> in;
    for (const auto& L : pm.edges().face(f).loops)
      for (const BoundaryPoint& P : L)
        if (P.kind == BoundaryPoint::edgeSample) in.insert(P.edgeIndex);
    int out = 0;
    for (int i = 0; i < m.loopCount(m.faceFirstLoop(f)); i++) {
      const int e = m.coedgeEdge(m.loopFirst(m.faceFirstLoop(f)) + i);
      if (!in.count(e)) out++, leftOut.insert(e);
    }
    CHECK_EQ(out, 1);
  }
  // (Watertight but for those.)
  CHECK(sharedEdges(m, pm, "pinchCut", leftOut) == 0);
}
TEST_CASE("a touch within its edges' tolerance, past its face's far tighter one (looseEdgesCut): uncrossed within "
  "the larger, the face meshed with no triangle turned") {
  // (Within the face's tolerance alone the touch stays, and its triangles there turn.)
  cadgeom::Model m = load("looseEdgesCut");
  REQUIRE(m.ok());
  REQUIRE(m.faces() == 1);
  const cadgeom::Tolerances tols(m);
  double loosest = 0;
  for (int e = 0; e < m.edges(); e++) loosest = std::max(loosest, tols.edge(e));
  CHECK(tols.face(0) * 1e3 < loosest);
  PartMesher pm(m, options(0.1, 15 * M_PI / 180));
  const FaceMesh& fm = pm.face(0);
  if (fm.status != cadgeom::Status::ok || fm.defectTurned)
    std::printf("  looseEdgesCut: status %d (%s), turned %d\n", static_cast<int>(fm.status), fm.cause.c_str(),
      fm.defectTurned);
  CHECK(fm.status == cadgeom::Status::ok);
  CHECK_EQ(fm.defectTurned, 0);
  CHECK(sharedEdges(m, pm, "looseEdgesCut") == 0);
}
TEST_CASE("touches only one edge's tolerance covers (oneLooseEdgeCut): uncrossed within it whichever of the two "
  "uses it is, the face meshed with few triangles turned") {
  // (Its curves meet in 3D: some triangles turn whatever the repair, 27; within B's edge's tolerance alone, 42.)
  cadgeom::Model m = load("oneLooseEdgeCut");
  REQUIRE(m.ok());
  PartMesher pm(m, options(0.1, 15 * M_PI / 180));
  const FaceMesh& fm = pm.face(0);
  if (fm.status != cadgeom::Status::ok || fm.defectTurned > 30)
    std::printf("  oneLooseEdgeCut: status %d (%s), turned %d\n", static_cast<int>(fm.status), fm.cause.c_str(),
      fm.defectTurned);
  CHECK(fm.status == cadgeom::Status::ok);
  CHECK(fm.defectTurned <= 30);
}
TEST_CASE("pinchCut's #1039840 at a deflection of 0.0025: its first boundary's touches uncrossed within either "
  "edge's tolerance, one crossing left") {
  // (One long edge's tolerance 0.291 against the face's and the other edges' 0.2: with only the first use's edge
  // counted, a touch where that edge is the second use stays, two crossings left.)
  cadgeom::Model m = load("pinchCut");
  REQUIRE(m.ok());
  EdgeOptions eo;
  eo.deflection = 0.0025;
  EdgeMesh em(m, eo);
  int f = 0;
  while (f < m.faces() && m.u32(CBR_FACE_ID)[f] != 1039840) f++;
  REQUIRE(f < m.faces());
  const FaceBoundary fb = em.face(f);
  int crossings = 0;
  for (const auto& L : fb.loops)
    for (size_t i = 0; i < L.size(); i++)
      for (size_t j = i + 2; j < L.size(); j++) {
        if (i == 0 && j + 1 == L.size()) continue;
        const Vec2 a = L[i].uv, b = L[(i + 1) % L.size()].uv, c = L[j].uv, d = L[(j + 1) % L.size()].uv;
        const double o1 = cadgeom::orient2d(a, b, c), o2 = cadgeom::orient2d(a, b, d);
        const double o3 = cadgeom::orient2d(c, d, a), o4 = cadgeom::orient2d(c, d, b);
        crossings += ((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) && ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0));
      }
  if (crossings > 1) std::printf("  pinchCut at 0.0025: #1039840 crossings %d, repaired %d\n", crossings,
    fb.foldsRepaired);
  CHECK(crossings <= 1);
}
TEST_CASE("a curve coming into its vertex past its neighbour by more than the part's tolerance but within the "
  "neighbour's, measured to its curve, not its chords (junctionCuspCut; junctionCuspReversed, the neighbour first): "
  "the sample dropped, the face meshed") {
  for (const char* name : {"junctionCuspCut", "junctionCuspReversed"}) {
    cadgeom::Model m = load(name);
    REQUIRE(m.ok());
    PartMesher pm(m, options(0.1, 15 * M_PI / 180));
    const FaceMesh& fm = pm.face(0);
    int crossings = 0;
    for (const auto& L : pm.edges().face(0).loops)
      for (size_t i = 0; i < L.size(); i++)
        for (size_t j = i + 2; j < L.size(); j++) {
          if (i == 0 && j + 1 == L.size()) continue;
          const Vec2 a = L[i].uv, b = L[(i + 1) % L.size()].uv, c = L[j].uv, d = L[(j + 1) % L.size()].uv;
          const double o1 = cadgeom::orient2d(a, b, c), o2 = cadgeom::orient2d(a, b, d);
          const double o3 = cadgeom::orient2d(c, d, a), o4 = cadgeom::orient2d(c, d, b);
          crossings += ((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) && ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0));
        }
    if (fm.status != cadgeom::Status::ok || crossings || fm.defectTurned)
      std::printf("  %s: status %d (%s), crossings %d, turned %d\n", name, static_cast<int>(fm.status),
        fm.cause.c_str(), crossings, fm.defectTurned);
    CHECK(fm.status == cadgeom::Status::ok);
    CHECK_EQ(crossings, 0);
    CHECK_EQ(fm.defectTurned, 0);
    CHECK(sharedEdges(m, pm, name) == 0);
  }
}
TEST_CASE("a cusp and a touch only the face's own tolerance covers, its edges' and the part's tighter "
  "(junctionCuspFaceTolerance, looseFaceCut): found within the face's, the face meshed with no triangle turned") {
  for (const char* name : {"junctionCuspFaceTolerance", "looseFaceCut"}) {
    cadgeom::Model m = load(name);
    REQUIRE(m.ok());
    PartMesher pm(m, options(0.1, 15 * M_PI / 180));
    const FaceMesh& fm = pm.face(0);
    if (fm.status != cadgeom::Status::ok || fm.defectTurned)
      std::printf("  %s: status %d (%s), turned %d\n", name, static_cast<int>(fm.status), fm.cause.c_str(),
        fm.defectTurned);
    CHECK(fm.status == cadgeom::Status::ok);
    CHECK_EQ(fm.defectTurned, 0);
  }
}
TEST_CASE("a band between two loops winding round a cylinder that no line along its axis crosses once each "
  "(threadBand, threadCut): cut by a line leaning between its notches' helices, the least leaning that crosses each "
  "loop once, sampled within the deflection; meshed, its area as its loops' in (u, v) says, every triangle facing "
  "out and on the surface") {
  struct Case {
    const char* model;
    double r, d, area, slopeLo, slopeHi, onLine;
  };
  // (threadBand's slopes 0.1 to 0.4 cross its loops once: from the least leaning of 64 over +/-4 periods across
  // its 25 of height, steps of 0.031, 0.11; threadCut's 0.11 to 0.22, steps of 0.011 over its 71.)
  // (Where the cut meets the loops: threadBand's crossings on its line within rounding; threadCut's on its helix
  // 0.0016 in u off it, 0.008 mm, within its tolerance.)
  for (const Case& c : {Case{"threadBand", 5, 0.01, 150 * M_PI, 0.1, 0.13, 1e-6},
         Case{"threadCut", 5, 0.1, 1595.95, 0.1, 0.13, 0.002}}) {
    cadgeom::Model m = load(c.model);
    REQUIRE(m.ok());
    PartOptions o = options(c.d, 7.5 * M_PI / 180);
    o.minAngle = 10 * M_PI / 180;
    PartMesher pm(m, o);
    const FaceMesh& fm = pm.face(0);
    if (fm.status != cadgeom::Status::ok) std::printf("  %s: %s\n", c.model, fm.cause.c_str());
    CHECK(fm.status == cadgeom::Status::ok);
    // (The cut's samples in order along one of its two runs: its slope in (u, v), du / dz, and its chords' midpoints
    // within the deflection of the cylinder.)
    std::vector<BoundaryPoint> cut;
    for (const auto& L : pm.edges().face(0).loops)
      for (const BoundaryPoint& q : L)
        if (q.kind == BoundaryPoint::pseudoSample) cut.push_back(q);
    double slope = NAN, sag = 0;
    size_t run = 0;
    while (run + 1 < cut.size() && cut[run + 1].sample == cut[run].sample + 1) run++;
    if (run > 0) slope = std::fabs((cut[run].uv.x - cut[0].uv.x) / (cut[run].uv.y - cut[0].uv.y));
    for (size_t i = 0; i < run; i++)
      sag = std::max(sag, std::fabs(std::hypot(0.5 * (cut[i].point.x + cut[i + 1].point.x),
        0.5 * (cut[i].point.y + cut[i + 1].point.y)) - c.r));
    if (!(slope >= c.slopeLo && slope <= c.slopeHi) || sag > c.d)
      std::printf("  %s: cut samples %zu, run %zu, slope %g, sag %g\n", c.model, cut.size(), run + 1, slope, sag);
    CHECK(slope >= c.slopeLo && slope <= c.slopeHi);
    CHECK(sag <= c.d);
    // (Where the cut meets the loops, the points beside its two runs, on its line in (u, v).)
    double off = 0;
    int ends = 0;
    for (const auto& L : pm.edges().face(0).loops)
      for (size_t i = 0; i < L.size(); i++) {
        const BoundaryPoint &a = L[i], &b = L[(i + 1) % L.size()];
        if ((a.kind == BoundaryPoint::pseudoSample) == (b.kind == BoundaryPoint::pseudoSample)) continue;
        const BoundaryPoint &q = a.kind == BoundaryPoint::pseudoSample ? b : a,
          &on = a.kind == BoundaryPoint::pseudoSample ? a : b;
        const double du = q.uv.x - on.uv.x, dz = q.uv.y - on.uv.y;
        const double want = (cut[run].uv.x - cut[0].uv.x) / (cut[run].uv.y - cut[0].uv.y);
        off = std::max(off, std::fabs(du - want * dz - 2 * M_PI * std::round((du - want * dz) / (2 * M_PI))));
        ends++;
      }
    if (ends != 4 || off > c.onLine) std::printf("  %s: cut's ends %d, off its line %g\n", c.model, ends, off);
    CHECK_EQ(ends, 4);
    CHECK(off <= c.onLine);
    const Stats st = stats(fm, [&](Vec3 p) { return std::fabs(std::hypot(p.x, p.y) - c.r); });
    // (Its area in 3D within 2e-3 either way: its triangles' corners on the cylinder, skinny ones across its curve
    // can exceed it. And in (u, v), the axis z: every triangle turning one way, together the loops' area, once over.)
    double uvArea = 0;
    int against = 0;
    for (size_t t = 0; t + 2 < fm.triangles.size(); t += 3) {
      Vec2 q[3];
      for (int k = 0; k < 3; k++) {
        const Vec3 p = fm.points[fm.triangles[t + k]];
        q[k] = {std::atan2(p.y, p.x), p.z};
        if (k) q[k].x -= 2 * M_PI * std::round((q[k].x - q[0].x) / (2 * M_PI));
      }
      const double a = 0.5 * cadgeom::orient2d(q[0], q[1], q[2]);
      uvArea += a, against += a <= 0;
    }
    if (std::fabs(st.area / c.area - 1) > 2e-3 || std::fabs(c.r * uvArea / c.area - 1) > 1e-4 || against ||
        st.facing || st.worst > c.d)
      std::printf("  %s: area %.9g, in (u, v) x r %.9g, against %.9g; turned %d in (u, v), %d in 3D; worst %g\n",
        c.model, st.area, c.r * uvArea, c.area, against, st.facing, st.worst);
    CHECK(std::fabs(st.area / c.area - 1) <= 2e-3);
    CHECK(std::fabs(c.r * uvArea / c.area - 1) <= 1e-4);
    CHECK_EQ(against, 0);
    CHECK_EQ(st.facing, 0);
    CHECK(st.worst <= c.d);
    CHECK(sharedEdges(m, pm, c.model) == 0);
  }
}
TEST_CASE("two edges one curve by the tolerance whose p-curves cross inside it (oneCurveCut, LMP1 #1058227 unhealed): "
  "uncrossed as a touch, every moved point's surface within its own edge's tolerance, the face meshed") {
  cadgeom::Model m = load("oneCurveCut");
  REQUIRE(m.ok());
  PartOptions o = options(0.1, 15 * M_PI / 180);
  o.minAngle = 10 * M_PI / 180;
  PartMesher pm(m, o);
  const cadgeom::Tolerances tols(m);
  REQUIRE(m.faces() == 1);
  const FaceMesh& fm = pm.face(0);
  cadgeom::Status st;
  auto s = cadgeom::makeSurface(m, m.faceSurface(0), st);
  REQUIRE(s);
  int crossings = 0, off = 0;
  for (const auto& L : pm.edges().face(0).loops) {
    const size_t n = L.size();
    for (size_t i = 0; i < n; i++) {
      cadgeom::SurfacePoint q;
      const double within = std::max(tols.face(0), L[i].edgeIndex >= 0 && L[i].edgeIndex < m.edges() ?
        tols.edge(L[i].edgeIndex) : 0.0);
      off += s->eval(L[i].uv.x, L[i].uv.y, 0, q) != cadgeom::Status::ok || !(cadgeom::norm(q.p - L[i].point) <= within);
      for (size_t j = i + 2; j < n; j++) {
        if (i == 0 && j == n - 1) continue;
        const Vec2 a = L[i].uv, b = L[(i + 1) % n].uv, c = L[j].uv, d = L[(j + 1) % n].uv;
        const double o1 = cadgeom::orient2d(a, b, c), o2 = cadgeom::orient2d(a, b, d);
        const double o3 = cadgeom::orient2d(c, d, a), o4 = cadgeom::orient2d(c, d, b);
        crossings += ((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) && ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0));
      }
    }
  }
  if (fm.status != cadgeom::Status::ok || crossings || off || fm.foldsRepaired == 0)
    std::printf("  oneCurveCut: status %d (%s), crossings %d, off %d, repaired %d\n", static_cast<int>(fm.status),
      fm.cause.c_str(), crossings, off, fm.foldsRepaired);
  CHECK(fm.status == cadgeom::Status::ok);
  CHECK_EQ(crossings, 0);
  CHECK_EQ(off, 0);
  CHECK(fm.foldsRepaired > 0);
}
TEST_CASE("a cusp, two edges from a vertex within the tolerance whose samples cross in (u, v) (cuspPlane, cuspCut): "
  "the crossing uncrossed in this face's (u, v) alone, one point moved or a run laid beside the other edge, the face "
  "meshed and watertight, and so where the curves cross in 3D within the tolerance, one curve by it "
  "(cuspPlaneCrossing, cuspAngle's one point); nothing moved where nothing crosses (cuspPlaneClean) or the curves are "
  "farther apart than the tolerance (cuspPlaneFar, cuspPlaneGap, cuspPlaneApart); a lone point across "
  "(cuspPlaneLone), the loop started elsewhere (cuspPlaneRotated); cuspCut at the analysis target's options too") {
  // (Every pair of loop segments of two edges: meeting anywhere but at shared ends.)
  auto crossings = [](const FaceBoundary& fb) {
    int n = 0;
    for (const auto& L : fb.loops)
      for (size_t i = 0; i < L.size(); i++)
        for (size_t j = i + 2; j < L.size(); j++) {
          if (i == 0 && j + 1 == L.size()) continue;
          const Vec2 a = L[i].uv, b = L[(i + 1) % L.size()].uv, c = L[j].uv, d = L[(j + 1) % L.size()].uv;
          const double o1 = cadgeom::orient2d(a, b, c), o2 = cadgeom::orient2d(a, b, d);
          const double o3 = cadgeom::orient2d(c, d, a), o4 = cadgeom::orient2d(c, d, b);
          n += ((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) && ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0));
        }
    return n;
  };
  PartOptions o = options(0.1, 15 * M_PI / 180);
  o.minAngle = 10 * M_PI / 180;
  for (const char* name :
    {"cuspPlane", "cuspPlaneClean", "cuspPlaneLone", "cuspPlaneRotated", "cuspPlaneZig", "cuspPlaneCrossing"}) {
    cadgeom::Model m = load(name);
    REQUIRE(m.ok());
    const bool clean = std::strcmp(name, "cuspPlaneClean") == 0;
    PartOptions ol = o;
    if (std::strcmp(name, "cuspPlaneLone") == 0) ol.d.linear = 0.001;
    if (std::strcmp(name, "cuspPlaneZig") == 0) ol.d.linear = 1e-7;
    PartMesher pm(m, ol);
    const FaceMesh& fm = pm.face(0);
    const FaceBoundary fb = pm.edges().face(0);
    const Stats st = stats(fm, [](Vec3 p) { return std::fabs(p.z); });
    // (Its area: the loop's in 3D, by the shoelace, within 1e-5: B's points 1e-6 either side of A in 3D.)
    double want = 0;
    for (const auto& L : fb.loops)
      for (size_t i = 0; i < L.size(); i++)
        want += 0.5 * (L[i].point.x * L[(i + 1) % L.size()].point.y - L[(i + 1) % L.size()].point.x * L[i].point.y);
    if (fm.status != cadgeom::Status::ok || crossings(fb) || (fm.foldsRepaired > 0) == clean ||
      std::fabs(st.area - want) > 1e-5)
      std::printf("  %s: status %d (%s), crossings %d, repaired %d, area %.12g against %.12g\n", name,
        static_cast<int>(fm.status), fm.cause.c_str(), crossings(fb), fm.foldsRepaired, st.area, want);
    CHECK(fm.status == cadgeom::Status::ok);
    CHECK_EQ(crossings(fb), 0);
    CHECK((fm.foldsRepaired > 0) != clean);
    CHECK(std::fabs(st.area - want) <= 1e-5);
    // (Every loop point's (u, v) on the plane within the tolerance of its 3D point; B's points (2e-6 above A in 3D)
    // within 1e-5 of A in (u, v) where their p-curve is, x up to 0.9: none moved farther than the interleaving.)
    double off = 0, wander = 0;
    for (const auto& L : fb.loops)
      for (const BoundaryPoint& q : L) {
        off = std::max(off, std::hypot(q.uv.x - q.point.x, q.uv.y - q.point.y));
        if (q.point.y > 1e-7 && q.point.y < 1e-5 && q.point.x <= 0.9) wander = std::max(wander, std::fabs(q.uv.y));
      }
    if (off > 0.01 || wander > 1e-5) std::printf("  %s: off its point %g, B off A %g\n", name, off, wander);
    CHECK(off <= 0.01);
    CHECK(wander <= 1e-5);
  }
  // (Not a touch: B 0.02 from A, past the tolerance (cuspPlaneFar): nothing moved, whatever the splits then make of
  // it.)
  // (Nor: A's 3D points 0.02 below its p-curve, the chords' gap at the crossings past the tolerance (cuspPlaneGap);
  // A's 3D leaving B past the tolerance from x = 0.45, along the run a crossing nearer V would move (cuspPlaneApart);
  // B on A's face side in 3D but A not on B's (cuspAngle).)
  // (B 0.02 above A in 3D, its p-curve past the tolerance of it, so placed by projection: nothing crosses.)
  for (const char* name : {"cuspPlaneFar"}) {
    cadgeom::Model m = load(name);
    REQUIRE(m.ok());
    PartMesher pm(m, o);
    if (pm.face(0).foldsRepaired != 0) std::printf("  %s: repaired %d\n", name, pm.face(0).foldsRepaired);
    CHECK_EQ(pm.face(0).foldsRepaired, 0);
  }
  // (At a deflection of 1e-7, so every sample of B is kept and these crossings are there from the first meshing. B's
  // points (x from 0.2 to 0.9) each where its p-curve has it: cuspPlane's p-curve, as models.ts lays it out, by x;
  // cuspAngle's B the one at (0.4999, -0.0001), its 3D point 1e-5 from A where its p-curve crosses A, one curve by the
  // tolerance there: moved, within B's tolerance of its point; cuspPlaneGapLone's lone point, 1e-9 below A, could
  // move by 1e-7 but for the curves' gap; in cuspPlaneApart, those from x = 0.45 on, where A has left past the
  // tolerance: the crossings nearer V are touches, and a run there may move B's points up to 0.45.)
  auto pcurveY = [](double x, bool lone) -> double {
    double px[8], py[8];
    for (int i = 0; i < 8; i++) px[i] = 0.9 - i * 0.1, py[i] = i % 3 == 2 ? 1.3e-6 : -0.9e-6 - 0.1e-6 * i;
    if (lone)
      for (int i = 0; i < 8; i++) py[i] = i == 3 ? -1e-9 : 1e-3;
    for (int i = 0; i + 1 < 8; i++)
      if (x <= px[i] && x >= px[i + 1]) return py[i] + (py[i + 1] - py[i]) * (px[i] - x) / (px[i] - px[i + 1]);
    return NAN;
  };
  for (const char* name : {"cuspPlaneGap", "cuspPlaneApart", "cuspAngle", "cuspPlaneGapLone"}) {
    cadgeom::Model m = load(name);
    REQUIRE(m.ok());
    PartOptions of = o;
    of.d.linear = 1e-7;
    PartMesher pm(m, of);
    const bool angle = std::strcmp(name, "cuspAngle") == 0, apart = std::strcmp(name, "cuspPlaneApart") == 0;
    const bool gapLone = std::strcmp(name, "cuspPlaneGapLone") == 0;
    int moved = 0, seen = 0;
    for (const auto& L : pm.edges().face(0).loops)
      for (const BoundaryPoint& q : L) {
        if (angle) {
          if (q.point.x == 0.5009) {
            seen++, moved += q.uv.x != 0.4999 || q.uv.y != -0.0001;
            CHECK(std::hypot(q.uv.x - q.point.x, q.uv.y - q.point.y) <= 0.01);
          }
          continue;
        }
        // (B's: 3D off y = 0 and not at P.)
        const bool onB = q.point.x >= 0.2 && q.point.x <= 0.9 && q.point.y > 1e-7;
        // (A's are on y = 0 in (u, v) whatever their 3D.)
        if (!onB && q.point.x > 0 && q.point.x < 2 && q.point.y <= 0) {
          seen++, moved += q.uv.y != 0;
          continue;
        }
        if (!onB || (apart && q.point.x < 0.45)) continue;
        seen++;
        moved += std::fabs(q.uv.x - q.point.x) > 1e-12 || std::fabs(q.uv.y - pcurveY(q.point.x, gapLone)) > 1e-12;
      }
    if (moved != (angle ? 1 : 0) || !seen) std::printf("  %s: status %d (%s), B's points %d, moved %d\n", name,
      static_cast<int>(pm.face(0).status), pm.face(0).cause.c_str(), seen, moved);
    CHECK(seen > 0);
    CHECK_EQ(moved, angle ? 1 : 0);
    if (angle) CHECK(pm.face(0).status == cadgeom::Status::ok && !crossings(pm.edges().face(0)));
  }
  {
    // (#1057813 kept with its cusp's slivers turned: 7, their area 4.4e-4 of its 2.49 mm^2.)
    cadgeom::Model m = load("cuspCut");
    REQUIRE(m.ok());
    o.edgeAngle = 7.5 * M_PI / 180;
    PartMesher pm(m, o);
    for (int f = 0; f < m.faces(); f++) {
      const FaceMesh& fm = pm.face(f);
      const bool cusp = m.u32(CBR_FACE_ID)[f] == 1057813;
      if (fm.status != cadgeom::Status::ok || (cusp && (crossings(pm.edges().face(f)) || fm.foldsRepaired == 0)))
        std::printf("  cuspCut: #%u status %d (%s), crossings %d, repaired %d, turned %d\n", m.u32(CBR_FACE_ID)[f],
          static_cast<int>(fm.status), fm.cause.c_str(), crossings(pm.edges().face(f)), fm.foldsRepaired,
          fm.defectTurned);
      CHECK(fm.status == cadgeom::Status::ok);
      if (!cusp) continue;
      CHECK_EQ(crossings(pm.edges().face(f)), 0);
      CHECK(fm.foldsRepaired > 0);
      CHECK(fm.defectTurned <= 8);
    }
    CHECK(sharedEdges(m, pm, "cuspCut") == 0);
    CHECK_EQ(overUsedSides(pm, m.faces()), 0);
  }
  {
    // (At the analysis target's options, whose finer samples find the two edges crossing in 3D, 3.5e-4 apart: one
    // curve by the tolerance, 0.137, where the face is 0.77 wide; kept as at the defaults.)
    cadgeom::Model m = load("cuspCut");
    REQUIRE(m.ok());
    PartOptions oa = o;
    oa.edgeAngle = 7.5 * M_PI / 180;
    oa.d.maxEdge = 0.05 * partSize(m);
    oa.elementaryStretchCap = 1, oa.elementaryWidthSize = 1, oa.freeFormStretchCap = 1;
    oa.elementaryStretchBudget = 200000, oa.freeFormStretchBudget = 200000;
    oa.flipShape = true;
    PartMesher pm(m, oa);
    for (int f = 0; f < m.faces(); f++) {
      if (m.u32(CBR_FACE_ID)[f] != 1057813) continue;
      const FaceMesh& fm = pm.face(f);
      if (fm.status != cadgeom::Status::ok || crossings(pm.edges().face(f)) || fm.foldsRepaired == 0)
        std::printf("  cuspCut at analysis: status %d (%s), crossings %d, repaired %d, turned %d\n",
          static_cast<int>(fm.status), fm.cause.c_str(), crossings(pm.edges().face(f)), fm.foldsRepaired,
          fm.defectTurned);
      CHECK(fm.status == cadgeom::Status::ok);
      CHECK_EQ(crossings(pm.edges().face(f)), 0);
      CHECK(fm.foldsRepaired > 0);
      CHECK(fm.defectTurned <= 8);
    }
  }
}
TEST_CASE("a cut whose crossing is a sample beside its circle's vertex, within a tenth of the deflection of it "
  "(coarseConeCut at the coarse profile): the crossing kept through the splits' dropNearEnds, the cone meshed, its "
  "area the oracle's within 2%, watertight") {
  cadgeom::Model m = load("coarseConeCut");
  REQUIRE(m.ok());
  PartOptions o = options(0.2, 30 * M_PI / 180);
  o.edgeAngle = 15 * M_PI / 180;
  o.minAngle = 10 * M_PI / 180;
  PartMesher pm(m, o);
  for (int f = 0; f < m.faces(); f++) {
    const FaceMesh& fm = pm.face(f);
    if (fm.status != cadgeom::Status::ok)
      std::printf("  coarseConeCut: #%u status %d (%s)\n", m.u32(CBR_FACE_ID)[f], static_cast<int>(fm.status),
        fm.cause.c_str());
    CHECK(fm.status == cadgeom::Status::ok);
    if (m.u32(CBR_FACE_ID)[f] != 51126) continue;
    // (cad-oracle's area of #51126: 4.31238536.)
    double area = 0;
    for (size_t t = 0; t + 2 < fm.triangles.size(); t += 3)
      area += 0.5 * cadgeom::norm(cadgeom::cross(fm.points[fm.triangles[t + 1]] - fm.points[fm.triangles[t]],
        fm.points[fm.triangles[t + 2]] - fm.points[fm.triangles[t]]));
    if (std::fabs(area / 4.31238536 - 1) > 0.02) std::printf("  coarseConeCut: #51126's area %.9g\n", area);
    CHECK(std::fabs(area / 4.31238536 - 1) <= 0.02);
  }
  CHECK(sharedEdges(m, pm, "coarseConeCut") == 0);
  CHECK_EQ(overUsedSides(pm, m.faces()), 0);
}
TEST_CASE("crossings that aren't curls (crossingMendedLmp1, crossingMendedVw, lmp1Slivers): every face and edge as "
  "without meshCurls, none curled; the sliver its sides crossing within the tolerance zipped") {
  // (The rounds' splits mend the first two; LMP1's sliver #1039657 stays refused, its sides crossing within the
  // tolerance, and is zipped between them after the rounds (fanUnderTolerance), 0.133 wide; #1039658's crossing run
  // moved beside the other side (pinchCut's case), meshed. Each sliver's moved use of its three-sample edge's middle
  // sample, 0.04 off it, is where its mesh has it: shared edges not checked here. #1039664, the larger,
  // meshes: its uses fitted near their feet within the edges' tolerance,
  // its area SMLib's 91.92 mm^2 within 2%.)
  for (const char* name : {"crossingMendedLmp1", "crossingMendedVw", "lmp1Slivers"}) {
    cadgeom::Model m = load(name);
    REQUIRE(m.ok());
    PartOptions o = options(0.1, 15 * M_PI / 180);
    o.minAngle = 10 * M_PI / 180;
    o.edgeAngle = 7.5 * M_PI / 180;
    PartMesher on(m, o);
    o.meshCurls = false;
    PartMesher off(m, o);
    const bool slivers = std::strcmp(name, "lmp1Slivers") == 0;
    for (int f = 0; f < m.faces(); f++) {
      const FaceMesh &a = on.face(f), &b = off.face(f);
      if (a.curled || a.status != b.status || a.triangles != b.triangles)
        std::printf("  %s: #%u status %d / %d, %zu / %zu triangles, curled %d\n", name, m.u32(CBR_FACE_ID)[f],
          static_cast<int>(a.status), static_cast<int>(b.status), a.triangles.size() / 3, b.triangles.size() / 3,
          a.curled ? 1 : 0);
      CHECK(!a.curled);
      const uint32_t fid = m.u32(CBR_FACE_ID)[f];
      const bool larger = slivers && fid == 1039664, zipped = slivers && fid == 1039657;
      CHECK(a.status == cadgeom::Status::ok);
      CHECK(a.fannedUnderTolerance == zipped);
      CHECK(zipped ? std::fabs(a.stripWidth - 0.133) < 0.001 : std::isnan(a.stripWidth));
      if (larger && a.status == cadgeom::Status::ok) {
        double area = 0;
        for (size_t t = 0; t + 2 < a.triangles.size(); t += 3)
          area += 0.5 * cadgeom::norm(cadgeom::cross(a.points[a.triangles[t + 1]] - a.points[a.triangles[t]],
            a.points[a.triangles[t + 2]] - a.points[a.triangles[t]]));
        if (std::fabs(area / 91.92 - 1) > 0.02) std::printf("  lmp1Slivers: #1039664's area %.6g\n", area);
        CHECK(std::fabs(area / 91.92 - 1) <= 0.02);
      }
      CHECK(a.status == b.status);
      CHECK(a.triangles == b.triangles);
    }
    for (int e = 0; e < m.edges(); e++) CHECK(on.edges().edge(e).t == off.edges().edge(e).t);
    if (!slivers) CHECK(sharedEdges(m, on, name) == 0);
  }
}
TEST_CASE("a pole ring's segments frozen (PartOptions::freezeRings): noseRing at 0.1 mm and 15 degrees meshed with "
  "none refused, no round blocked, within the deflection and the angle; unfrozen, its triangles beside the ring "
  "refused, rounds blocked") {
  cadgeom::Model m = load("noseRing");
  REQUIRE(m.ok());
  REQUIRE(m.faces() == 1);
  PartOptions o = options(0.1, 15 * M_PI / 180);
  o.edgeAngle = 7.5 * M_PI / 180;
  // (The output's origin as the importer sets it, the centre of the vertices' box.)
  Vec3 lo{INFINITY, INFINITY, INFINITY}, hi{-INFINITY, -INFINITY, -INFINITY};
  for (int i = 0; i < m.vertices(); i++) {
    const Vec3 p = m.vertexPoint(i);
    lo = {std::fmin(lo.x, p.x), std::fmin(lo.y, p.y), std::fmin(lo.z, p.z)};
    hi = {std::fmax(hi.x, p.x), std::fmax(hi.y, p.y), std::fmax(hi.z, p.z)};
  }
  o.outputOrigin[0] = 0.5 * (lo.x + hi.x), o.outputOrigin[1] = 0.5 * (lo.y + hi.y);
  o.outputOrigin[2] = 0.5 * (lo.z + hi.z);
  REQUIRE(o.freezeRings);
  {
    PartMesher pm(m, o);
    const FaceMesh& fm = pm.face(0);
    REQUIRE(fm.status == cadgeom::Status::ok);
    if (!fm.rejected.empty() || fm.ringBlocked || !(fm.deviationValue <= 0.1) || !(fm.angleValue <= 15 * M_PI / 180))
      std::printf("  noseRing frozen: %zu refused, %d rounds blocked, deviation %g, angle %g deg\n",
        fm.rejected.size(), fm.ringBlocked, fm.deviationValue, fm.angleValue * 180 / M_PI);
    CHECK(fm.rejected.empty());
    CHECK_EQ(fm.ringBlocked, 0);
    CHECK_EQ(fm.defectTurned, 0);
    CHECK(fm.deviationValue <= 0.1);
    CHECK(fm.angleValue <= 15 * M_PI / 180);
  }
  o.freezeRings = false;
  PartMesher pm(m, o);
  const FaceMesh& fm = pm.face(0);
  REQUIRE(fm.status == cadgeom::Status::ok);
  CHECK(!fm.rejected.empty());
  CHECK(fm.ringBlocked > 0);
}
TEST_CASE("a face no wider than the part's tolerance is fanned from its boundary's own samples, its edges' spans its "
  "sides: underToleranceTriangles' 0.03 triangle, dart and kite, as fanned (the dart's turned triangle kept, not "
  "judged; the kite's needles not flipped), not the 10 mm one, the one 0.064 across or the squares with a hole or a "
  "vertex inside; bug24383's #11252 and #11253 meshed so, "
  "watertight; none with fanUnderTolerance off; at a deflection under their widths, only those whose meshing fails") {
  for (bool on : {true, false}) {
    cadgeom::Model m = load("underToleranceTriangles");
    REQUIRE(m.ok());
    PartOptions o = options(0.1, 0.26);
    o.fanUnderTolerance = on;
    o.flipShape = true;
    PartMesher pm(m, o);
    for (int f = 0; f < 7; f++) {
      REQUIRE(pm.face(f).status == cadgeom::Status::ok);
      CHECK(pm.face(f).fannedUnderTolerance == (on && (f == 1 || f == 3 || f == 5)));
    }
    CHECK(sharedEdges(m, pm, "underToleranceTriangles") == 0);
    if (!on) continue;
    // (A fan from the loop's first point, its sides the loop's; the dart's from beside its dent, (30.03, 0), one of
    // its two triangles turned.)
    for (int f : {1, 3, 5}) {
      const FaceMesh& fm = pm.face(f);
      CHECK(fm.triangles.size() / 3 + 2 == fm.points.size());
      CHECK(fm.defectTurned == 0);
      int turned = 0;
      for (size_t t = 0; t + 2 < fm.triangles.size(); t += 3) {
        const Vec3 a = fm.points[fm.triangles[t]], b = fm.points[fm.triangles[t + 1]];
        const Vec3 c = fm.points[fm.triangles[t + 2]];
        CHECK(cadgeom::norm(a - fm.points[fm.triangles[0]]) == 0);
        turned += cadgeom::cross(b - a, c - a).z < 0;
      }
      CHECK(turned == (f == 3 ? 1 : 0));
    }
  }
  for (bool on : {true, false}) {
    cadgeom::Model m = load("underToleranceCut");
    REQUIRE(m.ok());
    PartOptions o = options(0.1, 0.26);
    o.fanUnderTolerance = on;
    PartMesher pm(m, o);
    const uint32_t* id = m.u32(CBR_FACE_ID);
    int fanned = 0;
    for (int f = 0; f < m.faces(); f++) {
      const FaceMesh& fm = pm.face(f);
      const bool small = id[f] == 11252 || id[f] == 11253;
      if (fm.fannedUnderTolerance != (on && small) || fm.status != cadgeom::Status::ok || (small && fm.defectTurned) ||
        (small && !on && fm.foldsRepaired == 0))
        std::printf("  underToleranceCut %s: #%u status %d, %zu triangles, fanned %d, repaired %d, turned %d\n",
          on ? "on" : "off", id[f], static_cast<int>(fm.status), fm.triangles.size() / 3,
          fm.fannedUnderTolerance ? 1 : 0, fm.foldsRepaired, fm.defectTurned);
      CHECK(fm.fannedUnderTolerance == (on && small));
      // (Without the fan the two are meshed from (u, v), their boundaries' crossings within the tolerance uncrossed
      // there (EdgeMesh's touches, FaceBoundary::foldsRepaired).)
      CHECK(fm.status == cadgeom::Status::ok);
      if (small) CHECK_EQ(fm.defectTurned, 0);
      if (small && !on) CHECK(fm.foldsRepaired > 0);
      fanned += fm.fannedUnderTolerance;
    }
    CHECK(fanned == (on ? 2 : 0));
    CHECK(sharedEdges(m, pm, "underToleranceCut") == 0);
  }
  // At a deflection under their widths: underToleranceTriangles' faces mesh, so aren't fanned; and so do #11252 and
  // #11253, their crossings uncrossed.
  {
    cadgeom::Model m = load("underToleranceTriangles");
    REQUIRE(m.ok());
    PartMesher pm(m, options(0.02, 0.26));
    for (int f = 0; f < 7; f++) {
      CHECK(pm.face(f).status == cadgeom::Status::ok);
      CHECK(!pm.face(f).fannedUnderTolerance);
    }
  }
  {
    cadgeom::Model m = load("underToleranceCut");
    REQUIRE(m.ok());
    PartMesher pm(m, options(0.02, 0.26));
    const uint32_t* id = m.u32(CBR_FACE_ID);
    for (int f = 0; f < m.faces(); f++) {
      CHECK(pm.face(f).status == cadgeom::Status::ok);
      CHECK(!pm.face(f).fannedUnderTolerance);
      if (id[f] == 11252 || id[f] == 11253) CHECK_EQ(pm.face(f).defectTurned, 0);
      if (id[f] == 11252 || id[f] == 11253) CHECK(pm.face(f).foldsRepaired > 0);
    }
    CHECK(sharedEdges(m, pm, "underToleranceCut at 0.02") == 0);
  }
}
TEST_CASE("a face narrower than the part's tolerance zipped between two sides of its loop (fanUnderTolerance): where "
  "it's still failed after the rounds (ribbonCut, aquarium's thread ribbon, its edge across the other in (u, v); "
  "planeStripZig, a side crossing the other, no split rounds: zipped, its width, every point its boundary's); not "
  "where its meshing mends it (planeStripZig with the rounds, planeStrip); off, left failed") {
  // (The widths: the zigzag's between half its amplitude and it; the ribbon's as measured on aquarium's part, 0.0037,
  // its sides 0.0023 apart at most away from its slanted end.)
  struct Case { const char* name; int rounds; bool on, stripped, ok; double lo = 0, hi = 0; };
  for (const Case& c : {Case{"planeStripZig", 0, true, true, true, 0.0075, 0.015},
         Case{"planeStripZig", 0, false, false, false}, Case{"planeStripZig", -1, true, false, true},
         Case{"planeStrip", -1, true, false, true}, Case{"ribbonCut", -1, true, true, true, 0.003, 0.0045},
         Case{"ribbonCut", -1, false, false, false}}) {
    cadgeom::Model m = load(c.name);
    REQUIRE(m.ok());
    PartOptions o = options(0.01, 15 * M_PI / 180);
    o.fanUnderTolerance = c.on;
    if (c.rounds >= 0) o.maxSplitRounds = c.rounds;
    PartMesher pm(m, o);
    const FaceMesh& fm = pm.face(0);
    const bool stripped = !std::isnan(fm.stripWidth);
    bool ok = stripped == c.stripped && (fm.status == cadgeom::Status::ok) == c.ok;
    if (ok && stripped)
      ok = fm.fannedUnderTolerance && fm.stripWidth <= c.hi + 1e-12 && fm.stripWidth >= c.lo &&
        fm.triangles.size() == 3 * (fm.points.size() - 2);
    if (!ok)
      std::printf("  %s (rounds %d, %s): status %d (%s), width %.9g, %zu triangles, %zu points\n", c.name, c.rounds,
        c.on ? "on" : "off", static_cast<int>(fm.status), fm.cause.c_str(), fm.stripWidth, fm.triangles.size() / 3,
        fm.points.size());
    CHECK(ok);
  }
}

TEST_CASE("cr10Corners: two uses crossing just before their junction (a vertex off its surface's corner) cut at the "
  "crossing; a given p-curve's feet past a corner kept only in the use's order; every face meshed, the part "
  "watertight but for the gap face #3654's own crack and the cut faces' dropped samples, under 0.01 mm wide; corners "
  "cut only where uses cross") {
  cadgeom::Model m = load("cr10Corners");
  REQUIRE(m.ok());
  PartOptions o = options(0.1, 15 * M_PI / 180);
  o.edgeAngle = 7.5 * M_PI / 180;
  PartMesher pm(m, o);
  const uint32_t* id = m.u32(CBR_FACE_ID);
  // (The three faces whose uses cross at a corner; #3654's edge overruns its corner, folding without the order rule.)
  const std::set<uint32_t> corners = {185875, 210185, 74088};
  for (int f = 0; f < m.faces(); f++) {
    const FaceMesh& fm = pm.face(f);
    const FaceBoundary fb = pm.edges().face(f);
    if (fm.status != cadgeom::Status::ok || (fb.cornersCut > 0) != (corners.count(id[f]) > 0))
      std::printf("  cr10Corners #%u: status %d (%s), corners cut %d\n", id[f], static_cast<int>(fm.status),
        fm.cause.c_str(), fb.cornersCut);
    CHECK(fm.status == cadgeom::Status::ok);
    CHECK_EQ(fb.cornersCut > 0, corners.count(id[f]) > 0);
  }
  // Watertight but along the gap face #3654's own edges, where its crack stays, and the edges of the faces cut, whose
  // dropped samples their triangles span: every sample of those edges, in each of their faces, within kCrack of that
  // face's triangles' sides (the crack measured 4.65 um wide, the dropped samples 7.5 to 8.4 um off the new chords).
  constexpr double kCrack = 0.01;
  std::set<int> open;
  for (int f = 0; f < m.faces(); f++)
    if (id[f] == 3654 || pm.edges().face(f).cornersCut > 0) open.insert(f);
  REQUIRE(open.size() == 4);
  std::set<int> crack;
  for (auto& [e, fs] : edgeFaces(m))
    for (int f : fs)
      if (open.count(f)) crack.insert(e);
  CHECK_EQ(sharedEdges(m, pm, "cr10Corners", crack), 0);
  auto toSegment = [](const Vec3& p, const Vec3& a, const Vec3& b) {
    const Vec3 ab = b - a;
    const double l = cadgeom::dot(ab, ab);
    const double t = l > 0 ? std::clamp(cadgeom::dot(p - a, ab) / l, 0.0, 1.0) : 0.0;
    return cadgeom::norm(p - (a + ab * t));
  };
  const std::map<int, std::vector<int>> byEdge = edgeFaces(m);
  for (int e : crack) {
    double widest = 0;
    for (int f : byEdge.at(e)) {
      const FaceMesh& fm = pm.face(f);
      for (const Vec3& q : pm.edges().edge(e).points) {
        double near = 1e300;
        for (size_t t = 0; t + 2 < fm.triangles.size(); t += 3)
          for (int k = 0; k < 3; k++) {
            const Vec3& a = fm.points[fm.triangles[t + k]];
            near = std::min(near, toSegment(q, a, fm.points[fm.triangles[t + (k + 1) % 3]]));
          }
        widest = std::max(widest, near);
      }
    }
    if (widest > kCrack) std::printf("  cr10Corners: edge %d %g mm from its faces' triangles\n", e, widest);
    CHECK(widest <= kCrack);
  }
  // No change where no uses cross: none cut on a cube, a sphere's cap and its rest, a band.
  for (const char* name : {"cube", "cap", "capRest", "sphereBelt"}) {
    cadgeom::Model c = load(name);
    REQUIRE(c.ok());
    PartMesher pc(c, o);
    for (int f = 0; f < c.faces(); f++) CHECK_EQ(pc.edges().face(f).cornersCut, 0);
  }
}

TEST_CASE("no corner cut at a pole (poleCorner: bug29979_firetherm_12 #357005, its two uses crossing on the pole's row "
  "at their junction): none on the edges' first samples, so the run at the pole is left to the pole's ring and fans; "
  "every face meshed") {
  cadgeom::Model m = load("poleCorner");
  REQUIRE(m.ok());
  PartOptions o = options(0.1, 15 * M_PI / 180);
  o.edgeAngle = 7.5 * M_PI / 180;
  PartMesher pm(m, o);
  // (Read on the edges' first samples, as the part's criteria and poles read them: there #2814's sample before the
  // pole is within the reach of the corner. Once the rings are cut into the edges it isn't, and no cut is tried.)
  EdgeOptions eo;
  eo.deflection = o.d.linear;
  eo.angle = o.edgeAngle;
  if (o.d.maxEdge > 0) eo.maxSpacing = o.d.maxEdge;
  EdgeMesh first(m, eo);
  const uint32_t* id = m.u32(CBR_FACE_ID);
  int seen = 0;
  for (int f = 0; f < m.faces(); f++) {
    const FaceMesh& fm = pm.face(f);
    const int cut = first.face(f).cornersCut;
    if (fm.status != cadgeom::Status::ok || cut)
      std::printf("  poleCorner #%u: status %d (%s), corners cut %d\n", id[f], static_cast<int>(fm.status),
        causeName(fm.code), cut);
    CHECK(fm.status == cadgeom::Status::ok);
    CHECK_EQ(cut, 0);
    seen += id[f] == 357005;
  }
  CHECK_EQ(seen, 1);
}

TEST_CASE("a lens at a pole in real data (ftcPoleLens: ftc-23511 #154181's #840180, its loop of two one-chord edges "
  "within the tolerance of its pole): split as the edges are made, so the faces' criteria read a loop of four points; "
  "every face meshed, #840180 fanned under the tolerance") {
  cadgeom::Model m = load("ftcPoleLens");
  REQUIRE(m.ok());
  PartOptions o = options(0.1, 15 * M_PI / 180);
  o.edgeAngle = 7.5 * M_PI / 180;
  PartMesher pm(m, o);
  const uint32_t* id = m.u32(CBR_FACE_ID);
  int lens = -1;
  for (int f = 0; f < m.faces(); f++) {
    const FaceMesh& fm = pm.face(f);
    if (fm.status != cadgeom::Status::ok)
      std::printf("  ftcPoleLens #%u: %s (%s)\n", id[f], fm.cause.c_str(), causeName(fm.code));
    CHECK(fm.status == cadgeom::Status::ok);
    if (id[f] == 840180) lens = f;
  }
  REQUIRE(lens >= 0);
  CHECK(pm.face(lens).fannedUnderTolerance);
}
