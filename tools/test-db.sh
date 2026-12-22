#!/usr/bin/env bash
# A throwaway MariaDB for this checkout's tests: the version, grants, migrations and seed
# production and CI use, on a free local port. Each worktree gets its own, so parallel
# sessions never share one.
#
#   eval "$(tools/test-db.sh up)"     start (or reuse) it and export DATABASE_URL
#                                     (and PYTHON_BIN, the project's venv, if it is there)
#   eval "$(tools/test-db.sh up ui)"  the same server, but the UI tests' own database: they
#                                     fill it with made-up concerts (tools/ui-tests.sh does this)
#   tools/test-db.sh down             remove it, with both databases
#
# The data lives in memory and is gone after `down` or a reboot. Needs docker; runs
# `npm ci` in concert-tracker/ when node_modules is missing. If `up` fails, the eval fails
# too and DATABASE_URL is unset, so `eval ... && <tests>` never runs against another database.
# Then, for example:
#   (cd concert-tracker && npm run test:db)
#   ~/lastfm-parser/venv/bin/python concert-tracker/scripts/tests/run_tests.py
# The tests refuse a database whose name doesn't end in _test.
# For the ux/ scripts and a local dev server, the seeded login is admin / test-admin.
set -euo pipefail

top="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
name="ct-test-db-$(printf '%s' "$top" | sha256sum | cut -c1-10)"
db=concerts_test

case "${1:-} ${2:-}" in
  'up ') ;;
  'up ui') db=concerts_ui_test ;;
  'down ') docker rm -f "$name" >/dev/null 2>&1 || true; echo "removed $name" >&2; exit 0 ;;
  '-h '|'--help ') sed -n '2,/^set -/{/^set -/!p;}' "$0"; exit 0 ;;
  *) echo "usage: $0 up [ui] | down" >&2; exit 2 ;;
esac

# stdout is for eval: a failure must reach it, or eval "" would succeed.
trap 'rc=$?; ((rc == 0)) || { echo "test-db.sh up failed (exit $rc)" >&2; echo "unset DATABASE_URL; false"; }' EXIT

if [[ -z "$(docker ps -q --filter "name=^${name}$")" ]]; then
  docker rm -f "$name" >/dev/null 2>&1 || true
  docker run -d --name "$name" --memory 512m --tmpfs /var/lib/mysql -p 127.0.0.1::3306 \
    -e MARIADB_ROOT_PASSWORD=root -e MARIADB_DATABASE=concerts_test -e MARIADB_USER=ci -e MARIADB_PASSWORD=ci \
    mariadb:11.8 >/dev/null
fi
for _ in $(seq 60); do
  docker exec "$name" healthcheck.sh --connect --innodb_initialized >/dev/null 2>&1 && ready=1 && break
  sleep 0.5
done
[[ -n "${ready:-}" ]] || { echo "$name did not become ready; see: docker logs $name" >&2; exit 1; }

port="$(docker port "$name" 3306/tcp | head -n1 | sed 's/.*://')"
export DATABASE_URL="mysql://ci:ci@127.0.0.1:${port}/${db}"
export ADMIN_INITIAL_PASSWORD="${ADMIN_INITIAL_PASSWORD:-test-admin}"  # throwaway, loopback only
# A subshell, not { }: the trap above must still write to the real stdout if a step fails.
(
  docker exec -i -e MYSQL_ROOT_PASSWORD=root -e MYSQL_DATABASE="$db" -e MYSQL_USER=ci "$name" \
    bash <"$top/concert-tracker/scripts/init-db.sh" >/dev/null
  cd "$top/concert-tracker"
  [[ -d node_modules ]] || npm ci --no-audit --no-fund --prefer-offline
  npx prisma generate
  npx prisma migrate deploy
  # Without the shell's keys, which the seed would copy into the database
  env -u LASTFM_API_KEY -u FANART_API_KEY -u WEBSHARE_PROXY_URL -u TRAVELPAYOUTS_TOKEN -u IGNAV_API_KEY -u COUNTRY_CODES npx tsx prisma/seed.ts
) >&2
echo "export DATABASE_URL='$DATABASE_URL'"
# A TypeScript test may start a Python script (tests/ingest-route.test.ts): with the project's
# venv, which only the main checkout has. CI has the packages in its own python3.
main="$(dirname "$(git -C "$top" rev-parse --path-format=absolute --git-common-dir)")"
if [[ -z "${PYTHON_BIN:-}" && -x "$main/venv/bin/python" ]]; then echo "export PYTHON_BIN='$main/venv/bin/python'"; fi
