// Oracle::judgeFace (oracle.h): a face's mesh against its surface, sampled. Written from the criteria's definitions
// (cad-scene's records: crit-distance, crit-angle) and tess-kerne's documented thin-triangle rule (its dev notes,
// "Facet normals on thin triangles", "The refinement floor"), never from tess-kerne's code, so a check of one against
// the other stays independent.

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <vector>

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

/** A float32's relative rounding (half its unit in the last place, over its magnitude), and a double's. */
constexpr double kF32 = 0x1p-24, kF64 = 0x1p-53;
/** A bound on a surface's unit normal's error, from its evaluation in double precision. */
constexpr double kNormalError = 1e-9;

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
 * neighbours (a local least, where the curve may come nearest), damped Newton steps on (C(t) - x) . C'(t) within the
 * range, a step that doesn't come nearer halved (a fast-turning curve's full step overshoots), the least kept.
 */
double edgeDistance(const NearEdge& e, Vec3 x, int64_t& work) {
  const size_t n = e.at.size();
  std::vector<double> ds(n);
  for (size_t i = 0; i < n; i++) ds[i] = norm(e.at[i] - x);
  double best = INFINITY;
  for (size_t i = 0; i < n; i++) {
    if ((i > 0 && ds[i - 1] < ds[i]) || (i + 1 < n && ds[i + 1] < ds[i])) continue;
    work++;
    double t = e.ts[i], d = ds[i];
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
  }
  return best;
}

/** b moved by whole periods to within half a period of a, in each periodic direction. */
Vec2 unwrap(Vec2 a, Vec2 b, const SurfaceDomain& d) {
  if (d.uPeriod > 0) b.x += std::round((a.x - b.x) / d.uPeriod) * d.uPeriod;
  if (d.vPeriod > 0) b.y += std::round((a.y - b.y) / d.vPeriod) * d.vPeriod;
  return b;
}

} // namespace

const cadgeom::Model& Oracle::model() const { return impl_->model; }

FaceJudgement Oracle::judgeFace(int face, const JudgedTriangles& m, double deflection, JudgeScratch& scratch) {
  Impl& I = *impl_;
  FaceJudgement out;
  const Surface* S = I.faceSurface(face);
  if (!S || m.triangles <= 0 || !(deflection > 0)) return out;
  SurfaceDomain D = S->domain();
  const double sense = I.model.u8(CBR_FACE_SAME_SENSE)[face] ? 1 : -1;
  // tess-kerne's refinement floor: the larger of the part's tolerance and a tenth of the deflection.
  const double floor = std::fmax(I.tols.part(), 0.1 * deflection);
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

  // Boundary vertices: around a vertex inside a closed fan the triangles' next corners and previous corners are the
  // same set, so their sum and XOR (each next less, or XORed with, each previous) cancel; at a fan's end they don't.
  // A vertex on a non-manifold or inconsistently wound fan reads as boundary too (it only seeds then).
  std::vector<int64_t> sum(nv, 0);
  std::vector<uint32_t> bits(nv, 0);
  for (int64_t t = 0; t < m.triangles; t++)
    for (int c = 0; c < 3; c++) {
      const int a = L(3 * t + c), next = L(3 * t + (c + 1) % 3), prev = L(3 * t + (c + 2) % 3);
      sum[a] += next - prev, bits[a] ^= static_cast<uint32_t>(next) ^ static_cast<uint32_t>(prev);
    }
  out.boundaryWork += 3 * m.triangles;

  // A point's foot: from `seed` locally where that lands within localLimit; else the global search in a window round
  // the seed, where that lands within it; else the global search over the domain. Each global search is for the
  // distance alone (a point at it, the normal's there): a window's distance is never less than the domain's, so a
  // foot taken from a window can only overstate a distance, as a local one can.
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
    if (seed) {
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
  const auto count = [&](const Foot& f) {
    if (!std::isnan(f.distance)) worst = std::fmax(worst, f.distance);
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
    if (sum[v] == 0 && bits[v] == 0) count(vf[v]);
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
    if (!(vf[v].distance > partTol) || (sum[v] == 0 && bits[v] == 0)) return t;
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
  keys.erase(std::unique(keys.begin(), keys.end()), keys.end());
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
    mf[k] = foot(0.5 * (P(verts[a]) + P(verts[b])), seeded ? &seed : nullptr);
    out.samples++;
    count(mf[k]);
  }

  // Each triangle: its centroid's foot, then its facet against the surface's normal at its samples' feet (corners,
  // middles, centroid), oriented by the face's sense.
  double angle = -1;
  for (int64_t t = 0; t < m.triangles; t++) {
    const int c[3] = {L(3 * t), L(3 * t + 1), L(3 * t + 2)};
    const Vec3 p0 = P(verts[c[0]]), p1 = P(verts[c[1]]), p2 = P(verts[c[2]]);
    Vec2 seed;
    const bool seeded = mean({c[0], c[1], c[2]}, seed);
    const Foot cf = foot((1.0 / 3) * (p0 + p1 + p2), seeded ? &seed : nullptr);
    out.samples++;
    count(cf);
    const Vec3 n0 = cross(p1 - p0, p2 - p0);
    const double twiceArea = norm(n0);
    // (The facet's normal from the corners as allowed; the triangle as meshed where those make none.)
    const Vec3 na = cross(corner[c[1]] - corner[c[0]], corner[c[2]] - corner[c[0]]);
    const Vec3 n = norm(na) > 0 ? na : n0;
    const double nl = norm(n);
    if (!(twiceArea > 0)) {
      out.skipDegenerate++;
      continue;
    }
    // (A fan at a pole or an apex judged by distance alone.)
    if (vf[c[0]].singular || vf[c[1]].singular || vf[c[2]].singular) {
      out.skipSingular++;
      continue;
    }
    const double longest = std::fmax(norm(p1 - p0), std::fmax(norm(p2 - p1), norm(p0 - p2)));
    const bool thin = twiceArea / longest < floor;
    // A bound on the error of n . N (N a unit normal) from the corners' float32 rounding (each coordinate within
    // 2^-24 of its magnitude, so a corner within 2^-24 |p|), the double arithmetic of the cross and dot products, and
    // the surface normal's own error (kNormalError): a thin triangle's edges are nearly parallel, so their cross
    // product is small and its direction is mostly the corners' rounding.
    const double r0 = kF32 * norm(p0), d1 = r0 + kF32 * norm(p1), d2 = r0 + kF32 * norm(p2);
    const double l1 = norm(p1 - p0), l2 = norm(p2 - p0);
    const double bound = d1 * l2 + l1 * d2 + d1 * d2 + 8 * kF64 * l1 * l2 + kNormalError * nl;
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
        else out.skipUncertain++;
        return;
      }
      angle = std::fmax(angle, std::acos(std::clamp(s / nl, -1.0, 1.0)));
    };
    for (int i = 0; i < 3; i++) judge(vf[c[i]]);
    for (int i = 0; i < 3; i++)
      judge(mf[std::lower_bound(keys.begin(), keys.end(), sides[3 * t + i]) - keys.begin()]);
    judge(cf);
  }
  for (uint32_t w : verts) local[w] = -1;
  if (worst >= 0) out.deviation = worst, out.distanceJudged = true;
  if (angle >= 0) out.angle = angle, out.angleJudged = true;
  return out;
}

} // namespace cadoracle
