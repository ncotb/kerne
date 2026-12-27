// part.h's rounds on whole parts: split rounds and their end, verdicts reused across meshings (reuseVerdicts),
// keepSteiner, defects kept or failed (keepDefects, keepDeviation, failTurnedOver), point caps (freezeCapped),
// retries (retryStretch), narrow faces' areas balanced (areaBalance), chains of splits at an edge's end split in one
// (chainSplits) and triangles accepted by inversion (Deflections::byInversion) on a whole face.

#include "part_common.h"
#include "../src/chain.h"

#include "../src/deviation.h"

TEST_CASE("a face left past its deflection, max(d, tol), measured to keepDeviation's limit: past it, marked past the "
  "limits (failed without keepDefects), as measuring every refused triangle would say, the measure a lower bound; "
  "within it, its triangles as without the check; progress as it goes") {
  // Faces meshed with no Steiner points and no split rounds, their boundary's triangles refused: spheres' hemisphere
  // (its bound in closed form, tight: past W none measured), bumpPatch's B-spline (by its derivative bounds; at 1e-6
  // some of its refused within by them), and torusOuterHalf's torus (its distance function's form not holding on such
  // triangles: all its some 330 measured, its progress reported again as they go).
  // The truth: every refused triangle's lattice (order 4, its corners left out) inverted here, W the most; then for
  // keep limits either side of W (and past max(d, tol)), past the limits exactly where W is past the keep limit, its
  // measure past it and at most W.
  struct Case { const char* model; int face; double d; };
  for (Case c : {Case{"spheres", 1, 0.1}, Case{"bumpPatch", 0, 1e-4}, Case{"bumpPatch", 0, 1e-6},
         Case{"torusOuterHalf", 0, 1e-3}}) {
    cadgeom::Model m = load(c.model);
    REQUIRE(m.ok());
    PartOptions o = options(c.d, 0.26);
    o.maxPointsPerFace = 0;
    o.failCapped = false;  // (capped at none on purpose: the boundary's own triangles)
    o.failTurnedOver = false;  // (meshed with no Steiner points, turned-over triangles kept: the deviation alone)
    o.maxSplitRounds = 0;
    o.checkDeviation = false;
    PartMesher keep(m, o);
    const FaceMesh& k = keep.face(c.face);
    REQUIRE(k.status == cadgeom::Status::ok);
    CHECK_EQ(k.worstDeviation, 0);
    CHECK_EQ(k.deviationMeasured, 0);
    cadgeom::Status st;
    auto s = cadgeom::makeSurface(m, m.faceSurface(c.face), st);
    REQUIRE(s);
    const cadgeom::SurfaceDomain D = s->domain();
    // W the worst over the refused triangles, Wmin the least of their own worsts.
    double W = 0, Wmin = INFINITY;
    for (int32_t t : k.rejected) {
      double Wt = 0;
      for (int i = 0; i <= 4; i++)
        for (int j = 0; i + j <= 4; j++) {
          if (i == 4 || j == 4 || i + j == 0) continue;
          Vec3 x = (i / 4.0) * k.points[k.triangles[3 * t]] + (j / 4.0) * k.points[k.triangles[3 * t + 1]] +
            ((4 - i - j) / 4.0) * k.points[k.triangles[3 * t + 2]];
          cadgeom::SurfaceInversion inv = cadgeom::invertSurface(*s, x, D.u, D.v, 1e-6 * c.d);
          if (inv.status == cadgeom::Status::ok) Wt = std::fmax(Wt, inv.distance);
        }
      W = std::fmax(W, Wt), Wmin = std::fmin(Wmin, Wt);
    }
    if (k.rejected.empty() || !(W > c.d))
      std::printf("  %s at %g: %zu refused, worst %g x d\n", c.model, c.d, k.rejected.size(), W / c.d);
    REQUIRE(k.rejected.size() > 0);
    REQUIRE(W > std::fmax(c.d, cadgeom::Tolerances(m).face(c.face)));
    (void)Wmin;
    // Keep limits each side of W, all past max(d, tol): 1.05 W, 2 W, 0.95 W, and half way from max(d, tol) to W.
    const double base = std::fmax(c.d, cadgeom::Tolerances(m).face(c.face));  // (max(d, tol))
    for (double limit : {1.05 * W, 2.0 * W, 0.95 * W, 0.5 * (base + W)}) {
      if (!(limit > base)) continue;
      o.checkDeviation = true;
      o.keepDeviation = limit / base;
      std::vector<PartProgress> seen;
      o.progress = [&](const PartProgress& p) { seen.push_back(p); };
      PartMesher pm(m, o);
      const FaceMesh& fm = pm.face(c.face);
      const bool past = W > limit;
      CHECK(fm.status == cadgeom::Status::ok);
      CHECK_EQ(fm.defectPastLimits, past);
      CHECK(fm.deviationMeasured <= static_cast<int>(k.rejected.size()));
      CHECK_EQ(fm.triangles.size(), k.triangles.size());
      if (past) {
        CHECK(fm.deviationMeasured >= 1);
        CHECK(fm.worstDeviation > limit);
        CHECK(fm.worstDeviation <= W * (1 + 1e-6) + 1e-3 * c.d);
      } else {
        CHECK(fm.worstDeviation <= limit);
      }
      // Without keepDefects, failed: the cause's measure a lower bound past max(d, tol).
      if (limit == 2.0 * W) {
        PartOptions strict = o;
        strict.keepDefects = false, strict.progress = nullptr;
        PartMesher ps(m, strict);
        CHECK(ps.face(c.face).status == cadgeom::Status::noConvergence);
        CHECK(ps.face(c.face).triangles.empty());
        CHECK(ps.face(c.face).cause.find("past its deflection: at least ") != std::string::npos);
        CHECK(ps.face(c.face).code == FaceCause::pastDeflection);
        CHECK(ps.face(c.face).worstDeviation > base);
        // (The multiple its cause states, as a number: its worst deviation over d.)
        CHECK(std::fabs(ps.face(c.face).figures.deviation * strict.d.linear / ps.face(c.face).worstDeviation - 1) <
          1e-12);
        // (Without keepDefects, past max(d, tol) itself.)
        CHECK(ps.face(c.face).figures.within >= strict.d.linear && ps.face(c.face).figures.deviationLimit == 1);
      }
      // Its progress: the check's phase after every meshing report, for this face a report as it starts and one
      // more every 64 triangles measured.
      int reports = 0;
      bool after = true;
      size_t lastMeshing = 0;
      for (size_t i = 0; i < seen.size(); i++)
        if (seen[i].phase == PartProgress::meshing) lastMeshing = i;
      for (size_t i = 0; i < seen.size(); i++) {
        if (seen[i].phase != PartProgress::deviation) continue;
        after = after && i > lastMeshing;
        if (seen[i].row != c.face) continue;
        reports++;
        CHECK_EQ(seen[i].facesDone, c.face);
        CHECK_EQ(seen[i].facesTotal, m.faces());
      }
      CHECK(after);
      CHECK_EQ(reports, 1 + fm.deviationMeasured / 64);
    }
  }
  // Meshed as usual, nothing refused: nothing measured, ok.
  cadgeom::Model m = load("spheres");
  PartMesher pm(m, options(0.1, 0.26));
  CHECK(pm.face(1).status == cadgeom::Status::ok);
  CHECK(pm.face(1).rejected.empty());
}

