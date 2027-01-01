// The module's C API (build.sh's `module`), which src/index.ts wraps: one part's B-rep buffer meshed (part.h) into
// flat arrays a TessellationResult is made of, held until the next call or tc_free. Positions are minus the origin,
// in double precision before single; faces' vertices are their own (normals differ across edges), their positions
// on a shared edge the same numbers, which are one point said by topology (tc_split_of). A model's loose items are
// given too: its curve items and wire bodies' edges as polylines (curves), its point items as points; its surface
// items are meshed as faces (SurfaceFaces). The last result's diagnostics are a JSON object (tc_diag).
#include <cmath>
#include <cstdint>
#include <algorithm>
#include <cstring>
#include <memory>
#include <new>
#include <unordered_map>
#include <cstdio>
#include <stdexcept>
#include <string>
#include <vector>

#include "cad_analysis.h"
#include "cad_geom/project.h"
#include "cad_geom/surface.h"
#include "tess_kerne/expected_counts.h"
#include "tess_kerne/part.h"
#include "cad_geom/part_size.h"

#ifdef __EMSCRIPTEN__
#include <emscripten.h>
// Progress to src/index.ts, which throttles it (Module.tcProgress, set for the call); natively, nothing.
EM_JS(void, js_progress, (int phase, uint32_t id, int row, int round, int done, int total), {
  if (Module['tcProgress']) Module['tcProgress'](phase, id, row, round, done, total);
});
#else
// Natively, the hook the Node-API binding sets when it loads (native/node/tess_kerne_node.cpp), which may throw to
// stop the call; none set: nothing.
static void (*progressHook)(void*, int, uint32_t, int, int, int, int) = nullptr;
static void* progressData = nullptr;
static void js_progress(int phase, uint32_t id, int row, int round, int done, int total) {
  if (progressHook) progressHook(progressData, phase, id, row, round, done, total);
}
extern "C" void tesskerne_set_progress_hook(void (*hook)(void*, int, uint32_t, int, int, int, int), void* data) {
  progressHook = hook, progressData = data;
}
#endif

using namespace tesskerne;
using namespace cadgeom;

namespace {

/** EdgeKind's codes (cad-scene's scene.ts): src/index.ts's KINDS. */
enum : uint32_t { kShared = 0, kSeam = 1, kFree = 2 };

struct Result {
  std::vector<float> positions, normals, edgePositions, edgeAngles, curvePositions, points;
  std::vector<uint32_t> indices, faces, edges, curves, pointIds;
  /**
   * Each vertex's class, the vertices that are one point (cad-scene's split.ts): the smallest index of its class, by
   * topology (PartMesher::boundaryKeys: across faces by the edge sample they share or the vertex's fan they're in,
   * within a face by exact position). During the faces' loop a union-find's parents, each root its class's smallest
   * index.
   */
  std::vector<uint32_t> splitOf;
  /**
   * What the meshing measured of each meshed face, for its triage record (cad-scene's records.ts): face id, how its
   * worst distance is known (kExact and the rest) and the distance, the same of its worst angle, its point cap's
   * expected count on its last meshing (FaceMesh::capExpected), the triangles its angle leaves out
   * (FaceMesh::angleExcluded): kReportedWidth numbers each.
   */
  std::vector<double> reported;
  /**
   * The uses this mesh projected (EdgeMesh::projection), as the area oracle takes them (cad-geom's
   * cg_model_give_projections: a coedge's row, the count that follows, writePcurve's numbers), where asked for.
   */
  std::vector<double> projections;
  /**
   * Per edge (as `edges`): EdgeMesh::chordBound, its polyline's distance from its 3D curve bounded; NaN where there's
   * none or it's past the edge's limit (the linear deflection, its tolerance, its vertices').
   */
  std::vector<double> edgeBounds;
  std::string diag;
};
thread_local Result result;
/** The diag's overPatch record: the faces whose mesh is over its patch (FaceMesh::patchRatio) by this or more. */
constexpr double kOverPatch = 0.01;
/** tc_expected_counts' last answer: face id, expected count (0: none), 2 numbers each. */
thread_local std::vector<double> expectedOut;
/** Numbers per face in tc_reported (Result::reported); src/index.ts's and the binding's width. */
constexpr int kReportedWidth = 7;
/** How a reported value is known (FaceMesh's Measure), src/index.ts's MEASURE: mapped there to records.ts's CHECK. */
enum : int { kExact = 1, kBounded = 2, kSampled = 3, kUnmeasured = 4 };
thread_local bool project = true;
// PartOptions::checkDeviation and maxPointsPerFace for the next calls.
thread_local bool checkDeviation = PartOptions{}.checkDeviation;
thread_local int maxPoints = PartOptions{}.maxPointsPerFace;
// PartOptions::capFloor, capMultiple and capCeiling for the next calls.
thread_local double capFloor = PartOptions{}.capFloor, capMultiple = PartOptions{}.capMultiple,
  capCeiling = PartOptions{}.capCeiling;
// PartOptions::minAngle for the next calls (radians).
thread_local double minAngle = PartOptions{}.minAngle;
// Deflections::maxEdge for the next calls, a fraction of each part's partSize (0: none).
thread_local double maxEdgeFraction = 0;
// PartOptions::elementaryStretchCap for the next calls (0: none).
thread_local double elementaryStretchCap = 0;
// PartOptions::elementaryWidthSize for the next calls (0: none).
thread_local double elementaryWidthSize = 0;
// PartOptions::freeFormStretchCap for the next calls (0: none).
thread_local double freeFormStretchCap = 0;
// PartOptions::elementaryStretchBudget and freeFormStretchBudget for the next calls (0: none).
thread_local double elementaryStretchBudget = PartOptions{}.elementaryStretchBudget;
thread_local double freeFormStretchBudget = PartOptions{}.freeFormStretchBudget;
// PartOptions::flipShape for the next calls.
thread_local bool flipShape = PartOptions{}.flipShape;
// PartOptions::memoryBudget's default here: WebAssembly's 4 GB less half a GB for what the account doesn't count (the
// model, the edges' meshes, the allocator's slack, the caller's copies).
constexpr double kDefaultMemoryBudget = 3.5 * 1073741824.0;
// PartOptions::memoryBudget for the next calls (0: none).
thread_local double memoryBudget = kDefaultMemoryBudget;
// PartOptions::edgeAngle for the next calls (radians; negative: the faces' angle).
thread_local double edgeAngle = -1;
// x in JSON, round-tripping.
std::string num(double x) {
  char b[32];
  std::snprintf(b, sizeof b, "%.17g", x);
  return b;
}
// PartOptions::countInsertions for the next calls.
thread_local bool countInsertions = false;
// PartOptions::countAngles for the next calls.
thread_local bool countAngles = false;
// Whether the next calls list each face's poles in the diagnostics ("poles").
thread_local bool listPoles = false;
thread_local bool giveProjections = false;
// PartOptions::countExpected for the next calls.
thread_local bool countExpected = false;
// PartOptions::countStages for the next calls.
thread_local bool countStages = false;
// PartOptions::failCapped and failTurnedOver for the next calls.
thread_local bool failCapped = true, failTurnedOver = true;
// PartOptions::keepDefects for the next calls.
thread_local bool keepDefects = PartOptions{}.keepDefects;
// PartOptions::develop for the next calls.
thread_local bool develop = PartOptions{}.develop;
// PartOptions::areaBalance for the next calls (0: none).
thread_local double areaBalance = PartOptions{}.areaBalance;
// Deflections::byInversion for the next calls.
thread_local bool byInversion = Deflections{}.byInversion;
// Deflections::thinTilt for the next calls (0: thin facets exempt whatever their tilt).
thread_local double thinTilt = Deflections{}.thinTilt;
// PartOptions::thinTiltBudget for the next calls (0: no limit).
thread_local double thinTiltBudget = PartOptions{}.thinTiltBudget;
// PartOptions::thinTiltBudgetFloor for the next calls.
thread_local double thinTiltBudgetFloor = PartOptions{}.thinTiltBudgetFloor;
// PartOptions::thinTiltRestore for the next calls.
thread_local double thinTiltRestore = PartOptions{}.thinTiltRestore;
// PartOptions::collapseNeedles for the next calls.
thread_local bool collapseNeedles = PartOptions{}.collapseNeedles;
// PartOptions::stepOverTangles for the next calls.
thread_local bool stepOverTangles = PartOptions{}.stepOverTangles;
// PartOptions::fanUnderTolerance for the next calls.
thread_local bool fanUnderTolerance = PartOptions{}.fanUnderTolerance;
// PartOptions::meshCurls for the next calls.
thread_local bool meshCurls = PartOptions{}.meshCurls;
// PartOptions::freezeRings for the next calls.
thread_local bool freezeRings = PartOptions{}.freezeRings;
// PartOptions::failFoldedFans for the next calls.
thread_local bool failFoldedFans = PartOptions{}.failFoldedFans;
// PartOptions::consistentFans and apexCorners for the next calls.
thread_local bool consistentFans = true, apexCorners = true;
// PartOptions::analysis for the next calls: the caller's buffer, kept alive by it until set again, or analysisCopy.
thread_local const uint8_t* analysis = nullptr;
thread_local size_t analysisSize = 0;
// (An analysis given at an address not 8-byte aligned, copied: cba_open refuses such a buffer, and a binding's
// caller may hand any view, one deserialized from a worker's message at any offset.)
thread_local std::vector<uint64_t> analysisCopy;

void put(std::vector<float>& out, Vec3 p, const double* o) {
  out.insert(out.end(), {static_cast<float>(p.x - o[0]), static_cast<float>(p.y - o[1]),
    static_cast<float>(p.z - o[2])});
}

/**
 * A model's surface items (a geometric set's surfaces, no face of the model) as faces of their own, rows after the
 * model's: no loops, so each is meshed over its surface's natural extent as any face without loops is (a B-spline's
 * knot rectangle, a sphere, a torus), or fails with the cause that has none (a whole plane). Each under its item's id,
 * else its surface's, as the other backends mesh them. Holds the face table's columns the model then views.
 */
struct SurfaceFaces {
  std::vector<int32_t> surface, firstLoop, loopCount;
  std::vector<uint8_t> sameSense;
  std::vector<double> tolerance;
  std::vector<uint32_t> id;
  explicit SurfaceFaces(Model& m) {
    const uint8_t* kind = m.u8(CBR_ITEM_KIND);
    const int32_t* ref = m.i32(CBR_ITEM_REF);
    const uint32_t* itemId = m.u32(CBR_ITEM_ID);
    const int n = m.faces();
    for (int i = 0; i < m.rows(CBR_ITEM_KIND); i++) {
      if (kind[i] != CBR_ITEM_SURFACE) continue;
      if (surface.empty()) {
        surface.assign(m.i32(CBR_FACE_SURFACE), m.i32(CBR_FACE_SURFACE) + n);
        firstLoop.assign(m.i32(CBR_FACE_FIRST_LOOP), m.i32(CBR_FACE_FIRST_LOOP) + n);
        loopCount.assign(m.i32(CBR_FACE_LOOP_COUNT), m.i32(CBR_FACE_LOOP_COUNT) + n);
        sameSense.assign(m.u8(CBR_FACE_SAME_SENSE), m.u8(CBR_FACE_SAME_SENSE) + n);
        tolerance.assign(m.f64(CBR_FACE_TOLERANCE), m.f64(CBR_FACE_TOLERANCE) + n);
        id.assign(m.u32(CBR_FACE_ID), m.u32(CBR_FACE_ID) + n);
      }
      surface.push_back(ref[i]), firstLoop.push_back(0), loopCount.push_back(0), sameSense.push_back(1);
      tolerance.push_back(NAN), id.push_back(itemId[i] ? itemId[i] : m.u32(CBR_SURFACE_ID)[ref[i]]);
    }
    if (surface.empty()) return;
    const uint32_t rows = static_cast<uint32_t>(surface.size());
    m.replaceColumn(CBR_FACE_SURFACE, surface.data(), rows);
    m.replaceColumn(CBR_FACE_FIRST_LOOP, firstLoop.data(), rows);
    m.replaceColumn(CBR_FACE_LOOP_COUNT, loopCount.data(), rows);
    m.replaceColumn(CBR_FACE_SAME_SENSE, sameSense.data(), rows);
    m.replaceColumn(CBR_FACE_TOLERANCE, tolerance.data(), rows);
    m.replaceColumn(CBR_FACE_ID, id.data(), rows);
  }
};

/**
 * The options the next calls mesh `m` with (the setters' values), at these deflections: tc_tessellate's and
 * tc_expected_counts', so a face's expected count is the one its meshing caps it by. `partLength` the part's size
 * where maxEdge needs it, else 0.
 */
PartOptions partOptions(const Model& m, double linear, double angular, double& partLength) {
  PartOptions opts;
  opts.d.linear = linear;
  opts.d.angular = angular;
  partLength = maxEdgeFraction > 0 ? partSize(m) : 0;
  opts.d.maxEdge = maxEdgeFraction * partLength;
  opts.projectMissingPcurves = project;
  opts.checkDeviation = checkDeviation;
  opts.maxPointsPerFace = maxPoints;
  opts.capFloor = capFloor, opts.capMultiple = capMultiple, opts.capCeiling = capCeiling;
  opts.minAngle = minAngle;
  opts.elementaryStretchCap = elementaryStretchCap;
  opts.elementaryWidthSize = elementaryWidthSize;
  opts.freeFormStretchCap = freeFormStretchCap;
  opts.elementaryStretchBudget = elementaryStretchBudget;
  opts.freeFormStretchBudget = freeFormStretchBudget;
  opts.flipShape = flipShape;
  opts.memoryBudget = memoryBudget;
  opts.edgeAngle = edgeAngle;
  opts.countInsertions = countInsertions;
  opts.countAngles = countAngles;
  opts.countExpected = countExpected;
  opts.countStages = countStages;
  opts.failCapped = failCapped;
  opts.failTurnedOver = failTurnedOver;
  opts.keepDefects = keepDefects;
  opts.develop = develop;
  opts.areaBalance = areaBalance;
  opts.d.byInversion = byInversion;
  opts.d.thinTilt = thinTilt;
  opts.thinTiltBudget = thinTiltBudget;
  opts.thinTiltBudgetFloor = thinTiltBudgetFloor;
  opts.thinTiltRestore = thinTiltRestore;
  opts.collapseNeedles = collapseNeedles;
  opts.stepOverTangles = stepOverTangles;
  opts.fanUnderTolerance = fanUnderTolerance;
  opts.meshCurls = meshCurls;
  opts.freezeRings = freezeRings;
  opts.failFoldedFans = failFoldedFans;
  opts.consistentFans = consistentFans, opts.apexCorners = apexCorners;
  opts.analysis = analysis, opts.analysisSize = analysisSize;
  return opts;
}

std::string ids(const std::vector<uint32_t>& v) {
  std::string s = "[";
  for (size_t i = 0; i < v.size(); i++) s += (i ? "," : "") + std::to_string(v[i]);
  return s + "]";
}

} // namespace

