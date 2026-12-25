#!/usr/bin/env bash
# Start a clean demo server and fill it with the fictional firm's data.
# Usage: server.sh <path to a PGVectorRAGIndexer checkout> <work folder>
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"; product="$1"; work="$2"; mkdir -p "$work"
export DEMO_DOCS="${DEMO_DOCS:-/srv/RidgewayPartners}" HF_CACHE="${HF_CACHE:-$work/hf}"
export LICENSE_SIGNING_SECRET; LICENSE_SIGNING_SECRET="$(python3 -c 'import secrets; print(secrets.token_hex(32))')"
export SCIM_BEARER_TOKEN; SCIM_BEARER_TOKEN="$(python3 -c 'import secrets; print(secrets.token_hex(16))')"
export RAGVAULT_TAG="${RAGVAULT_TAG:-latest}"
dc() { docker compose -f "$here/compose.yml" "$@"; }
ready() { for _ in $(seq 90); do curl -fs localhost:8001/health | grep -q '"status":"healthy"' && return; sleep 1; done; echo "server not ready" >&2; exit 1; }

rm -rf "$DEMO_DOCS"/*; python3 "$here/make_corpus.py" "$DEMO_DOCS"
dc down -v >/dev/null 2>&1 || true
dc up -d --quiet-pull; ready
license="$(cd "$product" && python3 generate_license_key.py --secret "$LICENSE_SIGNING_SECRET" \
  --edition team --org "Ridgeway Partners LLP" --seats 25 --days 3650 | tail -1)"
app="$(dc ps -q app)"
docker cp -q "$here/bootstrap.py" "$app:/app/demo_bootstrap.py"
key="$(docker exec "$app" python demo_bootstrap.py "$license" 2>/dev/null | sed -n 's/^KEY //p')"
[ -n "$key" ] || { echo "no admin key" >&2; exit 1; }
docker restart "$app" >/dev/null; ready
python3 "$here/seed.py" http://localhost:8001 "$key" "$DEMO_DOCS" "$work/keys.json"
