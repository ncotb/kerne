// The Node-API binding: the wrapper's C API (native/smlib_tess.cpp) as src/index.ts's SmlibCore, native code in place
// of the WebAssembly module. The part's bytes are read in place (the call is synchronous); the result's arrays copied
// out by src/index.ts's array names. Node-API is ABI-stable: one binary per platform, whatever Node's version.
//
// One thread of a process only: the wrapper's state is global, and whether SMLib's own is safe across threads isn't
// known, so the first thread to load the binding holds it until every load of it on that thread has ended (Node gives
// each load an environment of its own, ended with its thread), and a load on any other thread throws (src/index.ts
// then meshes with the WebAssembly module, saying so).
#include <node_api.h>

#include <cstdint>
#include <cstring>
#include <exception>
#include <mutex>
#include <string>
#include <thread>

extern "C" {
// (build.sh's build_id: the same in the module built from the same sources.)
const char* smlib_build_id();
int smlib_tessellate_model(const uint8_t* data, int len, double linDefl, double angDefl, double ox, double oy,
  double oz);
void smlib_set_measures(int on);
void smlib_set_edges(int on);
void smlib_set_heal(int on);
void smlib_set_scale(double scale);
const float* smlib_positions();
const float* smlib_normals();
int smlib_num_vertices();
const uint32_t* smlib_indices();
int smlib_num_indices();
const uint32_t* smlib_faces();
int smlib_num_faces();
const float* smlib_edge_positions();
int smlib_num_edge_points();
const uint32_t* smlib_edges();
const float* smlib_edge_angles();
int smlib_num_edges();
const double* smlib_measures();
int smlib_num_measures();
const float* smlib_curve_positions();
int smlib_num_curve_points();
const uint32_t* smlib_curves();
int smlib_num_curves();
const float* smlib_points();
const uint32_t* smlib_point_ids();
int smlib_num_points();
const uint32_t* smlib_split_of();
const char* smlib_diag();
void smlib_free();
}

