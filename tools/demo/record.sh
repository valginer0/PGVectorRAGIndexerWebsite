#!/usr/bin/env bash
# Film (or preview) one demo on a virtual 1920x1080 screen.
# Usage: record.sh <video name> <product checkout> <work folder> [--preview] [--only a,b]
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"; name="$1"; product="$2"; work="$3"; shift 3
grep -q ragvault-server /etc/hosts || echo "127.0.0.1 ragvault-server" >> /etc/hosts
export XDG_CONFIG_HOME="$work/config" XDG_DATA_HOME="$work/data" XDG_CACHE_HOME="$work/cache" HOME=/srv/RidgewayPartners
export QT_QPA_PLATFORM=xcb QT_SCALE_FACTOR="${QT_SCALE_FACTOR:-1.1}" NO_PROXY=ragvault-server,localhost no_proxy=ragvault-server,localhost
export PATH="$here/bin:$PATH" PYTHONPATH="${PYTHONPATH:-/root/.local/lib/python3.13/site-packages}"
rm -f "$HOME"/*.json; rm -rf "$XDG_CONFIG_HOME" "$XDG_DATA_HOME"; mkdir -p "$XDG_CACHE_HOME" "$XDG_CONFIG_HOME" "$XDG_DATA_HOME"
# Documents open at their final place over the app, never over the captions.
sed 's#</applications>#<application class="*vince*"><position force="yes"><x>620</x><y>130</y></position><size><width>1180</width><height>860</height></size></application><application class="textview*"><position force="yes"><x>620</x><y>130</y></position><size><width>1180</width><height>860</height></size></application></applications>#' \
  /etc/xdg/openbox/rc.xml > "$work/openbox.xml"
export RC="$work/openbox.xml"
exec xvfb-run -a -s "-screen 0 1920x1080x24" bash -c '
  openbox --config-file "$RC" & sleep 0.5; xsetroot -solid "#0b1020" -cursor_name left_ptr 2>/dev/null || true
  python3 "$0" "$@"' "$here/record.py" "$name" --product "$product" --keys "$work/keys.json" --out "$work/out" "$@"