TEST_CASE("keepDefects (the default): a face past its deflection kept within keepDeviation x max(d, tol), its measure "
  "recorded, past it kept marked past the limits; one turned triangle kept within keepTurned, past it marked; a "
  "capped face kept, past the limits where its mesh is; each failed without keepDefects") {
  {
    // spheres' hemisphere meshed from its boundary alone (as the strict case above): W its worst, past d.
    cadgeom::Model m = load("spheres");
    REQUIRE(m.ok());
    PartOptions o = options(0.1, 0.26);
    o.maxPointsPerFace = 0, o.failCapped = false, o.failTurnedOver = false, o.maxSplitRounds = 0;
    o.checkDeviation = false;
    PartMesher plain(m, o);
    const FaceMesh& k = plain.face(1);
    REQUIRE(k.status == cadgeom::Status::ok);
    cadgeom::Status st;
    auto s = cadgeom::makeSurface(m, m.faceSurface(1), st);
    const cadgeom::SurfaceDomain D = s->domain();
    double W = 0;
    for (int32_t t : k.rejected)
      for (int i = 0; i <= 4; i++)
        for (int j = 0; i + j <= 4; j++) {
          if (i == 4 || j == 4 || i + j == 0) continue;
          Vec3 x = (i / 4.0) * k.points[k.triangles[3 * t]] + (j / 4.0) * k.points[k.triangles[3 * t + 1]] +
            ((4 - i - j) / 4.0) * k.points[k.triangles[3 * t + 2]];
          cadgeom::SurfaceInversion inv = cadgeom::invertSurface(*s, x, D.u, D.v, 1e-8);
          if (inv.status == cadgeom::Status::ok) W = std::fmax(W, inv.distance);
        }
    const double base = std::fmax(0.1, cadgeom::Tolerances(m).face(1));
    REQUIRE(W > base);
    o.checkDeviation = true;
    o.keepDeviation = 1.5 * W / base;
    PartMesher kept(m, o);
    const FaceMesh& fk = kept.face(1);
    CHECK(fk.status == cadgeom::Status::ok);
    // (The lattice's worst, measured on to the keep limit: W itself, its points the same, within the inversion's
    // tolerance.)
    if (!(std::fabs(fk.defectDeviation - W / base) <= 1e-6 * W / base))
      std::printf("  kept at %g x, W %g x\n", fk.defectDeviation, W / base);
    CHECK(std::fabs(fk.defectDeviation - W / base) <= 1e-6 * W / base);
    CHECK_EQ(fk.defectTurned, 0);
    CHECK(!fk.defectCapped);
    CHECK(!fk.defectPastLimits);
    // Past the limit: kept, marked, its measure a lower bound past the limit (measured until past it).
    o.keepDeviation = 0.75 * W / base;
    PartMesher past(m, o);
    CHECK(past.face(1).status == cadgeom::Status::ok);
    CHECK(past.face(1).defectPastLimits);
    CHECK(past.face(1).defectDeviation > 0.75 * W / base);
    CHECK(past.face(1).defectDeviation <= W / base * (1 + 1e-6));
    o.keepDefects = false;
    PartMesher failed(m, o);
    CHECK(failed.face(1).status == cadgeom::Status::noConvergence);
    CHECK(failed.face(1).cause.find("past its deflection") != std::string::npos);
    CHECK(failed.face(1).code == FaceCause::pastDeflection);
    CHECK_EQ(failed.face(1).defectDeviation, 0);
    // A capped face (20 points), its mesh far past d: kept, past the limits; kept within them where they're wide.
    PartOptions c = options(1e-3, 0.26);
    c.maxPointsPerFace = 20;
    PartMesher cf(m, c);
    CHECK(cf.face(1).status == cadgeom::Status::ok);
    CHECK(cf.face(1).defectCapped);
    CHECK(cf.face(1).defectPastLimits);
    c.keepDeviation = 1e9;
    PartMesher ck(m, c);
    CHECK(ck.face(1).status == cadgeom::Status::ok);
    CHECK(ck.face(1).capped);
    CHECK(ck.face(1).defectCapped);
    CHECK(!ck.face(1).defectPastLimits);
    CHECK(ck.face(1).defectDeviation > 1);
  }
  {
    // cornerFoldTight without the flip: one triangle turned as shipped; kept, said; failed at keepTurned 0, and at a
    // turned area share of 0.
    cadgeom::Model m = load("cornerFoldTight");
    REQUIRE(m.ok());
    PartOptions o = options(1, 0.26);
    o.flipTurned = false;
    PartMesher a(m, o);
    CHECK(a.face(0).status == cadgeom::Status::ok);
    CHECK_EQ(a.face(0).defectTurned, 1);
    CHECK(!a.face(0).defectPastLimits);
    o.keepTurned = 0;
    PartMesher b(m, o);
    CHECK(b.face(0).status == cadgeom::Status::ok);
    CHECK(b.face(0).defectPastLimits);
    o.keepTurned = 16, o.keepTurnedShare = 0;
    PartMesher c(m, o);
    CHECK(c.face(0).defectPastLimits);
    o.keepTurnedShare = 0.01, o.keepDefects = false;
    PartMesher d(m, o);
    CHECK(d.face(0).status == cadgeom::Status::noConvergence);
    CHECK(d.face(0).cause.find("turned against its surface") != std::string::npos);
    CHECK(d.face(0).code == FaceCause::turnedTriangles);
  }
}

TEST_CASE("checkDeviation's limit is max(d, the face's tolerance): the same mesh past d kept within its tolerance, "
  "failed under it; a part's uncertainty counts alike; the limit named in the cause") {
  // spheres' hemisphere at 0.1 mm, no Steiner points, no split rounds: its refused triangles some 1.7 x d off (W).
  // Its face's tolerance 0.2 mm: the limit 0.2, past W, the face kept, the same triangles as with no check; 0.05 mm:
  // the limit d, under W, failed. The part's uncertainty at 0.2 mm (its floor too, so its own mesh): failed exactly
  // where that mesh's W is past 0.2.
  const tessfixtures::Model* tm = tessfixtures::model("spheres");
  const fixtures::Model* fx = tm ? nullptr : fixtures::model("spheres");
  const uint8_t* data = tm ? tm->data : fx->data;
  const size_t size = tm ? tm->size : fx->size;
  auto withTolerance = [&](double face, double part) {
    std::vector<uint8_t> b(data, data + size);
    cadgeom::Model m(b.data(), b.size());
    if (std::isfinite(face)) const_cast<double*>(m.f64(CBR_FACE_TOLERANCE))[1] = face;
    if (std::isfinite(part)) const_cast<double*>(m.f64(CBR_PART_UNCERTAINTY))[0] = part;
    return b;
  };
  PartOptions o = options(0.1, 0.26);
  o.maxPointsPerFace = 0;
  o.failCapped = false;  // (capped at none on purpose: the boundary's own triangles)
  o.maxSplitRounds = 0;
  o.failTurnedOver = false;  // (meshed with no Steiner points, turned-over triangles kept: the deviation alone)
  o.keepDefects = false;  // (the strict verdict; keepDefects' own case below)
  const double F = 1;  // (the cause says the limit as a multiple of max(d, tol))
  auto worst = [&](const cadgeom::Model& m, const FaceMesh& k) {
    cadgeom::Status st;
    auto s = cadgeom::makeSurface(m, m.faceSurface(1), st);
    const cadgeom::SurfaceDomain D = s->domain();
    double W = 0;
    for (int32_t t : k.rejected)
      for (int i = 0; i <= 4; i++)
        for (int j = 0; i + j <= 4; j++) {
          if (i == 4 || j == 4 || i + j == 0) continue;
          Vec3 x = (i / 4.0) * k.points[k.triangles[3 * t]] + (j / 4.0) * k.points[k.triangles[3 * t + 1]] +
            ((4 - i - j) / 4.0) * k.points[k.triangles[3 * t + 2]];
          cadgeom::SurfaceInversion inv = cadgeom::invertSurface(*s, x, D.u, D.v, 1e-9);
          if (inv.status == cadgeom::Status::ok) W = std::fmax(W, inv.distance);
        }
    return W;
  };
  for (double part : {static_cast<double>(NAN), 0.2}) {
    for (double face : {0.2, 0.05}) {
      std::vector<uint8_t> b = withTolerance(face, part);
      cadgeom::Model m(b.data(), b.size());
      REQUIRE(m.ok());
      PartOptions keep = o;
      keep.checkDeviation = false;
      PartMesher k(m, keep);
      REQUIRE(k.face(1).status == cadgeom::Status::ok);
      const double W = worst(m, k.face(1));
      const double tol = std::fmax(face, std::isfinite(part) ? part : 0);
      const double limit = F * std::fmax(0.1, tol);
      if (!(W > F * 0.1) || std::fabs(W - limit) < 0.01)
        std::printf("  face %g, part %g: worst %g, limit %g\n", face, part, W, limit);
      // (Past d, but where the part's tolerance puts the refinement floor at 0.2: its boundary triangles, thinner than
      // that, aren't held to the angle for their facets, and those left refused are within d.)
      if (std::isfinite(part)) {
        CHECK(W <= limit);
      } else {
        REQUIRE(W > F * 0.1);
      }
      PartMesher pm(m, o);
      const FaceMesh& fm = pm.face(1);
      CHECK_EQ(fm.status == cadgeom::Status::noConvergence, W > limit);
      if (W > limit) {
        char want[64];
        std::snprintf(want, sizeof want, "past %.3g x max(d, tol) = %.3g x %.3g mm", F, F, std::fmax(0.1, tol));
        if (fm.cause.find(want) == std::string::npos) std::printf("  cause: %s\n", fm.cause.c_str());
        CHECK(fm.cause.find(want) != std::string::npos);
      } else {
        CHECK(fm.triangles == k.face(1).triangles);
      }
    }
  }
  // The same mesh both ways: with no uncertainty, the face's 0.2 mm keeps what its 0.05 mm fails.
  std::vector<uint8_t> lo = withTolerance(0.05, NAN), hi = withTolerance(0.2, NAN);
  cadgeom::Model ml(lo.data(), lo.size()), mh(hi.data(), hi.size());
  PartMesher pl(ml, o), ph(mh, o);
  CHECK(pl.face(1).status == cadgeom::Status::noConvergence);
  CHECK(ph.face(1).status == cadgeom::Status::ok);
  PartOptions keep = o;
  keep.checkDeviation = false;
  PartMesher kl(ml, keep);
  CHECK(ph.face(1).triangles == kl.face(1).triangles);
  bool samePoints = ph.face(1).points.size() == kl.face(1).points.size();
  for (size_t i = 0; samePoints && i < kl.face(1).points.size(); i++)
    samePoints = norm(ph.face(1).points[i] - kl.face(1).points[i]) == 0;
  CHECK(samePoints);
}

TEST_CASE("a face meshed with a triangle turned against its surface fails, said so; failTurnedOver false keeps it") {
  // torusOuterHalf with no Steiner points and no split rounds: its boundary's triangulation alone, some of its
  // triangles across the tube turned against the surface. Failed (noConvergence, the cause counting them, no
  // triangles); with the option off, kept as meshed, the count as the cause says.
  cadgeom::Model m = load("torusOuterHalf");
  REQUIRE(m.ok());
  PartOptions o = options(0.1, 0.26);
  o.maxPointsPerFace = 0;
  o.failCapped = false;  // (capped at none on purpose: the boundary's own triangles)
  o.maxSplitRounds = 0;
  o.checkDeviation = false;
  o.keepDefects = false;  // (the strict verdict; keepDefects' own case)
  PartMesher failing(m, o);
  const FaceMesh& f = failing.face(0);
  CHECK(f.status == cadgeom::Status::noConvergence);
  CHECK(f.triangles.empty());
  CHECK(f.code == FaceCause::turnedTriangles);
  // (The count its cause states, FaceMesh::figures.)
  const int said = f.figures.turned;
  if (!(said > 0)) std::printf("  cause: %s\n", f.cause.c_str());
  CHECK(said > 0);
  o.failTurnedOver = false;
  PartMesher keeping(m, o);
  const FaceMesh& k = keeping.face(0);
  REQUIRE(k.status == cadgeom::Status::ok);
  int against = 0;
  for (size_t t = 0; t + 2 < k.triangles.size(); t += 3) {
    const int32_t* v = &k.triangles[t];
    const Vec3 g = cadgeom::cross(k.points[v[1]] - k.points[v[0]], k.points[v[2]] - k.points[v[0]]);
    against += cadgeom::dot(g, k.normals[v[0]] + k.normals[v[1]] + k.normals[v[2]]) < 0;
  }
  CHECK_EQ(against, said);
  // Meshed as usual: none turned over, kept.
  PartMesher usual(m, options(0.1, 0.26));
  CHECK(usual.face(0).status == cadgeom::Status::ok);
}

