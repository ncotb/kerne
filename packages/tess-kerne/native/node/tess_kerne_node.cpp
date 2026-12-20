// The Node-API binding: tess-kerne's C API (tess_kerne_api.cpp) as src/index.ts's KerneCore, native code in place of
// the WebAssembly module. The setters by the module's names (build/node/setters.h, generated); the calls that take a
// part's bytes read them in place (the call is synchronous); the result's arrays copied out, by src/index.ts's
// ARRAYS names; progress through the module's native hook, to the function setProgress was given, on the calling
// thread. Node-API is ABI-stable: one binary per platform, whatever Node's version.
#include <node_api.h>

#include <cstdint>
#include <cstdlib>
#include <ctime>
#include <cstring>
#include <exception>
#include <string>

#include "setters.h"

extern "C" {
int tc_api_version();
// (build.sh's build_id: the same in the module built from the same sources.)
const char* tc_build_id();
void tc_set_analysis(const uint8_t* data, int size);
int tc_tessellate(const uint8_t* data, int size, double linear, double angular, double ox, double oy, double oz,
  int edges);
int tc_expected_counts(const uint8_t* data, int size, double linear, double angular);
const double* tc_expected_out();
double tc_part_size(const uint8_t* data, int size);
int tc_num_vertices();
const float* tc_positions();
const float* tc_normals();
const uint32_t* tc_split_of();
int tc_num_indices();
const uint32_t* tc_indices();
int tc_num_faces();
const uint32_t* tc_faces();
int tc_num_edges();
const uint32_t* tc_edges();
const float* tc_edge_angles();
const double* tc_edge_bounds();
int tc_num_edge_points();
const float* tc_edge_positions();
int tc_num_curves();
const uint32_t* tc_curves();
int tc_num_curve_points();
const float* tc_curve_positions();
int tc_num_points();
const float* tc_points();
const uint32_t* tc_point_ids();
int tc_num_reported();
const double* tc_reported();
int tc_num_projections();
const double* tc_projections();
const char* tc_diag();
void tc_free();
void tesskerne_set_progress_hook(void (*hook)(void*, int, uint32_t, int, int, int, int), void* data);
}

