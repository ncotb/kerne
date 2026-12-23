#!/usr/bin/env bash
# Build OCCT's static toolkits (TKDESTEP, TKMesh and their dependencies) for Emscripten, from ../../third_party/OCCT
# (third_party/pull.sh) with our patches (occt_patches/*.patch, in name order), into build/occt-<name>/, for build.sh
# to link against. About 6-12 minutes on 10 cores; after a patch changes, minutes (only the files it touches).
# T=native builds them instead for this host (scripts/native-target.sh: the pinned compiler, ARCH=x64|arm64 on macOS
# for a cross build, its oldest macOS), -O2 and position-independent, into build/occt-native-<platform>-<arch>/ (its
# libraries in lib/), for build.sh native's binding; it takes no arguments.
# The patched source is build/occt-src/, a git worktree of the pinned checkout, reset to it and patched afresh on
# every run, so third_party/OCCT stays as fetched; a patch that no longer applies stops the build. The patches applied
# are listed in build/occt-<name>/patches.txt, which build.sh compiles into the module (its version names them).
#   build-occt.sh [<name> "<release flags>" ["<extra cxx flags>"]]   default: Os "-Os"
# JOBS sets the build parallelism (default: the number of CPUs). With no arguments it does nothing when build/occt-Os/
# is fresh: built from the working tree's inputs (its patches, this script, the pinned OCCT and Emscripten), by the
# record scripts/check-dist.ts keeps (scripts/fresh.sh; FORCE=1 rebuilds).
# Gotchas (README.md):
#   - -UOCC_CONVERT_SIGNALS, or the link produces invalid WASM;
#   - CMAKE_CXX_FLAGS_RELEASE set, or OCCT forces -O3; -Os it is, as -O2, -O3 and LTO buy no speed;
#   - a build directory can't be moved (CMake keeps absolute paths): delete it and build again;
#   - -ffile-prefix-map, or assertion messages (__FILE__) hold the source's absolute path and the module differs by
#     where the repository is.
# Grown from phase 0's occt_variant_build.sh (phase0_tessellation_spike/ at tag V0.1.0).
set -e
# Globs sort by the locale's collation (the libraries' link order, the patches' order), which changes the module.
export LC_ALL=C
HERE=$(cd "$(dirname "$0")" && pwd)
OCCT=$(cd "$HERE/../../third_party/OCCT" && pwd)
SRC=$HERE/build/occt-src
# The project's Emscripten (scripts/emsdk-env.sh), whatever emcc the shell has.
. "$HERE/../../scripts/emsdk-env.sh" "$(cd "$HERE/../.." && pwd)"
T=${T:-wasm}
case $T in
  wasm) NAME=${1:-Os}; REL=${2:--Os}; EXTRA=${3:-} ;;
  native)
    [ $# = 0 ] || { echo "T=native takes no arguments" >&2; exit 2; }
    NODE=$(command -v node || true)
    [ -n "$NODE" ] || { echo "no node on PATH, for scripts/native-target.sh" >&2; exit 1; }
    # (TARGET, TFLAGS; KERNE_NATIVE_TARGET, which names the record.)
    . "$HERE/../../scripts/native-target.sh"
    # (-ffp-contract=off: no fused multiply-adds, which clang makes by default on arm64 and WebAssembly can't, so the
    # native build's arithmetic is the module's.)
    NAME=native-$TARGET; REL=-O2; EXTRA="-ffp-contract=off ${TFLAGS[*]}" ;;
  *) echo "T must be wasm or native" >&2; exit 2 ;;
