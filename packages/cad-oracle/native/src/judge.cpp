// Oracle::judgeFace (oracle.h): a face's mesh against its surface, sampled; Oracle::judgeEdge an edge's polyline
// against its curve. Written from the criteria's definitions
// (cad-scene's records: crit-distance, crit-angle), never from tess-kerne's code, so a check of one's measuring against
// the other's stays independent; which triangles the angle takes is the crit-angle rule every backend is judged by,
// cad-geom's facet_rule.h, which tess-kerne's measure shares (its reasons in this package's dev notes).

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <vector>

#include "cad_geom/elementary.h"
#include "cad_geom/facet_rule.h"
#include "oracle_impl.h"

namespace cadoracle {

using cadgeom::LocalFoot;
using cadgeom::Range;
using cadgeom::SurfaceDomain;
using cadgeom::SurfaceInversion;
using cadgeom::SurfacePoint;
using cadgeom::Vec2;

namespace {

/**
 * A local foot within this share of the deflection is taken as the sample's distance; past it the global search, whose
 * distance is never more than a local foot's: a value within the deflection may be an overestimate only where the
 * surface comes back nearer elsewhere, and a value past it is the global search's.
 */
constexpr double kLocalShare = 1;
/** The global search's tolerance, as a share of the deflection (its feet clustered within it; the distance exact). */
constexpr double kInvertShare = 1e-2;
/**
 * A failed local foot's window: the seed's (u, v) +/- this many times the point's 3D distance from the seed's point,
 * over the surface's speed there in each direction (a local foot stalls where the speed changes fast: the window's
 * margin is for that).
 */
constexpr double kWindowReach = 8;

/** One sample's foot: its distance (NaN where unresolved), (u, v), and whether it's at a singularity. */
struct Foot {
  double distance = NAN;
  Vec2 uv;
  bool singular = false;
};


/**
 * An edge of the face, for the corners' allowances: its curve and range, its tolerance (the part's widened by its own),
 * samples along it (on the curve) and their box widened by the tolerance and half the longest step between samples.
 */
struct NearEdge {
  const cadgeom::Curve* curve = nullptr;
  Range range;
  double tol = 0;
  std::vector<double> ts;
  std::vector<Vec3> at;
  Vec3 lo, hi;
};

/** Samples per smooth span of an edge, and at most this many over an edge. */
constexpr int kEdgeSpanSamples = 8, kEdgeSamples = 512;
/** Newton's steps from each start, and halvings of a step that doesn't come nearer. */
constexpr int kEdgeNewton = 16, kEdgeHalvings = 12;

/** Builds `e`'s samples and box; false where the curve can't be sampled. */
bool sampleEdge(NearEdge& e) {
  std::vector<double> br;
  e.curve->breaks(e.range, br);
  if (br.size() < 2) br = {e.range.lo, e.range.hi};
  const int spans = static_cast<int>(br.size()) - 1;
  const int per = std::max(1, std::min(kEdgeSpanSamples, kEdgeSamples / spans));
  cadgeom::CurvePoint q;
  for (int i = 0; i < spans; i++)
    for (int k = 0; k < per + (i + 1 == spans ? 1 : 0); k++) {
      const double t = br[i] + (br[i + 1] - br[i]) * k / per;
      if (const Status st = e.curve->eval(t, 0, q); st != Status::ok && st != Status::outOfDomain) return false;
      e.ts.push_back(t), e.at.push_back(q.p);
    }
  double step = 0;
  e.lo = e.hi = e.at[0];
  for (size_t i = 0; i < e.at.size(); i++) {
    const Vec3 p = e.at[i];
    e.lo = {std::fmin(e.lo.x, p.x), std::fmin(e.lo.y, p.y), std::fmin(e.lo.z, p.z)};
    e.hi = {std::fmax(e.hi.x, p.x), std::fmax(e.hi.y, p.y), std::fmax(e.hi.z, p.z)};
    if (i) step = std::fmax(step, norm(p - e.at[i - 1]));
  }
  const double w = e.tol + 0.5 * step;
  e.lo = e.lo - Vec3{w, w, w}, e.hi = e.hi + Vec3{w, w, w};
  return true;
}

/**
 * x's distance from the edge's curve, no more than its nearest sample's: from each sample nearer than both its
 * neighbours (a local least), and from inside each span between samples whose chord x falls across (its foot on the
 * chord strictly inside it), at the parameter of x's share of the chord: a least between two samples, which at a
 * cusp or a fold the other branch can take from both ends (its samples nearer; C' at a sample, a break, the other
 * branch's, or 0 at a cusp, Newton from it going there or nowhere), damped Newton steps on (C(t) - x) . C'(t)
 * within the range, a step that doesn't come nearer halved (a fast-turning curve's full step overshoots), the least
 * kept.
 */
double edgeDistance(const NearEdge& e, Vec3 x, int64_t& work) {
  const size_t n = e.at.size();
  std::vector<double> ds(n);
  double best = INFINITY;
  for (size_t i = 0; i < n; i++) ds[i] = norm(e.at[i] - x);
  const auto least = [&](size_t i) { return !((i > 0 && ds[i - 1] < ds[i]) || (i + 1 < n && ds[i + 1] < ds[i])); };
  // Newton from t (its distance d), the least kept.
  const auto descend = [&](double t, double d) {
    work++;
    cadgeom::CurvePoint q;
    for (int it = 0; it < kEdgeNewton; it++) {
      if (e.curve->eval(t, 2, q) != Status::ok) break;
      const Vec3 g = q.p - x;
      const double f = dot(g, q.d1), df = dot(q.d1, q.d1) + dot(g, q.d2);
      // (Where the second derivative makes Newton's slope wrong, a steepest step sized by the first.)
      double step = df > 0 ? -f / df : -f / std::fmax(dot(q.d1, q.d1), 1e-300);
      bool nearer = false;
      for (int h = 0; h < kEdgeHalvings && !nearer; h++, step *= 0.5) {
        const double tn = std::clamp(t + step, e.range.lo, e.range.hi);
        cadgeom::CurvePoint qn;
        if (e.curve->eval(tn, 0, qn) != Status::ok) continue;
        if (const double dn = norm(qn.p - x); dn < d) d = dn, t = tn, nearer = true, work++;
      }
      if (!nearer) break;
    }
    best = std::fmin(best, d);
  };
  for (size_t i = 0; i < n; i++) {
    if (least(i)) descend(e.ts[i], ds[i]);
    if (i + 1 == n) continue;
    // (From inside the span, at x's share of the chord: C' at a sample can be the other branch's, or 0 at a cusp.)
    const Vec3 c = e.at[i + 1] - e.at[i];
    const double cc = dot(c, c), w = dot(x - e.at[i], c);
    cadgeom::CurvePoint q;
    if (!(cc > 0 && w > 0 && w < cc)) continue;
    const double t = e.ts[i] + (w / cc) * (e.ts[i + 1] - e.ts[i]);
    if (e.curve->eval(t, 0, q) == Status::ok) descend(t, norm(q.p - x));
  }
  return best;
}

/**
 * x's distance from the infinite shape a B-spline is proven to be (`e`, kind not none), in closed form: a cylinder, a
 * sphere, a torus whole; a cone its nappe the patch is on (exactlyElementary fits it there), from its apex on, as the
 * judge clips a cone's domain at its apex. In the plane through the axis and x, with rho >= 0 its distance from the
 * axis, the nappe's nearer generator is the ray from the apex at the semi-angle a to the axis (the other's mirror
 * image is never nearer).
 */
double shapeDistance(const cadgeom::Elementary& e, Vec3 x) {
  const Vec3 w = x - e.centre;
  if (e.kind == cadgeom::Elementary::Kind::sphere) return std::fabs(norm(w) - e.radius);
  const double h = dot(w, e.axis), rho = norm(w - h * e.axis);
  switch (e.kind) {
    case cadgeom::Elementary::Kind::cylinder: return std::fabs(rho - e.radius);
    case cadgeom::Elementary::Kind::torus: return std::fabs(std::hypot(rho - e.radius, h) - e.second);
    case cadgeom::Elementary::Kind::cone: {
      const double sa = std::sin(e.second), ca = std::cos(e.second), apex = -e.radius / std::tan(e.second);
      const double qr = rho, qh = h - apex, along = qr * sa + qh * ca;
      return along <= 0 ? std::hypot(qr, qh) : std::fabs(qr * ca - qh * sa);
    }
    default: return NAN;
  }
}

/** b moved by whole periods to within half a period of a, in each periodic direction. */
Vec2 unwrap(Vec2 a, Vec2 b, const SurfaceDomain& d) {
  if (d.uPeriod > 0) b.x += std::round((a.x - b.x) / d.uPeriod) * d.uPeriod;
  if (d.vPeriod > 0) b.y += std::round((a.y - b.y) / d.vPeriod) * d.vPeriod;
  return b;
}

} // namespace

const cadgeom::Model& Oracle::model() const { return impl_->model; }

FaceJudgement Oracle::judgeFace(int face, const JudgedTriangles& m, double deflection, double angleLimit,
  JudgeScratch& scratch, bool exact) {
  Impl& I = *impl_;
  FaceJudgement out;
  const Surface* S = I.faceSurface(face);
  if (!S || m.triangles <= 0 || !(deflection > 0)) return out;
  SurfaceDomain D = S->domain();
  const double sense = I.model.u8(CBR_FACE_SAME_SENSE)[face] ? 1 : -1;
  const double localLimit = kLocalShare * deflection, tol = kInvertShare * deflection;
  // The surface's poles and apexes: a foot within tol of one is singular, wherever it was found. A local foot is never
  // told so, and on a surface whose domain runs past its apex (a cone's both nappes) one from a vertex a rounding past
  // the apex lands on the other nappe, its normal reversed.
  std::vector<cadgeom::Singularity> singular;
  S->singularities(singular);
  std::erase_if(singular, [](const cadgeom::Singularity& s) { return s.kind == cadgeom::Singularity::normalVanishes; });
  const auto atSingular = [&](Vec3 p) {
    for (const cadgeom::Singularity& s : singular)
      if (norm(p - s.point) <= tol) return true;
    return false;
  };
  // The domain searched ends at a pole's or apex's line on the side the face's loops lie: a cone's domain holds both
  // nappes, and a point inside one near its axis is as near the other nappe as its own, or nearer (bug30014's cones
  // read 118 deg on correct meshes).
  Range bu, bv;
  if (I.loopsBox(face, bu, bv))
    for (const cadgeom::Singularity& s : singular) {
      const bool alongU = s.isoU;
      if ((alongU ? D.uPeriod : D.vPeriod) > 0) continue;
      Range& d = alongU ? D.u : D.v;
      const Range& b = alongU ? bu : bv;
      const double eps = 1e-9 * (1 + std::fabs(s.at));
      if (b.hi <= s.at + eps) d.hi = std::fmin(d.hi, s.at);
      else if (b.lo >= s.at - eps) d.lo = std::fmax(d.lo, s.at);
    }
  // A local foot (which knows only the surface's own domain) outside the clipped domain is on the wrong side.
  const auto inside = [&](Vec2 uv) {
    return (D.uPeriod > 0 || (uv.x >= D.u.lo && uv.x <= D.u.hi)) &&
      (D.vPeriod > 0 || (uv.y >= D.v.lo && uv.y <= D.v.hi));
  };

  // The face's vertices numbered locally, in the order its triangles first use them (scratch.local: -1 where unused,
  // restored before returning).
  std::vector<int32_t>& local = scratch.local;
  if (static_cast<int64_t>(local.size()) < m.vertices) local.resize(m.vertices, -1);
  std::vector<uint32_t> verts;
  const uint32_t* T = m.indices;
  for (int64_t k = 0; k < 3 * m.triangles; k++) {
    const uint32_t v = T[k];
    if (v >= static_cast<uint32_t>(m.vertices)) {
      for (uint32_t w : verts) local[w] = -1;
      return out;
    }
    if (local[v] < 0) local[v] = static_cast<int32_t>(verts.size()), verts.push_back(v);
  }
  const int nv = static_cast<int>(verts.size());
  const auto P = [&](uint32_t v) {  // relative to the part's origin
    return Vec3{m.positions[3 * v], m.positions[3 * v + 1], m.positions[3 * v + 2]};
  };
  const auto L = [&](int64_t k) { return local[T[k]]; };

  // Boundary vertices: at a fan's end (cadgeom::fanEnds; a vertex on a non-manifold or inconsistently wound fan reads
  // as boundary too, and only seeds then).
  const std::vector<uint8_t> end = cadgeom::fanEnds(m.triangles, nv, L);
  out.boundaryWork += 3 * m.triangles;

  // A point's foot: from `seed` locally where that lands within localLimit; else the global search in a window round
  // the seed, where that lands within it; else the global search over the domain (`exact`: that alone). Each global
  // search is for the distance alone (a point at it, the normal's there): a window's distance is never less than the
  // domain's, so a foot taken from a window can only overstate a distance, as a local one can.
  const auto global = [&](Vec3 x, Range ru, Range rv, const Vec2* seed, Foot& f, int64_t& rects) {
    const SurfaceInversion inv = cadgeom::invertSurface(*S, x, ru, rv, tol, seed, nullptr, true);
    rects += inv.rects;
    if (inv.status != Status::ok) return false;
    f.distance = inv.distance, f.uv = inv.uv, f.singular = atSingular(inv.foot);
    return true;
  };
  const auto foot = [&](Vec3 rel, const Vec2* seed) {
    const Vec3 x = rel + m.origin;
    Foot f;
    if (seed && !exact) {
      const LocalFoot lf = cadgeom::localFoot(*S, x, *seed, true);
      out.local++;
      if (lf.status == Status::ok && lf.distance <= localLimit && inside(lf.uv)) {
        f.distance = lf.distance, f.uv = lf.uv, f.singular = atSingular(lf.point);
        return f;
      }
      SurfacePoint sp;
      if (S->eval(seed->x, seed->y, 1, sp) == Status::ok) {
        const double reach = kWindowReach * norm(x - sp.p) + tol, su = norm(sp.du), sv = norm(sp.dv);
        const auto window = [&](double at, double speed, Range whole, double period) {
          const Range w{at - reach / speed, at + reach / speed};
          if (period > 0) return w.hi - w.lo < period ? w : whole;
          return Range{std::fmax(w.lo, whole.lo), std::fmin(w.hi, whole.hi)};
        };
        if (su > 0 && sv > 0) {
          out.windowed++;
          if (global(x, window(seed->x, su, D.u, D.uPeriod), window(seed->y, sv, D.v, D.vPeriod), seed, f,
            out.windowRects) &&
            f.distance <= localLimit)
            return f;
          f = Foot{};
        }
      }
    }
    out.global++;
    global(x, D.u, D.v, seed, f, out.globalRects);
    return f;
  };
  double worst = -1;
  // A rational B-spline proven exactly elementary is judged against its shape, unbounded (shapeDistance); any other
  // surface by the feet, clamped to its domain.
  const cadgeom::Elementary ex = I.model.surfaceKind(I.model.faceSurface(face)) == CBR_SURFACE_BSPLINE
    ? cadgeom::exactlyElementary(I.model, I.model.faceSurface(face)) : cadgeom::Elementary{};
  const bool proven = ex.kind != cadgeom::Elementary::Kind::none;
  const auto count = [&](const Foot& f, Vec3 rel) {
    const double d = proven ? shapeDistance(ex, rel + m.origin) : f.distance;
    if (!std::isnan(d)) worst = std::fmax(worst, d);
  };

  // The vertices, across the mesh's adjacency (each seeded by the neighbour that reached it; the first of each
  // connected piece unseeded), so the triangles' order doesn't decide how many go unseeded.
  std::vector<int64_t> first(nv + 1, 0);
  for (int64_t k = 0; k < 3 * m.triangles; k++) first[L(k) + 1]++;
  for (int i = 0; i < nv; i++) first[i + 1] += first[i];
  std::vector<int64_t> at(first.begin(), first.end() - 1), incident(3 * m.triangles);
  for (int64_t k = 0; k < 3 * m.triangles; k++) incident[at[L(k)]++] = k / 3;
  std::vector<Foot> vf(nv);
  std::vector<uint8_t> found(nv, 0);
  std::vector<int> queue;
  queue.reserve(nv);
  const auto visit = [&](int v, const Vec2* seed) {
    vf[v] = foot(P(verts[v]), seed), found[v] = 1;
    out.samples++;
    if (!end[v]) count(vf[v], P(verts[v]));
    queue.push_back(v);
  };
  for (int v0 = 0; v0 < nv; v0++) {
    if (found[v0]) continue;
    size_t head = queue.size();
    visit(v0, nullptr);
    for (; head < queue.size(); head++) {
      const int a = queue[head];
      for (int64_t e = first[a]; e < first[a + 1]; e++)
        for (int c = 0; c < 3; c++) {
          const int b = L(3 * incident[e] + c);
          if (!found[b]) visit(b, std::isnan(vf[a].distance) ? nullptr : &vf[a].uv);
        }
    }
  }

  // Each corner's allowance for its facet (the user's decision): a corner within its own tolerance of the surface is
  // taken at its foot for the facet, so a gap the model allows doesn't tilt it. The tolerance is the part's, or for a
  // boundary corner farther than that, the largest of a vertex's of the face it's within and an edge's of the face
  // it's within (the edge's curve within its tolerance: a mesh vertex on that edge); looked up only where needed, the
  // edge that held the last corner tried first.
  const double partTol = I.tols.part();
  std::vector<NearEdge> nearEdges;
  std::vector<std::pair<Vec3, double>> nearVertices;
  bool nearBuilt = false;
  size_t lastEdge = 0;
  const auto buildNear = [&] {
    nearBuilt = true;
    const cadgeom::Model& M = I.model;
    std::vector<int> vs;
    for (int l = M.faceFirstLoop(face); l < M.faceFirstLoop(face) + M.faceLoopCount(face); l++) {
      if (M.loopKind(l) != CBR_LOOP_EDGE) continue;
      for (int c = M.loopFirst(l); c < M.loopFirst(l) + M.loopCount(l); c++) {
        const int e = M.coedgeEdge(c);
        vs.push_back(M.edgeStart(e)), vs.push_back(M.edgeEnd(e));
        NearEdge ne;
        double t0, t1;
        if (M.edgeCurve(e) < 0 || !(ne.curve = I.curve(M.edgeCurve(e))) || !I.edgeParams(e, t0, t1)) continue;
        ne.range = {std::fmin(t0, t1), std::fmax(t0, t1)}, ne.tol = I.tols.edge(e);
        out.allowanceWork++;
        if (sampleEdge(ne)) nearEdges.push_back(std::move(ne));
      }
    }
    std::sort(vs.begin(), vs.end());
    vs.erase(std::unique(vs.begin(), vs.end()), vs.end());
    for (int v : vs) {
      if (v < 0) continue;
      const double t = M.f64(CBR_VERTEX_TOLERANCE)[v];
      nearVertices.push_back({M.vertexPoint(v), std::isfinite(t) && t > partTol ? t : partTol});
    }
  };
  const auto allowance = [&](int v) {
    double t = partTol;
    if (!(vf[v].distance > partTol) || !end[v]) return t;
    if (!nearBuilt) buildNear();
    const Vec3 x = P(verts[v]) + m.origin;
    for (const auto& [p, vt] : nearVertices)
      if (norm(x - p) <= vt) t = std::fmax(t, vt);
    for (size_t k = 0; k < nearEdges.size(); k++) {
      const size_t i = (lastEdge + k) % nearEdges.size();
      const NearEdge& e = nearEdges[i];
      out.allowanceWork++;
      if (x.x < e.lo.x || x.y < e.lo.y || x.z < e.lo.z || x.x > e.hi.x || x.y > e.hi.y || x.z > e.hi.z) continue;
      if (edgeDistance(e, x, out.allowanceWork) <= e.tol) {
        t = std::fmax(t, e.tol), lastEdge = i;
        break;
      }
    }
    if (t > partTol) out.allowed++;
    return t;
  };
  // The corners as the facets take them: at their feet where within their allowance (not at a pole or apex).
  std::vector<Vec3> corner(nv);
  for (int v = 0; v < nv; v++) {
    corner[v] = P(verts[v]);
    SurfacePoint sp;
    if (!std::isnan(vf[v].distance) && !vf[v].singular && vf[v].distance <= allowance(v) &&
        S->eval(vf[v].uv.x, vf[v].uv.y, 0, sp) == Status::ok)
      corner[v] = sp.p - m.origin;
  }

  // The sides' middles, each once: the sides as (smaller, larger) local vertex, sorted, a triangle's sides found by
  // binary search.
  std::vector<uint64_t> sides(3 * m.triangles);
  for (int64_t t = 0; t < m.triangles; t++)
    for (int c = 0; c < 3; c++) {
      const uint32_t a = L(3 * t + c), b = L(3 * t + (c + 1) % 3);
      sides[3 * t + c] = (static_cast<uint64_t>(std::min(a, b)) << 32) | std::max(a, b);
    }
  std::vector<uint64_t> keys(sides);
  std::sort(keys.begin(), keys.end());
  // A side one triangle uses is on the face's boundary (its loops, a seam's two sides): its middle is the edge's
  // chord's, judged against the edge's curve (crit-edge-distance), not here; still sampled, for the angle.
  std::vector<uint8_t> boundarySide;
  {
    size_t n = 0;
    for (size_t k = 0; k < keys.size();) {
      size_t e = k + 1;
      while (e < keys.size() && keys[e] == keys[k]) e++;
      keys[n++] = keys[k], boundarySide.push_back(e - k == 1);
      k = e;
    }
    keys.resize(n);
  }
  const auto mean = [&](std::initializer_list<int> cs, Vec2& seed) {
    bool first = true;
    Vec2 s{0, 0}, a{0, 0};
    int n = 0;
    for (int c : cs) {
      if (std::isnan(vf[c].distance)) continue;
      const Vec2 u = first ? vf[c].uv : unwrap(a, vf[c].uv, D);
      if (first) a = u, first = false;
      s = s + u, n++;
    }
    if (n) seed = (1.0 / n) * s;
    return n > 0;
  };
  std::vector<Foot> mf(keys.size());
  for (size_t k = 0; k < keys.size(); k++) {
    const int a = static_cast<int>(keys[k] >> 32), b = static_cast<int>(keys[k] & 0xffffffffu);
    Vec2 seed;
    const bool seeded = mean({a, b}, seed);
    const Vec3 x = 0.5 * (P(verts[a]) + P(verts[b]));
    mf[k] = foot(x, seeded ? &seed : nullptr);
    out.samples++;
    if (!boundarySide[k]) count(mf[k], x);
  }

  // The crit-angle rule (cad-geom's facet_rule.h) over the face's loops' box: each vertex as shipped, a fan's end
  // off the surface by its foot's distance.
  Range ru{-INFINITY, INFINITY}, rv{-INFINITY, INFINITY};
  const bool boxed = I.loopsBox(face, ru, rv);
  const cadgeom::FacetRule rule = cadgeom::facetRule(*S, ru, rv, partTol, I.tols.face(face), deflection, angleLimit,
    m.origin, boxed && I.model.surfaceKind(I.model.faceSurface(face)) == CBR_SURFACE_BSPLINE);
  std::vector<cadgeom::FacetCorner> fc(nv);
  for (int v = 0; v < nv; v++) fc[v].shipped = P(verts[v]), fc[v].boundary = end[v] != 0;

  // Each triangle: its centroid's foot, then its facet against the surface's normal at its samples' feet (corners,
  // middles, centroid), oriented by the face's sense.
  double angle = -1;
  for (int64_t t = 0; t < m.triangles; t++) {
    const int c[3] = {L(3 * t), L(3 * t + 1), L(3 * t + 2)};
    const Vec3 p0 = P(verts[c[0]]), p1 = P(verts[c[1]]), p2 = P(verts[c[2]]);
    Vec2 seed;
    const bool seeded = mean({c[0], c[1], c[2]}, seed);
    const Vec3 centroid = (1.0 / 3) * (p0 + p1 + p2);
    const Foot cf = foot(centroid, seeded ? &seed : nullptr);
    out.samples++;
    count(cf, centroid);
    const Vec3 n0 = cross(p1 - p0, p2 - p0);
    const double twiceArea = norm(n0);
    // (The facet's normal from the corners as allowed; the triangle as meshed where those make none.)
    const Vec3 na = cross(corner[c[1]] - corner[c[0]], corner[c[2]] - corner[c[0]]);
    const Vec3 n = norm(na) > 0 ? na : n0;
    const double nl = norm(n);
    const cadgeom::FacetCorner tc[3] = {fc[c[0]], fc[c[1]], fc[c[2]]};
    const cadgeom::FacetHold hold = rule.hold(tc, [&](int i) { return vf[c[i]].distance; });
    if (!(twiceArea > 0) || hold == cadgeom::FacetHold::degenerate) {
      out.skipDegenerate++;
      continue;
    }
    // (Left out by the rule, judged by distance alone: a fan at a pole or an apex, below the floor, by a fold, ...)
    if (hold != cadgeom::FacetHold::angle && hold != cadgeom::FacetHold::thin) {
      if (hold == cadgeom::FacetHold::singular) out.skipSingular++;
      out.excluded++;
      continue;
    }
    const bool thin = hold == cadgeom::FacetHold::thin;
    bool counted = false, unsure = false;
    // A bound on the error of n . N from the corners' float32 rounding (facetRoundingBound): a thin triangle's edges
    // are nearly parallel, so their cross product is small and its direction mostly the corners' rounding.
    const Vec3 ps[3] = {p0, p1, p2};
    const double bound = cadgeom::facetRoundingBound(ps, nl);
    const auto judge = [&](const Foot& f) {
      if (std::isnan(f.distance) || f.singular) return;
      Vec3 N;
      if (S->normal(f.uv.x, f.uv.y, N) != Status::ok) {
        out.skipNoNormal++;
        return;
      }
      const double s = sense * dot(n, N);
      // (A facet too thin to show its normal at the deflection, unless it's turned against the surface beyond its
      // rounding; where the rounding could put it on either side of pi / 2, its sample is unknown.)
      if (thin && s >= -bound) {
        if (s > bound) out.skipThin++;
        else out.skipUncertain++, unsure = true;
        return;
      }
      counted = true;
      angle = std::fmax(angle, std::acos(std::clamp(s / nl, -1.0, 1.0)));
    };
    for (int i = 0; i < 3; i++) judge(vf[c[i]]);
    for (int i = 0; i < 3; i++)
      judge(mf[std::lower_bound(keys.begin(), keys.end(), sides[3 * t + i]) - keys.begin()]);
    judge(cf);
    // (A thin triangle turned nowhere but uncertain somewhere: unknown, left out.)
    if (thin && !counted && unsure) out.excluded++;
  }
  for (uint32_t w : verts) local[w] = -1;
  if (worst >= 0) out.deviation = worst, out.distanceJudged = true;
  if (angle >= 0) out.angle = angle, out.angleJudged = true;
  return out;
}

EdgeJudgement Oracle::judgeEdge(int edge, const JudgedPolyline& p) {
  Impl& I = *impl_;
  EdgeJudgement out;
  double tol = I.tols.edge(edge);
  for (const int v : {I.model.edgeStart(edge), I.model.edgeEnd(edge)})
    if (v >= 0 && std::isfinite(I.model.f64(CBR_VERTEX_TOLERANCE)[v]))
      tol = std::fmax(tol, I.model.f64(CBR_VERTEX_TOLERANCE)[v]);
  out.tolerance = tol;
  double t0, t1;
  NearEdge e;
  if (p.points < 2 || I.model.edgeCurve(edge) < 0 || !(e.curve = I.curve(I.model.edgeCurve(edge))) ||
      !I.edgeParams(edge, t0, t1))
    return out;
  e.range = {std::fmin(t0, t1), std::fmax(t0, t1)}, e.tol = tol;
  if (!sampleEdge(e)) return out;
  const auto at = [&](int64_t i) {
    return Vec3{p.positions[3 * i], p.positions[3 * i + 1], p.positions[3 * i + 2]} + p.origin;
  };
  double worst = -1;
  for (int64_t i = 0; i + 1 < p.points; i++) {
    const Vec3 a = at(i), b = at(i + 1);
    out.segments++;
    // (The point at the chord's start, but the polyline's first; its middle and quarter points.)
    for (int k = i == 0 ? 1 : 0; k < 4; k++) {
      worst = std::fmax(worst, edgeDistance(e, a + (0.25 * k) * (b - a), out.work));
      out.samples++;
    }
  }
  if (worst >= 0) out.deviation = worst, out.judged = true;
  return out;
}

} // namespace cadoracle