namespace {

// The binding's API, which src/index.ts checks: another value means another binding's calls.
constexpr int API_VERSION = 1;

#define CHECK(call) \
  do { \
    if ((call) != napi_ok) return nullptr; \
  } while (0)

/** The arguments, at most 6 (tessellate's). */
struct Args {
  size_t n = 6;
  napi_value v[6];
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

napi_value apiVersion(napi_env env, napi_callback_info) { return number(env, API_VERSION); }

/** tessellate(data, linear, angular, ox, oy, oz): smlib_tessellate_model's status. */
napi_value tessellate(napi_env env, napi_callback_info info) {
  Args a;
  if (!args(env, info, a) || a.n < 6) return fail(env, "ERR_SMLIB_ARG", "kerne-smlib: tessellate takes 6 arguments");
  bool is = false;
  napi_typedarray_type type;
  size_t n = 0;
  void* data = nullptr;
  if (napi_is_typedarray(env, a.v[0], &is) != napi_ok || !is
    || napi_get_typedarray_info(env, a.v[0], &type, &n, &data, nullptr, nullptr) != napi_ok
    || type != napi_uint8_array) {
    return fail(env, "ERR_SMLIB_ARG", "kerne-smlib: the part's bytes, a Uint8Array");
  }
  double x[5];
  for (int i = 0; i < 5; i++) x[i] = num(env, a.v[1 + i]);
  try {
    return number(env, smlib_tessellate_model(static_cast<const uint8_t*>(data), int(n), x[0], x[1], x[2], x[3],
      x[4]));
  } catch (const std::exception& e) {
    smlib_free();
    return fail(env, "ERR_SMLIB_NATIVE", e.what());
  } catch (...) {
    smlib_free();
    return fail(env, "ERR_SMLIB_NATIVE", "kerne-smlib: a native exception");
  }
}

/** The setters, each one number: setMeasures, setEdges, setHeal (0 or 1), setScale. */
napi_value setter(napi_env env, napi_callback_info info) {
  napi_value v[1];
  size_t n = 1;
  void* data;
  if (napi_get_cb_info(env, info, &n, v, nullptr, &data) != napi_ok) return nullptr;
  const double x = n >= 1 ? num(env, v[0]) : 0;
  reinterpret_cast<void (*)(double)>(data)(x);
  return nullptr;
}

void setMeasures(double x) { smlib_set_measures(x != 0); }
void setEdges(double x) { smlib_set_edges(x != 0); }
void setHeal(double x) { smlib_set_heal(x != 0); }
void setScale(double x) { smlib_set_scale(x); }

/** src/index.ts's array names: a copy of one of the last result's arrays. */
napi_value array(napi_env env, napi_callback_info info) {
  Args a;
  if (!args(env, info, a) || a.n < 1) return fail(env, "ERR_SMLIB_ARG", "kerne-smlib: array takes a name");
  char name[32];
  size_t len;
  if (napi_get_value_string_utf8(env, a.v[0], name, sizeof name, &len) != napi_ok) return nullptr;
  const std::string s(name, len);
  const auto f32 = napi_float32_array, u32 = napi_uint32_array, f64 = napi_float64_array;
  const size_t nv = size_t(smlib_num_vertices());
  if (s == "positions") return copy(env, f32, smlib_positions(), nv * 3, 4);
  if (s == "normals") return copy(env, f32, smlib_normals(), nv * 3, 4);
  if (s == "splitOf") return copy(env, u32, smlib_split_of(), nv, 4);
  if (s == "indices") return copy(env, u32, smlib_indices(), size_t(smlib_num_indices()), 4);
  if (s == "faces") return copy(env, u32, smlib_faces(), size_t(smlib_num_faces()) * 3, 4);
  if (s == "edges") return copy(env, u32, smlib_edges(), size_t(smlib_num_edges()) * 4, 4);
  if (s == "edgeAngles") return copy(env, f32, smlib_edge_angles(), size_t(smlib_num_edges()), 4);
  if (s == "edgePositions") return copy(env, f32, smlib_edge_positions(), size_t(smlib_num_edge_points()) * 3, 4);
  if (s == "measures") return copy(env, f64, smlib_measures(), size_t(smlib_num_measures()) * 4, 8);
  if (s == "curves") return copy(env, u32, smlib_curves(), size_t(smlib_num_curves()) * 3, 4);
  if (s == "curvePositions") return copy(env, f32, smlib_curve_positions(), size_t(smlib_num_curve_points()) * 3, 4);
  if (s == "points") return copy(env, f32, smlib_points(), size_t(smlib_num_points()) * 3, 4);
  if (s == "pointIds") return copy(env, u32, smlib_point_ids(), size_t(smlib_num_points()), 4);
  return fail(env, "ERR_SMLIB_ARG", "kerne-smlib: no such array");
}

napi_value diag(napi_env env, napi_callback_info) {
  napi_value v;
  CHECK(napi_create_string_utf8(env, smlib_diag(), NAPI_AUTO_LENGTH, &v));
  return v;
}

napi_value freeResult(napi_env, napi_callback_info) {
  smlib_free();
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
    napi_throw_error(env, "ERR_SMLIB_THREAD", "kerne-smlib: the native build is held by another thread of this "
      "process (SMLib runs on one thread a process)");
    return nullptr;
  }
  struct Fn {
    const char* name;
    napi_callback cb;
    void (*set)(double);
  };
  const Fn fns[] = {{"apiVersion", apiVersion, nullptr}, {"tessellate", tessellate, nullptr},
    {"array", array, nullptr}, {"diag", diag, nullptr}, {"free", freeResult, nullptr},
    {"setMeasures", setter, setMeasures}, {"setEdges", setter, setEdges}, {"setHeal", setter, setHeal},
    {"setScale", setter, setScale}};
  for (const Fn& f : fns) {
    napi_value v;
    CHECK(napi_create_function(env, f.name, NAPI_AUTO_LENGTH, f.cb, reinterpret_cast<void*>(f.set), &v));
    CHECK(napi_set_named_property(env, exports, f.name, v));
  }
  napi_value id;
  CHECK(napi_create_string_utf8(env, smlib_build_id(), NAPI_AUTO_LENGTH, &id));
  CHECK(napi_set_named_property(env, exports, "buildId", id));
  return exports;
}