TEST_CASE("splits: a boundary too coarse for the face's criteria split until none is wanted, both faces meeting") {
  // The seam cylinder at a tight deflection, its angle loose: the circles' spacing from their own curvature alone
  // would do, but the face's criteria ask more of the seam's neighbours; whatever is asked, the rounds end with no
  // split wanted and the edges shared.
  cadgeom::Model m = load("seamCylinder");
  PartMesher pm(m, options(0.002, 1.0));
  REQUIRE(pm.face(0).status == cadgeom::Status::ok);
  CHECK_EQ(pm.face(0).splitsWanted, 0);
  CHECK(pm.face(0).rejected.empty());
  CHECK_EQ(sharedEdges(m, pm, "split cylinder"), 0);
  CHECK(pm.rounds() < 4);
}

TEST_CASE("edges allowed 4 times coarser than the faces want: split until they're not, every triangle accepted") {
  for (const char* name : {"seamCylinder", "band", "spheres", "twisted"}) {
    cadgeom::Model m = load(name);
    PartOptions o = options(0.01, 0.26);
    o.edgeSpacingScale = 4;
    PartMesher pm(m, o);
    CHECK_EQ(sharedEdges(m, pm, name), 0);
    for (int f = 0; f < m.faces(); f++) {
      const FaceMesh& fm = pm.face(f);
      if (fm.status != cadgeom::Status::ok) continue;
      if (fm.splitsWanted) std::printf("  %s: face %d still wants %d after %d rounds\n", name, f, fm.splitsWanted,
        pm.rounds());
      CHECK_EQ(fm.splitsWanted, 0);
    }
    // Every triangle accepted at the end but slivers in a pole's fan.
    for (int f = 0; f < m.faces(); f++) {
      int n = poleFanOnly(pm.face(f), Vec3{10, 0, 1});
      if (n) std::printf("  %s face %d: %d refused after %d rounds, %d splits wanted\n", name, f, n, pm.rounds(),
        pm.face(f).splitsWanted);
      CHECK_EQ(n, 0);
    }
  }
}

TEST_CASE("split rounds: a band's hole of straight edges, the triangles beside them split until accepted") {
  // (The metric along a cylinder's axis is its extent, so the hole's axial edges stay one span; the triangles round
  // the band next to them, wider than its angle allows, ask them split.)
  cadgeom::Model m = load("bandHoleAtVertex");
  PartMesher pm(m, options(0.01, 0.26));
  REQUIRE(pm.face(0).status == cadgeom::Status::ok);
  CHECK(pm.rounds() >= 1);
  CHECK(pm.face(0).rejected.empty());
  CHECK_EQ(pm.face(0).splitsWanted, 0);
}

TEST_CASE("verdicts reused across meshings (reuseVerdicts): the same meshes bit for bit as asking the criteria again") {
  // Parts whose faces are meshed again in split rounds (edges 4 times coarser than the faces want, a band's hole, a
  // cusp), some meshed once, and some whose points crowd their boundary (SizeField::crowds: a tube thinner than its
  // tolerance, a fold at a corner).
  struct Case {
    const char* name;
    double d, angle, scale;
  };
  const Case cases[] = {{"seamCylinder", 0.01, 0.26, 4}, {"band", 0.01, 0.26, 4}, {"spheres", 0.01, 0.26, 4},
    {"twisted", 0.01, 0.26, 4}, {"bandHoleAtVertex", 0.01, 0.26, 1}, {"cuspPocket", 0.3, 0.12, 1},
    {"cube", 0.01, 0.26, 1}, {"luneQuarter", 0.01, 0.26, 1}, {"thinTube", 0.1, 0.26, 1}, {"thinTube", 0.01, 0.26, 1},
    {"cornerFoldTight", 0.1, 0.26, 1}, {"cornerFoldTight", 0.01, 0.26, 1}};
  for (const Case& c : cases) {
    cadgeom::Model m = load(c.name);
    PartOptions o = options(c.d, c.angle), fresh = o;
    o.edgeSpacingScale = fresh.edgeSpacingScale = c.scale;
    fresh.reuseVerdicts = false;
    // And within a budget of 64 KB: the least recently meshed faces' dropped, then nothing more kept.
    PartOptions tight = o;
    tight.verdictBudget = 64 << 10;
    PartMesher a(m, o), b(m, fresh), t(m, tight);
    CHECK_EQ(a.rounds(), b.rounds());
    CHECK_EQ(t.rounds(), b.rounds());
    CHECK_EQ(b.verdictPeak(), 0u);
    CHECK(t.verdictPeak() <= tight.verdictBudget);
    CHECK(a.verdictPeak() > 0u);
    for (int f = 0; f < m.faces(); f++) {
      const FaceMesh &z = t.face(f), &y = b.face(f);
      bool same = z.status == y.status && z.triangles == y.triangles && z.rejected == y.rejected &&
        z.points.size() == y.points.size();
      for (size_t i = 0; same && i < z.points.size(); i++) same = key(z.points[i]) == key(y.points[i]);
      if (!same) std::printf("  %s face %d differs within the budget\n", c.name, f);
      CHECK(same);
    }
    for (int f = 0; f < m.faces(); f++) {
      const FaceMesh &x = a.face(f), &y = b.face(f);
      bool same = x.status == y.status && x.triangles == y.triangles && x.rejected == y.rejected &&
        x.splitsWanted == y.splitsWanted && x.sampled == y.sampled && x.points.size() == y.points.size();
      for (size_t i = 0; same && i < x.points.size(); i++)
        same = key(x.points[i]) == key(y.points[i]) && key(x.normals[i]) == key(y.normals[i]);
      if (!same) std::printf("  %s face %d differs (rounds %d)\n", c.name, f, a.rounds());
      CHECK(same);
    }
  }
}

TEST_CASE("verdicts reused (reuseVerdicts) shipped far from the origin: the same meshes as asking again, positions "
  "the output would weld kept apart alike (SizeField::shippedAt)") {
  // (seamCylinder at d 0.01 shipped from an origin 1e8 away, float32 there 8 apart: points refinement would put at
  // one position.)
  cadgeom::Model m = load("seamCylinder");
  REQUIRE(m.ok());
  PartOptions o = options(0.01, 0.26), fresh = o;
  o.outputOrigin[0] = fresh.outputOrigin[0] = 1e8;
  o.outputOrigin[1] = o.outputOrigin[2] = fresh.outputOrigin[1] = fresh.outputOrigin[2] = 0;
  fresh.reuseVerdicts = false;
  PartMesher a(m, o), b(m, fresh);
  for (int f = 0; f < m.faces(); f++) {
    const FaceMesh &x = a.face(f), &y = b.face(f);
    bool same = x.status == y.status && x.triangles == y.triangles && x.points.size() == y.points.size();
    for (size_t i = 0; same && i < x.points.size(); i++) same = key(x.points[i]) == key(y.points[i]);
    if (!same) std::printf("  spheres far: face %d differs\n", f);
    CHECK(same);
  }
}

TEST_CASE("keepSteiner (the default): a face meshed again from its fourth meshing on starts from its last mesh's "
  "points, so its rounds' asks settle: bumpPatch at 0.005 in fewer rounds than from its boundary alone, both "
  "within d; the same bytes run to run") {
  // (Meshed from scratch each round, the face's leftover refusals land somewhere new each time; kept, they settle.)
  cadgeom::Model m = load("bumpPatch");
  REQUIRE(m.ok());
  PartOptions on = options(0.005, 0.26), off = on;
  off.keepSteiner = false;
  CHECK(PartOptions{}.keepSteiner);
  PartMesher a(m, on), b(m, off), c(m, on);
  for (int f = 0; f < m.faces(); f++) {
    CHECK(a.face(f).status == cadgeom::Status::ok);
    CHECK(b.face(f).status == cadgeom::Status::ok);
    CHECK(a.face(f).triangles == c.face(f).triangles);
    CHECK(a.face(f).points.size() == c.face(f).points.size());
    for (size_t i = 0; i < a.face(f).points.size() && i < c.face(f).points.size(); i++)
      CHECK(std::memcmp(&a.face(f).points[i], &c.face(f).points[i], sizeof(Vec3)) == 0);
  }
  CHECK(a.rounds() < b.rounds());
  CHECK(b.rounds() >= 4);
  // A seeded mesh that leaves a refused triangle is meshed again from its boundary alone: a kept point can stand in
  // the way of a refused triangle that asks no split (pcurveOnlyWest at 0.001: 20 rounds without that, 6 with it).
  cadgeom::Model w = load("pcurveOnlyWest");
  REQUIRE(w.ok());
  PartOptions onW = options(0.001, 0.26), offW = onW;
  offW.keepSteiner = false;
  PartMesher wa(w, onW), wb(w, offW);
  CHECK(wa.rounds() <= wb.rounds());
}

