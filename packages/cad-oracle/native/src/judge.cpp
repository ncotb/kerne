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
using cadgeom::SurfaceDomain;
using cadgeom::SurfaceInversion;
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

/** One sample's foot: its distance (NaN where unresolved), (u, v), and whether it's at a singularity. */
struct Foot {
  double distance = NAN;
  Vec2 uv;
  bool singular = false;
};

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
  const SurfaceDomain D = S->domain();
  const double sense = I.model.u8(CBR_FACE_SAME_SENSE)[face] ? 1 : -1;
  // tess-kerne's refinement floor: the larger of the part's tolerance and a tenth of the deflection.
  const double floor = std::fmax(I.tols.part(), 0.1 * deflection);
  const double localLimit = kLocalShare * deflection, tol = kInvertShare * deflection;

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

  // A point's foot: from `seed` locally where that lands within localLimit, else globally (seeded by it).
  const auto foot = [&](Vec3 rel, const Vec2* seed) {
    const Vec3 x = rel + m.origin;
    Foot f;
    if (seed) {
      const LocalFoot lf = cadgeom::localFoot(*S, x, *seed);
      out.local++;
      if (lf.status == Status::ok && lf.distance <= localLimit) {
        f.distance = lf.distance, f.uv = lf.uv;
        return f;
      }
    }
    const SurfaceInversion inv = cadgeom::invertSurface(*S, x, D.u, D.v, tol, seed);
    out.global++;
    if (inv.status == Status::ok) f.distance = inv.distance, f.uv = inv.uv, f.singular = inv.atSingularity;
    return f;
  };
  double worst = -1;
  const auto count = [&](const Foot& f) {
    if (!std::isnan(f.distance)) worst = std::fmax(worst, f.distance);
  };

  // The vertices, each seeded by a neighbour already found in its triangle where there is one.
  std::vector<Foot> vf(nv);
  std::vector<uint8_t> found(nv, 0);
  for (int64_t t = 0; t < m.triangles; t++) {
    const int c[3] = {L(3 * t), L(3 * t + 1), L(3 * t + 2)};
    for (int i = 0; i < 3; i++) {
      if (found[c[i]]) continue;
      const Vec2* seed = nullptr;
      for (int j = 0; j < 3 && !seed; j++)
        if (found[c[j]] && !std::isnan(vf[c[j]].distance)) seed = &vf[c[j]].uv;
      vf[c[i]] = foot(P(verts[c[i]]), seed), found[c[i]] = 1;
      out.samples++;
      if (sum[c[i]] == 0 && bits[c[i]] == 0) count(vf[c[i]]);
    }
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
    const Vec3 n = cross(p1 - p0, p2 - p0);
    const double twiceArea = norm(n);
    if (!(twiceArea > 0)) continue;
    // (A fan at a pole or an apex judged by distance alone.)
    if (vf[c[0]].singular || vf[c[1]].singular || vf[c[2]].singular) continue;
    const double longest = std::fmax(norm(p1 - p0), std::fmax(norm(p2 - p1), norm(p0 - p2)));
    const bool thin = twiceArea / longest < floor;
    const Vec3 facet = (1 / twiceArea) * n;
    const auto judge = [&](const Foot& f) {
      if (std::isnan(f.distance) || f.singular) return;
      Vec3 N;
      if (S->normal(f.uv.x, f.uv.y, N) != Status::ok) return;
      const double a = std::acos(std::clamp(sense * dot(facet, N), -1.0, 1.0));
      // (A facet too thin to show its normal at the deflection, unless it's turned against the surface.)
      if (thin && a <= M_PI / 2) return;
      angle = std::fmax(angle, a);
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