esac
D=$HERE/build/occt-$NAME
. "$HERE/../../scripts/fresh.sh"
# (Only the default builds are recorded; another into build/occt-Os/ leaves it unrecorded, so never fresh.)
INPUTS=
if [ $# = 0 ]; then
  if fresh "kerne-occt occt-$NAME" INPUTS; then exit 0; fi
elif [ "$NAME" = Os ]; then rm -f "$D/inputs"; fi

# The patched source: reset to the pinned commit (rewriting only files that differ, so make rebuilds only those),
# then each patch applied, or the build stops.
[ -e "$SRC/.git" ] || git -C "$OCCT" worktree add --detach "$SRC" HEAD >/dev/null
git -C "$SRC" reset --quiet --hard "$(git -C "$OCCT" rev-parse HEAD)"
git -C "$SRC" clean -fdq
mkdir -p "$D"
: > "$D/patches.txt"
for p in "$HERE"/occt_patches/*.patch; do
  [ -e "$p" ] || continue
  git -C "$SRC" apply "$p" || { echo "$(basename "$p") no longer applies to OCCT $(git -C "$OCCT" rev-parse \
    --short HEAD)" >&2; exit 1; }
  basename "$p" .patch >> "$D/patches.txt"
done

# A build directory configured from another source (as before build/occt-src existed), or with another compiler
# (CMake keeps the compiler it was configured with: Emscripten's toolchain file, or natively the host's c++), can't be
# reused.
if [ "$T" = wasm ]; then compiler="^CMAKE_TOOLCHAIN_FILE:[A-Z]*=$EMSDK/"
else compiler="^CMAKE_CXX_COMPILER:[A-Z]*=$(command -v c++)\$"; fi
if [ -f "$D/CMakeCache.txt" ] && { ! grep -q "^CMAKE_HOME_DIRECTORY:INTERNAL=$SRC\$" "$D/CMakeCache.txt" ||
  ! grep -q "$compiler" "$D/CMakeCache.txt"; }; then
  echo "$D was configured from another source or compiler: building it afresh" >&2
  find "$D" -mindepth 1 ! -name patches.txt -delete
fi
cd "$D"
# -UOCC_CONVERT_SIGNALS natively too: OCCT then installs no signal handlers in Node's process, and a fault there is a
# crash (the pool's workerLost), as a trap is in the module.
OPTS=(-G "Unix Makefiles" -DCMAKE_BUILD_TYPE=Release
  -DBUILD_LIBRARY_TYPE=Static -DINSTALL_DIR="$D-install" -DBUILD_MODULE_Draw=OFF
  -DUSE_FREETYPE=OFF -DUSE_TK=OFF -DUSE_TCL=OFF -DUSE_GLES2=OFF -DUSE_OPENGL=OFF
  -DBUILD_GTEST=OFF -DBUILD_DOC_Overview=OFF
  -DCMAKE_CXX_FLAGS_RELEASE="$REL -DNDEBUG" -DCMAKE_C_FLAGS_RELEASE="$REL -DNDEBUG")
if [ "$T" = wasm ]; then
  emcmake cmake "$SRC" "${OPTS[@]}" \
    -DCMAKE_CXX_FLAGS="-fwasm-exceptions -UOCC_CONVERT_SIGNALS -ffile-prefix-map=$SRC/=occt/ $EXTRA" \
    -DCMAKE_C_FLAGS="-fwasm-exceptions -UOCC_CONVERT_SIGNALS -ffile-prefix-map=$SRC/=occt/ $EXTRA" > configure.log 2>&1
else
  # (Natively CMake would look for the windowing and drawing libraries the two toolkits don't need: off. The target's
  # flags, TFLAGS, in the compiler's flags, as the binding's.)
  CMAKE_FLAGS="-UOCC_CONVERT_SIGNALS -ffile-prefix-map=$SRC/=occt/ $EXTRA"
  cmake "$SRC" "${OPTS[@]}" -DCMAKE_C_COMPILER=cc -DCMAKE_CXX_COMPILER=c++ -DCMAKE_POSITION_INDEPENDENT_CODE=ON \
    -DBUILD_MODULE_Visualization=OFF -DBUILD_MODULE_ApplicationFramework=OFF -DUSE_XLIB=OFF -DUSE_TBB=OFF \
    -DCMAKE_CXX_FLAGS="$CMAKE_FLAGS" -DCMAKE_C_FLAGS="$CMAKE_FLAGS" > configure.log 2>&1
fi
start=$(date +%s)
cmake --build . --target TKDESTEP TKMesh -j"${JOBS:-$(getconf _NPROCESSORS_ONLN 2>/dev/null || echo 4)}" \
  > build.log 2>&1
if [ "$T" = native ]; then
  # (OCCT puts its libraries in a directory named by platform and compiler: lib/ names it, for build.sh native.)
  libs=$(dirname "$(find . -name libTKMesh.a -not -path './lib/*' | head -1)")
  [ "$libs" != . ] || { echo "no libTKMesh.a in $D" >&2; exit 1; }
  ln -sfn "$libs" lib
fi
echo "$NAME built in $(( $(date +%s) - start )) s"
[ -z "$INPUTS" ] || record "kerne-occt occt-$NAME" "$INPUTS"