TEST_CASE("keepSteiner seeds from a face's fourth meshing exactly: a face meshed three times or fewer the same "
  "bytes as with keepSteiner off, one meshed a fourth time not") {
  int fewer = 0, more = 0;
  for (const char* name : {"pcurveOnlyWest", "bumpPatch"})
    for (double d : {0.05, 0.005}) {
      cadgeom::Model m = load(name);
      REQUIRE(m.ok());
      // (A face's meshings: the rounds it's meshed in, by PartOptions::progress, one meshing a round on these.)
      std::vector<std::set<int>> roundsOf(m.faces());
      PartOptions on = options(d, 0.26);
      on.progress = [&](const PartProgress& p) {
        if (p.phase == PartProgress::meshing && p.row >= 0) roundsOf[p.row].insert(p.round);
      };
      PartOptions off = on;
      off.keepSteiner = false;
      off.progress = nullptr;
      PartMesher a(m, on), b(m, off);
      for (int f = 0; f < m.faces(); f++) {
        const FaceMesh &x = a.face(f), &y = b.face(f);
        bool same = x.triangles == y.triangles && x.points.size() == y.points.size();
        for (size_t i = 0; same && i < x.points.size(); i++)
          same = std::memcmp(&x.points[i], &y.points[i], sizeof(Vec3)) == 0;
        if (roundsOf[f].size() <= 3) {
          CHECK(same);
          fewer++;
        } else if (roundsOf[f].size() == 4) {
          CHECK(!same);
          more++;
        }
      }
    }
  CHECK(fewer > 0 && more > 0);
}

TEST_CASE("the rounds end once no split changes an edge: spikePlaneFar's face still asks a split "
          "EdgeMesh::split drops, the rounds short of the cap") {
  // (Its loop reversing in (u, v) at the spike, the crossing segments' spans asked split within the floor; the spike
  // longer than the tolerance, so not moved. Meshing it again on the same edges would ask the same, every round to
  // the cap.)
  cadgeom::Model m = load("spikePlaneFar");
  PartOptions o = options(0.1, 0.26);
  PartMesher pm(m, o);
  int wanting = 0;
  for (int f = 0; f < m.faces(); f++) wanting += pm.face(f).splitsWanted > 0;
  CHECK(wanting > 0);
  CHECK(pm.rounds() < o.maxSplitRounds);
}

TEST_CASE("memoryBudget: past it, faces' caps lowered face by face, each stopping at its own, the part's triangles "
  "within the budget as counted; a budget never reached the same bytes as none") {
  cadgeom::Model m = load("sphereGrid");
  REQUIRE(m.ok());
  PartOptions o = options(0.01, 0.26);
  o.verdictBudget = size_t{1} << 20;
  auto run = [&](double budget) {
    PartOptions p = o;
    p.memoryBudget = budget;
    std::vector<FaceMesh> out;
    PartMesher pm(m, p);
    for (int f = 0; f < m.faces(); f++) out.push_back(pm.face(f));
    return out;
  };
  auto triangles = [](const std::vector<FaceMesh>& fs) {
    size_t n = 0;
    for (const FaceMesh& f : fs) n += f.triangles.size() / 3;
    return n;
  };
  const std::vector<FaceMesh> none = run(0), ample = run(1e15);
  const size_t all = triangles(none);
  REQUIRE(m.faces() > 2);
  REQUIRE(all > 3000);
  for (int f = 0; f < m.faces(); f++) {
    CHECK_EQ(ample[f].capBeforeMemory, 0.0);
    CHECK(ample[f].triangles == none[f].triangles);
    CHECK(ample[f].points.size() == none[f].points.size() && std::memcmp(ample[f].points.data(),
      none[f].points.data(), none[f].points.size() * sizeof(Vec3)) == 0);
  }
  // (Budgets in the part's own terms, the account's bytes a triangle: past the kept verdicts, room to keep 80%, then
  // half, of its triangles at 128 bytes each, the later faces' caps lowered as the earlier fill it.)
  size_t before = all;
  int capped = 0;
  for (double share : {0.8, 0.5}) {
    const double budget = static_cast<double>(o.verdictBudget) + 128 * (all * share);
    const std::vector<FaceMesh> got = run(budget);
    int lowered = 0;
    for (int f = 0; f < m.faces(); f++) {
      const FaceMesh& g = got[f];
      CHECK(g.status == cadgeom::Status::ok);
      if (g.capBeforeMemory > 0) {
        lowered++;
        CHECK(g.cap < g.capBeforeMemory);
        // (Stopped at its cap, fewer triangles than with no budget; else the same bytes.)
        if (g.capped) CHECK(g.triangles.size() < none[f].triangles.size());
        else CHECK(g.triangles == none[f].triangles && g.points.size() == none[f].points.size() &&
          std::memcmp(g.points.data(), none[f].points.data(), g.points.size() * sizeof(Vec3)) == 0);
      }
    }
    CHECK(lowered >= 2);
    capped += std::count_if(got.begin(), got.end(), [](const FaceMesh& g) { return g.capped; });
    const size_t n = triangles(got);
    // (What the part keeps, as counted: within the budget, as each meshing's cap left room for its triangles, but for
    // those past a face's cap: its boundary's, meshed whatever the cap.)
    double past = 0;
    for (const FaceMesh& g : got) past += std::max(0.0, static_cast<double>(g.triangles.size() / 3) - g.cap);
    CHECK(static_cast<double>(o.verdictBudget) + 128.0 * (static_cast<double>(n) - past) <= budget);
    CHECK(n < before);
    before = n;
  }
  CHECK(capped > 10);
  // (Failed rather than kept, a capped face's cause names the budget.)
  o.keepDefects = false, o.failCapped = true;
  const std::vector<FaceMesh> failed = run(static_cast<double>(o.verdictBudget) + 128 * (all * 0.5));
  int named = 0;
  for (const FaceMesh& g : failed)
    if (g.status == cadgeom::Status::noConvergence && g.capBeforeMemory > 0)
      named += g.cause.find("lowered from 200000 to fit the part's memory budget") != std::string::npos;
  CHECK(named > 10);
}

TEST_CASE("memoryBudget's account: the cube's first face, nothing held, capped at the room past the kept verdicts at "
  "320 bytes a triangle, rounded down; the next at what's left after the first's triangles at 128 bytes each") {
  cadgeom::Model m = load("cube");
  REQUIRE(m.ok());
  PartOptions o = options(0.05, 0.26);
  o.verdictBudget = size_t{1} << 20;
  o.d.maxEdge = 0.05;
  PartMesher plain(m, o);
  REQUIRE(plain.rounds() == 0);
  // (Room for 1000.5 triangles of the first face's cap.)
  const double budget = static_cast<double>(o.verdictBudget) + 320 * 1000.5;
  o.memoryBudget = budget;
  int order[2] = {-1, -1}, k = 0;
  o.progress = [&](const PartProgress& p) {
    if (p.phase == PartProgress::meshing && k < 2 && (k == 0 || order[0] != p.row)) order[k++] = p.row;
  };
  PartMesher pm(m, o);
  REQUIRE(k == 2);
  const FaceMesh &first = pm.face(order[0]), &second = pm.face(order[1]);
  CHECK_EQ(first.cap, 1000.0);
  CHECK_EQ(first.capBeforeMemory, plain.face(order[0]).cap);
  const double held = static_cast<double>(first.triangles.size() / 3);
  CHECK(held > 100);
  CHECK_EQ(second.cap, std::floor((budget - static_cast<double>(o.verdictBudget) - 128 * held) / 320));
}

TEST_CASE("each face's point cap: max(capFloor, capMultiple x its expected triangles), at most capCeiling; a face "
  "past it fails, its cap and expected count said") {
  // (The band at 0.001: its expected count in closed form, 176.6 (countExpected's test).)
  cadgeom::Model band = load("band");
  REQUIRE(band.ok());
  PartOptions o = options(0.001, 0.26);
  o.capFloor = 100, o.capMultiple = 2;
  PartMesher a(band, o);
  const double want = 2 * M_PI * 2 * 5 / (std::sqrt(6 * 0.001 * 2) * std::sqrt(57.0)) / (std::sqrt(3.0) / 4);
  if (!(std::fabs(a.face(0).capExpected - want) <= 0.1 * want))
    std::printf("  band: expected %.1f before meshing, closed form %.1f\n", a.face(0).capExpected, want);
  CHECK(std::fabs(a.face(0).capExpected - want) <= 0.1 * want);
  CHECK(std::fabs(a.face(0).cap - 2 * a.face(0).capExpected) <= 1e-9 * a.face(0).cap);
  o.capCeiling = 150;
  PartMesher ceilinged(band, o);
  CHECK_EQ(ceilinged.face(0).cap, 150.0);
  o.capCeiling = 1e7, o.capMultiple = 0.01;
  PartMesher floored(band, o);
  CHECK_EQ(floored.face(0).cap, 100.0);  // (the floor)
  // bumpPatch at 0.001 meshes some 33,000 triangles against about 4,500 expected: capped at 1 x expected, it fails.
  cadgeom::Model bump = load("bumpPatch");
  REQUIRE(bump.ok());
  PartOptions c = options(0.001, 0.26);
  c.capFloor = 1000, c.capMultiple = 1;
  c.keepDefects = false;
  PartMesher pc(bump, c);
  const FaceMesh& fm = pc.face(0);
  CHECK(fm.status == cadgeom::Status::noConvergence);
  CHECK(fm.capped);
  char want2[96];
  std::snprintf(want2, sizeof want2, "(its cap %.0f: %.0f expected)", fm.cap, fm.capExpected);
  if (fm.cause.find(want2) == std::string::npos) std::printf("  bumpPatch: %s\n", fm.cause.c_str());
  CHECK(fm.cause.find(want2) != std::string::npos);
  CHECK(fm.cap > 1000);
  // The defaults: the face meshes, its cap the floor's 200,000 (about 4,500 x 64 is more).
  PartMesher pd(bump, options(0.001, 0.26));
  CHECK(pd.face(0).status == cadgeom::Status::ok);
  const double byRule = std::max(200000.0, 64 * pd.face(0).capExpected);
  CHECK_EQ(pd.face(0).cap, byRule);
}

