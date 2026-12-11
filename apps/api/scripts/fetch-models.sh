#!/usr/bin/env bash
# Fetches the local models at pinned revisions and checks each file's SHA-256 (plan A3):
# - CLIP ViT-B/32 (MIT; ONNX export by Xenova), scripts/clip-models.sha256 -> <target>/clip/
# - YuNet (MIT) and SFace (Apache 2.0) from the OpenCV model zoo, scripts/face-models.sha256
#   -> <target>/faces/ (ADR-0016, D16.1)
#   fetch-models.sh [target dir, default models]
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

zoo=48b10fa505aeb51fbd127fc60a5c660040e823b7
zoo_base=${FACE_MODEL_URL:-https://media.githubusercontent.com/media/opencv/opencv_zoo/$zoo/models}
mkdir -p "$target/faces"
cd "$target/faces"
while read -r sum file; do
  if [[ -f $file ]] && echo "$sum  $file" | sha256sum -c --quiet - 2>/dev/null; then continue; fi
  case $file in
    face_detection_yunet*) sub=face_detection_yunet ;;
    *) sub=face_recognition_sface ;;
  esac
  curl -fsSL -o "$file.part" "$zoo_base/$sub/$file"
  echo "$sum  $file.part" | sha256sum -c --quiet - || { rm -f "$file.part"; echo "checksum mismatch: $file" >&2; exit 1; }
  mv "$file.part" "$file"
done < "$here/face-models.sha256"
echo "Face model files ready in $target/faces"
