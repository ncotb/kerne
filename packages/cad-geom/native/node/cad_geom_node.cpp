// The Node-API binding: cad-geom's C API (cad_geom_api.cpp) as src/index.ts's core, native code in place of the
// WebAssembly module. Every cg_ function by its name, through the thunks build.sh generates (native/node/thunks.ts:
// typed arrays read and written in place), and `scratch`, a copy of cg_scratch's cg_scratch_size numbers (a pointer,
// which no thunk returns). The C API's state is per thread, so each worker thread loading this has its own models.
// Node-API is ABI-stable: one binary per platform, whatever Node's version.
#include <node_api.h>

#include "thunks.h"

extern "C" double* cg_scratch();

namespace {

napi_value scratch(napi_env env, napi_callback_info) {
  return napi_args::doubles(env, cg_scratch(), size_t(cg_scratch_size()));
}

}  // namespace

NAPI_MODULE_INIT() {
  if (!napi_args::exportAll(env, exports, THUNKS)) return nullptr;
  napi_value f;
  if (napi_create_function(env, "scratch", NAPI_AUTO_LENGTH, scratch, nullptr, &f) != napi_ok) return nullptr;
  if (napi_set_named_property(env, exports, "scratch", f) != napi_ok) return nullptr;
  return exports;
}
