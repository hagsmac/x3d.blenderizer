#!/bin/sh
# The Space's entry point. In order: restore kept data from the private dataset; keep syncing it in the background; Blender (no
# window, under a virtual X display for Workbench's OpenGL) runs the link; the hub serves the page on $BLENDERIZER_HTTP_PORT.
set -e
cd "$(dirname "$0")/.."
mkdir -p "$BLENDERIZER_DATA"
"$BPY" space/persist.py restore || true
"$BPY" space/persist.py sync &
# splat captures put into the dataset's splats/ folder are served when present
if [ -d "$BLENDERIZER_DATA/splats" ]; then
  export BLENDERIZER_SPZ="$BLENDERIZER_DATA/splats"
  [ -f "$BLENDERIZER_DATA/splats/pantheon.spz" ] && export BLENDERIZER_PANTHEON="$BLENDERIZER_DATA/splats/pantheon.spz"
fi
xvfb-run -a -s "-screen 0 1280x1024x24" "$BLENDERIZER_BLENDER" -b --python space/headless_link.py > /tmp/blender.log 2>&1 &
exec node hub/hub.mjs
