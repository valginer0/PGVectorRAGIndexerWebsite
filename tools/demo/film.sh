#!/usr/bin/env bash
# Film demos from a clean server each time, and write the web versions.
# Usage: film.sh <product checkout> <work folder> <video name>...
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"; product="$1"; work="$2"; shift 2
site="$(cd "$here/../.." && pwd)/public/demos"; mkdir -p "$site"
for name in "$@"; do
  "$here/server.sh" "$product" "$work"
  "$here/record.sh" "$name" "$product" "$work"
  raw="$work/out/$name/raw.mp4"
  ffmpeg -y -loglevel error -i "$raw" -c:v libx264 -preset slow -crf 23 -pix_fmt yuv420p -g 150 \
    -movflags +faststart -map_metadata -1 "$site/$name.mp4"
  ls -l "$site/$name.mp4"
done