TEST_CASE("freezeCapped (the default): a face capped at two meshings in a row, refusing no fewer, frozen: no more "
  "meshings or split requests, kept at its cap (keepDefects) or failed as capped") {
  // (bumpPatch at 0.001 capped at 1 x its expected triangles: each split round meshes it again at the cap. The retry
  // off: its rounds the freeze's alone.)
  cadgeom::Model bump = load("bumpPatch");
  REQUIRE(bump.ok());
  PartOptions c = options(0.001, 0.26);
  c.capFloor = 1000, c.capMultiple = 1, c.retryStretch = 0;
  c.freezeCapped = false;
  PartMesher off(bump, c);
  CHECK(!off.face(0).frozen);
  CHECK(off.face(0).capped);
  c.freezeCapped = true;
  PartMesher on(bump, c);
  const FaceMesh& fm = on.face(0);
  // (Off, it's meshed in every round to the rounds' limit; on, frozen at its second meshing, the first round's.)
  if (!fm.frozen || on.rounds() != 1)
    std::printf("  rounds off %d on %d, frozen %d, status %d\n", off.rounds(), on.rounds(), int(fm.frozen),
      int(fm.status));
  CHECK(off.rounds() > 2);
  CHECK(fm.frozen);
  CHECK(fm.status == cadgeom::Status::ok);
  CHECK(fm.capped);
  CHECK(fm.defectCapped);
  CHECK_EQ(on.rounds(), 1);
  c.keepDefects = false;
  PartMesher strict(bump, c);
  CHECK(strict.face(0).frozen);
  CHECK(strict.face(0).status == cadgeom::Status::noConvergence);
  CHECK(strict.face(0).cause.rfind("refinement stopped at its point cap, ", 0) == 0);
  CHECK(strict.face(0).code == FaceCause::capped);
  CHECK(strict.face(0).figures.cappedTriangles > 0 && strict.face(0).cap > 0);
}

TEST_CASE("freezeCapped: a face frozen at its cap while its neighbour still splits their shared edge is meshed in no "
  "later round, then once more after the rounds, on the edge as its neighbour left it") {
  // bumpPair at 0.003: the gentle face (0), its cap the floor, 1000, capped by the samples the sharp face (1), its cap
  // 16 x its expected count, puts on their shared edge; frozen at its second meshing, the first round's, while the
  // sharp face's splits run on. Every meshing reports its face and round (PartProgress).
  cadgeom::Model m = load("bumpPair");
  REQUIRE(m.ok());
  // (Deflections::byInversion and chainSplits off: with inversion the gentle face is neither frozen nor capped, with
  // the chains frozen but not capped.)
  PartOptions c = options(0.003, 0.26);
  c.capFloor = 1000, c.capMultiple = 16, c.retryStretch = 0;
  c.d.byInversion = false, c.chainSplits = false;
  std::map<int, std::set<int>> rounds;
  c.progress = [&](const PartProgress& p) {
    if (p.phase == PartProgress::meshing) rounds[p.row].insert(p.round);
  };
  PartMesher pm(m, c);
  REQUIRE(pm.face(0).status == cadgeom::Status::ok);
  REQUIRE(pm.face(1).status == cadgeom::Status::ok);
  CHECK(pm.face(0).frozen);
  CHECK(pm.face(0).capped);
  CHECK(!pm.face(1).capped);
  CHECK(!pm.face(1).frozen);
  // (The sharp face meshed in rounds past the one the gentle face froze in; the gentle one in rounds 0 and 1 and
  // once after the rounds, reported at the last round's number.)
  CHECK(rounds[1].size() > 3);
  const std::set<int> expected{0, 1, pm.rounds()};
  CHECK(rounds[0] == expected);
  CHECK(pm.rounds() > 2);
  CHECK_EQ(sharedEdges(m, pm, "bumpPair"), 0);
}

TEST_CASE("retryStretch: a sliver, its boundary farther from its surface than it is wide, not retried for its patch "
  "ratio, which then says nothing of it") {
  // lanternSliver: lanternBand's circles 0.3 outside the tube, the band 0.16 across; at d 0.1 its ratio is past 1.1
  // (thin facets' tilt unbounded, Deflections::thinTilt 0: bounded, its thin triangles are refined and the ratio
  // falls under 1.1).
  cadgeom::Model m = load("lanternSliver");
  REQUIRE(m.ok());
  PartOptions o = options(0.1, 0.26);
  o.d.thinTilt = 0;
  PartMesher pm(m, o);
  const FaceMesh& fm = pm.face(0);
  REQUIRE(fm.status == cadgeom::Status::ok);
  CHECK(fm.patchRatio > 1.1);
  CHECK(!fm.retried);
}

TEST_CASE("retryStretch (the default): a lantern, its mesh far over its patch, meshed again at the capped stretch: its "
  "area the exact's; off, the lantern kept") {
  // lanternBand at d 0.1: its circles' chords sag about as far as the tube's radius, the band meshed across the tube
  // 1.14 x its area, its patch ratio past 1.1. Retried: within 1% of 2 pi r (1.6 R + 2 r sin 0.8), its ratio under
  // 1.1, its point cap kept.
  cadgeom::Model m = load("lanternBand");
  REQUIRE(m.ok());
  const double exact = 2 * M_PI * 0.1 * (1.6 * 29 + 0.2 * std::sin(0.8));
  auto area = [](const FaceMesh& fm) {
    double a = 0;
    for (size_t t = 0; t + 2 < fm.triangles.size(); t += 3)
      a += 0.5 * norm(cross(fm.points[fm.triangles[t + 1]] - fm.points[fm.triangles[t]],
        fm.points[fm.triangles[t + 2]] - fm.points[fm.triangles[t]]));
    return a;
  };
  // (Thin facets' tilt unbounded, Deflections::thinTilt 0: bounded, the lantern's thin facets are refined and its
  // mesh isn't far enough over its patch to be retried.)
  PartOptions o = options(0.1, 0.26);
  o.d.thinTilt = 0;
  PartOptions r = o;
  o.retryStretch = 0;
  PartMesher plain(m, o);
  REQUIRE(plain.face(0).status == cadgeom::Status::ok);
  CHECK(!plain.face(0).retried);
  CHECK(area(plain.face(0)) > 1.1 * exact);
  PartMesher retried(m, r);
  const FaceMesh& fm = retried.face(0);
  REQUIRE(fm.status == cadgeom::Status::ok);
  if (!(std::fabs(area(fm) / exact - 1) < 0.01)) std::printf("  lanternBand: area %g of %g\n", area(fm), exact);
  CHECK(fm.retried);
  CHECK(std::fabs(area(fm) / exact - 1) < 0.01);
  CHECK(fm.patchRatio <= 1.1);
  // (The cap it had when retried, not the capped stretch's larger count; the plain face's later rounds' split edges
  // add to its boundary's samples, so to its count.)
  CHECK(fm.cap > 0 && fm.cap <= plain.face(0).cap);
}
TEST_CASE("retryStretch: a lantern the capped stretch doesn't mend, meshed with its triangles over their patches "
  "refused too: its area the exact's, its ratio under the limit") {
  // lanternBand5 (lanternBand round a major radius of 5) at d 0.1 with the stretch cap at 1e9, which retries it as
  // it was (so not kept): still a lantern, its tilted facets thinner than the floor, which the criteria pass. Meshed
  // again with each triangle past 1.1 x its patch refused, refinement splits their long edges: ok, not capped,
  // nothing refused, within 1% of the exact area, its ratio under 1.1. With its point cap low, that meshing ends
  // capped, refusing some: not kept, the face meshed as before (a tenth of the triangles).
  cadgeom::Model m = load("lanternBand5");
  REQUIRE(m.ok());
  const double exact = 2 * M_PI * 0.1 * (1.6 * 5 + 0.2 * std::sin(0.8));
  PartOptions o = options(0.1, 0.26);
  o.retryStretch = 1e9;
  PartMesher pm(m, o);
  const FaceMesh& fm = pm.face(0);
  REQUIRE(fm.status == cadgeom::Status::ok);
  double area = 0;
  for (size_t t = 0; t + 2 < fm.triangles.size(); t += 3)
    area += 0.5 * norm(cross(fm.points[fm.triangles[t + 1]] - fm.points[fm.triangles[t]],
      fm.points[fm.triangles[t + 2]] - fm.points[fm.triangles[t]]));
  if (!(std::fabs(area / exact - 1) < 0.01) || !(fm.patchRatio <= 1.1))
    std::printf("  lanternBand on its lantern field: area %g of %g, patch ratio %g\n", area, exact, fm.patchRatio);
  CHECK(!fm.retried);
  CHECK(std::fabs(area / exact - 1) < 0.01);
  CHECK(fm.patchRatio <= 1.1);
  CHECK(!fm.capped);
  CHECK(fm.rejected.empty());
  CHECK_EQ(fm.defectDeviation, 0.0);
  // (The thin tilt budget measuring the face and keeping the bound: all the measuring
  // changed put back, its patch ratio too, so not retried for it: as with no budget. At 3, not 2: its count under the
  // bound comes near twice its count without it, past it as WebAssembly, whose meshes of this face differ.)
  {
    PartOptions measured = o, none = o;
    measured.thinTiltBudget = 3;
    none.thinTiltBudget = 0;
    PartMesher a(m, measured), b(m, none);
    CHECK(a.face(0).thinTiltDropped == 0);
    CHECK(!a.face(0).retried);
    CHECK(a.face(0).triangles == b.face(0).triangles);
  }
  o.capFloor = 20000, o.capMultiple = 1;
  PartMesher low(m, o);
  REQUIRE(low.face(0).status == cadgeom::Status::ok);
  CHECK(!low.face(0).capped);
  CHECK(low.face(0).triangles.size() < fm.triangles.size() / 4);
}


