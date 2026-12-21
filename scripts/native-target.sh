# Sourced by the build scripts' native mode (bash, NODE set to node's path): what a Node-API binding is built for and
# how. It sets
#   TARGET   <platform>-<arch> as Node names them (the binding's file is <name>-$TARGET.node): the host's, or on macOS
#            ARCH's (x64 or arm64), a cross build, which this host can't load, so nothing here tests it
#   TFLAGS   the compiler's and linker's flags for TARGET: on macOS its architecture and the oldest macOS it loads on
#            (MACOS_MIN; the compiler's default is the host's own version, which older ones refuse to load)
#   SHARED   the link's flags for a loadable binding: Node-API's functions are the running Node's, left undefined and
#            resolved when Node loads it
#   NAPI     Node-API's headers, the running Node's
# and exports KERNE_NATIVE_TARGET, by which scripts/check-dist.ts names the binding and its record.
#
# The compiler is pinned (NATIVE_COMPILER, per platform) so a binding's bytes are the same on every host with the same
# sources: another refuses the build, unless NATIVE_COMPILER=any (a binding for this host only, not for a release).
# A platform without a pin builds with what it has.

# Node 24's own minimum: a binding can't load where Node doesn't run.
MACOS_MIN=13.5
# `c++ --version`'s first line, and on macOS the SDK's version (xcrun --show-sdk-version).
NATIVE_COMPILER_darwin='Apple clang version 21.0.0 (clang-2100.4.1.1), SDK 27.2'

native_target() {
  local platform host have pin
  platform=$("$NODE" -p process.platform)
  host=$("$NODE" -p process.arch)
  TARGET=$platform-${ARCH:-$host}
  TFLAGS=()
  case $platform in
    darwin)
      case ${ARCH:-$host} in
        x64) TFLAGS=(-arch x86_64) ;;
        arm64) TFLAGS=(-arch arm64) ;;
        *) echo "ARCH must be x64 or arm64" >&2; exit 2 ;;
      esac
      TFLAGS+=("-mmacosx-version-min=$MACOS_MIN")
      SHARED=(-bundle -undefined dynamic_lookup)
      have="$(c++ --version | head -1), SDK $(xcrun --show-sdk-version)" ;;
    *)
      [ "${ARCH:-$host}" = "$host" ] || { echo "ARCH (a cross build) is for macOS only" >&2; exit 2; }
      SHARED=(-shared)
      have="$(c++ --version | head -1)" ;;
  esac
  pin=NATIVE_COMPILER_$platform
  if [ -n "${!pin:-}" ] && [ "$have" != "${!pin}" ] && [ "${NATIVE_COMPILER:-}" != any ]; then
    echo "the compiler is '$have', not the pinned '${!pin}' (scripts/native-target.sh): NATIVE_COMPILER=any" \
      "builds with it, for this host only" >&2
    exit 1
  fi
  NAPI=$(dirname "$(dirname "$NODE")")/include/node
  [ -f "$NAPI/node_api.h" ] || NAPI=$("$NODE" -p "require('path').join(process.execPath, '../../include/node')")
  [ -f "$NAPI/node_api.h" ] || { echo "no Node-API headers beside node (node_api.h in $NAPI)" >&2; exit 1; }
  export KERNE_NATIVE_TARGET=$TARGET
}
native_target
