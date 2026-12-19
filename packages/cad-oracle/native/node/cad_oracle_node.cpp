// The Node-API binding: cad-oracle's C API (cad_oracle_api.cpp) as src/index.ts's core, native code in place of the
// WebAssembly module. Every co_ function by its name, through the thunks build.sh generates (cad-geom's
// native/node/thunks.ts: typed arrays read and written in place). The C API's state is per thread, so each worker
// thread loading this has its own models. Node-API is ABI-stable: one binary per platform, whatever Node's version.
#include <node_api.h>

#include "thunks.h"

NAPI_MODULE_INIT() {
  return napi_args::exportAll(env, exports, THUNKS) ? exports : nullptr;
}
