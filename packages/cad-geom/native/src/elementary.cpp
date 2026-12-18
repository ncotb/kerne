// elementary.h: a rational B-spline surface proven exactly a cylinder, cone, sphere or torus.
// The candidate: the surface sampled on a grid (points, and unit normals where they exist), in coordinates about the
// samples' centroid scaled by their extent, then fitted by least squares: a sphere's centre and radius (linear in
// |x|^2 = 2 c.x + k); a cylinder's axis, the direction the normals are all square to, then its circle in the plane
// across it; a cone's or a torus's axis, the line every normal line meets (Pluecker coordinates: the smallest right
// singular vector of the 6-column system), then the meridian's line (rho = r0 + k h) or circle in (h, rho). Each
// candidate whose samples lie on it within 1e-6 of its size is then proven or refused on the whole surface:
// the homogeneous net w (P - c), w cut into Bezier patches (each interior knot inserted to the degree's multiplicity,
// Boehm), and F(Y, W) (W^2 F(Y / W), F the shape's implicit equation about its centre) built from them by products of
// Bernstein patches. |F(Y, W)| is at most its largest Bernstein coefficient, so over the surface |F| <= eps / wmin^d (d
// F's degree, wmin the least weight); |F| bounds the distance through the shape's own factoring:
//   sphere   |x|^2 - R^2                                  = (|x| - R)(|x| + R):  distance <= |F| / R
//   cylinder rho^2 - r^2                                  = (rho - r)(rho + r):  distance <= |F| / r
//   cone     rho^2 - (r0 + k h)^2, r0 + k h >= Rmin > 0   (rho - R(h))(rho + R(h)): distance <= |rho - R(h)|
//            <= |F| / Rmin (Rmin from the least Bernstein coefficient of r0 W + k a.Y over the greatest weight, so the
//            patch is on the nappe r0 + k h > 0)
//   torus    (|x|^2 + R^2 - r^2)^2 - 4 R^2 rho^2           = (d_c^2 - r^2)(d_m^2 - r^2), d_c the distance to the core
//            circle, d_m to its mirror (rho -> -rho), >= R; for R > r: distance <= |F| / (r (R^2 - r^2))
// Each coefficient's rounding is bounded by 256 eps of its magnitude (the same products and sums over absolute values,
// carried beside it): the inputs' (the net's differences and the knot insertions, convex combinations) and the
// products' together, far below the residual accepted.
#include "cad_geom/elementary.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <limits>
#include <memory>
#include <vector>

#include <Eigen/Dense>

#include "cad_geom/numerics.h"
#include "cad_geom/surface.h"
#include "surface_impl.h"

