#!/usr/bin/env bash
# Starts a built production image the way the servers do, against an empty MariaDB of its own
# with production's settings (scripts/mariadb.cnf):
# the migrations and the seed run, the admin signs in and opens the pages, and a crawled page
# is stored. What only the image has is checked nowhere else: the trimmed Prisma CLI, the
# standalone server, Alpine's Node.js. CI runs this before it pushes an image (ci.yml).
#
#   docker build --target runner -t concert-tracker:test concert-tracker
#   tools/image-test.sh concert-tracker:test [<image of the last release>]
#
# With a second image, that one is started afterwards, on the database the first has migrated: a
# migration must not break the release before it, which still serves during a rollout and is
# what a rollback goes back to.
#
# Needs docker and curl; about a minute. Removes everything it started.
set -euo pipefail

image="${1:?usage: $0 <image> [<image of the last release>]}"
release="${2:-}"
top="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
id="ct-image-test-$$"
token="image-test-token"
jar="$(mktemp)" answer="$(mktemp)"

cleanup() {
  rc=$?
  if ((rc != 0)); then
    echo "--- the app's log" >&2
    docker logs --tail 80 "$id-web" >&2 2>&1 || true
  fi
  docker rm -f "$id-web" "$id-db" >/dev/null 2>&1 || true
  docker network rm "$id" >/dev/null 2>&1 || true
  rm -f "$jar" "$answer"
}
trap cleanup EXIT

ended() { [[ "$(docker inspect -f '{{.State.Status}}' "$id-web" 2>/dev/null)" == exited ]]; }
# wait_for <seconds> <what> <command…>
wait_for() {
  local until=$((SECONDS + $1)) what="$2"; shift 2
  until "$@" >/dev/null 2>&1; do
    ((SECONDS < until)) || { echo "✗ $what: not in time" >&2; return 1; }
    ! ended || { echo "✗ $what: the app has ended" >&2; return 1; }
    sleep 1
  done
  echo "✓ $what"
}

# Read at run time (lib/places.ts): the build's tracer has to be told about it
docker run --rm --entrypoint test "$image" -f /app/lib/places.tsv.gz || { echo '✗ the list of places is not in the image' >&2; exit 1; }

docker network create "$id" >/dev/null
docker run -d --name "$id-db" --network "$id" --memory 512m --tmpfs /var/lib/mysql \
  -v "$top/concert-tracker/scripts/mariadb.cnf:/etc/mysql/conf.d/zz-low-memory.cnf:ro" \
  -e MARIADB_ROOT_PASSWORD=root -e MARIADB_DATABASE=concerts_test -e MARIADB_USER=ci -e MARIADB_PASSWORD=ci \
  mariadb:11.8 >/dev/null
wait_for 60 'the database is up' docker exec "$id-db" healthcheck.sh --connect --innodb_initialized
docker exec -i -e MYSQL_ROOT_PASSWORD=root -e MYSQL_DATABASE=concerts_test -e MYSQL_USER=ci "$id-db" \
  bash <"$top/concert-tracker/scripts/init-db.sh" >/dev/null 2>&1

sql() { docker exec -i "$id-db" mariadb -uroot -proot concerts_test -N -B -e "$1"; }
answers() { [[ "$(curl -s -m 5 -o /dev/null -w '%{http_code}' "$url/login")" == 200 ]]; }
stored() { [[ "$(sql "SELECT status FROM IngestBatch WHERE batchId = '$1'")" == DONE ]]; }

