#!/usr/bin/env bash

# Deploys the viewer to GitHub Pages from this machine (packages/kerne-gui/docs/dev-notes.md): builds it
# (packages/kerne-gui, with the backends' WebAssembly modules as built here, which git doesn't hold) from a clean commit
# that is already on the remote, so the source the build's licenses.md points to is public, and force-pushes the build,
# with the library packages' API reference at api/ (scripts/api-docs.ts) and the documents as PDFs at pdf/, as the only
# commit of the gh-pages branch (history doesn't grow by the build's 12 MB each time). .nojekyll keeps Pages from
# dropping files whose names start with "_" (the API reference's, api/, among them). The demo models aren't deployed:
# the viewer fetches them from the mcad-step dataset (packages/kerne-gui/src/demo.ts). The first deploy creates the
# branch; then, once, set Pages to deploy from it, its root (the repository's Settings, Pages), which can't be chosen
# before it exists.
#   scripts/deploy-viewer.sh [--dry-run]   (--dry-run: build and commit, print where, don't push; unpushed allowed)

set -euo pipefail
script_dir="$(cd -P "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")" && pwd)"
root="$(cd "$script_dir/.." && pwd)"
remote=origin
branch=gh-pages

dry=0
case "${1:-}" in
  --dry-run) dry=1 ;;
  "") ;;
  *) echo "USAGE: deploy-viewer.sh [--dry-run]" >&2; exit 1 ;;
esac
cd "$root"

for f in packages/kerne-occt/dist/kerne_occt.wasm packages/kerne-occt/dist/kerne_occt.mjs \
  packages/kerne-smlib/dist/kerne_smlib.wasm \
  packages/kerne-smlib/dist/kerne_smlib.mjs packages/tess-kerne/dist/tess_kerne.wasm \
  packages/tess-kerne/dist/tess_kerne.mjs; do
  [ -f "$f" ] || { echo "deploy-viewer.sh: no $f (packages/kerne-occt/build.sh," \
    "packages/kerne-smlib/build-smlib.sh and build.sh, packages/tess-kerne/build.sh module)" >&2; exit 1; }
done
if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  echo "deploy-viewer.sh: uncommitted changes; commit or stash them first" >&2
  exit 1
fi
commit="$(git rev-parse HEAD)"
if [ "$dry" = 0 ]; then
  git fetch --quiet "$remote"
  if ! git branch -r --contains "$commit" | grep -v "$remote/$branch\$" | grep -q .; then
    echo "deploy-viewer.sh: $commit isn't on $remote yet; push it first" >&2
    exit 1
  fi
fi

out="$(mktemp -d "${TMPDIR:-/tmp}/kerne-gui-deploy.XXXXXX")"
site="$out/site"
(cd packages/kerne-gui && node ../../node_modules/vite/bin/vite.js build --outDir "$site" --logLevel warn)
# The library packages' API reference beside it (scripts/api-docs.ts), at api/, and the Markdown documents as PDFs
# (scripts/docs-pdf.ts), at pdf/, each linking the other: after the build, so the service worker doesn't precache them.
node scripts/api-docs.ts --out "$site/api"
node scripts/docs-pdf.ts --out "$site/pdf" --site https://ncotb.github.io/kerne/
touch "$site/.nojekyll"
git -C "$site" init --quiet -b "$branch"
git -C "$site" add -A
git -C "$site" commit --quiet -m "kerne-gui, built from $commit"
if [ "$dry" = 1 ]; then
  echo "built and committed in $site; not pushed"
  exit 0
fi

url="$(git remote get-url "$remote")"
git -C "$site" push --force --quiet "$url" "$branch"
rm -rf "$out"
# git@github.com:owner/repo.git or https://github.com/owner/repo(.git) -> https://owner.github.io/repo/
slug="$(echo "$url" | sed -E 's#^(git@github\.com:|https://github\.com/)##; s#\.git$##')"
echo "pushed $branch (built from $commit);" \
  "Pages serves it at https://${slug%%/*}.github.io/${slug#*/}/ in a minute or so" \
  "(the first time: Settings, Pages, deploy from the $branch branch, its root)"
