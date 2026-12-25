#!/usr/bin/env bash
# The numbers of the concert search (#348) as JSON, with the newest cases of each way a concert is lost: what to read
# before changing the question or the check. Read-only, and asks nobody. The app's own pod fetches them, so its token
# (METRICS_TOKEN) never leaves it.
#
#   tools/search-numbers.sh [--staging] [days, else 30] [examples of each, else 3] > numbers.json
#
# Needs kubectl with access to the cluster (KUBECONFIG). For another installation: curl with the token, /api/ingest/search.
set -euo pipefail

space=concert-tracker
[ "${1:-}" = --staging ] && { space=concert-tracker-staging; shift; }
days="${1:-30}"; examples="${2:-3}"
[[ "$days" =~ ^[0-9]+$ && "$examples" =~ ^[0-9]+$ ]] || { sed -n '2,9s/^# \{0,1\}//p' "$0" >&2; exit 2; }

kubectl -n "$space" exec deploy/web -- node -e '
  fetch(`http://127.0.0.1:${process.env.PORT || 3000}/api/ingest/search?days='"$days"'&examples='"$examples"'`, { headers: { Authorization: `Bearer ${process.env.METRICS_TOKEN}` } })
    .then(async (r) => { process.stdout.write(await r.text() + "\n"); if (!r.ok) { console.error(`HTTP ${r.status}`); process.exitCode = 1; } })
    .catch((e) => { console.error(e.message); process.exitCode = 1; });'
