#!/usr/bin/env bash
# A throwaway MariaDB for this checkout's tests: the version, grants, migrations and seed
# production and CI use, on a free local port. Each worktree gets its own, so parallel
# sessions never share one.
#
#   eval "$(tools/test-db.sh up)"     start (or reuse) it and export DATABASE_URL
#   tools/test-db.sh down             remove it
#
# The data lives in memory and is gone after `down` or a reboot. Needs docker; runs
# `npm ci` in concert-tracker/ when node_modules is missing. Then, for example:
#   (cd concert-tracker && npm run test:db)
#   (cd concert-tracker/scripts && ~/lastfm-parser/venv/bin/python tests/test_ingest_json.py)
set -euo pipefail

top="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
name="ct-test-db-$(printf '%s' "$top" | sha256sum | cut -c1-10)"
db=concerts_test

case "${1:-}" in
  up) ;;
  down) docker rm -f "$name" >/dev/null 2>&1 || true; echo "removed $name" >&2; exit 0 ;;
  -h|--help) sed -n '2,/^set -/{/^set -/!p;}' "$0"; exit 0 ;;
  *) echo "usage: $0 up|down" >&2; exit 2 ;;
esac

if [[ -z "$(docker ps -q --filter "name=^${name}$")" ]]; then
  docker rm -f "$name" >/dev/null 2>&1 || true
  docker run -d --name "$name" --memory 512m --tmpfs /var/lib/mysql -p 127.0.0.1::3306 \
    -e MARIADB_ROOT_PASSWORD=root -e MARIADB_DATABASE="$db" -e MARIADB_USER=ci -e MARIADB_PASSWORD=ci \
    mariadb:11.8 >/dev/null
fi
for _ in $(seq 60); do
  docker exec "$name" healthcheck.sh --connect --innodb_initialized >/dev/null 2>&1 && ready=1 && break
  sleep 0.5
done
[[ -n "${ready:-}" ]] || { echo "$name did not become ready; see: docker logs $name" >&2; exit 1; }

port="$(docker port "$name" 3306/tcp | head -n1 | sed 's/.*://')"
export DATABASE_URL="mysql://ci:ci@127.0.0.1:${port}/${db}"
{
  docker exec -i -e MYSQL_ROOT_PASSWORD=root -e MYSQL_DATABASE="$db" -e MYSQL_USER=ci "$name" \
    bash <"$top/concert-tracker/scripts/init-db.sh" >/dev/null 2>&1
  cd "$top/concert-tracker"
  [[ -d node_modules ]] || npm ci --no-audit --no-fund --prefer-offline
  npx prisma generate
  npx prisma migrate deploy
  npx tsx prisma/seed.ts
} >&2
echo "export DATABASE_URL='$DATABASE_URL'"
