// What a Node-API binding's thunks (native/node/thunks.ts's) read their arguments with and answer by: cad-geom's
// binding and cad-oracle's, over their C APIs. Typed arrays are read and written in place: every call is synchronous
// and copies nothing it doesn't keep.
#pragma once
#include <node_api.h>

#include <cstdint>
#include <cstdlib>
#include <cstring>

namespace napi_args {

/** A call's arguments, at most 16. */
struct Args {
  size_t n = 16;
  napi_value v[16];
};

inline bool get(napi_env env, napi_callback_info info, Args& a) {
  return napi_get_cb_info(env, info, &a.n, a.v, nullptr, nullptr) == napi_ok;
}

inline double num(napi_env env, napi_value v) {
  double d = 0;
  napi_get_value_double(env, v, &d);
  return d;
}

inline napi_value number(napi_env env, double d) {
  napi_value v;
  return napi_create_double(env, d, &v) == napi_ok ? v : nullptr;
}

inline napi_value text(napi_env env, const char* s) {
  napi_value v;
  return napi_create_string_utf8(env, s ? s : "", NAPI_AUTO_LENGTH, &v) == napi_ok ? v : nullptr;
}

inline napi_value fail(napi_env env, const char* code, const char* what) {
  napi_throw_error(env, code, what);
  return nullptr;
}

/** Whether v is null or undefined. */
inline bool none(napi_env env, napi_value v) {
  napi_valuetype t;
  return napi_typeof(env, v, &t) == napi_ok && (t == napi_undefined || t == napi_null);
}

/** A typed array of `type` in place (its data, nullptr where null or undefined); false where it's something else. */
template <typename T>
bool typed(napi_env env, napi_value v, napi_typedarray_type type, T*& p) {
  p = nullptr;
  if (none(env, v)) return true;
  bool is = false;
  if (napi_is_typedarray(env, v, &is) != napi_ok || !is) return false;
  napi_typedarray_type t;
  size_t n;
  void* data;
  if (napi_get_typedarray_info(env, v, &t, &n, &data, nullptr, nullptr) != napi_ok || t != type) return false;
  p = static_cast<T*>(data);
  return true;
}

/** A Uint8Array's bytes copied into memory from malloc, for a callee that takes and frees them; false otherwise. */
inline bool owned(napi_env env, napi_value v, uint8_t*& p) {
  p = nullptr;
  bool is = false;
  if (napi_is_typedarray(env, v, &is) != napi_ok || !is) return false;
  napi_typedarray_type t;
  size_t n;
  void* data;
  if (napi_get_typedarray_info(env, v, &t, &n, &data, nullptr, nullptr) != napi_ok || t != napi_uint8_array)
    return false;
  p = static_cast<uint8_t*>(std::malloc(n ? n : 1));
  if (!p) return false;
  if (n) std::memcpy(p, data, n);
  return true;
}

/** A Float64Array holding a copy of n doubles at p. */
inline napi_value doubles(napi_env env, const double* p, size_t n) {
  napi_value buffer, out;
  void* data;
  if (napi_create_arraybuffer(env, n * 8, &data, &buffer) != napi_ok) return nullptr;
  if (n) std::memcpy(data, p, n * 8);
  return napi_create_typedarray(env, napi_float64_array, n, buffer, 0, &out) == napi_ok ? out : nullptr;
}

/** Each of `thunks` (a table of {name, cb}) set on exports by its name. */
template <typename T, size_t N>
bool exportAll(napi_env env, napi_value exports, const T (&thunks)[N]) {
  for (const T& t : thunks) {
    napi_value f;
    if (napi_create_function(env, t.name, NAPI_AUTO_LENGTH, t.cb, nullptr, &f) != napi_ok) return false;
    if (napi_set_named_property(env, exports, t.name, f) != napi_ok) return false;
  }
  return true;
}

}  // namespace napi_args