extern "C" {

/** The API's version (src/index.ts's API_VERSION). */
int tc_api_version() { return 41; }

/** Whether the next calls project uses without p-curves (PartOptions::projectMissingPcurves; default 1). */
void tc_set_project(int on) { project = on != 0; }

/** Whether the next calls check each face's deviation after the rounds (PartOptions::checkDeviation); default 1. */
void tc_set_check_deviation(int on) { checkDeviation = on != 0; }

/** The next calls' PartOptions::maxPointsPerFace (under 1: each face's cap by capFloor and the rest, the default). */
void tc_set_max_points(int points) { maxPoints = points > 0 ? points : -1; }
/**
 * The next calls' PartOptions::capFloor, capMultiple and capCeiling, triangles (defaults 200,000, 64 and 10M; each
 * not positive: its default).
 */
void tc_set_cap(double floor, double multiple, double ceiling) {
  const PartOptions d;
  capFloor = floor > 0 ? floor : d.capFloor, capMultiple = multiple > 0 ? multiple : d.capMultiple;
  capCeiling = ceiling > 0 ? ceiling : d.capCeiling;
}

/**
 * The next calls' PartOptions::minAngle in radians (default 10 degrees, at most 30; negative or not finite: the
 * default).
 */
void tc_set_min_angle(double radians) {
  minAngle = std::isfinite(radians) && radians >= 0 ? radians : PartOptions{}.minAngle;
}

/**
 * The next calls' longest edge (Deflections::maxEdge) as a fraction of each part's size (partSize); 0 (or negative,
 * or not finite): no limit.
 */
void tc_set_max_edge(double fraction) { maxEdgeFraction = std::isfinite(fraction) && fraction > 0 ? fraction : 0; }

/**
 * The next calls' PartOptions::elementaryStretchCap: elementary faces' stretch capped at this from their first
 * meshing; 0 (or under 1, or not finite): none.
 */
void tc_set_elementary_stretch_cap(double cap) { elementaryStretchCap = std::isfinite(cap) && cap >= 1 ? cap : 0; }

/**
 * The next calls' PartOptions::elementaryWidthSize: elementary faces' size held to this times their width; 0 (or not
 * positive, or not finite): none.
 */
void tc_set_elementary_width_size(double k) { elementaryWidthSize = std::isfinite(k) && k > 0 ? k : 0; }

/**
 * The next calls' PartOptions::freeFormStretchCap: free-form faces' stretch capped at this from their first meshing,
 * their point cap's multiple then PartOptions::freeFormCapMultiple; 0 (or under 1, or not finite): none.
 */
void tc_set_free_form_stretch_cap(double cap) { freeFormStretchCap = std::isfinite(cap) && cap >= 1 ? cap : 0; }

/**
 * The next calls' PartOptions::elementaryStretchBudget and freeFormStretchBudget (expected triangles; 0, negative or
 * not finite: none).
 */
void tc_set_stretch_budgets(double elementary, double freeForm) {
  elementaryStretchBudget = std::isfinite(elementary) && elementary > 0 ? elementary : 0;
  freeFormStretchBudget = std::isfinite(freeForm) && freeForm > 0 ? freeForm : 0;
}

/**
 * The next calls' PartOptions::memoryBudget, bytes: 0 none; negative or not finite the default, WebAssembly's 4 GB less
 * half a GB (kDefaultMemoryBudget).
 */
void tc_set_memory_budget(double bytes) {
  memoryBudget = !std::isfinite(bytes) || bytes < 0 ? kDefaultMemoryBudget : bytes;
}

/** The next calls' PartOptions::flipShape: each face's interior sides flipped for its facets' shape (off: 0). */
void tc_set_flip_shape(int on) { flipShape = on != 0; }

/** The next calls' PartOptions::edgeAngle, radians (0: none; negative or not finite: the faces' angle). */
void tc_set_edge_angle(double radians) { edgeAngle = std::isfinite(radians) && radians >= 0 ? radians : -1; }

/**
 * Whether the next calls count the mesher's insertions by what queued them (PartOptions::countInsertions; default
 * 0).
 */
void tc_set_count_insertions(int on) { countInsertions = on != 0; }

/**
 * Whether the next calls count each face's triangles under the minimum angle (PartOptions::countAngles; default 0).
 */
void tc_set_count_angles(int on) { countAngles = on != 0; }
/**
 * Whether the next calls list each face's poles and apexes, as its closed surface has them (edges.h's closedSurface,
 * the one checkFacing exempts corners at), in the diagnostics ("poles"; default 0).
 */
void tc_set_list_poles(int on) { listPoles = on != 0; }
/**
 * Whether the next calls give the uses they projected for the area oracle (tc_projections; default 0): the p-curves
 * the mesh's edges were placed by, so the oracle measures those faces without projecting them again.
 */
void tc_set_give_projections(int on) { giveProjections = on != 0; }
/**
 * Whether the next calls give each meshed face's triangles as its own size metric expects them
 * (PartOptions::countExpected) in the diagnostics ("expected"; default 0).
 */
void tc_set_count_expected(int on) { countExpected = on != 0; }
/**
 * Whether the next calls time and count their meshing by stage (PartOptions::countStages) in the diagnostics
 * ("stages"; default 0).
 */
void tc_set_count_stages(int on) { countStages = on != 0; }

/**
 * Whether the next calls fail a face whose refinement reached its point cap (PartOptions::failCapped), and one with
 * a triangle turned against its surface (failTurnedOver); default 1 each. 0 keeps them, as meshed (for measuring).
 */
void tc_set_fail_capped(int on) { failCapped = on != 0; }
void tc_set_fail_turned_over(int on) { failTurnedOver = on != 0; }
/** Whether the next calls mesh each face in its developed plane (PartOptions::develop); default 1. */
void tc_set_develop(int on) { develop = on != 0; }
/**
 * The most a face's mesh area may gain or lose from its boundary's chords for the next calls, a fraction of its area
 * (PartOptions::areaBalance; default 0.02); 0 for no limit, a negative value the default.
 */
void tc_set_area_balance(double limit) { areaBalance = limit >= 0 ? limit : PartOptions{}.areaBalance; }
/**
 * How far a triangle thinner than the refinement floor may tilt against its corners' normals, as a multiple of the
 * angle, for the next calls (Deflections::thinTilt; default 2, 0 no bound); a negative value the default.
 */
void tc_set_thin_tilt(double k) { thinTilt = k >= 0 ? k : Deflections{}.thinTilt; }
/**
 * Triangles the deviation's sample or bound refuses accepted by their distance from the surface by inversion, for the
 * next calls (Deflections::byInversion; default on).
 */
void tc_set_by_inversion(int on) { byInversion = on != 0; }
/**
 * The thin tilt bound's budget per face, a multiple of its triangles without the bound, for the next calls
 * (PartOptions::thinTiltBudget; default 2, 0 no limit); a negative value the default.
 */
void tc_set_thin_tilt_budget(double k) { thinTiltBudget = k >= 0 ? k : PartOptions{}.thinTiltBudget; }
/**
 * The triangles past which a face's thin tilt budget applies, for the next calls (PartOptions::thinTiltBudgetFloor;
 * default 0); a negative value the default.
 */
void tc_set_thin_tilt_budget_floor(double n) {
  thinTiltBudgetFloor = n >= 0 ? n : PartOptions{}.thinTiltBudgetFloor;
}
/**
 * How far over its patch a face left without the thin tilt bound may end the rounds before it gets the bound back, for
 * the next calls (PartOptions::thinTiltRestore; default 0.05, 0 never); a negative value the default.
 */
void tc_set_thin_tilt_restore(double r) { thinTiltRestore = r >= 0 ? r : PartOptions{}.thinTiltRestore; }
/** Whether the next calls collapse their faces' needles (PartOptions::collapseNeedles); default 1. */
void tc_set_collapse_needles(int on) { collapseNeedles = on != 0; }
/** Whether the next calls step over edges whose curves cross themselves (PartOptions::stepOverTangles); default 1. */
void tc_set_step_over_tangles(int on) { stepOverTangles = on != 0; }
/** Whether the next calls fan faces smaller than the part's tolerance (PartOptions::fanUnderTolerance); default 1. */
void tc_set_fan_under_tolerance(int on) { fanUnderTolerance = on != 0; }
/**
 * Whether the next calls mesh a face whose loop crosses itself in 3D as its two loops, overlapping (PartOptions::
 * meshCurls); default 1.
 */
void tc_set_mesh_curls(int on) { meshCurls = on != 0; }
/**
 * Whether the next calls freeze pole rings' segments in the mesher (PartOptions::freezeRings); default 1. 0 lets
 * refinement ask them split, which no one does (refused triangles beside the ring, "ringBlocked"): for measuring.
 */
void tc_set_freeze_rings(int on) { freezeRings = on != 0; }
/**
 * Whether the next calls keep a face whose defect is small rather than failing it (PartOptions::keepDefects: a few
 * turned triangles, a little past its deflection, at its point cap; its defect in the diagnostics' "kept"); default 1.
 */
void tc_set_keep_defects(int on) { keepDefects = on != 0; }
/** Whether the next calls fail a face whose pole's fan folds over itself (PartOptions::failFoldedFans; default 1). */
void tc_set_fail_folded_fans(int on) { failFoldedFans = on != 0; }
/** Whether the next calls apply the fold rules (PartOptions::consistentFans, apexCorners; default 1 each). */
void tc_set_fan_rules(int consistent, int corners) { consistentFans = consistent != 0, apexCorners = corners != 0; }

/**
 * The model's analysis buffer for the next calls (PartOptions::analysis), or none (size 0): held by the caller until
 * set again where it's 8-byte aligned, else copied. One that isn't an analysis buffer is reported by the next
 * tc_tessellate's "analysisRefused" and not used.
 */
void tc_set_analysis(const uint8_t* data, int size) {
  analysisSize = size > 0 ? static_cast<size_t>(size) : 0;
  analysis = size > 0 ? data : nullptr;
  if (analysis && (reinterpret_cast<uintptr_t>(analysis) & 7) != 0) {
    analysisCopy.assign((analysisSize + 7) / 8, 0);
    std::memcpy(analysisCopy.data(), data, analysisSize);
    analysis = reinterpret_cast<const uint8_t*>(analysisCopy.data());
  } else {
    std::vector<uint64_t>().swap(analysisCopy);
  }
}

/** tc_tessellate's meshing, which may throw (std::bad_alloc). */
namespace tesskerne {

/** `x` as a JSON string: quoted, its quotes and backslashes escaped, control characters as \\u escapes. */
std::string jsonString(const std::string& x) {
  std::string q = "\"";
  for (unsigned char c : x) {
    if (c == '"' || c == '\\') q += '\\', q += static_cast<char>(c);
    else if (c < 0x20) {
      char u[8];
      std::snprintf(u, sizeof u, "\\u%04x", c);
      q += u;
    } else q += static_cast<char>(c);
  }
  return q + "\"";
}

}  // namespace tesskerne

/** The root of v's class in the union-find (result.splitOf), halving its path. */
uint32_t splitRoot(uint32_t v) {
  std::vector<uint32_t>& s = result.splitOf;
  while (s[v] != v) v = s[v] = s[s[v]];
  return v;
}
/** v's and w's classes made one, under the smaller root, so each root is its class's smallest index. */
void splitJoin(uint32_t v, uint32_t w) {
  v = splitRoot(v), w = splitRoot(w);
  if (v != w) result.splitOf[std::max(v, w)] = std::min(v, w);
}
/**
 * Face f's vertices (from `base` in the output) into the classes: its points at one exact position together (a seam's
 * two sides, a crease's copies, a pole's fans), and each point with a key (PartMesher::boundaryKeys) with the first
 * vertex of any face given that key (`at`).
 */
void joinSplits(const PartMesher& pm, int f, uint32_t base, std::unordered_map<uint64_t, uint32_t>& at) {
  const FaceMesh& fm = pm.face(f);
  std::vector<uint32_t>& s = result.splitOf;
  const uint32_t n = static_cast<uint32_t>(fm.points.size());
  for (uint32_t v = static_cast<uint32_t>(s.size()); v < base + n; v++) s.push_back(v);
  std::vector<uint64_t> keys;
  pm.boundaryKeys(f, keys);
  for (uint32_t k = 0; k < n; k++)
    if (keys[k] != PartMesher::kNoKey) {
      auto [it, fresh] = at.try_emplace(keys[k], base + k);
      if (!fresh) splitJoin(it->second, base + k);
    }
  // (By exact position, -0 as 0: the face's points sorted by their coordinates, runs of equal ones joined.)
  auto same = [&](uint32_t a, uint32_t b) {
    const Vec3 p = fm.points[a], q = fm.points[b];
    return p.x == q.x && p.y == q.y && p.z == q.z;
  };
  std::vector<uint32_t> order(n);
  for (uint32_t k = 0; k < n; k++) order[k] = k;
  std::sort(order.begin(), order.end(), [&](uint32_t a, uint32_t b) {
    const Vec3 p = fm.points[a], q = fm.points[b];
    return p.x != q.x ? p.x < q.x : p.y != q.y ? p.y < q.y : p.z != q.z ? p.z < q.z : a < b;
  });
  for (uint32_t k = 1; k < n; k++)
    if (same(order[k - 1], order[k])) splitJoin(base + order[k - 1], base + order[k]);
}

static int tessellatePart(const uint8_t* data, int size, double linear, double angular, double ox, double oy,
  double oz, int wantEdges) {
  result = {};
  // (The model's views need 8-byte alignment: a copy that has it.)
  std::vector<uint64_t> buf((static_cast<size_t>(size) + 7) / 8);
  std::memcpy(buf.data(), data, static_cast<size_t>(size));
  Model m(reinterpret_cast<const uint8_t*>(buf.data()), static_cast<size_t>(size));
  if (!m.ok()) {
    result.diag = "{\"error\":\"not a cad-brep model\",\"errorKind\":\"notModel\"}";
    return -1;
  }
  const SurfaceFaces surfaceFaces(m);
  cba_view analysisViews[CBA_COLUMN_COUNT];
  const bool analysisRefused = analysis && cba_open(analysis, analysisSize, analysisViews) != 0;
  const double o[3] = {ox, oy, oz};
  double partLength = 0;
  PartOptions opts = partOptions(m, linear, angular, partLength);
  for (int k = 0; k < 3; k++) opts.outputOrigin[k] = o[k];
  const uint32_t* faceId = m.u32(CBR_FACE_ID);
  opts.progress = [&](const PartProgress& p) {
    js_progress(p.phase, p.row >= 0 ? faceId[p.row] : 0, p.row, p.round, p.facesDone, p.facesTotal);
  };
  PartMesher pm(m, opts);
  std::vector<uint32_t> failed, failedRows, failedStatus, refused, unsplit, unsettled, fanned, curled, sampled,
    againstSense, holesOnly, segmentCut, cutDisagreements;
  std::vector<uint32_t> byInversion, byInversionCount;
  std::vector<uint32_t> ringBlocked, ringBlockedRounds, capped, dropped, droppedCount, graded, overBudget, memoryCapped;
  std::vector<uint32_t> stripped;
  std::string strippedWidth = "[";
  std::vector<uint32_t> thinDropped;
  std::string thinDroppedCounts = "[";
  std::string gradedStretch = "[", overBudgetExpected = "[", memoryCappedFrom = "[", memoryCappedTo = "[";
  // (Each face kept with a defect, PartOptions::keepDefects: [id, turned, deviation over max(d, tol), capped 0/1, past
  // the limits 0/1, its edges off its surface past max(d, tol): 1 an edge, 2 a vertex, else 0, its id, the distance
  // in mm].)
  std::string kept = "[";
  std::vector<uint32_t> folded, loosened;
  std::vector<uint32_t> refusedBy(kRefusalKinds, 0), inserted(kInsertionKinds, 0), thin;
  std::string thinArea = "[";
  uint32_t folds = 0;
  std::vector<std::string> failedCause;
  std::vector<FaceCause> failedCode;
  // (Each failed face's FaceMesh::figures, the numbers its cause states, as a JSON object of those it states.)
  std::string figures = "[";
  // Refused triangles, and those of them in a pole's fan (a corner at a surface singularity's point).
  size_t refusedTriangles = 0, poleSlivers = 0;
  const Tolerances tols(m);
  // (With tc_set_list_poles: each face's singularities, 5 numbers each, absolute.)
  std::string poles = "[";
  if (listPoles)
    for (int f = 0; f < m.faces(); f++) {
      Status st;
      std::vector<Singularity> sing;
      if (std::unique_ptr<Surface> s = closedSurface(m, tols, f, st)) s->singularities(sing);
      for (const Singularity& g : sing) {
        char b[160];
        std::snprintf(b, sizeof b, "%s%u,%d,%.17g,%.17g,%.17g", poles.size() > 1 ? "," : "", faceId[f], int(g.kind),
          g.point.x, g.point.y, g.point.z);
        poles += b;
      }
    }
  poles += "]";
  // (With tc_set_count_expected: each face's expected triangles where it was meshed, those failed after (at the point
  // cap, turned) too, and its mesh's (0 where it failed), 3 numbers each.)
  std::string expected = "[";
  if (countExpected)
    for (int f = 0; f < m.faces(); f++) {
      const FaceMesh& fm = pm.face(f);
      if (!(fm.expectedTriangles > 0)) continue;
      char b[96];
      std::snprintf(b, sizeof b, "%s%u,%.6g,%zu", expected.size() > 1 ? "," : "", faceId[f], fm.expectedTriangles,
        fm.triangles.size() / 3);
      expected += b;
    }
  expected += "]";
  // (With tc_set_count_stages: each Stage's calls, milliseconds and triangles, 3 numbers each, in Stage's order.)
  std::string stages = "[";
  if (countStages)
    for (int k = 0; k < static_cast<int>(Stage::count); k++) {
      const StageCounts& sc = pm.stages();
      char b[96];
      std::snprintf(b, sizeof b, "%s%llu,%.6g,%llu", k ? "," : "", static_cast<unsigned long long>(sc.calls[k]),
        sc.ms[k], static_cast<unsigned long long>(sc.triangles[k]));
      stages += b;
    }
  stages += "]";
  // (The output's buffers at their sizes at once: grown by doubling they'd briefly need half again what they hold,
  // beside every face's mesh.)
  {
    size_t points = 0, indices = 0;
    for (int f = 0; f < m.faces(); f++) {
      const FaceMesh& fm = pm.face(f);
      if (fm.status == Status::ok && !fm.triangles.empty()) points += fm.points.size(), indices += fm.triangles.size();
    }
    result.positions.reserve(3 * points), result.normals.reserve(3 * points), result.indices.reserve(indices);
  }
  const double tol = tols.part();
  // (The classes' keys, each with the first vertex given it: PartMesher::boundaryKeys.)
  std::unordered_map<uint64_t, uint32_t> splitAt;
  for (int f = 0; f < m.faces(); f++) {
    const FaceMesh& fm = pm.face(f);
    if (fm.thinTiltDropped > 0)
      thinDroppedCounts += (thinDropped.empty() ? "" : ",") + num(fm.thinTiltDropped) + "," + num(fm.thinTiltFree)
        + (fm.thinTiltRestored ? ",1" : ",0"),
        thinDropped.push_back(faceId[f]);
    if (fm.gradedStretch > 0)
      gradedStretch += (graded.empty() ? "" : ",") + num(fm.gradedStretch), graded.push_back(faceId[f]);
    if (fm.overBudget > 0)
      overBudgetExpected += (overBudget.empty() ? "" : ",") + num(std::round(fm.overBudget)),
        overBudget.push_back(faceId[f]);
    if (fm.capBeforeMemory > 0 && fm.capped) {
      const char* sep = memoryCapped.empty() ? "" : ",";
      memoryCappedFrom += sep + num(fm.capBeforeMemory), memoryCappedTo += sep + num(fm.cap);
      memoryCapped.push_back(faceId[f]);
    }
    // (Meshed or failed alike: a segment cut whose tests disagreed is wanted either way.)
    if (fm.segmentCut)
      segmentCut.push_back(faceId[f]), cutDisagreements.push_back(static_cast<uint32_t>(fm.cutDisagreements));
    uint32_t base = static_cast<uint32_t>(result.positions.size() / 3), start = static_cast<uint32_t>(
      result.indices.size());
    if (fm.status == Status::ok && !fm.triangles.empty()) {
      for (size_t i = 0; i < fm.points.size(); i++) {
        put(result.positions, fm.points[i], o);
        Vec3 n = fm.normals[i];
        result.normals.insert(result.normals.end(), {static_cast<float>(n.x), static_cast<float>(n.y),
          static_cast<float>(n.z)});
      }
      for (int32_t v : fm.triangles) result.indices.push_back(base + static_cast<uint32_t>(v));
      joinSplits(pm, f, base, splitAt);
      for (int k = 0; k < kInsertionKinds; k++) inserted[k] += static_cast<uint32_t>(fm.inserted[k]);
      if (fm.thin || fm.thinInput) {
        thin.insert(thin.end(), {faceId[f], static_cast<uint32_t>(fm.thin)});
        for (int k = 0; k < kThinBins; k++) thin.push_back(static_cast<uint32_t>(fm.thinByAngle[k]));
        thin.insert(thin.end(), {static_cast<uint32_t>(fm.thinBoundary), static_cast<uint32_t>(fm.thinFrozen),
          static_cast<uint32_t>(fm.thinFloor), static_cast<uint32_t>(fm.thinBeside),
          static_cast<uint32_t>(fm.thinInput)});
        char a[32];
        std::snprintf(a, sizeof a, "%.6g", fm.thinArea);
        thinArea += (thinArea.size() > 1 ? "," : "") + std::string(a);
      }
      if (!fm.rejected.empty()) {
        refused.push_back(faceId[f]);
        refusedTriangles += fm.rejected.size();
        for (int k = 0; k < kRefusalKinds; k++) refusedBy[k] += static_cast<uint32_t>(fm.refusedBy[k]);
        Status st;
        std::vector<Singularity> sing;
        if (std::unique_ptr<Surface> s = closedSurface(m, tols, f, st)) s->singularities(sing);
        for (int32_t t : fm.rejected) {
          bool pole = false;
          for (int k = 0; k < 3 && !pole; k++)
            for (const Singularity& g : sing)
              pole = pole || (g.kind != Singularity::normalVanishes &&
                norm(fm.points[fm.triangles[3 * t + k]] - g.point) <= tol);
          poleSlivers += pole;
        }
      }
      // (Its triage values: its worst distance and angle as measured (FaceMesh::deviationMeasure and the rest), each
      // with how it's known, and the count its angle leaves out.)
      {
        auto code = [](Measure x) {
          return x == Measure::exact ? kExact : x == Measure::bounded ? kBounded : x == Measure::sampled ? kSampled
            : kUnmeasured;
        };
        result.reported.insert(result.reported.end(), {static_cast<double>(faceId[f]),
          static_cast<double>(code(fm.deviationMeasure)), fm.deviationValue, static_cast<double>(code(fm.angleMeasure)),
          fm.angleValue, fm.capExpected, static_cast<double>(fm.angleExcluded)});
      }
      if (fm.splitsWanted) unsplit.push_back(faceId[f]);
      if (fm.ringBlocked) ringBlocked.push_back(faceId[f]), ringBlockedRounds.push_back(fm.ringBlocked);
      if (fm.byInversion) byInversion.push_back(faceId[f]), byInversionCount.push_back(fm.byInversion);
      if (fm.splitsDropped) dropped.push_back(faceId[f]), droppedCount.push_back(fm.splitsDropped);
      if (fm.defectTurned || fm.defectDeviation > 0 || fm.defectCapped) {
        char row[160];
        const bool off = fm.offSurfaceWithin > 0 && fm.offSurface > fm.offSurfaceWithin;
        const int offKind = !off ? 0 : fm.offSurfaceEdge >= 0 ? 1 : fm.offSurfaceVertex >= 0 ? 2 : 0;
        const uint32_t offId = offKind == 1 ? m.u32(CBR_EDGE_ID)[fm.offSurfaceEdge]
          : offKind == 2 ? m.u32(CBR_VERTEX_ID)[fm.offSurfaceVertex] : 0;
        std::snprintf(row, sizeof row, "%s[%u,%d,%.4g,%d,%d,%d,%u,%.4g]", kept.size() > 1 ? "," : "", faceId[f],
          fm.defectTurned, fm.defectDeviation, fm.defectCapped ? 1 : 0, fm.defectPastLimits ? 1 : 0, offKind, offId,
          offKind ? fm.offSurface : 0.0);
        kept += row;
      }
      if (fm.sampled) sampled.push_back(faceId[f]);
      if (fm.seamUnsettled) unsettled.push_back(faceId[f]);
      if (fm.fannedUnderTolerance && std::isnan(fm.stripWidth)) fanned.push_back(faceId[f]);
      if (fm.fannedUnderTolerance && !std::isnan(fm.stripWidth))
        strippedWidth += (stripped.empty() ? "" : ",") + num(fm.stripWidth), stripped.push_back(faceId[f]);
      if (fm.curled) curled.push_back(faceId[f]);
      if (fm.againstSense) againstSense.push_back(faceId[f]);
      if (fm.holesOnly) holesOnly.push_back(faceId[f]);
      if (fm.loosened) loosened.push_back(faceId[f]);
      if (fm.foldsRepaired) folded.push_back(faceId[f]), folds += static_cast<uint32_t>(fm.foldsRepaired);
    } else {
      if (fm.capped) capped.push_back(faceId[f]);
      failed.push_back(faceId[f]);
      failedRows.push_back(static_cast<uint32_t>(f));
      failedStatus.push_back(static_cast<uint32_t>(fm.status == Status::ok ? Status::invalidModel : fm.status));
      failedCause.push_back(fm.status == Status::ok ? "meshed to no triangles" : fm.cause.empty() ? "cause not given"
        : fm.cause);
      failedCode.push_back(fm.status == Status::ok ? FaceCause::noTriangles : fm.code);
      const FaceMesh::CauseFigures& x = fm.figures;
      std::string o;
      auto add = [&](const char* k, const std::string& v) {
        o += (o.empty() ? "\"" : ",\"") + std::string(k) + "\":" + v;
      };
      if (x.turned >= 0) add("turned", num(x.turned));
      if (!std::isnan(x.deviation))
        add("deviation", "{\"timesD\":" + num(x.deviation) + ",\"limit\":" + num(x.deviationLimit) + ",\"within\":" +
          num(x.within) + "}");
      if (fm.code == FaceCause::offSurfacePastLimit) {
        const bool edge = fm.offSurfaceEdge >= 0;
        const uint32_t id = edge ? m.u32(CBR_EDGE_ID)[fm.offSurfaceEdge]
          : fm.offSurfaceVertex >= 0 ? m.u32(CBR_VERTEX_ID)[fm.offSurfaceVertex] : 0;
        add("offSurface", std::string("{\"kind\":\"") + (edge ? "edge" : "vertex") + "\",\"id\":" + num(id) +
          ",\"distance\":" + num(fm.offSurface) + ",\"ratio\":" + num(fm.offSurface / fm.offSurfaceWithin) + "}");
      }
      if (x.foldedEdges >= 0) add("foldedEdges", num(x.foldedEdges));
      if (x.windingFaults >= 0) add("windingFaults", num(x.windingFaults));
      const std::string cap = ",\"cap\":" + num(fm.cap) + ",\"expected\":" + num(fm.capExpected) +
        (fm.capBeforeMemory > 0 ? ",\"capBefore\":" + num(fm.capBeforeMemory) : std::string());
      if (x.cappedTriangles >= 0) add("capped", "{\"triangles\":" + num(x.cappedTriangles) + cap + "}");
      if (fm.code == FaceCause::outOfMemory || fm.code == FaceCause::exception)
        add("thrown", "{" + cap.substr(1) + (x.memoryGiB >= 0 ? ",\"memoryGiB\":" + num(x.memoryGiB) : std::string()) +
          "}");
      figures += (figures.size() > 1 ? ",{" : "{") + o + "}";
    }
    result.faces.insert(result.faces.end(), {faceId[f], start, static_cast<uint32_t>(result.indices.size()) - start});
  }
  if (wantEdges) {
    // Each model edge some face uses: its samples; its kind by its uses (one face twice: a seam; two or more faces:
    // shared, its dihedral the largest angle between their normals at its samples; else free).
    std::vector<std::vector<int>> uses(m.edges());
    for (int f = 0; f < m.faces(); f++)
      for (int i = 0; i < m.faceLoopCount(f); i++) {
        int l = m.faceFirstLoop(f) + i;
        if (m.loopKind(l) != CBR_LOOP_EDGE) continue;
        for (int k = 0; k < m.loopCount(l); k++) uses[m.coedgeEdge(m.loopFirst(l) + k)].push_back(m.loopFirst(l) + k);
      }
    std::vector<std::unique_ptr<Surface>> surfaces(m.faces());
    auto surface = [&](int f) -> const Surface* {
      Status st;
      if (!surfaces[f]) surfaces[f] = closedSurface(m, tols, f, st);
      return surfaces[f].get();
    };
    auto faceOf = [&](int c) {
      for (int f = 0; f < m.faces(); f++)
        for (int i = 0; i < m.faceLoopCount(f); i++) {
          int l = m.faceFirstLoop(f) + i;
          if (m.loopKind(l) == CBR_LOOP_EDGE && c >= m.loopFirst(l) && c < m.loopFirst(l) + m.loopCount(l)) return f;
        }
      return -1;
    };
    const uint32_t* edgeId = m.u32(CBR_EDGE_ID);
    for (int e = 0; e < m.edges(); e++) {
      const EdgeSamples& s = pm.edges().edge(e);
      if (uses[e].empty() || s.points.size() < 2) continue;
      std::vector<int> fs;
      for (int c : uses[e]) fs.push_back(faceOf(c));
      bool seam = fs.size() == 2 && fs[0] == fs[1];
      int distinct = 0;
      for (size_t i = 0; i < fs.size(); i++) distinct += std::find(fs.begin(), fs.begin() + i, fs[i]) == fs.begin() + i;
      uint32_t kind = seam ? kSeam : distinct >= 2 ? kShared : kFree;
      float angle = -1;
      if (kind == kShared && uses[e].size() == 2) {
        double worst = 0;
        const CoedgeSamples &a = pm.edges().coedge(uses[e][0]), &b = pm.edges().coedge(uses[e][1]);
        const Surface *sa = surface(fs[0]), *sb = surface(fs[1]);
        if (sa && sb && a.uv.size() == s.points.size() && b.uv.size() == s.points.size()) {
          double ga = m.faceSameSense(fs[0]) ? 1 : -1, gb = m.faceSameSense(fs[1]) ? 1 : -1;
          // Each sample's (u, v) in each use (index[i] the edge's sample at use position i).
          std::vector<Vec2> ua(s.points.size()), ub(s.points.size());
          for (size_t i = 0; i < a.uv.size(); i++) ua[a.index[i]] = a.uv[i];
          for (size_t i = 0; i < b.uv.size(); i++) ub[b.index[i]] = b.uv[i];
          for (size_t i = 0; i < s.points.size(); i++) {
            Vec3 na, nb;
            if (sa->normal(ua[i].x, ua[i].y, na) != Status::ok || sb->normal(ub[i].x, ub[i].y, nb) != Status::ok)
              continue;
            worst = std::fmax(worst, std::acos(std::fmin(1.0, std::fmax(-1.0, ga * gb * dot(na, nb)))));
          }
          angle = static_cast<float>(worst);
        }
      }
      uint32_t first = static_cast<uint32_t>(result.edgePositions.size() / 3);
      for (Vec3 p : s.points) put(result.edgePositions, p, o);
      result.edges.insert(result.edges.end(), {edgeId[e], first, static_cast<uint32_t>(s.points.size()), kind});
      result.edgeAngles.push_back(angle);
      // (Past the edge's limit, its deflection or tolerance, none: the bound can be loose, a derivative's bound blown
      // up or a sample's parameter stale, and records then judge the edge by samples instead, as a face's measure
      // samples where its bounds fail.)
      double limit = std::fmax(linear, tols.edge(e));
      for (const int v : {m.edgeStart(e), m.edgeEnd(e)})
        if (v >= 0 && std::isfinite(m.f64(CBR_VERTEX_TOLERANCE)[v]))
          limit = std::fmax(limit, m.f64(CBR_VERTEX_TOLERANCE)[v]);
      const double bound = pm.edges().chordBound(e);
      result.edgeBounds.push_back(bound <= limit ? bound : NAN);
    }
  }
  {
    std::vector<uint32_t>& s = result.splitOf;
    for (uint32_t v = static_cast<uint32_t>(s.size()); v < result.positions.size() / 3; v++) s.push_back(v);
    for (uint32_t v = 0; v < s.size(); v++) s[v] = s[s[v]];
  }
  if (giveProjections)
    for (int c = 0; c < m.coedges(); c++) {
      const Pcurve* p = nullptr;
      bool twin = false;
      double within = 0;
      if (!pm.edges().projection(c, p, twin, within)) continue;
      const size_t at = result.projections.size();
      result.projections.insert(result.projections.end(), {double(c), 0});
      writePcurve(*p, result.projections);
      result.projections[at + 1] = double(result.projections.size() - at - 2);
    }
  // The loose items, as the other backends give them: a curve item's polylines over its whole domain (a composite's
  // segments each one; their id the item's, else the curve's), a wire body's edges each as its samples (the edge's
  // id; one its EdgeMesh didn't sample within the criteria left out), a point item's point. (Surface items are faces:
  // SurfaceFaces.)
  std::vector<uint32_t> curvesLeftOut, curvesUnconverged;
  {
    const uint8_t* kind = m.u8(CBR_ITEM_KIND);
    const int32_t* ref = m.i32(CBR_ITEM_REF);
    const uint32_t* itemId = m.u32(CBR_ITEM_ID);
    EdgeOptions eo;
    eo.deflection = linear, eo.angle = angular;
    auto polyline = [&](uint32_t id, const std::vector<Vec3>& pts) {
      result.curves.insert(result.curves.end(), {id, static_cast<uint32_t>(result.curvePositions.size() / 3),
        static_cast<uint32_t>(pts.size())});
      for (Vec3 p : pts) put(result.curvePositions, p, o);
    };
    for (int i = 0; i < m.rows(CBR_ITEM_KIND); i++) {
      if (kind[i] == CBR_ITEM_CURVE) {
        const uint32_t id = itemId[i] ? itemId[i] : m.u32(CBR_CURVE_ID)[ref[i]];
        Status st;
        const std::vector<std::vector<Vec3>> lines = sampleLooseCurve(m, ref[i], eo, tol, st);
        if (st == Status::noConvergence) curvesUnconverged.push_back(id);
        else if (st != Status::ok || lines.empty()) curvesLeftOut.push_back(id);
        for (const std::vector<Vec3>& pts : lines) polyline(id, pts);
      } else if (kind[i] == CBR_ITEM_POINT) {
        const double* q = m.f64(CBR_POOL_ITEM_REAL) + ref[i];
        put(result.points, {q[0], q[1], q[2]}, o);
        result.pointIds.push_back(itemId[i]);
      } else if (kind[i] == CBR_ITEM_BODY && m.u8(CBR_BODY_KIND)[ref[i]] == CBR_BODY_WIRE) {
        const int b = ref[i];
        for (int k = m.i32(CBR_BODY_FIRST)[b]; k < m.i32(CBR_BODY_FIRST)[b] + m.i32(CBR_BODY_COUNT)[b]; k++) {
          const int e = m.i32(CBR_MEMBER_REF)[k];
          const EdgeSamples& es = pm.edges().edge(e);
          const uint32_t id = m.u32(CBR_EDGE_ID)[e];
          // (Not sampled within the criteria: left out, as its faces would fail for it. An edge from a vertex back
          // to it on a line runs to the sampler's cap.)
          if (es.status != Status::ok || es.points.size() < 2) curvesLeftOut.push_back(id);
          else polyline(id, es.points);
        }
      }
    }
  }
  // (A cause can hold an exception's own message: escaped.)
  std::string causes = "[", codes = "[";
  for (size_t i = 0; i < failedCause.size(); i++)
    causes += (i ? "," : "") + jsonString(failedCause[i]),
      codes += (i ? ",\"" : "\"") + std::string(causeName(failedCode[i])) + "\"";
  causes += "]", codes += "]", figures += "]";
  const ProjectionCounts& pc = pm.edges().projections();
  const TraceCounts& tc = pm.edges().traces();
  // Each local step that fell back on the global search: [edge id, edge parameter, distance, why, its kind's name].
  std::string fallbacks = "[";
  for (const TraceFallback& x : pm.edges().traceFallbacks()) {
    char row[96];
    std::snprintf(row, sizeof row, "[%u,%.17g,%.17g,\"", m.u32(CBR_EDGE_ID)[m.coedgeEdge(x.coedge)], x.t,
      x.distance);
    fallbacks += (fallbacks.size() > 1 ? "," : "") + std::string(row) + x.why + "\",\"" + fallbackName(x.kind) +
      "\"]";
  }
  fallbacks += "]";
  // (Record only: the faces given whose mesh is over its patch by kOverPatch or more, FaceMesh::patchRatio.)
  std::string overPatch = "[";
  for (int f = 0; f < m.faces(); f++) {
    const FaceMesh& fm = pm.face(f);
    if (fm.status != Status::ok || fm.triangles.empty() || !(fm.patchRatio >= 1 + kOverPatch)) continue;
    char b[96];
    std::snprintf(b, sizeof b, "%s%u,%.9g,%zu", overPatch.size() > 1 ? "," : "", faceId[f], fm.patchRatio,
      fm.triangles.size() / 3);
    overPatch += b;
  }
  overPatch += "]";
  // Each tangle stepped over: [edge id, lo, hi, reach, face ids...].
  std::string tangles = "[";
  for (const Tangle& g : pm.edges().tangles()) {
    char row[96];
    std::snprintf(row, sizeof row, "[%u,%.17g,%.17g,%.17g", m.u32(CBR_EDGE_ID)[g.edge], g.lo, g.hi, g.reach);
    tangles += (tangles.size() > 1 ? "," : "") + std::string(row);
    for (int32_t f : g.faces) tangles += "," + std::to_string(m.u32(CBR_FACE_ID)[f]);
    tangles += "]";
  }
  tangles += "]";
  result.diag = std::string("{\"analysisRefused\":") + (analysisRefused ? "true" : "false") +
    ",\"failed\":" + ids(failed) + ",\"failedRows\":" + ids(failedRows) + ",\"failedStatus\":" +
    ids(failedStatus) + ",\"failedCause\":" + causes + ",\"failedCode\":" + codes + ",\"failedFigures\":" + figures +
    ",\"refused\":" + ids(refused) +
    ",\"unsplit\":" + ids(unsplit) + ",\"unsettled\":" + ids(unsettled) + ",\"fanned\":" + ids(fanned) +
    ",\"stripped\":" + ids(stripped) + ",\"strippedWidth\":" + strippedWidth + "]" +
    ",\"curled\":" + ids(curled) + ",\"sampled\":" + ids(sampled) +
    ",\"againstSense\":" + ids(againstSense) + ",\"holesOnly\":" + ids(holesOnly) + ",\"folded\":" + ids(folded) +
    ",\"segmentCut\":" + ids(segmentCut) + ",\"cutDisagreements\":" + ids(cutDisagreements) +
    ",\"ringBlocked\":" + ids(ringBlocked) + ",\"ringBlockedRounds\":" + ids(ringBlockedRounds) +
    ",\"byInversion\":" + ids(byInversion) + ",\"byInversionCount\":" + ids(byInversionCount) +
    ",\"chainsSplit\":" + std::to_string(pm.chainsSplit()) +
    ",\"splitsDropped\":" + ids(dropped) + ",\"splitsDroppedCount\":" + ids(droppedCount) + ",\"capped\":" +
    ids(capped) + ",\"graded\":" + ids(graded) + ",\"gradedStretch\":" + gradedStretch + "]" +
    ",\"thinTiltDropped\":" + ids(thinDropped) + ",\"thinTiltDroppedCounts\":" + thinDroppedCounts + "]" +
    ",\"overBudget\":" + ids(overBudget) + ",\"overBudgetExpected\":" + overBudgetExpected + "]" +
    ",\"memoryCapped\":" + ids(memoryCapped) + ",\"memoryCappedFrom\":" + memoryCappedFrom + "]" +
    ",\"memoryCappedTo\":" + memoryCappedTo + "]" + ",\"memoryBudget\":" + num(opts.memoryBudget) +
    ",\"tangles\":" + tangles + ",\"overPatch\":" + overPatch +
    ",\"kept\":" + kept +
    "]" +
    ",\"refusedBy\":" + ids(refusedBy) + ",\"inserted\":" + ids(inserted) + ",\"thin\":" + ids(thin) +
    ",\"thinArea\":" + thinArea + "]" + ",\"folds\":" +
    std::to_string(folds) + ",\"projections\":[" + std::to_string(pc.withinMesh) + "," +
    std::to_string(pc.pastTight) + "," + std::to_string(pc.byInversion) + "],\"loosened\":" + ids(loosened) +
    ",\"traces\":[" +
    std::to_string(tc.local) + "," + std::to_string(tc.global) + "],\"traceFallbacks\":" + fallbacks + ",\"rounds\":" +
    std::to_string(pm.rounds()) + ",\"refusedTriangles\":" + std::to_string(refusedTriangles) +
    ",\"poleSlivers\":" + std::to_string(poleSlivers) + ",\"curvesLeftOut\":" + ids(curvesLeftOut) +
    ",\"curvesUnconverged\":" + ids(curvesUnconverged) + (listPoles ? ",\"poles\":" + poles : std::string()) +
    (countExpected ? ",\"expected\":" + expected : std::string()) +
    (countStages ? ",\"stages\":" + stages : std::string()) +
    (opts.d.maxEdge > 0 ? ",\"maxEdge\":[" + num(opts.d.maxEdge) + "," + num(partLength) + "]" : std::string()) + "}";
  return 0;
}

/**
 * Meshes the part in `data` (cad-brep's buffer, `size` bytes) at the deflections, positions minus (ox, oy, oz); with
 * `wantEdges`, its model edges as polylines too. 0; or -1 with the diagnostics' "error": where the bytes aren't a
 * model, or where the meshing threw past its faces' own catch (part.cpp's meshFace: out of memory in the rounds, the
 * checks after them or this output's assembly), the part failed whole rather than the module left unusable.
 */
int tc_tessellate(const uint8_t* data, int size, double linear, double angular, double ox, double oy, double oz,
  int wantEdges) {
  try {
    return tessellatePart(data, size, linear, angular, ox, oy, oz, wantEdges);
  } catch (const std::exception& e) {
    result = {};
    char why[300];
    const bool oom = dynamic_cast<const std::bad_alloc*>(&e) != nullptr;
    if (oom) {
#ifdef __EMSCRIPTEN__
      const double gib = static_cast<double>(__builtin_wasm_memory_size(0)) * 65536 / (1 << 30);
      std::snprintf(why, sizeof why, "out of memory meshing the part (%.2f GiB of WebAssembly's 4 in use): mesh it "
        "at a lower stretch cap, or defeature it", gib);
#else
      std::snprintf(why, sizeof why, "out of memory meshing the part: mesh it at a lower stretch cap, or defeature it");
#endif
    } else {
      std::string what = e.what();
      for (char& c : what)
        if (c == '"' || c == '\\' || static_cast<unsigned char>(c) < 0x20 || static_cast<unsigned char>(c) > 0x7e)
          c = ' ';
      std::snprintf(why, sizeof why, "the part's meshing stopped by an exception (%.200s)", what.c_str());
    }
    result.diag = std::string("{\"error\":\"") + why + "\",\"errorKind\":\"" + (oom ? "outOfMemory" : "exception")
      + "\"}";
    return -1;
  }
}

/**
 * The model's partSize (cad-geom's part_size.h, its surface items included), the length tc_set_max_edge's fraction is
 * of: what judging another backend's mesh by the same limit takes as the part's size. -1 if the buffer isn't a model.
 */
double tc_part_size(const uint8_t* data, int size) {
  std::vector<uint64_t> buf((static_cast<size_t>(size) + 7) / 8);
  std::memcpy(buf.data(), data, static_cast<size_t>(size));
  Model m(reinterpret_cast<const uint8_t*>(buf.data()), static_cast<size_t>(size));
  if (!m.ok()) return -1;
  return partSize(m);
}

/**
 * Each face's expected triangles (expected_counts.h: its first meshing's point cap count, with the setters' options,
 * the analysis among them, as tc_tessellate would mesh it), into tc_expected_out: 2 numbers a face, its id and the
 * count (0: none). The number of faces, or -1 if the buffer isn't a model. tc_tessellate's result is kept.
 */
int tc_expected_counts(const uint8_t* data, int size, double linear, double angular) {
  expectedOut.clear();
  std::vector<uint64_t> buf((static_cast<size_t>(size) + 7) / 8);
  std::memcpy(buf.data(), data, static_cast<size_t>(size));
  Model m(reinterpret_cast<const uint8_t*>(buf.data()), static_cast<size_t>(size));
  if (!m.ok()) return -1;
  const SurfaceFaces surfaceFaces(m);
  double partLength = 0;
  for (const auto& [id, n] : expectedCounts(m, partOptions(m, linear, angular, partLength)))
    expectedOut.insert(expectedOut.end(), {static_cast<double>(id), n});
  return static_cast<int>(expectedOut.size() / 2);
}
const double* tc_expected_out() { return expectedOut.data(); }

int tc_num_reported() { return static_cast<int>(result.reported.size() / kReportedWidth); }
/** tc_set_give_projections' records: their numbers in all, and where they are. */
int tc_num_projections() { return static_cast<int>(result.projections.size()); }
const double* tc_projections() { return result.projections.data(); }
const double* tc_reported() { return result.reported.data(); }

int tc_num_vertices() { return static_cast<int>(result.positions.size() / 3); }
/** Each vertex's class (tc_num_vertices of them): the smallest index of the vertices that are one point with it. */
const uint32_t* tc_split_of() { return result.splitOf.data(); }
const float* tc_positions() { return result.positions.data(); }
const float* tc_normals() { return result.normals.data(); }
int tc_num_indices() { return static_cast<int>(result.indices.size()); }
const uint32_t* tc_indices() { return result.indices.data(); }
/** Per face row (SurfaceFaces' after the model's): its id (0: none), its first index, its index count. */
int tc_num_faces() { return static_cast<int>(result.faces.size() / 3); }
const uint32_t* tc_faces() { return result.faces.data(); }
/** Per edge: its id (0: none), its first point, its point count, its kind (shared 0, seam 1, free 2). */
int tc_num_edges() { return static_cast<int>(result.edges.size() / 4); }
const uint32_t* tc_edges() { return result.edges.data(); }
/** Per edge: its dihedral in radians, -1 where it has none. */
const float* tc_edge_angles() { return result.edgeAngles.data(); }
/**
 * Per edge: its polyline's distance from its 3D curve bounded (EdgeMesh::chordBound), NaN where there's none or it's
 * past the edge's limit.
 */
const double* tc_edge_bounds() { return result.edgeBounds.data(); }
int tc_num_edge_points() { return static_cast<int>(result.edgePositions.size() / 3); }
const float* tc_edge_positions() { return result.edgePositions.data(); }
/** Per loose curve (a curve item, a wire body's edge): its id (0: none), its first point, its point count. */
int tc_num_curves() { return static_cast<int>(result.curves.size() / 3); }
const uint32_t* tc_curves() { return result.curves.data(); }
int tc_num_curve_points() { return static_cast<int>(result.curvePositions.size() / 3); }
const float* tc_curve_positions() { return result.curvePositions.data(); }
/** The point items: their positions, and each one's id (0: none). */
int tc_num_points() { return static_cast<int>(result.pointIds.size()); }
const float* tc_points() { return result.points.data(); }
const uint32_t* tc_point_ids() { return result.pointIds.data(); }
/**
 * The last call's diagnostics: {"failed": [face ids], "failedRows", "failedStatus" (each one's result.h Status: an
 * empty triangulation counts as invalidModel), "failedCause" (each one's FaceMesh::cause), "failedCode" (each one's
 * FaceMesh::code by edges.h's causeName: "noTriangles" for an empty triangulation), "failedFigures" (each one's
 * figures its cause states, FaceMesh::figures, as an object of those it states: turned, deviation {timesD, limit,
 * within}, offSurface {kind, id, distance, ratio}, foldedEdges, windingFaults, capped {triangles, cap, expected,
 * capBefore?}, thrown {cap, expected, capBefore?, memoryGiB?}), "refused", "unsplit",
 * "unsettled", "fanned" (faces fanned from their boundary: FaceMesh::fannedUnderTolerance), "stripped" and
 * "strippedWidth" (faces zipped between two sides of their boundary and each one's width, mm: FaceMesh::stripWidth),
 * "curled" (faces whose
 * loop crosses itself in 3D, meshed as its two loops, overlapping: FaceMesh::curled), "sampled" (faces
 * whose deviation accept() sampled rather than bounded: SurfaceCriteria::bounded),
 * "refusedBy" (the refused triangles by why: criteria.h's Refusal as indices, [0] unused), "inserted" (with
 * tc_set_count_insertions, the meshed faces' Steiner points by what queued them: part.h's FaceMesh::inserted, summed),
 * "thin" and "thinArea" (with tc_set_count_angles, per meshed face with triangles under the minimum angle, 13 numbers
 * [face id, count, by angle under 1, 2, 5, 8, 10 degrees and the rest, every corner on the boundary, an edge frozen,
 * within the floor, refused beside a segment within the size, exempt (the domain's own angle, not in the count)] and
 * its area of them in mm^2: FaceMesh::thin and the rest),
 * "againstSense" (faces with a loop against their sense, meshed: FaceBoundary::againstSense), "holesOnly" (faces whose
 * edge loops are all holes, meshed as their surface's natural extent less them: FaceBoundary::holesOnly),
 * "segmentCut" and "cutDisagreements" (the faces, meshed or failed, whose winding loops were joined by an iso-line's
 * span between two adjacent crossings, and per face the pairs where the two tests of the face between them disagreed:
 * FaceBoundary::segmentCut), "folded"
 * and "folds" (the faces with boundary folds repaired, and how many: FaceBoundary::foldsRepaired), "projections" (the
 * uses without p-curves, by how they were sampled: EdgeMesh::projections, [withinMesh, pastTight, byInversion]),
 * "loosened" (the faces whose uses were fitted again at their edges' tolerance: FaceMesh::loosened), "traces" (the
 * samples of uses traced sample by sample, [local, global]: EdgeMesh::traces) and
 * "traceFallbacks" (each local step that fell back on the global search, [edge id, t, distance, why,
 * its kind's name: edges.h's fallbackName]), "rounds",
 * "refusedTriangles", "poleSlivers" (refused triangles with a corner at a pole or apex), "ringBlocked" and
 * "ringBlockedRounds" (the faces whose refinement asked for a pole ring's segment to be split, which a ring's never
 * is, and in how many rounds: FaceMesh::ringBlocked), "byInversion" and "byInversionCount" (the faces with
 * triangles accepted only by the surface's distance by inversion, and how many: FaceMesh::byInversion),
 * "chainsSplit" (the runs of splits at edges' ends split as chains: PartMesher::chainsSplit), "splitsDropped" and
 * "splitsDroppedCount" (the faces whose refinement asked for a split of a segment that is no edge's, crease's or
 * ring's, and how many requests: FaceMesh::splitsDropped; none expected), "capped" (the faces failed for
 * refinement stopped at the point cap: FaceMesh::capped), "graded" and "gradedStretch" (the faces whose stretch cap
 * PartOptions::elementaryStretchBudget raised, and the cap each took: FaceMesh::gradedStretch), "thinTiltDropped"
 * and "thinTiltDroppedCounts" (the faces PartOptions::thinTiltBudget left without the thin tilt bound, and for each
 * its count under the bound, its count without it, and 1 where the bound was given back after the rounds, else 0:
 * FaceMesh::thinTiltDropped, thinTiltFree and thinTiltRestored), "overBudget" and
 * "overBudgetExpected" (the free-form faces PartOptions::freeFormStretchBudget left their own stretch, and the
 * triangles their capped metric expected: FaceMesh::overBudget), "memoryCapped", "memoryCappedFrom" and
 * "memoryCappedTo" (the faces stopped at a point cap PartOptions::memoryBudget lowered, from what to what:
 * FaceMesh::capBeforeMemory and capped; a face whose lowered cap its mesh didn't reach meshes as without it),
 * "memoryBudget" (the budget in bytes, 0 none), "tangles" (each tangle stepped over, [edge id, lo, hi, reach, face
 * ids...]: EdgeMesh::tangles), "kept" (the faces kept with a defect,
 * PartOptions::keepDefects: [face id, triangles
 * turned, measured deviation over max(d, tol) where past the limit else 0, 1 if at its point cap, 1 if past the
 * keep limits, 1 if an edge or 2 if a vertex lies off its surface past max(d, tol) else 0, that edge's or vertex's
 * id, its distance in mm: FaceMesh::offSurface] each), "poles"
 * (with tc_set_list_poles, every face's singularities as its closed surface has them, 5 numbers each [face id,
 * cad-geom's Singularity::kind, x, y, z], absolute), "expected" (with
 * tc_set_count_expected, each face's [face id, triangles its size metric expects: FaceMesh::expectedTriangles,
 * triangles meshed], for every face its mesher meshed, 0 meshed where it failed after: at its point cap, say),
 * "stages" (with tc_set_count_stages, each tesskerne::Stage's [calls, milliseconds, triangles] in its order, flat:
 * PartMesher::stages),
 * "overPatch" (record only: the faces given whose mesh is over its patch by at least kOverPatch, 3 numbers each
 * [face id, FaceMesh::patchRatio, triangles]), "curvesLeftOut"
 * (the loose curves not given, or a composite's segments not: not made, unbounded, an edge not sampled) and
 * "curvesUnconverged" (those given whose sampling ran out of refinement), by id}.
 */
const char* tc_diag() { return result.diag.c_str(); }
void tc_free() { result = {}; }

} // extern "C"
