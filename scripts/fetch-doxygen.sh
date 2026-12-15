#!/usr/bin/env bash
# Fetch the pinned Doxygen, which scripts/api-docs.ts runs over the C and C++ headers (scripts/api-docs/Doxyfile), into
# third_party/doxygen/bin/ (git-ignored): the official release binary for this platform, checked against its SHA-256.
# Running it again does nothing if it's in place; to move to a new version, change the pins here
# (third_party/README.md). Doxygen publishes no Linux arm64 build.
#   scripts/fetch-doxygen.sh
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
dest=$here/../third_party/doxygen

VERSION=1.18.0
case "$(uname -s)-$(uname -m)" in
  Darwin-arm64) asset=doxygen-$VERSION-mac-arm.zip
    sum=31d1c74467a9f6f456b4e6a4eff0c03e93d1ffa92da5fdf2d53a2f14ebaabbd7 ;;
  Darwin-x86_64) asset=doxygen-$VERSION-mac-intel.zip
    sum=8045d72f6f900fd430042339c1493d6eefcc85a7f990361fb57685682f16a2f9 ;;
  Linux-x86_64) asset=doxygen-$VERSION.linux.bin.tar.gz
    sum=14fa81bdc34171edb5f1f02b1d60e74802f0439b77fa44e592565d517d72df90 ;;
  *) echo "fetch-doxygen.sh: no pinned Doxygen build for $(uname -s) $(uname -m)" >&2; exit 1 ;;
esac

sha256() {
  if command -v sha256sum >/dev/null; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi
}

if [ "$("$dest/bin/doxygen" --version 2>/dev/null | cut -d' ' -f1)" != "$VERSION" ]; then
  echo "Doxygen $VERSION ($asset)"
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  curl -fsSL -o "$tmp/$asset" "https://github.com/doxygen/doxygen/releases/download/Release_${VERSION//./_}/$asset"
  got=$(sha256 "$tmp/$asset")
  if [ "$got" != "$sum" ]; then echo "fetch-doxygen.sh: $asset: SHA-256 $got, expected $sum" >&2; exit 1; fi
  case "$asset" in
    *.zip) unzip -q "$tmp/$asset" -d "$tmp" ;;
    *) tar -xzf "$tmp/$asset" -C "$tmp" ;;
  esac
  mkdir -p "$dest/bin"
  # (The Linux archive keeps it in bin/; the macOS one at its top.)
  if [ -f "$tmp/doxygen-$VERSION/bin/doxygen" ]; then mv "$tmp/doxygen-$VERSION/bin/doxygen" "$dest/bin/doxygen"
  else mv "$tmp/doxygen-$VERSION/doxygen" "$dest/bin/doxygen"; fi
fi
"$dest/bin/doxygen" --version
