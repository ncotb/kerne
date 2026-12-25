#!/usr/bin/env bash
# Build the OCCT tessellation backend: compile native/occt_tess.cpp (the wrapper) and native/occt_build.cpp (the
# native route's builder) and link them against OCCT's static toolkits as build-occt.sh builds them (which lists the
# build's gotchas), with its list of our OCCT patches compiled in (occt_patches(), named in the backend's version).
#   ./build.sh          for Emscripten (OCCT built with -Os): dist/kerne_occt.mjs and dist/kerne_occt.wasm
#     B=<OCCT build dir>  default build/occt-Os
#   ./build.sh native   the Node-API binding src/index.ts loads with runAs 'native':
#                       dist/kerne_occt-<platform>-<arch>.node, native/node/kerne_occt_node.cpp with the wrapper and
#                       OCCT built natively (T=native build-occt.sh), for this host (scripts/native-target.sh: the
#                       pinned compiler)
# Both carry a build id (occt_build_id), the module's inputs hash, the same for both builds of the same sources.
set -e
# Globs sort by the locale's collation (the libraries' link order, the patches' order), which changes the module.
export LC_ALL=C
cd "$(dirname "$0")"
MODE=${1:-module}
case $MODE in
  module | native) ;;
  *) echo "usage: build.sh [native]" >&2; exit 2 ;;
esac
ROOT=$(cd ../.. && pwd)
NODE=$(command -v node || true)
mkdir -p build
. ../../scripts/fresh.sh

# A C++ file defining occt_build_id(): the first 12 hex digits of the module's inputs hash, which both builds of the
# same sources carry (the native compiler isn't an input: its results serve the module's and the other way round).
build_id() {
  local hash
  hash=$("${NODE:-node}" ../../scripts/check-dist.ts --hash kerne_occt.wasm)
  mkdir -p "$(dirname "$1")"
  printf 'extern "C" const char* occt_build_id() { return "%s"; }\n' "${hash:0:12}" > "$1"
}

if [ "$MODE" = native ]; then
  [ -n "$NODE" ] || { echo "no node on PATH, for its Node-API headers" >&2; exit 1; }
  # (TARGET, TFLAGS, SHARED, NAPI.)
  . ../../scripts/native-target.sh
  B=build/occt-native-$TARGET
  [ -f "$B/lib/libTKMesh.a" ] || { echo "no OCCT build at $B: run T=native build-occt.sh (with ARCH as here)" >&2
    exit 1; }
  LIBS=("$B"/lib/lib*.a)
  out=dist/kerne_occt-$TARGET.node
  if fresh kerne_occt.node INPUTS; then echo "$PWD/$out"; exit 0; fi
  b=build/kerne-occt-node
  rm -rf $b && mkdir -p $b dist
  build_id $b/build_id.cpp
  PATCHES=$(paste -sd, - < "$B/patches.txt")
  # (-O2, as OCCT's native build; -DNo_Exception as the module's, below.)
  FLAGS=(-O2 -fPIC -ffp-contract=off "${TFLAGS[@]}")
  for f in native/occt_tess.cpp native/occt_build.cpp native/node/kerne_occt_node.cpp $b/build_id.cpp; do
    c++ "${FLAGS[@]}" -std=c++17 -DNo_Exception -I"$B/include/opencascade" -I../cad-brep/include \
      -DOCCT_PATCHES="\"$PATCHES\"" "-ffile-prefix-map=$ROOT/=kerne/" -isystem "$NAPI" -c $f \
      -o $b/$(basename $f .cpp).o
  done
  # (macOS's linker searches the archives until nothing more resolves; GNU's needs the group for their cycles.)
  case $TARGET in
    darwin-*) GROUP=("${LIBS[@]}") ;;
    *) GROUP=(-Wl,--start-group "${LIBS[@]}" -Wl,--end-group -lpthread -ldl) ;;
  esac
  c++ "${FLAGS[@]}" "${SHARED[@]}" $b/occt_tess.o $b/occt_build.o $b/kerne_occt_node.o $b/build_id.o "${GROUP[@]}" \
    -o "$out"
  record kerne_occt.node "$INPUTS"
  echo "$PWD/$out"
  exit 0
fi

# The project's Emscripten (scripts/emsdk-env.sh), whatever emcc the shell has.
. ../../scripts/emsdk-env.sh "$ROOT"
B=${B:-build/occt-Os}
[ -d "$B/include/opencascade" ] || { echo "no OCCT build at $B: run build-occt.sh" >&2; exit 1; }
LIBS=("$B"/lin32/clang/lib/lib*.a)
mkdir -p dist
# Nothing to do when the module is fresh: built from the working tree's inputs, by its record beside it, which
# scripts/check-dist.ts keeps (npm test refuses a module older than its sources; FORCE=1 rebuilds). Linked against
# another OCCT build (B), it's left unrecorded.
INPUTS=
if [ "$B" = build/occt-Os ]; then
  if fresh kerne_occt.wasm INPUTS; then exit 0; fi
else rm -f dist/kerne_occt.wasm.inputs; fi
EXPORTS='["_occt_tessellate","_occt_positions","_occt_normals","_occt_num_vertices","_occt_indices",'\
'"_occt_num_indices","_occt_faces","_occt_num_faces","_occt_diag","_occt_free","_occt_set_mesh_options",'\
'"_occt_edge_positions","_occt_num_edge_points","_occt_edges","_occt_edge_angles","_occt_num_edges",'\
'"_occt_curve_positions","_occt_num_curve_points","_occt_curves","_occt_num_curves","_occt_points",'\
'"_occt_point_ids","_occt_num_points","_occt_patches","_occt_measures","_occt_num_measures",'\
'"_occt_set_measures","_occt_outline_positions","_occt_tessellate_model",'\
'"_occt_num_outline_points","_occt_outlines","_occt_num_outlines","_occt_ids_u32","_occt_test_failure_diag",'\
'"_occt_split_of","_occt_build_id",'\
'"_malloc","_free"]'
# The patches the libraries were built with, comma-separated (build-occt.sh writes them; none before it did).
PATCHES=$(paste -sd, - < "$B/patches.txt" 2>/dev/null || true)
# -DNo_Exception as OCCT's release libraries are built (BUILD_RELEASE_DISABLE_EXCEPTIONS): its headers' inline checks
# (a zero gp_Dir2d, an index out of range) then behave in our code as in OCCT's, and the linker can't pick between
# two differing copies of an inline function.
build_id build/build_id.cpp
for f in native/occt_tess.cpp native/occt_build.cpp build/build_id.cpp; do
  em++ -Os -fwasm-exceptions -std=c++17 -DNo_Exception -I"$B/include/opencascade" -I../cad-brep/include \
    -DOCCT_PATCHES="\"$PATCHES\"" -c $f -o build/$(basename $f .cpp).o
done
em++ -Os -fwasm-exceptions build/occt_tess.o build/occt_build.o build/build_id.o \
  -Wl,--start-group "${LIBS[@]}" -Wl,--end-group \
  -o dist/kerne_occt.mjs \
  -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=occtTess -sENVIRONMENT=web,worker,node \
  -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=32MB -sSTACK_SIZE=4MB \
  -sEXPORTED_FUNCTIONS="$EXPORTS" \
  -sEXPORTED_RUNTIME_METHODS='["HEAPU8","HEAPF32","HEAPU32","HEAPF64","UTF8ToString"]'
ls -la dist/kerne_occt.wasm dist/kerne_occt.mjs
[ -z "$INPUTS" ] || record kerne_occt.wasm "$INPUTS"