namespace {
double meshArea(const FaceMesh& fm) {
  double a = 0;
  for (size_t t = 0; t + 2 < fm.triangles.size(); t += 3)
    a += 0.5 * norm(cross(fm.points[fm.triangles[t + 1]] - fm.points[fm.triangles[t]],
      fm.points[fm.triangles[t + 2]] - fm.points[fm.triangles[t]]));
  return a;
}
}  // namespace

TEST_CASE("areaBalance (2% by default): a face narrower than its chords' sag, past the limit with it off, meshed "
  "within it: two arcs sampled apart, an arc against a line, a face whose normal is -z beside a cylinder strip") {
  // narrowSector: radii 18.5 and 18.54 over a quarter turn, its outer arc split at 0.3 rad; narrowSegment: an arc of
  // radius 10 against its chord, 0.2 apart; sectorOnStrip: narrowSector with its normal -z, a cylinder strip 0.001
  // high on its outer arcs. At d 0.1 the sector is 3% over, the segment a quarter short, the sector on the strip 9%
  // over (its inner arc sampled at the deflection, its outer at the strip's spacing).
  const double R = 18.5, w = 0.04, a = 2 * std::acos(1 - 0.2 / 10);
  const double sector = M_PI / 4 * ((R + w) * (R + w) - R * R), segment = 50 * (a - std::sin(a));
  struct Case { const char* name; int face; double exact, off; };
  for (const Case& c : {Case{"narrowSector", 0, sector, 0.02}, Case{"narrowSegment", 0, segment, 0.2},
         Case{"sectorOnStrip", 0, sector, 0.05}}) {
    cadgeom::Model m = load(c.name);
    REQUIRE(m.ok());
    PartOptions o = options(0.1, 15 * M_PI / 180);
    REQUIRE(o.areaBalance == 0.02);
    o.areaBalance = 0;
    PartMesher off(m, o);
    REQUIRE(off.face(c.face).status == cadgeom::Status::ok);
    const double before = meshArea(off.face(c.face)) / c.exact - 1;
    if (!(std::fabs(before) > c.off)) std::printf("  %s off: %+.4f\n", c.name, before);
    CHECK(std::fabs(before) > c.off);
    // (At 2% and at half a percent, where the slivers' estimate must be close: each within its limit.)
    for (double limit : {0.02, 0.005}) {
      o.areaBalance = limit;
      PartMesher on(m, o);
      const FaceMesh& fm = on.face(c.face);
      REQUIRE(fm.status == cadgeom::Status::ok);
      const double after = meshArea(fm) / c.exact - 1;
      if (!(std::fabs(after) <= limit)) std::printf("  %s at %g: %+.4f\n", c.name, limit, after);
      CHECK(std::fabs(after) <= limit);
      CHECK(fm.defectDeviation == 0);
      CHECK_EQ(fm.defectTurned, 0);
      CHECK_EQ(sharedEdges(m, on, c.name), 0);
      // (Each face's samples on its edges only added to: none moved or dropped.)
      for (int e = 0; e < on.edges().edgeCount(); e++) {
        const auto& p = off.edges().edge(e).points;
        const auto& q = on.edges().edge(e).points;
        size_t k = 0;
        for (const Vec3& x : q)
          if (k < p.size() && x.x == p[k].x && x.y == p[k].y && x.z == p[k].z) k++;
        CHECK_EQ(k, p.size());
      }
    }
  }
  // (The strip beside the sector: its area no farther off than unbalanced, its triangles no more tilted.)
  cadgeom::Model m = load("sectorOnStrip");
  REQUIRE(m.ok());
  const double strip = (R + w) * M_PI / 2 * 0.001;
  PartOptions o = options(0.1, 15 * M_PI / 180);
  o.areaBalance = 0;
  PartMesher off(m, o);
  o.areaBalance = 0.02;
  PartMesher on(m, o);
  REQUIRE(on.face(1).status == cadgeom::Status::ok);
  CHECK(std::fabs(meshArea(on.face(1)) / strip - 1) <= std::fabs(meshArea(off.face(1)) / strip - 1) + 1e-3);
}

TEST_CASE("areaBalance: faces within the limit (a long band, a quarter disc) and faces without edges (a whole sphere "
  "and torus by vertex loops) meshed bit for bit as with it off") {
  for (const char* name : {"longBand", "quarterDisc", "wholeSphereVertex", "wholeTorus"}) {
    cadgeom::Model m = load(name);
    REQUIRE(m.ok());
    PartOptions o = options(0.1, 15 * M_PI / 180);
    o.areaBalance = 0;
    PartMesher off(m, o);
    o.areaBalance = 0.02;
    PartMesher on(m, o);
    for (int f = 0; f < m.faces(); f++) {
      const FaceMesh& a = off.face(f);
      const FaceMesh& b = on.face(f);
      CHECK(a.status == b.status);
      CHECK(a.triangles == b.triangles);
      bool same = a.points.size() == b.points.size();
      for (size_t i = 0; same && i < a.points.size(); i++)
        same = a.points[i].x == b.points[i].x && a.points[i].y == b.points[i].y && a.points[i].z == b.points[i].z;
      if (!same) std::printf("  %s face %d: other points with areaBalance\n", name, f);
      CHECK(same);
    }
  }
}

namespace {
/** Whether two meshes of a face are the same bits: status, triangles and points. */
bool sameMesh(const FaceMesh& a, const FaceMesh& b) {
  if (a.status != b.status || a.triangles != b.triangles || a.points.size() != b.points.size()) return false;
  for (size_t i = 0; i < a.points.size(); i++)
    if (a.points[i].x != b.points[i].x || a.points[i].y != b.points[i].y || a.points[i].z != b.points[i].z)
      return false;
  return true;
}
}  // namespace

TEST_CASE("Deflections::thinTilt (2 by default): a thin facet tilting past twice the angle refused, so a small "
  "torus's mesh comes near its area; unbounded (0) or without an angle as before; tighter, more triangles; the "
  "stress case at a tenth of the angle ends") {
  // smallTorusPatch: a small torus's patch (R 2.269, r 0.254), exact area r (R (v1 - v0) + r (sin v1 - sin v0))
  // (u1 - u0); at d 0.1 and 15 degrees its thin triangles' facets tilt and its mesh is over that area unbounded.
  cadgeom::Model m = load("smallTorusPatch");
  REQUIRE(m.ok());
  const double R = 2.269, r = 0.254, u1 = 1.77, v0 = M_PI / 2, v1 = 3.05;
  const double exact = r * (R * (v1 - v0) + r * (std::sin(v1) - std::sin(v0))) * u1;
  auto excess = [&](const FaceMesh& fm) {
    double a = 0;
    for (size_t t = 0; t + 2 < fm.triangles.size(); t += 3) {
      const Vec3 p = fm.points[fm.triangles[t]], q = fm.points[fm.triangles[t + 1]],
        w = fm.points[fm.triangles[t + 2]];
      a += 0.5 * norm(cross(q - p, w - p));
    }
    return a / exact - 1;
  };
  PartOptions o = options(0.1, 15 * M_PI / 180);
  CHECK(o.d.thinTilt == 2);
  auto at = [&](double k) {
    PartOptions p = o;
    p.d.thinTilt = k;
    return std::make_unique<PartMesher>(m, p);
  };
  const auto off = at(0), two = at(2), one = at(1), three = at(3);
  for (const PartMesher* pm : {off.get(), two.get(), one.get(), three.get()}) {
    REQUIRE(pm->face(0).status == cadgeom::Status::ok);
    CHECK(!pm->face(0).capped);
  }
  // (Unbounded, over its area by more than half a percent; bounded at twice the angle, within it.)
  CHECK(excess(off->face(0)) > 0.005);
  CHECK(std::fabs(excess(two->face(0))) < 0.005);
  // (Tighter, more triangles: the thin facets refused are refined.)
  const size_t n0 = off->face(0).triangles.size(), n1 = one->face(0).triangles.size(),
    n2 = two->face(0).triangles.size(), n3 = three->face(0).triangles.size();
  CHECK(n2 > n0);
  CHECK(n1 >= n2);
  CHECK(n2 >= n3);
  CHECK(n3 >= n0);
  // (Without an angle there's nothing to multiply: as unbounded, bit for bit.)
  {
    PartOptions p = options(0.1, 0), q = p;
    q.d.thinTilt = 0;
    PartMesher a(m, p), b(m, q);
    CHECK(sameMesh(a.face(0), b.face(0)));
  }
  // (The stress case: a tenth of the angle, 1.5 degrees, every thin facet nearly flat against its corners: refined
  // down to the floor, it ends, ok and under its point cap, near its area. Without the budget, which would drop the
  // bound once the refinement passed it.)
  {
    PartOptions t = o;
    t.d.thinTilt = 0.1, t.thinTiltBudget = 0;
    const auto tight = std::make_unique<PartMesher>(m, t);
    CHECK(tight->face(0).status == cadgeom::Status::ok);
    CHECK(!tight->face(0).capped);
    CHECK(tight->face(0).triangles.size() > n1);
    CHECK(std::fabs(excess(tight->face(0))) < 0.005);
    cadgeom::Model n = load("distortedNarrow");
    REQUIRE(n.ok());
    PartOptions p = options(0.1, 15 * M_PI / 180);
    p.d.thinTilt = 0.1, p.thinTiltBudget = 0;
    PartMesher a(n, p);
    for (int f = 0; f < n.faces(); f++) {
      CHECK(a.face(f).status == cadgeom::Status::ok);
      CHECK(!a.face(f).capped);
    }
  }
  // (Faces whose thin triangles don't tilt: bit for bit as unbounded.)
  for (const char* name : {"longBand", "bands64", "curvedNarrow"}) {
    cadgeom::Model n = load(name);
    REQUIRE(n.ok());
    PartOptions p = options(0.1, 15 * M_PI / 180), q = p;
    q.d.thinTilt = 0;
    PartMesher a(n, p), b(n, q);
    for (int f = 0; f < n.faces(); f++) {
      if (!sameMesh(a.face(f), b.face(f))) std::printf("  %s face %d: other bits with thinTilt\n", name, f);
      CHECK(sameMesh(a.face(f), b.face(f)));
    }
  }
}