namespace cadgeom {

namespace {

constexpr double kInf = std::numeric_limits<double>::infinity();
constexpr double kEps = std::numeric_limits<double>::epsilon();
/** Samples per direction for the candidate. */
constexpr int kSamples = 9;
/** A candidate is tried on the whole surface only where its samples lie on it within this of its size. */
constexpr double kSampleFit = 1e-6;
/** The Bernstein coefficients' rounding, relative to their magnitudes. */
constexpr double kRounding = 256 * kEps;

/** A Bernstein patch of degrees (p, q), u-major, with each coefficient's magnitude (its rounding's scale). */
struct Patch {
  int p = 0, q = 0;
  std::vector<double> v, m;
};

Patch combine(double sa, const Patch& a, double sb, const Patch& b) {
  Patch out{a.p, a.q, std::vector<double>(a.v.size()), std::vector<double>(a.v.size())};
  for (size_t i = 0; i < a.v.size(); i++)
    out.v[i] = sa * a.v[i] + sb * b.v[i], out.m[i] = std::fabs(sa) * a.m[i] + std::fabs(sb) * b.m[i];
  return out;
}

double binomial(int n, int k) {
  double r = 1;
  for (int i = 1; i <= k; i++) r = r * (n - k + i) / i;
  return r;
}

/** The product of two Bernstein patches: degrees added, each term weighted by its binomials' ratio. */
Patch product(const Patch& a, const Patch& b) {
  const int P = a.p + b.p, Q = a.q + b.q;
  Patch out{P, Q, std::vector<double>((P + 1) * (Q + 1), 0.0), std::vector<double>((P + 1) * (Q + 1), 0.0)};
  for (int i = 0; i <= a.p; i++)
    for (int j = 0; j <= a.q; j++)
      for (int k = 0; k <= b.p; k++)
        for (int l = 0; l <= b.q; l++) {
          const double c = binomial(a.p, i) * binomial(b.p, k) / binomial(P, i + k) * binomial(a.q, j) *
            binomial(b.q, l) / binomial(Q, j + l);
          const int at = (i + k) * (Q + 1) + j + l, ia = i * (a.q + 1) + j, ib = k * (b.q + 1) + l;
          out.v[at] += c * a.v[ia] * b.v[ib], out.m[at] += c * a.m[ia] * b.m[ib];
        }
  return out;
}

/** The largest |coefficient| plus its rounding's bound. */
double largest(const Patch& f) {
  double e = 0;
  for (size_t i = 0; i < f.v.size(); i++) e = std::fmax(e, std::fabs(f.v[i]) + kRounding * f.m[i]);
  return e;
}

/** A row-valued B-spline in one direction: `width` numbers per pole. Knot t inserted once (Boehm). */
void insertKnot(int p, std::vector<double>& U, std::vector<double>& rows, int width, double t) {
  const int n = static_cast<int>(rows.size()) / width;
  int k = p;
  while (k + 1 < n && U[k + 1] <= t) k++;
  std::vector<double> out((n + 1) * width);
  for (int i = 0; i <= n; i++) {
    double a;
    if (i <= k - p) a = 1;
    else if (i > k) a = 0;
    else a = (t - U[i]) / (U[i + p] - U[i]);
    for (int c = 0; c < width; c++) {
      const double left = i > 0 ? rows[(i - 1) * width + c] : 0, here = i < n ? rows[i * width + c] : 0;
      out[i * width + c] = a * here + (1 - a) * left;
    }
  }
  U.insert(U.begin() + k + 1, t);
  rows = std::move(out);
}

/** Every interior knot raised to multiplicity p: the rows then make Bezier pieces of p + 1, sharing their ends. */
void toBezierRows(int p, std::vector<double> U, std::vector<double>& rows, int width, int& pieces) {
  std::vector<double> distinct;
  for (size_t i = p + 1; i + p + 1 < U.size(); i++)
    if (distinct.empty() || U[i] != distinct.back()) distinct.push_back(U[i]);
  for (double t : distinct) {
    int mult = 0;
    for (double x : U) mult += x == t;
    for (; mult < p; mult++) insertKnot(p, U, rows, width, t);
  }
  pieces = (static_cast<int>(rows.size()) / width - 1) / p;
}

struct Spline {
  int p, q, nu, nv;
  std::vector<double> U, V, P, W;
  double wmin, wmax;
};

/**
 * The surface's Bezier patches about c: per patch Y's three coordinates and W, each a Patch of degrees (p, q), their
 * magnitudes the coefficients' own.
 */
std::vector<std::array<Patch, 4>> patches(const Spline& s, Vec3 c) {
  // Along u: rows of nv homogeneous poles.
  const int wu = 4 * s.nv;
  std::vector<double> rows(s.nu * wu);
  for (int i = 0; i < s.nu; i++)
    for (int j = 0; j < s.nv; j++) {
      const int k = i * s.nv + j;
      const double w = s.W[k];
      double* r = &rows[i * wu + 4 * j];
      r[0] = w * (s.P[3 * k] - c.x), r[1] = w * (s.P[3 * k + 1] - c.y), r[2] = w * (s.P[3 * k + 2] - c.z), r[3] = w;
    }
  int pu = 0;
  toBezierRows(s.p, s.U, rows, wu, pu);
  std::vector<std::array<Patch, 4>> out;
  for (int a = 0; a < pu; a++) {
    // Along v, this u piece's p + 1 rows side by side.
    const int wv = 4 * (s.p + 1);
    std::vector<double> cols(s.nv * wv);
    for (int j = 0; j < s.nv; j++)
      for (int i = 0; i <= s.p; i++)
        for (int c4 = 0; c4 < 4; c4++) cols[j * wv + 4 * i + c4] = rows[(a * s.p + i) * wu + 4 * j + c4];
    int pv = 0;
    toBezierRows(s.q, s.V, cols, wv, pv);
    for (int b = 0; b < pv; b++) {
      std::array<Patch, 4> pt;
      for (int c4 = 0; c4 < 4; c4++) {
        Patch& x = pt[c4];
        x.p = s.p, x.q = s.q;
        for (int i = 0; i <= s.p; i++)
          for (int j = 0; j <= s.q; j++) {
            const double v = cols[(b * s.q + j) * wv + 4 * i + c4];
            x.v.push_back(v), x.m.push_back(std::fabs(v));
          }
      }
      out.push_back(std::move(pt));
    }
  }
  return out;
}

/** The residual of candidate e (centre, axis, radius, second as Elementary has them) over s, or infinity. */
double residualOf(const Spline& s, const Elementary& e) {
  const Vec3 a = e.axis;
  double eps = 0, rMin = kInf;
  const bool cone = e.kind == Elementary::Kind::cone;
  const double k = cone ? std::tan(e.second) : 0;
  // (A frame about the axis: the radial terms squared directly, not as |Y|^2 - (a.Y)^2, whose axial parts are as
  // large as the patch is long and cancel, their rounding swamping the radius's.)
  const Vec3 e1 = std::fabs(a.x) < 0.9 ? cross(a, Vec3{1, 0, 0}) : cross(a, Vec3{0, 1, 0});
  const Vec3 u1 = (1 / norm(e1)) * e1, u2 = cross(a, u1);
  for (const auto& pt : patches(s, e.centre)) {
    const Patch &X = pt[0], &Y = pt[1], &Z = pt[2], &W = pt[3];
    const Patch r1 = combine(1, combine(u1.x, X, u1.y, Y), u1.z, Z);
    const Patch r2 = combine(1, combine(u2.x, X, u2.y, Y), u2.z, Z);
    const Patch aY = combine(1, combine(a.x, X, a.y, Y), a.z, Z);
    const Patch rho2 = combine(1, product(r1, r1), 1, product(r2, r2));
    const Patch WW = product(W, W);
    Patch F;
    switch (e.kind) {
    case Elementary::Kind::sphere:
      F = combine(1, combine(1, rho2, 1, product(aY, aY)), -e.radius * e.radius, WW);
      break;
    case Elementary::Kind::cylinder:
      F = combine(1, rho2, -e.radius * e.radius, WW);
      break;
    case Elementary::Kind::cone: {
      const Patch R = combine(e.radius, W, k, aY);
      for (double c : R.v) rMin = std::fmin(rMin, c);
      F = combine(1, rho2, -1, product(R, R));
      break;
    }
    case Elementary::Kind::torus: {
      // ((rho - R)^2 + h^2 - r^2)((rho + R)^2 + h^2 - r^2) = (rho^2 + h^2 + R^2 - r^2)^2 - 4 R^2 rho^2.
      const double R = e.radius, r = e.second;
      const Patch S = combine(1, combine(1, rho2, 1, product(aY, aY)), R * R - r * r, WW);
      F = combine(1, product(S, S), -4 * R * R, product(WW, rho2));
      break;
    }
    default:
      return kInf;
    }
    eps = std::fmax(eps, largest(F));
  }
  const double w2 = s.wmin * s.wmin;
  switch (e.kind) {
  case Elementary::Kind::sphere:
  case Elementary::Kind::cylinder:
    return eps / w2 / e.radius;
  case Elementary::Kind::cone:
    // (The radius along the patch at least its least coefficient over the greatest weight, positive.)
    return rMin > 0 ? eps / w2 / (rMin / s.wmax) : kInf;
  case Elementary::Kind::torus:
    return e.radius > e.second ? eps / (w2 * w2) / (e.second * (e.radius * e.radius - e.second * e.second)) : kInf;
  default:
    return kInf;
  }
}

using Mat = Eigen::MatrixXd;
using VecX = Eigen::VectorXd;

struct Sample {
  Vec3 x, n;
  bool hasN;
};

} // namespace

Elementary exactlyElementary(const double* r, const int32_t* in) {
  Elementary none;
  none.residual = kInf;
  const int p = in[0], q = in[1], nu = in[2], nv = in[3], ku = in[4], kv = in[5];
  if (in[6] == 0) return none;  // (a polynomial surface is no quadric's but a plane's)
  Status st;
  std::unique_ptr<surfaces::SurfaceImpl> made = surfaces::makeBSpline(r, in, st);
  if (!made) return none;
  Spline s{p, q, nu, nv, bspline::fullKnots(r, in + 11, ku), bspline::fullKnots(r + ku, in + 11 + ku, kv), {}, {},
    kInf, 0};
  const double* P = r + ku + kv;
  const double* Wt = P + 3 * nu * nv;
  s.P.assign(P, P + 3 * nu * nv), s.W.assign(Wt, Wt + nu * nv);
  for (double w : s.W) s.wmin = std::fmin(s.wmin, w), s.wmax = std::fmax(s.wmax, w);

  // The samples, about their centroid o and scaled by their extent L (the fits' conditioning).
  const SurfaceDomain D = made->domain();
  std::vector<Sample> raw;
  for (int i = 0; i < kSamples; i++)
    for (int j = 0; j < kSamples; j++) {
      SurfacePoint pt;
      const double u = D.u.lo + (D.u.hi - D.u.lo) * i / (kSamples - 1), v = D.v.lo + (D.v.hi - D.v.lo) * j /
        (kSamples - 1);
      if (made->eval(u, v, 1, pt) != Status::ok) continue;
      const Vec3 n = cross(pt.du, pt.dv);
      const double nn = norm(n);
      const bool has = nn > 1e-9 * norm(pt.du) * norm(pt.dv) && nn > 0;
      raw.push_back({pt.p, has ? (1 / nn) * n : Vec3{}, has});
    }
  if (raw.size() < 12) return none;
  Vec3 o{};
  for (const Sample& x : raw) o = o + x.x;
  o = (1.0 / raw.size()) * o;
  double L = 0;
  for (const Sample& x : raw) L = std::fmax(L, norm(x.x - o));
  if (!(L > 0) || !std::isfinite(L)) return none;
  std::vector<Sample> sm;
  for (const Sample& x : raw) sm.push_back({(1 / L) * (x.x - o), x.n, x.hasN});
  std::vector<const Sample*> withN;
  for (const Sample& x : sm)
    if (x.hasN) withN.push_back(&x);

  const int n = static_cast<int>(sm.size());
  Elementary best = none;
  auto attempt = [&](Elementary e, double sampleOff, double size) {
    // (Back to the model's coordinates.)
    e.centre = o + L * e.centre, e.radius *= L;
    if (e.kind == Elementary::Kind::torus) e.second *= L;
    size *= L, sampleOff *= L;
    if (!(size > 0) || !(sampleOff <= kSampleFit * size)) return false;
    e.residual = residualOf(s, e);
    if (!(e.residual <= kElementaryResidual * size)) return false;
    best = e;
    return true;
  };

  // Sphere.
  {
    Mat A(n, 4);
    VecX b(n);
    for (int i = 0; i < n; i++) {
      const Vec3 x = sm[i].x;
      A(i, 0) = 2 * x.x, A(i, 1) = 2 * x.y, A(i, 2) = 2 * x.z, A(i, 3) = 1, b(i) = dot(x, x);
    }
    const VecX c = A.colPivHouseholderQr().solve(b);
    const Vec3 cc{c(0), c(1), c(2)};
    const double R2 = c(3) + dot(cc, cc);
    if (R2 > 0 && std::isfinite(R2)) {
      const double R = std::sqrt(R2);
      double off = 0;
      for (const Sample& x : sm) off = std::fmax(off, std::fabs(norm(x.x - cc) - R));
      Elementary e;
      e.kind = Elementary::Kind::sphere, e.centre = cc, e.axis = {0, 0, 1}, e.radius = R;
      if (R < 1e3 && attempt(e, off, R)) return best;
    }
  }
  if (withN.size() < 6) return none;
  const int m = static_cast<int>(withN.size());
  // Cylinder: the normals square to one direction.
  {
    Mat N(m, 3);
    for (int i = 0; i < m; i++) N(i, 0) = withN[i]->n.x, N(i, 1) = withN[i]->n.y, N(i, 2) = withN[i]->n.z;
    Eigen::JacobiSVD<Mat> svd(N, Eigen::ComputeFullV);
    const VecX sv = svd.singularValues();
    if (sv(2) <= 1e-6 * std::sqrt(static_cast<double>(m))) {
      const VecX av = svd.matrixV().col(2);
      const Vec3 a = (1 / std::sqrt(av.dot(av))) * Vec3{av(0), av(1), av(2)};
      // Two directions across it, the circle fitted in them.
      const Vec3 e1 = std::fabs(a.x) < 0.9 ? cross(a, Vec3{1, 0, 0}) : cross(a, Vec3{0, 1, 0});
      const Vec3 u1 = (1 / norm(e1)) * e1, u2 = cross(a, u1);
      Mat A(n, 3);
      VecX b(n);
      for (int i = 0; i < n; i++) {
        const double x = dot(sm[i].x, u1), y = dot(sm[i].x, u2);
        A(i, 0) = 2 * x, A(i, 1) = 2 * y, A(i, 2) = 1, b(i) = x * x + y * y;
      }
      const VecX c = A.colPivHouseholderQr().solve(b);
      const double r2 = c(2) + c(0) * c(0) + c(1) * c(1);
      if (r2 > 0 && std::isfinite(r2)) {
        const double rr = std::sqrt(r2);
        const Vec3 cc = c(0) * u1 + c(1) * u2;
        double off = 0;
        for (const Sample& x : sm) {
          const Vec3 d = x.x - cc;
          off = std::fmax(off, std::fabs(norm(d - dot(d, a) * a) - rr));
        }
        Elementary e;
        e.kind = Elementary::Kind::cylinder, e.centre = cc, e.axis = a, e.radius = rr;
        if (rr < 1e3 && attempt(e, off, rr)) return best;
      }
      return none;
    }
  }
  // Cone or torus: the axis every normal line meets (a.(x x n) + m.n = 0, m = c x a).
  Mat A(m, 6);
  for (int i = 0; i < m; i++) {
    const Vec3 x = withN[i]->x, nn = withN[i]->n, xn = cross(x, nn);
    A(i, 0) = xn.x, A(i, 1) = xn.y, A(i, 2) = xn.z, A(i, 3) = nn.x, A(i, 4) = nn.y, A(i, 5) = nn.z;
  }
  Eigen::JacobiSVD<Mat> svd(A, Eigen::ComputeFullV);
  const VecX z = svd.matrixV().col(5);
  Vec3 a{z(0), z(1), z(2)};
  const Vec3 mm{z(3), z(4), z(5)};
  const double aa = dot(a, a);
  if (!(aa > 1e-6)) return none;
  const Vec3 c0 = (1 / aa) * cross(a, mm);
  a = (1 / std::sqrt(aa)) * a;
  std::vector<double> hs(n), rhos(n);
  for (int i = 0; i < n; i++) {
    const Vec3 d = sm[i].x - c0;
    hs[i] = dot(d, a), rhos[i] = norm(d - hs[i] * a);
  }
  // Cone: rho = r0 + k h.
  {
    Mat B(n, 2);
    VecX b(n);
    for (int i = 0; i < n; i++) B(i, 0) = 1, B(i, 1) = hs[i], b(i) = rhos[i];
    const VecX c = B.colPivHouseholderQr().solve(b);
    // (Turned so the radius grows along the axis: h and k change sign together.)
    const double sign = c(1) < 0 ? -1 : 1, r0 = c(0), k = sign * c(1);
    const Vec3 axis = sign * a;
    double hMean = 0, least = kInf, off = 0;
    for (int i = 0; i < n; i++) {
      const double h = sign * hs[i];
      hMean += h / n;
      least = std::fmin(least, r0 + k * h);
      off = std::fmax(off, std::fabs(rhos[i] - (r0 + k * h)) / std::sqrt(1 + k * k));
    }
    if (k > 1e-9 && std::isfinite(k) && least > 0) {
      Elementary e;
      e.kind = Elementary::Kind::cone, e.axis = axis;
      e.centre = c0 + hMean * axis, e.radius = r0 + k * hMean, e.second = std::atan(k);
      if (attempt(e, off, least)) return best;
    }
  }
  // Torus: (rho - R)^2 + (h - h0)^2 = r^2, linear in R, h0 and r^2 - R^2 - h0^2.
  {
    Mat B(n, 3);
    VecX b(n);
    for (int i = 0; i < n; i++) B(i, 0) = 2 * rhos[i], B(i, 1) = 2 * hs[i], B(i, 2) = 1,
      b(i) = rhos[i] * rhos[i] + hs[i] * hs[i];
    const VecX c = B.colPivHouseholderQr().solve(b);
    const double R = c(0), h0 = c(1), r2 = c(2) + R * R + h0 * h0;
    if (R > 0 && r2 > 0 && std::isfinite(r2)) {
      const double rr = std::sqrt(r2);
      double off = 0;
      for (int i = 0; i < n; i++) off = std::fmax(off, std::fabs(std::hypot(rhos[i] - R, hs[i] - h0) - rr));
      Elementary e;
      e.kind = Elementary::Kind::torus, e.axis = a, e.centre = c0 + h0 * a, e.radius = R, e.second = rr;
      if (R > rr && attempt(e, off, rr)) return best;
    }
  }
  return none;
}

Elementary exactlyElementary(const Model& m, int row) {
  Elementary none;
  none.residual = kInf;
  if (row < 0 || row >= m.surfaces() || m.surfaceKind(row) != CBR_SURFACE_BSPLINE) return none;
  return exactlyElementary(m.surfaceReals(row), m.surfaceInts(row));
}

} // namespace cadgeom