listing=0 # each run stores one of its own
# try <image> <name of this run>
try() {
  local image="$1" run="$2" number=$((++listing)) concert csrf page code
  docker rm -f "$id-web" >/dev/null 2>&1 || true
  docker run -d --name "$id-web" --network "$id" --memory 512m -p 127.0.0.1::3000 \
    -e DATABASE_URL="mysql://ci:ci@$id-db:3306/concerts_test" -e AUTH_SECRET=image-test-secret -e AUTH_TRUST_HOST=true \
    -e ADMIN_INITIAL_PASSWORD=image-test-admin -e INGEST_TOKEN="$token" -e FLIGHTS_JOB_ENABLED=false "$image" >/dev/null
  url="http://127.0.0.1:$(docker port "$id-web" 3000/tcp | head -n1 | sed 's/.*://')"
  wait_for 90 "$run: migrated, seeded, and /login answers" answers

  curl -fsS -m 30 -o /dev/null -H "Authorization: Bearer $token" -H 'Content-Type: application/json' "$url/api/ingest" -d '{
    "batchId": "image-test-'"$run"'", "source": "de p1", "concerts": [{
      "event_url": "https://en.concerts-metal.com/concert_-_'"$run"'-'"$number"'.html", "event_name": "Image test '"$run"'",
      "date_start": "2037-03-20", "date_end": "2037-03-20", "venue": "Hall", "city": "Berlin", "country": "Germany",
      "postal_code": null, "performers": ["Image Test '"$run"'"], "image_url": null, "organizer": null,
      "organizer_url": null, "ticket_links": [], "_sourceCountry": "de"}]}'
  wait_for 60 "$run: a crawled page is stored" stored "image-test-$run"
  concert="$(sql "SELECT id FROM Concert WHERE eventUrl LIKE '%-_$run-$number.html'")"
  [[ -n "$concert" ]] || { echo "✗ $run: its concert is not there" >&2; return 1; }

  : >"$jar"
  csrf="$(curl -fsS -m 30 -b "$jar" -c "$jar" "$url/api/auth/csrf" | sed 's/.*"csrfToken":"\([^"]*\)".*/\1/')"
  curl -fsS -m 30 -o /dev/null -b "$jar" -c "$jar" --data-urlencode "csrfToken=$csrf" \
    -d username=admin -d password=image-test-admin "$url/api/auth/callback/credentials"
  # What the admin has must be in the lists, or the pages read next to nothing
  write POST /api/settings/user-countries '{"input": "Germany"}'
  write POST /api/user-artists '{"name": "Image Test '"$run"'"}'
  write PATCH "/api/concerts/$concert" '{"status": "GOING"}'
  # A client page answers 200 whatever happens: what it asks for is here too
  for page in / /calendar /map /artists /friends /notifications /settings /admin/users /admin/ingest \
    "/api/concerts/$concert" "/api/concerts/$concert/calendar" "/api/concerts/past?before=2142720000" "/api/map/concerts?endDate=2142720000" \
    /api/notifications /api/friends /api/friends/requests /api/invites /api/stats /api/settings/user /api/settings/news \
    /api/settings/home /api/settings/global /api/settings/audit /api/settings/user-countries /api/admin/users /api/ingest/status /api/ingest/countries; do
    code="$(curl -s -m 30 -o "$answer" -w '%{http_code}' -b "$jar" -H "Authorization: Bearer $token" "$url$page")" # /api/ingest/ goes by the token
    [[ "$code" == 200 ]] || { echo "✗ $run: $page answers the admin with $code" >&2; return 1; }
    case "$page" in
      / | /artists | "/api/concerts/$concert" | /api/map/* | /api/concerts/past*)
        grep -q "Image Test $run" "$answer" || { echo "✗ $run: $page doesn't have the followed artist" >&2; return 1; } ;;
    esac
  done
  echo "✓ $run: the admin follows the artist, marks the concert, and the pages have them"
}
# write <method> <path> <json>: as the signed-in admin
write() {
  curl -fsS -m 30 -o /dev/null -b "$jar" -X "$1" -H 'Content-Type: application/json' -d "$3" "$url$2" \
    || { echo "✗ $1 $2" >&2; return 1; }
}

try "$image" first-start
# This start finds a database that is migrated and seeded already, as every rollout does.
try "$image" next-start
if [[ -n "$release" ]]; then try "$release" release-before; fi
echo "✓ $image starts and works${release:+, and $release still does with its database}"
