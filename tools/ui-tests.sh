#!/usr/bin/env bash
# The UI tests (concert-tracker/ui-tests/, #116): the production build in a real browser, on a
# computer's and a phone's screen, against a throwaway database of made-up concerts. About two
# minutes, most of it the build.
#
#   tools/ui-tests.sh                        build, then all tests
#   tools/ui-tests.sh marks --project phone  any Playwright arguments: files, --headed, --debug…
#   UI_BUILD=0 tools/ui-tests.sh …           the last build again: only the tests changed
#
# After a failure: concert-tracker/ui-tests/out/report (screenshots, traces). To look at it:
#   (cd concert-tracker && npx playwright show-report ui-tests/out/report)
# Needs docker (tools/test-db.sh). Nothing it opens reaches the internet.
set -euo pipefail

top="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# Arguments mean a part of the tests: those keep the database as it is
(($#)) || "$top/tools/test-db.sh" renew
exec 9>"$("$top/tools/test-db.sh" lock)"
flock -s 9
# On its own line: inside eval a failure would go unnoticed.
db="$("$top/tools/test-db.sh" up ui)"
eval "$db"
cd "$top/concert-tracker"
npx playwright install --only-shell chromium >/dev/null
[[ "${UI_BUILD:-1}" == 0 ]] || npm run build
rc=0
npx playwright test "$@" || rc=$?
((rc == 0)) || "$top/tools/test-db.sh" died
exit "$rc"