TEST_CASE("PartOptions::thinTiltBudget (2 by default, no floor): a face whose stretched metric keeps refining under "
  "the thin tilt bound meshed without it, as unbounded; a face measured within it, or growing for other reasons, keeps "
  "it, as with no budget; a face under a floor given (thinTiltBudgetFloor) isn't measured") {
  CHECK(PartOptions{}.thinTiltBudget == 2);
  CHECK(PartOptions{}.thinTiltBudgetFloor == 0);
  // (sitStandStretched at d 0.1 and 15 degrees, edges 7.5: under the bound its count passes twice its count without
  // it, so the bound is dropped and its mesh is the unbounded one, bit for bit.)
  {
    cadgeom::Model m = load("sitStandStretched");
    REQUIRE(m.ok());
    PartOptions o = options(0.1, 15 * M_PI / 180);
    o.edgeAngle = 7.5 * M_PI / 180;
    PartOptions u = o;
    u.d.thinTilt = 0;
    PartMesher a(m, o), b(m, u);
    REQUIRE(a.face(0).status == cadgeom::Status::ok);
    CHECK(!a.face(0).capped);
    CHECK(a.face(0).thinTiltFree > 0);
    CHECK(a.face(0).thinTiltDropped > 2 * a.face(0).thinTiltFree);
    CHECK(a.face(0).thinTiltDropped > o.thinTiltBudgetFloor);
    CHECK(!a.face(0).thinTiltRestored);
    CHECK(sameMesh(a.face(0), b.face(0)));
    CHECK(b.face(0).thinTiltDropped == 0);
    CHECK(b.face(0).thinTiltFree == 0);
    // (Without an angle the bound has nothing to multiply, and the budget nothing to drop.)
    PartMesher c(m, options(0.1, 0));
    CHECK(c.face(0).thinTiltDropped == 0);
  }
  // (wgehaeuseTorusKept at d 0.05 and 7.5 degrees, edges 3.75: its count under the bound passes twice its expected
  // count, so its count without it is measured, and its own is within twice that: the bound kept, its mesh as with no
  // budget, bit for bit, not the unbounded one.)
  {
    cadgeom::Model m = load("wgehaeuseTorusKept");
    REQUIRE(m.ok());
    PartOptions o = options(0.05, 7.5 * M_PI / 180);
    o.edgeAngle = 3.75 * M_PI / 180;
    PartOptions z = o, u = o;
    z.thinTiltBudget = 0;
    u.d.thinTilt = 0;
    PartMesher a(m, o), b(m, z), c(m, u);
    REQUIRE(a.face(0).status == cadgeom::Status::ok);
    CHECK(a.face(0).triangles.size() / 3 > o.thinTiltBudgetFloor);
    CHECK(a.face(0).thinTiltDropped == 0);
    CHECK(a.face(0).thinTiltFree == 0);
    CHECK(sameMesh(a.face(0), b.face(0)));
    CHECK(!sameMesh(a.face(0), c.face(0)));
  }
  // (wgehaeuseConeRounds at d 0.05 and 7.5 degrees, edges 3.75: its rounds more than double its count with or without
  // the bound, so its count without it is measured again on its boundary as it then is, and the bound kept. Under a
  // floor of 10,000 it is never measured: as with no budget too.)
  {
    cadgeom::Model m = load("wgehaeuseConeRounds");
    REQUIRE(m.ok());
    PartOptions o = options(0.05, 7.5 * M_PI / 180);
    o.edgeAngle = 3.75 * M_PI / 180;
    PartOptions high = o, z = o;
    high.thinTiltBudgetFloor = 10000;
    z.thinTiltBudget = 0;
    PartMesher a(m, o), b(m, z), c(m, high);
    REQUIRE(a.face(0).status == cadgeom::Status::ok);
    CHECK(a.face(0).thinTiltDropped == 0);
    CHECK(sameMesh(a.face(0), b.face(0)));
    CHECK(sameMesh(c.face(0), b.face(0)));
  }
}

TEST_CASE("PartOptions::thinTiltRestore (0.05 by default): a face the budget left without the thin tilt bound that "
  "ends the rounds past 1 + it over its patch given the bound back, its area within 1 % of its mesh under the bound "
  "with no budget; at 0, or at a limit it doesn't pass, left without it, more than 5 % over that area") {
  CHECK(PartOptions{}.thinTiltRestore == 0.05);
  // (raceCarRestored at d 0.1 and 15 degrees, edges 7.5: its bound dropped at its first meshing, and the face, meshed
  // without it, ends the rounds about 8 % over its patch.)
  cadgeom::Model m = load("raceCarRestored");
  REQUIRE(m.ok());
  PartOptions o = options(0.1, 15 * M_PI / 180);
  o.edgeAngle = 7.5 * M_PI / 180;
  PartOptions never = o, loose = o, bounded = o, unbounded = o;
  never.thinTiltRestore = 0;
  loose.thinTiltRestore = 0.5;
  bounded.thinTiltBudget = 0;
  unbounded.d.thinTilt = 0;
  PartMesher a(m, o), b(m, never), c(m, loose), z(m, bounded), u(m, unbounded);
  for (const PartMesher* p : {&a, &b, &c, &z, &u}) REQUIRE(p->face(0).status == cadgeom::Status::ok);
  const double ref = meshArea(z.face(0));
  CHECK(a.face(0).thinTiltDropped > 2 * a.face(0).thinTiltFree);
  CHECK(a.face(0).thinTiltRestored);
  CHECK(std::fabs(meshArea(a.face(0)) / ref - 1) < 0.01);
  // (Meshed again under the bound it asks for its edges' splits (14), which only rounds run after it carry out.)
  CHECK(a.face(0).splitsWanted == z.face(0).splitsWanted);
  CHECK(a.rounds() > b.rounds());
  CHECK(b.face(0).thinTiltDropped > 2 * b.face(0).thinTiltFree);
  CHECK(!b.face(0).thinTiltRestored);
  CHECK(meshArea(b.face(0)) / ref - 1 > 0.05);
  CHECK(c.face(0).thinTiltDropped > 0);
  CHECK(!c.face(0).thinTiltRestored);
  CHECK(sameMesh(c.face(0), b.face(0)));
  CHECK(z.face(0).thinTiltDropped == 0);
  CHECK(!z.face(0).thinTiltRestored);
  // (Without the bound from the start, over its patch as b is, but never dropped: nothing given back.)
  CHECK(meshArea(u.face(0)) / ref - 1 > 0.05);
  CHECK(u.face(0).thinTiltDropped == 0);
  CHECK(!u.face(0).thinTiltRestored);
}

TEST_CASE("collapseTurned's sweeps taking fewer turned: lmp1FewerTurned's #1082378, its turned triangles at the "
  "boundary each collapse of which leaves one turned, mended; every face meshed") {
  cadgeom::Model m = load("lmp1FewerTurned");
  REQUIRE(m.ok());
  PartOptions o = options(0.1, 15 * M_PI / 180);
  o.edgeAngle = 7.5 * M_PI / 180;
  // (Thin facets' tilt unbounded, Deflections::thinTilt 0: bounded, refinement leaves fewer turned there to mend.)
  o.d.thinTilt = 0;
  // (Its pole rings' segments not frozen, PartOptions::freezeRings: frozen, refinement beside its ring leaves the face
  // too few turned to show the sweeps.)
  o.freezeRings = false;
  REQUIRE(o.collapseTurned);
  // (The output's origin as the importer sets it, the centre of the vertices' box: they turn as shipped.)
  Vec3 lo{INFINITY, INFINITY, INFINITY}, hi{-INFINITY, -INFINITY, -INFINITY};
  for (int i = 0; i < m.vertices(); i++) {
    const Vec3 p = m.vertexPoint(i);
    lo = {std::fmin(lo.x, p.x), std::fmin(lo.y, p.y), std::fmin(lo.z, p.z)};
    hi = {std::fmax(hi.x, p.x), std::fmax(hi.y, p.y), std::fmax(hi.z, p.z)};
  }
  o.outputOrigin[0] = 0.5 * (lo.x + hi.x), o.outputOrigin[1] = 0.5 * (lo.y + hi.y);
  o.outputOrigin[2] = 0.5 * (lo.z + hi.z);
  PartMesher on(m, o);
  o.collapseTurned = false;
  PartMesher off(m, o);
  const uint32_t* id = m.u32(CBR_FACE_ID);
  int seen = 0;
  for (int f = 0; f < m.faces(); f++) {
    REQUIRE(on.face(f).status == cadgeom::Status::ok);
    CHECK_EQ(on.face(f).defectTurned, 0);
    if (id[f] != 1082378) continue;
    seen++;
    // (Turned without the collapse, at the boundary: each corner the collapse may move in a fan round an edge's.)
    CHECK(off.face(f).defectTurned >= 2);
    CHECK(on.face(f).collapsed >= 2);
  }
  CHECK_EQ(seen, 1);
}

