#!/usr/bin/env bash
# Fetches public-domain portraits (US government works, from Wikimedia Commons) used to test
# face detection and grouping with the real models, and to choose the grouping threshold
# (plan A13). Listed with SHA-256 and source in test/fixtures/face-portraits.txt; kept out of
# git, in models/face-portraits.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
target=${1:-$here/../models/face-portraits}
mkdir -p "$target"
cd "$target"
while read -r sum file url; do
  if [[ -f $file ]] && echo "$sum  $file" | sha256sum -c --quiet - 2>/dev/null; then continue; fi
  curl -fsSL -A "photos-app-test-fixtures/1.0" -o "$file.part" "$url"
  echo "$sum  $file.part" | sha256sum -c --quiet - || { rm -f "$file.part"; echo "checksum mismatch: $file" >&2; exit 1; }
  mv "$file.part" "$file"
  sleep 1
done < "$here/../test/fixtures/face-portraits.txt"
echo "Face portraits ready in $target"
