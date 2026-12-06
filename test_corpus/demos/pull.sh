#!/usr/bin/env bash
# Fetch the mcad-step dataset's models (https://huggingface.co/datasets/ncotb/mcad-step, scripts/mcad-step.ts) into
# this directory, or bring them up to date: each <name>.stpZ its SHA-256 as the dataset's SHA256SUMS lists it, beside
# the dataset's ATTRIBUTION.md (each model's author, source and license). No account needed.
# - A model already here with the listed hash is kept; one missing or different is downloaded, its hash checked
#   before it replaces anything.
# - A model the previous run fetched that the dataset no longer lists is removed (by .SHA256SUMS, this run's record);
#   other files here are left alone.
# Usage: test_corpus/demos/pull.sh (from any directory); DEMOS_REV=<commit or branch> for another revision than main.
set -euo pipefail
cd "$(dirname "$0")"

base=https://huggingface.co/datasets/ncotb/mcad-step/resolve/${DEMOS_REV:-main}
sha256() { if command -v sha256sum >/dev/null; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -c1-64; }
fetch() { curl -fsSL --retry 3 -o "$2" "$base/$1"; }

tmp=$(mktemp -d .pull.XXXXXX)
trap 'rm -rf "$tmp"' EXIT
fetch SHA256SUMS "$tmp/SHA256SUMS"
fetch ATTRIBUTION.md "$tmp/ATTRIBUTION.md"

got=0 kept=0
while read -r hash file; do
  name=${file#models/}
  if [[ ! $hash =~ ^[0-9a-f]{64}$ || $file != models/* || $name == */* || $name != *.stpZ ]]; then
    echo "SHA256SUMS: unexpected line: $hash $file" >&2
    exit 1
  fi
  if [[ -f $name && $(sha256 "$name") == "$hash" ]]; then
    kept=$((kept + 1))
    continue
  fi
  echo "== $name"
  fetch "$file" "$tmp/$name"
  if [[ $(sha256 "$tmp/$name") != "$hash" ]]; then
    echo "$name: the download's SHA-256 isn't the one SHA256SUMS lists" >&2
    exit 1
  fi
  mv "$tmp/$name" "$name"
  got=$((got + 1))
done < "$tmp/SHA256SUMS"

removed=0
if [[ -f .SHA256SUMS ]]; then
  while read -r _ file; do
    name=${file#models/}
    if [[ $name == *.stpZ && $name != */* && -f $name ]] && ! grep -q "  $file\$" "$tmp/SHA256SUMS"; then
      echo "== $name: no longer in the dataset, removed"
      rm "$name"
      removed=$((removed + 1))
    fi
  done < .SHA256SUMS
fi
mv "$tmp/SHA256SUMS" .SHA256SUMS
mv "$tmp/ATTRIBUTION.md" ATTRIBUTION.md
echo "$((got + kept)) models: $got downloaded, $kept up to date, $removed removed (${DEMOS_REV:-main})"
