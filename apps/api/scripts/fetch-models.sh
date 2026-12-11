#!/usr/bin/env bash
# Fetches the CLIP ViT-B/32 model files (MIT; ONNX export by Xenova) at a pinned revision and
# checks each against scripts/clip-models.sha256 (ADR-0016, D16.4; plan A3).
#   fetch-models.sh [target dir, default models]   -> <target>/clip/...
# Files already present with the right checksum aren't downloaded again.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
target=${1:-$here/../models}
rev=6b7c523703ae26e39be4b03774966f8571c7f523
base=${CLIP_MODEL_URL:-https://huggingface.co/Xenova/clip-vit-base-patch32/resolve/$rev}
mkdir -p "$target/clip/onnx"
cd "$target/clip"
while read -r sum file; do
  if [[ -f $file ]] && echo "$sum  $file" | sha256sum -c --quiet - 2>/dev/null; then continue; fi
  curl -fsSL -o "$file.part" "$base/$file"
  echo "$sum  $file.part" | sha256sum -c --quiet - || { rm -f "$file.part"; echo "checksum mismatch: $file" >&2; exit 1; }
  mv "$file.part" "$file"
done < "$here/clip-models.sha256"
echo "CLIP model files ready in $target/clip"
