#!/usr/bin/env bash
# Build the SMLib tessellation backend: compile native/smlib_tess.cpp (the wrapper) and native/smlib_build.cpp (the
# builder) and link them against SMLib as build-smlib.sh builds it.
#   ./build.sh          for Emscripten: dist/kerne_smlib.mjs and dist/kerne_smlib.wasm
#     D=<output directory>  default dist
#   ./build.sh native   the Node-API binding src/index.ts loads with runAs 'native':
#                       dist/kerne_smlib-<platform>-<arch>.node, native/node/kerne_smlib_node.cpp with the wrapper
#                       and SMLib built natively (T=native build-smlib.sh), for this host (scripts/native-target.sh:
#                       the pinned compiler)
# Both carry a build id (smlib_build_id), the module's inputs hash, the same for both builds of the same sources.
set -e
# Reproducible as build-smlib.sh: C collation, the project's Emscripten, no absolute paths compiled in.
export LC_ALL=C
cd "$(dirname "$0")"
MODE=${1:-module}
case $MODE in
  module | native) ;;
  *) echo "usage: build.sh [native]" >&2; exit 2 ;;
esac
ROOT=$(cd ../.. && pwd)
S=../../third_party/usd-brep/source
NODE=$(command -v node || true)
mkdir -p build
. ../../scripts/fresh.sh

# A C++ file defining smlib_build_id(): the first 12 hex digits of the module's inputs hash, which both builds of the
# same sources carry (the native compiler isn't an input: its results serve the module's and the other way round).
build_id() {
  local hash
  hash=$("${NODE:-node}" ../../scripts/check-dist.ts --hash kerne_smlib.wasm)
  mkdir -p "$(dirname "$1")"
  printf 'extern "C" const char* smlib_build_id() { return "%s"; }\n' "${hash:0:12}" > "$1"
}

CXXFLAGS=(-std=c++17 -DNDEBUG -DNOMINMAX -w -Inative -I../cad-brep/include -I$S/SM_API/inc -I$S/SMLib/inc
  "-ffile-prefix-map=$ROOT/=kerne/")

if [ "$MODE" = native ]; then
  [ -n "$NODE" ] || { echo "no node on PATH, for its Node-API headers" >&2; exit 1; }
  # (TARGET, TFLAGS, SHARED, NAPI.)
  . ../../scripts/native-target.sh
  L=build/smlib-native-$TARGET/libsmlib.a
  [ -f $L ] || { echo "no SMLib build at $L: run T=native build-smlib.sh (with ARCH as here)" >&2; exit 1; }
  out=dist/kerne_smlib-$TARGET.node
  if fresh kerne_smlib.node INPUTS; then echo "$PWD/$out"; exit 0; fi
  b=build/kerne-smlib-node
  rm -rf $b && mkdir -p $b dist
  build_id $b/build_id.cpp
  # (-O2 and -ffp-contract=off, as SMLib's own native build: no fused multiply-adds, which WebAssembly can't make.)
  FLAGS=(-O2 -fPIC -ffp-contract=off "${TFLAGS[@]}")
  for f in native/smlib_tess.cpp native/smlib_build.cpp native/node/kerne_smlib_node.cpp $b/build_id.cpp; do
    c++ "${FLAGS[@]}" "${CXXFLAGS[@]}" -isystem "$NAPI" -c $f -o $b/$(basename $f .cpp).o
  done
  c++ "${FLAGS[@]}" "${SHARED[@]}" $b/smlib_tess.o $b/smlib_build.o $b/kerne_smlib_node.o $b/build_id.o $L -o "$out"
  record kerne_smlib.node "$INPUTS"
  echo "$PWD/$out"
  exit 0
fi

# The project's Emscripten (scripts/emsdk-env.sh), whatever emcc the shell has.
. ../../scripts/emsdk-env.sh "$ROOT"
L=build/smlib-wasm/libsmlib.a
[ -f $L ] || { echo "no SMLib build at $L: run build-smlib.sh" >&2; exit 1; }
D=${D:-dist}
mkdir -p "$D"
# Nothing to do when the module is fresh: built from the working tree's inputs, by its record beside it, which
# scripts/check-dist.ts keeps (npm test refuses a module older than its sources; FORCE=1 rebuilds). Written elsewhere
# (D), it's left unrecorded.
INPUTS=
if [ "$D" = dist ]; then
  if fresh kerne_smlib.wasm INPUTS; then exit 0; fi
else rm -f "$D"/kerne_smlib.wasm.inputs; fi
EXPORTS='["_smlib_tessellate_model","_smlib_set_measures","_smlib_set_heal","_smlib_set_scale","_smlib_set_edges",'\
'"_smlib_positions","_smlib_normals","_smlib_num_vertices","_smlib_indices","_smlib_num_indices","_smlib_faces",'\
'"_smlib_num_faces",'\
'"_smlib_edge_positions","_smlib_num_edge_points","_smlib_edges","_smlib_edge_angles","_smlib_num_edges",'\
'"_smlib_measures","_smlib_num_measures","_smlib_curve_positions","_smlib_num_curve_points",'\
'"_smlib_curves","_smlib_num_curves","_smlib_points","_smlib_point_ids","_smlib_num_points","_smlib_diag",'\
'"_smlib_ids_u32","_smlib_split_of","_smlib_free","_smlib_build_id","_malloc","_free"]'
build_id build/build_id.cpp
for f in native/smlib_tess.cpp native/smlib_build.cpp build/build_id.cpp; do
  em++ -Os -fwasm-exceptions "${CXXFLAGS[@]}" -c $f -o build/$(basename $f .cpp).o
done
em++ -Os -fwasm-exceptions build/smlib_tess.o build/smlib_build.o build/build_id.o $L -o "$D"/kerne_smlib.mjs \
  -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=smlibTess -sENVIRONMENT=web,worker,node \
  -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=32MB -sMAXIMUM_MEMORY=4GB -sSTACK_SIZE=4MB \
  -sEXPORTED_FUNCTIONS="$EXPORTS" \
  -sEXPORTED_RUNTIME_METHODS='["HEAPU8","HEAPF32","HEAPU32","HEAP32","HEAPF64","UTF8ToString"]'
ls -la "$D"/kerne_smlib.wasm "$D"/kerne_smlib.mjs
[ -z "$INPUTS" ] || record kerne_smlib.wasm "$INPUTS"
