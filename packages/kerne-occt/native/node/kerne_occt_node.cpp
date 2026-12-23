// The Node-API binding: the wrapper's C API (native/occt_tess.cpp) as src/index.ts's OcctCore, native code in place of
// the WebAssembly module. The part's bytes are read in place (the call is synchronous); the result's arrays copied out
// by src/index.ts's array names. Node-API is ABI-stable: one binary per platform, whatever Node's version.
//
// OCCT's printed messages: the module's go to its print and printErr, which src/index.ts keeps per part. Natively
// OCCT writes to the process's standard output and error, which are the process's, not a thread's: so only where
// src/index.ts says one call at a time owns the process (setCapture: a kerne-workers child process's main thread, where
// nothing else writes to them) does a call point both at a temporary file while it runs and hand back what was
// written (`messages`). Elsewhere nothing is captured, and OCCT prints as it would.
//
// One thread of a process only: the wrapper's state is global, as is OCCT's (its STEP controller's statics), so the
// first thread to load the binding holds it until every load of it on that thread has ended (Node gives each load an
// environment of its own, ended with its thread), and a load on any other thread throws (src/index.ts then meshes
// with the WebAssembly module, saying so).
#include <node_api.h>

#include <unistd.h>

#include <cstdint>
#include <cstdio>
#include <cstring>
#include <exception>
#include <iostream>
#include <mutex>
#include <string>
#include <thread>

extern "C" {
// (build.sh's build_id: the same in the module built from the same sources.)
const char* occt_build_id();
const char* occt_patches();
int occt_tessellate(const char* data, int len, int rootId, double linDefl, double angDefl, int productMode, double ox,
  double oy, double oz);
int occt_tessellate_model(const uint8_t* data, int len, double linDefl, double angDefl, double ox, double oy,
  double oz);
void occt_set_measures(int on);
const float* occt_positions();
const float* occt_normals();
int occt_num_vertices();
const uint32_t* occt_indices();
int occt_num_indices();
const uint32_t* occt_faces();
int occt_num_faces();
const float* occt_edge_positions();
int occt_num_edge_points();
const uint32_t* occt_edges();
const float* occt_edge_angles();
int occt_num_edges();
const double* occt_measures();
int occt_num_measures();
const float* occt_curve_positions();
int occt_num_curve_points();
const uint32_t* occt_curves();
int occt_num_curves();
const float* occt_points();
const uint32_t* occt_point_ids();
int occt_num_points();
const float* occt_outline_positions();
int occt_num_outline_points();
const uint32_t* occt_outlines();
int occt_num_outlines();
const uint32_t* occt_split_of();
const char* occt_diag();
void occt_test_failure_diag(const char* what);
void occt_free();
}

