#!/usr/bin/env bash
# All TypeScript tests of this checkout in about a minute: the unit tests, and at the same time those of the
# database, on four copies of the test database (tools/test-db.sh) so that they don't meet. CI runs the same
# files one after another (concert-tracker/tests/run.ts).
#
#   tools/ts-tests.sh [-v] [word…]     only the files with one of these words in their name
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

# A whole run: no words to choose files by
whole=1
for arg in "$@"; do [[ "$arg" == -* ]] || whole=; done
[[ -z "$whole" ]] || tools/test-db.sh renew
exec 9>"$(tools/test-db.sh lock)"
flock -s 9

env="$(tools/test-db.sh up 2>/dev/null)" || { echo "tools/test-db.sh up failed; run it to see why" >&2; exit 1; }
eval "$env"
top="$PWD" out=""
# Whatever ends this script ends the tests too: they would go on in the databases of the next run.
# And a database that has died is named, wherever that stopped the script
finish() {
  rc=$?
  kill $(jobs -p) 2>/dev/null || true
  rm -f "$out"
  ((rc == 0 || rc == 130)) || "$top/tools/test-db.sh" died
}
trap finish EXIT
trap 'exit 130' INT TERM HUP
port="${DATABASE_URL##*:}"; port="${port%%/*}"
name="$(docker ps --format '{{.Names}} {{.Ports}}' | grep ":$port->" | cut -d' ' -f1)"
docker exec "$name" sh -c 'mariadb-dump -uroot -proot concerts_test > /tmp/copy.sql'
TEST_DATABASES=""
for i in 1 2 3 4; do
  db="concerts_part${i}_test"
  docker exec "$name" mariadb -uroot -proot -e "DROP DATABASE IF EXISTS $db"
  docker exec -i -e MYSQL_ROOT_PASSWORD=root -e MYSQL_DATABASE="$db" -e MYSQL_USER=ci "$name" \
    bash <concert-tracker/scripts/init-db.sh >/dev/null 2>&1
  docker exec "$name" sh -c "mariadb -uroot -proot $db < /tmp/copy.sql"
  TEST_DATABASES+="mysql://ci:ci@127.0.0.1:$port/$db "
done
export TEST_DATABASES

cd concert-tracker
out="$(mktemp)"
db_rc=0; unit_rc=0
node_modules/.bin/tsx tests/run.ts unit "$@" >"$out" 2>&1 & unit=$!
node_modules/.bin/tsx tests/run.ts db "$@" & db=$!
wait "$db" || db_rc=$?
wait "$unit" || unit_rc=$?
cat "$out"
# In CI all of them share one database: what a test leaves there is in the way of a later one
for i in 1 2 3 4; do
  left="$(docker exec "$name" mariadb -uroot -proot "concerts_part${i}_test" -N -e "SELECT CONCAT('Artist ', name) FROM Artist UNION ALL SELECT CONCAT('Concert ', eventUrl) FROM Concert UNION ALL SELECT CONCAT('User ', username) FROM User WHERE username <> 'admin'")"
  if [[ -n "$left" ]]; then db_rc=1; echo "❌ a test has left rows in the database:"; echo "$left"; fi
done
# 3: none of that kind has such a name. Then the other kind decides
if ((db_rc == 3)); then exit "$unit_rc"; fi
if ((unit_rc == 3)); then exit "$db_rc"; fi
exit $((db_rc || unit_rc))