TEST_CASE("collapseTurned's sweeps taking fewer turned take only collapses that lessen them: lmp1FewerLeft's "
  "#1039663, left with fewer than the first sweep leaves") {
  cadgeom::Model m = load("lmp1FewerLeft");
  REQUIRE(m.ok());
  PartOptions o = options(0.1, 15 * M_PI / 180);
  o.edgeAngle = 7.5 * M_PI / 180;
  Vec3 lo{INFINITY, INFINITY, INFINITY}, hi{-INFINITY, -INFINITY, -INFINITY};
  for (int i = 0; i < m.vertices(); i++) {
    const Vec3 p = m.vertexPoint(i);
    lo = {std::fmin(lo.x, p.x), std::fmin(lo.y, p.y), std::fmin(lo.z, p.z)};
    hi = {std::fmax(hi.x, p.x), std::fmax(hi.y, p.y), std::fmax(hi.z, p.z)};
  }
  o.outputOrigin[0] = 0.5 * (lo.x + hi.x), o.outputOrigin[1] = 0.5 * (lo.y + hi.y);
  o.outputOrigin[2] = 0.5 * (lo.z + hi.z);
  PartMesher pm(m, o);
  const uint32_t* id = m.u32(CBR_FACE_ID);
  int seen = 0;
  for (int f = 0; f < m.faces(); f++) {
    if (id[f] != 1039663) continue;
    seen++;
    REQUIRE(pm.face(f).status == cadgeom::Status::ok);
    CHECK(pm.face(f).loosened);
    // (5 after the first sweep; a collapse leaving as many turned taken too ends with 5 again, its points gone.)
    CHECK(pm.face(f).defectTurned > 0);
    CHECK(pm.face(f).defectTurned <= 3);
  }
  CHECK_EQ(seen, 1);
}

TEST_CASE("collapseNeedles (on by default): no face left more turned than off; run after collapseTurned, which it "
  "would take a mend from before it (lmp1NeedleOrder's #1040745)") {
  cadgeom::Model m = load("lmp1NeedleOrder");
  REQUIRE(m.ok());
  PartOptions o = options(0.1, 15 * M_PI / 180);
  REQUIRE(o.collapseNeedles);
  o.collapseNeedles = false;
  // (The output's origin as the importer sets it, the centre of the vertices' box: the needles turn as shipped.)
  Vec3 lo{INFINITY, INFINITY, INFINITY}, hi{-INFINITY, -INFINITY, -INFINITY};
  for (int i = 0; i < m.vertices(); i++) {
    const Vec3 p = m.vertexPoint(i);
    lo = {std::fmin(lo.x, p.x), std::fmin(lo.y, p.y), std::fmin(lo.z, p.z)};
    hi = {std::fmax(hi.x, p.x), std::fmax(hi.y, p.y), std::fmax(hi.z, p.z)};
  }
  o.outputOrigin[0] = 0.5 * (lo.x + hi.x), o.outputOrigin[1] = 0.5 * (lo.y + hi.y);
  o.outputOrigin[2] = 0.5 * (lo.z + hi.z);
  PartMesher off(m, o);
  o.collapseNeedles = true;
  PartMesher on(m, o);
  const uint32_t* id = m.u32(CBR_FACE_ID);
  int seen = 0;
  for (int f = 0; f < m.faces(); f++) {
    REQUIRE(off.face(f).status == cadgeom::Status::ok);
    REQUIRE(on.face(f).status == cadgeom::Status::ok);
    CHECK(on.face(f).defectTurned <= off.face(f).defectTurned);
    if (id[f] == 1040745) {
      seen++;
      CHECK_EQ(on.face(f).defectTurned, 0);
    }
  }
  CHECK_EQ(seen, 1);
}
TEST_CASE("retryStretch: a lantern at its point cap (still ok when the retry decides, failCapped failing it after) "
  "retried as a lantern, mended by the capped stretch's fewer points: lanternBand5 capped at 1600 points, failing "
  "without the retry, ok with it") {
  cadgeom::Model m = load("lanternBand5");
  REQUIRE(m.ok());
  PartOptions o = options(0.1, 0.26);
  o.maxPointsPerFace = 1600;
  o.failCapped = true;
  o.keepDefects = false;
  o.retryStretch = 0;
  PartMesher plain(m, o);
  CHECK(plain.face(0).status == cadgeom::Status::noConvergence);
  CHECK(plain.face(0).code == FaceCause::capped);
  o.retryStretch = 16;
  PartMesher retried(m, o);
  if (retried.face(0).status != cadgeom::Status::ok) std::printf("  retried: %s\n", retried.face(0).cause.c_str());
  CHECK(retried.face(0).status == cadgeom::Status::ok);
  CHECK(retried.face(0).code == FaceCause::none);
  CHECK(retried.face(0).retried);
}
TEST_CASE("retryStretch: a failed face (its boundary crossing itself in (u, v)) not retried, the split rounds "
  "mending it: retryBoundaryCut (bug24383_224013 #11's #10152) at the medium profile, meshed; were failed faces "
  "retried, it would end failed so") {
  cadgeom::Model m = load("retryBoundaryCut");
  REQUIRE(m.ok());
  PartOptions o = options(0.1, 15 * M_PI / 180);
  o.edgeAngle = 7.5 * M_PI / 180;
  PartMesher pm(m, o);
  const FaceMesh& fm = pm.face(0);
  if (fm.status != cadgeom::Status::ok) std::printf("  retryBoundaryCut: %s\n", fm.cause.c_str());
  CHECK(fm.status == cadgeom::Status::ok);
  CHECK(fm.code == FaceCause::none);
  CHECK(!fm.retried);
  CHECK(fm.triangles.size() > 300);
  CHECK(pm.rounds() > 1);
}

TEST_CASE("chainSplits: tailCorner at 0.1 mm, its refusals round its apex-like corner halving with the spans, each "
  "round asking the halves of the last's at an edge's end: the run split in one, in fewer rounds than a round a "
  "halving down to the floor; no span at the corner under half the floor, nor many more samples on its edges than the "
  "rounds alone leave") {
  // The truth by hand: the refusals at the corner reach some 12 spans out whatever their size (a triangle beside the
  // edge k spans from the corner spans about 1 / k radians round it, the normal turning some 3 radians a radian
  // there), so each round halves the spans near the corner until they're within the floor (0.01 mm): from about 1 mm,
  // log2(100), some 7 rounds. Seeing the chain takes two; splitting it leaves at most a round or two more.
  cadgeom::Model m = load("tailCorner");
  REQUIRE(m.ok());
  PartOptions on = options(0.1, 0.26), off = on;
  off.chainSplits = false;
  CHECK(PartOptions{}.chainSplits);
  PartMesher a(m, on), b(m, off);
  CHECK(b.rounds() >= 9);
  CHECK(a.rounds() + 3 <= b.rounds());
  CHECK(a.chainsSplit() >= 1);
  CHECK_EQ(b.chainsSplit(), 0);
  for (const PartMesher* pm : {&a, &b}) {
    CHECK(pm->face(0).status == cadgeom::Status::ok);
    CHECK(pm->face(0).rejected.empty());
  }
  // The edges ending at the corner: on each, the spans' chords and the samples.
  const Vec3 corner{304.8 * 206.5, 0, 304.8 * 5.2495985};
  const double floor = refinementFloor(cadgeom::Tolerances(m).part(), 0.1);
  int edges = 0;
  for (int e = 0; e < m.edges(); e++) {
    const EdgeSamples &x = a.edges().edge(e), &y = b.edges().edge(e);
    if (!(norm(x.points.front() - corner) < 1e-6 || norm(x.points.back() - corner) < 1e-6)) continue;
    edges++;
    for (size_t i = 0; i + 1 < x.points.size(); i++) CHECK(norm(x.points[i + 1] - x.points[i]) > 0.5 * floor);
    CHECK(x.points.size() <= 3 * y.points.size() / 2);
  }
  CHECK_EQ(edges, 2);
}

TEST_CASE("chainContinues: a run that halved since the last round, or shrank further, continues a chain; one asked "
  "again at about its width, or wider, doesn't") {
  // (Halving the spans by the end each round shrinks the run to about half; a third of it and less, the rounds having
  // halved more than once, still a chain. Nine tenths, the same width or wider: the same refusals asked again.)
  for (double r : {0.5, 0.3, 0.1, 0.6}) CHECK(chainContinues(r * 2.0, 2.0));
  for (double r : {0.9, 1.0, 1.2}) CHECK(!chainContinues(r * 2.0, 2.0));
}

TEST_CASE("Deflections::byInversion on a whole face: noseSpan at 1 mm, its rows bunched along its axis, meshed within "
  "a few times the triangles its metric expects, each triangle within d of the surface by its lattice, those "
  "accepted by inversion counted (FaceMesh::byInversion); without it, refinement runs to the point cap") {
  cadgeom::Model m = load("noseSpan");
  REQUIRE(m.ok());
  PartOptions on = options(1, 0.26), off = on;
  on.capFloor = off.capFloor = 20000;
  off.d.byInversion = false;
  off.failCapped = false;
  PartMesher a(m, on), b(m, off);
  const FaceMesh &x = a.face(0), &y = b.face(0);
  REQUIRE(x.status == cadgeom::Status::ok);
  CHECK(!x.capped);
  CHECK(x.rejected.empty());
  CHECK(x.triangles.size() / 3 <= 8 * x.capExpected);
  CHECK(x.byInversion > 0);
  CHECK(static_cast<size_t>(x.byInversion) <= x.triangles.size() / 3);
  cadgeom::Status st;
  auto s = cadgeom::makeSurface(m, m.faceSurface(0), st);
  REQUIRE(s);
  int past = 0;
  for (size_t t = 0; t + 2 < x.triangles.size(); t += 3) {
    Vec3 p[3];
    cadgeom::Vec2 uv[3];
    for (int k = 0; k < 3; k++) p[k] = x.points[x.triangles[t + k]], uv[k] = x.uv[x.triangles[t + k]];
    past += !latticeWithin(*s, p, uv, 1.0, 1.0);
  }
  CHECK_EQ(past, 0);
  CHECK(y.capped);
  CHECK_EQ(y.byInversion, 0);
}
