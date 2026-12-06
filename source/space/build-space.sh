#!/bin/sh
# Assemble a folder that can be pushed to a Hugging Face Docker Space, from this checkout's last commit:
#   * the committed source, as published on GitHub (private leave-outs applied by space/private.local.sh, gitignored)
#   * space-libs/: the five page libraries exactly as the running hub serves them (the glTF bridge bundle, the
#     behaviour exporter, x3d.wgpu's js + wasm, the node table). They come from local builds, not from git.
#   * space/x3d_blender_io.zip: the X3D importer/exporter extension as installed in this Blender (the version every
#     witness here ran against)
#   * README.md with the Space's front matter (the project README moves to README-project.md); .gitattributes
#     sending the binaries through LFS, which the Hub requires
# Usage: space/build-space.sh [out-dir]      (default out/space; needs the hub running on $HUB, default :8930)
set -e
ROOT=$(cd "$(dirname "$0")/.." && pwd)
OUT=${1:-$ROOT/out/space}
HUB=${HUB:-http://127.0.0.1:8930}
EXT=${X3D_IO_DIR:-"$HOME/Library/Application Support/Blender/5.3/extensions/user_default/x3d_blender_io"}
rm -rf "$OUT"
mkdir -p "$OUT"
git -C "$ROOT" archive HEAD | tar -x -C "$OUT"
# private leave-outs live in space/private.local.sh (gitignored), sourced with $OUT set; it must exit non-zero if any remain
if [ -f "$ROOT/space/private.local.sh" ]; then . "$ROOT/space/private.local.sh"; fi
rm -f "$OUT/space/private.local.sh"
mkdir -p "$OUT/space-libs"
for n in bridge.js behaviour-gltf.js x3d_web.js x3d_web_bg.wasm nodes.json; do curl -fsS "$HUB/lib/$n" -o "$OUT/space-libs/$n"; done
(cd "$EXT" && zip -qr "$OUT/space/x3d_blender_io.zip" . -x '*__pycache__*')
cp "$OUT/space/Dockerfile" "$OUT/Dockerfile"   # the Hub builds a Docker Space from a Dockerfile at the repo root
mv "$OUT/README.md" "$OUT/README-project.md"
cp "$OUT/space/README.md" "$OUT/README.md"
# the project .gitignore would drop vendor/ (the Director expanders) from the Space repo: the Space gets its own
printf '.DS_Store\n__pycache__/\nconfig.local.json\ncache/\n' > "$OUT/.gitignore"
printf '*.wasm filter=lfs diff=lfs merge=lfs -text\n*.zip filter=lfs diff=lfs merge=lfs -text\n' > "$OUT/.gitattributes"
# the leak sweep every public push gets
if grep -rInE "nvapi-[A-Za-z0-9_-]{8,}|@gmail\.com|/Users/[a-z]|claude\.ai/(code|chat|share)|local_[0-9a-f]{8}-" "$OUT" --exclude-dir=space-libs; then echo "leak sweep: something above must not ship" >&2; exit 1; fi
du -sh "$OUT"; echo "Space folder ready: $OUT"
