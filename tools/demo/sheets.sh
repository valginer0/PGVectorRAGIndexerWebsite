#!/usr/bin/env bash
# Pictures of the videos for reviewers: six to a page, three seconds apart, with the second.
# Usage: sheets.sh <output folder> <video name>...
set -euo pipefail
site="$(cd "$(dirname "$0")/../.." && pwd)/public/demos"; out="$1"; shift; mkdir -p "$out"
for name in "$@"; do
  rm -f "$out/$name"-*.jpg
  nice ffmpeg -y -loglevel error -i "$site/$name.mp4" -vf "drawtext=text='$name %{pts\:hms}':x=w-tw-20:y=h-th-60:\
fontsize=40:fontcolor=black:box=1:boxcolor=yellow:boxborderw=8,fps=1/3,scale=1200:-1,tile=2x3" -q:v 4 "$out/$name-%d.jpg"
done