namespace {

// The binding's API, which src/index.ts checks: another value means another binding's calls.
constexpr int API_VERSION = 1;

#define CHECK(call) \
  do { \
    if ((call) != napi_ok) return nullptr; \
  } while (0)

/** The arguments, at most 9 (tessellateStep's). */
struct Args {
  size_t n = 9;
  napi_value v[9];
};

bool args(napi_env env, napi_callback_info info, Args& a) {
  return napi_get_cb_info(env, info, &a.n, a.v, nullptr, nullptr) == napi_ok;
}

double num(napi_env env, napi_value v) {
  double d = 0;
  napi_get_value_double(env, v, &d);
  return d;
}

napi_value number(napi_env env, double d) {
  napi_value v;
  return napi_create_double(env, d, &v) == napi_ok ? v : nullptr;
}

napi_value string(napi_env env, const std::string& s) {
  napi_value v;
  return napi_create_string_utf8(env, s.data(), s.size(), &v) == napi_ok ? v : nullptr;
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

/** The bytes of the Uint8Array `v`, or false. */
bool bytes(napi_env env, napi_value v, const void*& data, size_t& n) {
  bool is = false;
  napi_typedarray_type type;
  void* p = nullptr;
  if (napi_is_typedarray(env, v, &is) != napi_ok || !is
    || napi_get_typedarray_info(env, v, &type, &n, &p, nullptr, nullptr) != napi_ok || type != napi_uint8_array) {
    return false;
  }
  data = p;
  return true;
}

// What the last call printed (`messages`), and whether calls capture it (setCapture).
std::string printed;
bool capturing = false;

/**
 * Standard output and error pointed at a temporary file from construction to end(), which gives what was written;
 * nothing done where `on` is false.
 */
class Capture {
 public:
  explicit Capture(bool on) {
    if (!on) return;
    flush();
    file_ = std::tmpfile();
    if (!file_) return;
    for (int i = 0; i < 2; i++) {
      saved_[i] = dup(1 + i);
      if (saved_[i] >= 0) dup2(fileno(file_), 1 + i);
    }
  }
  Capture(const Capture&) = delete;
  Capture& operator=(const Capture&) = delete;
  ~Capture() { end(); }
  /** Restores standard output and error; what was written to them since construction, the first time. */
  std::string end() {
    std::string text;
    if (!file_) return text;
    flush();
    for (int i = 0; i < 2; i++) {
      if (saved_[i] < 0) continue;
      dup2(saved_[i], 1 + i);
      close(saved_[i]);
      saved_[i] = -1;
    }
    std::rewind(file_);
    char buf[4096];
    size_t n;
    while ((n = std::fread(buf, 1, sizeof buf, file_)) > 0) text.append(buf, n);
    std::fclose(file_);
    file_ = nullptr;
    return text;
  }

 private:
  static void flush() {
    std::cout.flush();
    std::cerr.flush();
    std::fflush(stdout);
    std::fflush(stderr);
  }
  std::FILE* file_ = nullptr;
  int saved_[2] = {-1, -1};
};

/** Runs a call of the wrapper with its printing captured: its status, or a JavaScript error where it threw. */
template <class F>
napi_value run(napi_env env, F call) {
  Capture capture(capturing);
  try {
    const int rc = call();
    printed = capture.end();
    return number(env, rc);
  } catch (const std::exception& e) {
    printed = capture.end();
    occt_free();
    return fail(env, "ERR_OCCT_NATIVE", e.what());
  } catch (...) {
    printed = capture.end();
    occt_free();
    return fail(env, "ERR_OCCT_NATIVE", "kerne-occt: a native exception");
  }
}

napi_value apiVersion(napi_env env, napi_callback_info) { return number(env, API_VERSION); }

/** tessellateModel(data, linear, angular, ox, oy, oz): occt_tessellate_model's status. */
napi_value tessellateModel(napi_env env, napi_callback_info info) {
  Args a;
  if (!args(env, info, a) || a.n < 6) {
    return fail(env, "ERR_OCCT_ARG", "kerne-occt: tessellateModel takes 6 arguments");
  }
  const void* data;
  size_t n;
  if (!bytes(env, a.v[0], data, n)) return fail(env, "ERR_OCCT_ARG", "kerne-occt: the part's bytes, a Uint8Array");
  double x[5];
  for (int i = 0; i < 5; i++) x[i] = num(env, a.v[1 + i]);
  return run(env, [&] {
    return occt_tessellate_model(static_cast<const uint8_t*>(data), int(n), x[0], x[1], x[2], x[3], x[4]);
  });
}

/** tessellateStep(data, rootId, linear, angular, productMode, ox, oy, oz): occt_tessellate's status. */
napi_value tessellateStep(napi_env env, napi_callback_info info) {
  Args a;
  if (!args(env, info, a) || a.n < 8) {
    return fail(env, "ERR_OCCT_ARG", "kerne-occt: tessellateStep takes 8 arguments");
  }
  const void* data;
  size_t n;
  if (!bytes(env, a.v[0], data, n)) return fail(env, "ERR_OCCT_ARG", "kerne-occt: the part's bytes, a Uint8Array");
  double x[7];
  for (int i = 0; i < 7; i++) x[i] = num(env, a.v[1 + i]);
  return run(env, [&] {
    return occt_tessellate(static_cast<const char*>(data), int(n), int(x[0]), x[1], x[2], int(x[3]), x[4], x[5],
      x[6]);
  });
}

/** setMeasures(on): whether each later part gets its faces' measures (1) or not (0). */
napi_value setMeasures(napi_env env, napi_callback_info info) {
  Args a;
  if (!args(env, info, a) || a.n < 1) return fail(env, "ERR_OCCT_ARG", "kerne-occt: setMeasures takes a number");
  occt_set_measures(num(env, a.v[0]) != 0);
  return nullptr;
}

/** setCapture(on): whether later calls capture what OCCT prints (1) or leave it to the process's output (0). */
napi_value setCapture(napi_env env, napi_callback_info info) {
  Args a;
  if (!args(env, info, a) || a.n < 1) return fail(env, "ERR_OCCT_ARG", "kerne-occt: setCapture takes a number");
  capturing = num(env, a.v[0]) != 0;
  return nullptr;
}

/** src/index.ts's array names: a copy of one of the last result's arrays. */
napi_value array(napi_env env, napi_callback_info info) {
  Args a;
  if (!args(env, info, a) || a.n < 1) return fail(env, "ERR_OCCT_ARG", "kerne-occt: array takes a name");
  char name[32];
  size_t len;
  if (napi_get_value_string_utf8(env, a.v[0], name, sizeof name, &len) != napi_ok) return nullptr;
  const std::string s(name, len);
  const auto f32 = napi_float32_array, u32 = napi_uint32_array, f64 = napi_float64_array;
  const size_t nv = size_t(occt_num_vertices());
  if (s == "positions") return copy(env, f32, occt_positions(), nv * 3, 4);
  if (s == "normals") return copy(env, f32, occt_normals(), nv * 3, 4);
  if (s == "splitOf") return copy(env, u32, occt_split_of(), nv, 4);
  if (s == "indices") return copy(env, u32, occt_indices(), size_t(occt_num_indices()), 4);
  if (s == "faces") return copy(env, u32, occt_faces(), size_t(occt_num_faces()) * 3, 4);
  if (s == "edges") return copy(env, u32, occt_edges(), size_t(occt_num_edges()) * 4, 4);
  if (s == "edgeAngles") return copy(env, f32, occt_edge_angles(), size_t(occt_num_edges()), 4);
  if (s == "edgePositions") return copy(env, f32, occt_edge_positions(), size_t(occt_num_edge_points()) * 3, 4);
  if (s == "measures") return copy(env, f64, occt_measures(), size_t(occt_num_measures()) * 4, 8);
  if (s == "curves") return copy(env, u32, occt_curves(), size_t(occt_num_curves()) * 3, 4);
  if (s == "curvePositions") return copy(env, f32, occt_curve_positions(), size_t(occt_num_curve_points()) * 3, 4);
  if (s == "points") return copy(env, f32, occt_points(), size_t(occt_num_points()) * 3, 4);
  if (s == "pointIds") return copy(env, u32, occt_point_ids(), size_t(occt_num_points()), 4);
  if (s == "outlines") return copy(env, u32, occt_outlines(), size_t(occt_num_outlines()) * 3, 4);
  if (s == "outlinePositions") {
    return copy(env, f32, occt_outline_positions(), size_t(occt_num_outline_points()) * 3, 4);
  }
  return fail(env, "ERR_OCCT_ARG", "kerne-occt: no such array");
}

napi_value diag(napi_env env, napi_callback_info) { return string(env, occt_diag()); }

/** What the last tessellate call printed, as written: lines ended by newlines. */
napi_value messages(napi_env env, napi_callback_info) { return string(env, printed); }

napi_value freeResult(napi_env, napi_callback_info) {
  occt_free();
  printed.clear();
  return nullptr;
}

/** testFailureDiag(what): for the tests, the diag a failure with OCCT's text `what` gives (occt_test_failure_diag). */
napi_value testFailureDiag(napi_env env, napi_callback_info info) {
  Args a;
  if (!args(env, info, a) || a.n < 1) return fail(env, "ERR_OCCT_ARG", "kerne-occt: testFailureDiag takes a string");
  size_t len = 0;
  if (napi_get_value_string_utf8(env, a.v[0], nullptr, 0, &len) != napi_ok) return nullptr;
  std::string what(len + 1, '\0');
  if (napi_get_value_string_utf8(env, a.v[0], what.data(), what.size(), &len) != napi_ok) return nullptr;
  what.resize(len);
  occt_test_failure_diag(what.c_str());
  return nullptr;
}

// The thread holding the binding, and how many of its loads haven't ended (0: none holds it).
std::mutex holdLock;
std::thread::id holder;
int holds = 0;

// (Each load's hook has an argument of its own, its token: Node refuses one function and argument hooked twice on a
// thread, and every load on a thread shares that thread's.)
void release(void* token) {
  delete static_cast<char*>(token);
  std::lock_guard<std::mutex> g(holdLock);
  if (holds > 0 && --holds == 0) holder = std::thread::id();
}

/** Whether this thread holds the binding, taking it where none does. */
bool hold(napi_env env) {
  std::lock_guard<std::mutex> g(holdLock);
  if (holds > 0 && holder != std::this_thread::get_id()) return false;
  char* token = new char;
  if (napi_add_env_cleanup_hook(env, release, token) != napi_ok) {
    delete token;
    return false;
  }
  holder = std::this_thread::get_id();
  holds++;
  return true;
}

}  // namespace

NAPI_MODULE_INIT() {
  if (!hold(env)) {
    napi_throw_error(env, "ERR_OCCT_THREAD", "kerne-occt: the native build is held by another thread of this "
      "process (OCCT runs on one thread a process)");
    return nullptr;
  }
  struct Fn {
    const char* name;
    napi_callback cb;
  };
  const Fn fns[] = {{"apiVersion", apiVersion}, {"tessellateModel", tessellateModel},
    {"tessellateStep", tessellateStep}, {"setMeasures", setMeasures}, {"setCapture", setCapture},
    {"array", array}, {"diag", diag},
    {"messages", messages}, {"free", freeResult}, {"testFailureDiag", testFailureDiag}};
  for (const Fn& f : fns) {
    napi_value v;
    CHECK(napi_create_function(env, f.name, NAPI_AUTO_LENGTH, f.cb, nullptr, &v));
    CHECK(napi_set_named_property(env, exports, f.name, v));
  }
  CHECK(napi_set_named_property(env, exports, "buildId", string(env, occt_build_id())));
  CHECK(napi_set_named_property(env, exports, "patches", string(env, occt_patches())));
  return exports;
}