namespace {

#define CHECK(call) \
  do { \
    if ((call) != napi_ok) return nullptr; \
  } while (0)

/** The arguments, at most 10 (tessellate's 8). */
struct Args {
  size_t n = 10;
  napi_value v[10];
};

bool args(napi_env env, napi_callback_info info, Args& a) {
  return napi_get_cb_info(env, info, &a.n, a.v, nullptr, nullptr) == napi_ok;
}

double num(napi_env env, napi_value v) {
  double d = 0;
  napi_get_value_double(env, v, &d);
  return d;
}

/** A Uint8Array's bytes in place (nullptr and 0 for undefined or empty); false where it's something else. */
bool bytes(napi_env env, napi_value v, const uint8_t*& p, size_t& n) {
  p = nullptr, n = 0;
  napi_valuetype t;
  if (napi_typeof(env, v, &t) != napi_ok) return false;
  if (t == napi_undefined || t == napi_null) return true;
  bool is = false;
  if (napi_is_typedarray(env, v, &is) != napi_ok || !is) return false;
  napi_typedarray_type type;
  void* data;
  if (napi_get_typedarray_info(env, v, &type, &n, &data, nullptr, nullptr) != napi_ok || type != napi_uint8_array)
    return false;
  p = static_cast<const uint8_t*>(data);
  return true;
}

napi_value number(napi_env env, double d) {
  napi_value v;
  return napi_create_double(env, d, &v) == napi_ok ? v : nullptr;
}

napi_value fail(napi_env env, const char* code, const char* what) {
  napi_throw_error(env, code, what);
  return nullptr;
}

/** A typed array holding a copy of n elements at p. */
napi_value copy(napi_env env, napi_typedarray_type type, const void* p, size_t n, size_t size) {
  napi_value buffer, out;
  void* data;
  CHECK(napi_create_arraybuffer(env, n * size, &data, &buffer));
  if (n) std::memcpy(data, p, n * size);
  CHECK(napi_create_typedarray(env, type, n, buffer, 0, &out));
  return out;
}

/**
 * Thrown from the progress hook when the call into JavaScript fails (the function threw, or the worker is being
 * terminated, which can't stop native code): not a std::exception, so no face's catch takes it and it unwinds out
 * of tc_tessellate, the JavaScript exception still pending for the caller.
 */
struct Stopped {};

// The progress function for the call (setProgress's), and the env it's called in: the calling thread's.
thread_local napi_env progressEnv = nullptr;
thread_local napi_ref progressFn = nullptr;

void onProgress(void*, int phase, uint32_t id, int row, int round, int done, int total) {
  if (!progressFn) return;
  napi_env env = progressEnv;
  napi_value fn, global, argv[6], result;
  if (napi_get_reference_value(env, progressFn, &fn) != napi_ok || !fn) return;
  napi_get_global(env, &global);
  const double xs[6] = {double(phase), double(id), double(row), double(round), double(done), double(total)};
  for (int i = 0; i < 6; i++) argv[i] = number(env, xs[i]);
  if (napi_call_function(env, global, fn, 6, argv, &result) != napi_ok) throw Stopped{};
}

napi_value setter(napi_env env, napi_callback_info info) {
  Args a;
  void* data;
  size_t n = 10;
  if (napi_get_cb_info(env, info, &n, a.v, nullptr, &data) != napi_ok) return nullptr;
  const Setter* s = static_cast<const Setter*>(data);
  double xs[10] = {};
  for (int i = 0; i < s->params && i < int(n); i++) xs[i] = num(env, a.v[i]);
  s->call(xs);
  return nullptr;
}

napi_value apiVersion(napi_env env, napi_callback_info) { return number(env, tc_api_version()); }

/** Runs f with the part's bytes and the analysis set, the analysis unset after, whatever f does. */
template <typename F>
napi_value withBytes(napi_env env, napi_value data, napi_value analysis, F f) {
  const uint8_t *p, *an;
  size_t n, anN;
  if (!bytes(env, data, p, n) || !p) return fail(env, "ERR_TK_ARG", "tess-kerne: the part's bytes, a Uint8Array");
  if (!bytes(env, analysis, an, anN)) return fail(env, "ERR_TK_ARG", "tess-kerne: the analysis, a Uint8Array");
  tc_set_analysis(an, int(anN));
  napi_value out = nullptr;
  try {
    out = f(p, int(n));
  } catch (const Stopped&) {
    tc_free();
    tc_set_analysis(nullptr, 0);
    return nullptr;
  } catch (const std::exception& e) {
    tc_set_analysis(nullptr, 0);
    return fail(env, "ERR_TK_NATIVE", e.what());
  } catch (...) {
    tc_set_analysis(nullptr, 0);
    return fail(env, "ERR_TK_NATIVE", "tess-kerne: a native exception");
  }
  tc_set_analysis(nullptr, 0);
  return out;
}

napi_value tessellate(napi_env env, napi_callback_info info) {
  Args a;
  if (!args(env, info, a) || a.n < 8) return fail(env, "ERR_TK_ARG", "tess-kerne: tessellate takes 8 arguments");
  double x[6];
  for (int i = 0; i < 6; i++) x[i] = num(env, a.v[2 + i]);
  progressEnv = env;
  napi_value out = withBytes(env, a.v[0], a.v[1], [&](const uint8_t* p, int n) {
    return number(env, tc_tessellate(p, n, x[0], x[1], x[2], x[3], x[4], int(x[5])));
  });
  progressEnv = nullptr;
  return out;
}

napi_value expectedCounts(napi_env env, napi_callback_info info) {
  Args a;
  if (!args(env, info, a) || a.n < 4) return fail(env, "ERR_TK_ARG", "tess-kerne: expectedCounts takes 4 arguments");
  const double lin = num(env, a.v[2]), ang = num(env, a.v[3]);
  return withBytes(env, a.v[0], a.v[1], [&](const uint8_t* p, int n) -> napi_value {
    const int k = tc_expected_counts(p, n, lin, ang);
    if (k < 0) {
      napi_value nul;
      napi_get_null(env, &nul);
      return nul;
    }
    return copy(env, napi_float64_array, tc_expected_out(), size_t(k) * 2, 8);
  });
}

napi_value partSize(napi_env env, napi_callback_info info) {
  Args a;
  if (!args(env, info, a) || a.n < 1) return fail(env, "ERR_TK_ARG", "tess-kerne: partSize takes 1 argument");
  napi_value undef;
  napi_get_undefined(env, &undef);
  return withBytes(env, a.v[0], undef, [&](const uint8_t* p, int n) { return number(env, tc_part_size(p, n)); });
}

/** src/index.ts's ARRAYS: name, type, data, count, numbers per count. */
napi_value array(napi_env env, napi_callback_info info) {
  Args a;
  if (!args(env, info, a) || a.n < 1) return fail(env, "ERR_TK_ARG", "tess-kerne: array takes a name");
  char name[32];
  size_t len;
  if (napi_get_value_string_utf8(env, a.v[0], name, sizeof name, &len) != napi_ok) return nullptr;
  const std::string s(name, len);
  const auto f32 = napi_float32_array, u32 = napi_uint32_array, f64 = napi_float64_array;
  if (s == "positions") return copy(env, f32, tc_positions(), size_t(tc_num_vertices()) * 3, 4);
  if (s == "normals") return copy(env, f32, tc_normals(), size_t(tc_num_vertices()) * 3, 4);
  if (s == "indices") return copy(env, u32, tc_indices(), size_t(tc_num_indices()), 4);
  if (s == "splitOf") return copy(env, u32, tc_split_of(), size_t(tc_num_vertices()), 4);
  if (s == "faces") return copy(env, u32, tc_faces(), size_t(tc_num_faces()) * 3, 4);
  if (s == "edges") return copy(env, u32, tc_edges(), size_t(tc_num_edges()) * 4, 4);
  if (s == "edgeAngles") return copy(env, f32, tc_edge_angles(), size_t(tc_num_edges()), 4);
  if (s == "edgeBounds") return copy(env, f64, tc_edge_bounds(), size_t(tc_num_edges()), 8);
  if (s == "edgePositions") return copy(env, f32, tc_edge_positions(), size_t(tc_num_edge_points()) * 3, 4);
  if (s == "curves") return copy(env, u32, tc_curves(), size_t(tc_num_curves()) * 3, 4);
  if (s == "curvePositions") return copy(env, f32, tc_curve_positions(), size_t(tc_num_curve_points()) * 3, 4);
  if (s == "points") return copy(env, f32, tc_points(), size_t(tc_num_points()) * 3, 4);
  if (s == "pointIds") return copy(env, u32, tc_point_ids(), size_t(tc_num_points()), 4);
  if (s == "reported") return copy(env, f64, tc_reported(), size_t(tc_num_reported()) * 7, 8);
  if (s == "projections") return copy(env, f64, tc_projections(), size_t(tc_num_projections()), 8);
  return fail(env, "ERR_TK_ARG", "tess-kerne: no such array");
}

napi_value diag(napi_env env, napi_callback_info) {
  napi_value v;
  CHECK(napi_create_string_utf8(env, tc_diag(), NAPI_AUTO_LENGTH, &v));
  return v;
}

napi_value freeResult(napi_env, napi_callback_info) {
  tc_free();
  return nullptr;
}

/** setProgress(fn | undefined): the function told the module's progress during this thread's calls. */
napi_value setProgress(napi_env env, napi_callback_info info) {
  Args a;
  if (!args(env, info, a)) return nullptr;
  if (progressFn) napi_delete_reference(env, progressFn), progressFn = nullptr;
  napi_valuetype t = napi_undefined;
  if (a.n >= 1) napi_typeof(env, a.v[0], &t);
  if (t == napi_function) CHECK(napi_create_reference(env, a.v[0], 1, &progressFn));
  return nullptr;
}

/**
 * testOnlyFault(kind, ms): for kerne-workers' tests of a worker process (test/native-fault-backend.ts there), never
 * called by src/index.ts: kind 0 writes through a null pointer (a real segfault), 1 aborts, 2 spins in native code
 * until the process has used `ms` more milliseconds of CPU, returning nothing.
 */
napi_value testOnlyFault(napi_env env, napi_callback_info info) {
  Args a;
  if (!args(env, info, a) || a.n < 1) return fail(env, "ERR_TK_ARG", "tess-kerne: testOnlyFault(kind, ms)");
  const int kind = int(num(env, a.v[0]));
  if (kind == 0) {
    // (Through a volatile pointer, so the compiler can't see it's null and emit a trap instead of the store.)
    int* volatile p = nullptr;
    *p = 1;
  }
  if (kind == 1) std::abort();
  if (kind == 2) {
    const double ms = a.n >= 2 ? num(env, a.v[1]) : 0;
    const std::clock_t end = std::clock() + std::clock_t(ms / 1000 * CLOCKS_PER_SEC);
    for (volatile uint64_t k = 0; std::clock() < end;) k = k + 1;
  }
  return nullptr;
}

}  // namespace

NAPI_MODULE_INIT() {
  tesskerne_set_progress_hook(onProgress, nullptr);
  struct Fn {
    const char* name;
    napi_callback cb;
  };
  const Fn fns[] = {{"apiVersion", apiVersion}, {"tessellate", tessellate}, {"expectedCounts", expectedCounts},
    {"partSize", partSize}, {"array", array}, {"diag", diag}, {"free", freeResult}, {"setProgress", setProgress},
    {"testOnlyFault", testOnlyFault}};
  for (const Fn& f : fns) {
    napi_value v;
    CHECK(napi_create_function(env, f.name, NAPI_AUTO_LENGTH, f.cb, nullptr, &v));
    CHECK(napi_set_named_property(env, exports, f.name, v));
  }
  napi_value id;
  CHECK(napi_create_string_utf8(env, tc_build_id(), NAPI_AUTO_LENGTH, &id));
  CHECK(napi_set_named_property(env, exports, "buildId", id));
  for (const Setter& s : SETTERS) {
    napi_value v;
    CHECK(napi_create_function(env, s.name, NAPI_AUTO_LENGTH, setter, const_cast<Setter*>(&s), &v));
    CHECK(napi_set_named_property(env, exports, s.name, v));
  }
  return exports;
}
