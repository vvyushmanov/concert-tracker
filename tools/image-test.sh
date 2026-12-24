#!/usr/bin/env bash
# Starts a built production image the way the servers do, against an empty MariaDB of its own:
# the migrations and the seed run, the sign-in page answers, and a crawled page is stored.
# What only the image has is checked nowhere else: the trimmed Prisma CLI, the standalone
# server, Alpine's Python. CI runs this before it pushes an image (.github/workflows/ci.yml).
#
#   docker build --target runner -t concert-tracker:test concert-tracker
#   tools/image-test.sh concert-tracker:test
#
# Needs docker and curl; about a minute. Removes everything it started.
set -euo pipefail

image="${1:?usage: $0 <image>}"
top="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
id="ct-image-test-$$"
token="image-test-token"

cleanup() {
  rc=$?
  if ((rc != 0)); then
    echo "--- the app's log" >&2
    docker logs --tail 80 "$id-web" >&2 2>&1 || true
  fi
  docker rm -f "$id-web" "$id-db" >/dev/null 2>&1 || true
  docker network rm "$id" >/dev/null 2>&1 || true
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

docker network create "$id" >/dev/null
docker run -d --name "$id-db" --network "$id" --memory 512m --tmpfs /var/lib/mysql \
  -e MARIADB_ROOT_PASSWORD=root -e MARIADB_DATABASE=concerts_test -e MARIADB_USER=ci -e MARIADB_PASSWORD=ci \
  mariadb:11.8 >/dev/null
wait_for 60 'the database is up' docker exec "$id-db" healthcheck.sh --connect --innodb_initialized
docker exec -i -e MYSQL_ROOT_PASSWORD=root -e MYSQL_DATABASE=concerts_test -e MYSQL_USER=ci "$id-db" \
  bash <"$top/concert-tracker/scripts/init-db.sh" >/dev/null 2>&1

sql() { docker exec -i "$id-db" mariadb -uroot -proot concerts_test -N -B -e "$1"; }
signs_in() { [[ "$(curl -s -o /dev/null -w '%{http_code}' "$url/login")" == 200 ]]; }
stored() { [[ "$(sql "SELECT status FROM IngestBatch WHERE batchId = '$1'")" == DONE ]]; }

# The second start finds a database that is already migrated and seeded, as every rollout does.
for writer in python typescript; do
  docker rm -f "$id-web" >/dev/null 2>&1 || true
  docker run -d --name "$id-web" --network "$id" --memory 512m -p 127.0.0.1::3000 \
    -e DATABASE_URL="mysql://ci:ci@$id-db:3306/concerts_test" -e AUTH_SECRET=image-test-secret -e AUTH_TRUST_HOST=true \
    -e ADMIN_INITIAL_PASSWORD=image-test-admin -e INGEST_TOKEN="$token" -e FLIGHTS_JOB_ENABLED=false \
    -e INGEST_WRITER="${writer/python/}" "$image" >/dev/null
  url="http://127.0.0.1:$(docker port "$id-web" 3000/tcp | head -n1 | sed 's/.*://')"
  wait_for 90 "migrated, seeded, and /login answers ($writer)" signs_in

  batch="image-test-$writer"
  curl -fsS -o /dev/null -H "Authorization: Bearer $token" -H 'Content-Type: application/json' "$url/api/ingest" -d '{
    "batchId": "'"$batch"'", "source": "de p1", "concerts": [{
      "event_url": "https://site.example/concert_-_'"$writer"'-1.html", "event_name": "Image test '"$writer"'",
      "date_start": "2037-03-20", "date_end": "2037-03-20", "venue": "Hall", "city": "Berlin", "country": "Germany",
      "postal_code": null, "performers": ["Image Test '"$writer"'"], "image_url": null, "organizer": null,
      "organizer_url": null, "ticket_links": [], "_sourceCountry": "de"}]}'
  wait_for 60 "a crawled page is stored ($writer)" stored "$batch"
  [[ "$(sql "SELECT COUNT(*) FROM Concert WHERE eventUrl LIKE '%-_$writer-1.html'")" == 1 ]] \
    || { echo "✗ its concert is not there ($writer)" >&2; exit 1; }
done
echo "✓ $image starts and works"
