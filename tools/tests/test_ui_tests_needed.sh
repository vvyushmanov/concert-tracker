#!/usr/bin/env bash
# Tests for tools/ui-tests-needed.py: a change of the interface comes with a UI test or a reason.
#
# Run: bash tools/tests/test_ui_tests_needed.sh
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
cd "$TMP" && git init -q -b main repo && cd repo || exit 1
commit() { git add -A && git -c user.name=t -c user.email=t@t commit -q --allow-empty -m x; }
W=concert-tracker
mkdir -p "$W/app/api/x" "$W/app/concerts/[id]" "$W/lib/flights" "$W/ui-tests"
echo 1 | tee "$W/app/Row.tsx" "$W/app/row.module.css" "$W/app/api/x/route.ts" "$W/app/concerts/[id]/page.tsx" \
  "$W/lib/tours.ts" "$W/lib/tours2.ts" "$W/lib/flights/read.ts" "$W/lib/job.ts" "$W/ui-tests/a.spec.ts" \
  "$W/ui-tests/fixtures.ts" "$W/tailwind.config.ts" README.md >/dev/null
echo "import { x } from '@/lib/tours'; import y from \"@/lib/flights/read\";" >"$W/app/page.tsx"
echo "import { x } from '@/lib/job';" >"$W/app/api/x/route.ts"
commit
BASE="$(git rev-parse HEAD)"

pass=0 fail=0
# try <name> <expected exit> <PR text> <file changed>... ("-file": deleted)
try() {
  local name="$1" want="$2" text="$3" f got
  shift 3
  git reset -q --hard "$BASE"
  for f in "$@"; do if [[ "$f" == -* ]]; then git rm -q -- "${f#-}"; else echo 2 >>"$f"; fi; done
  commit
  printf '%s' "$text" >"$TMP/body.md"
  "$ROOT/tools/ui-tests-needed.py" --base "$BASE" --head HEAD --body-file "$TMP/body.md" >"$TMP/out" 2>&1
  got=$?
  if [[ "$got" == "$want" ]]; then pass=$((pass + 1)); echo "  ok   $name"
  else fail=$((fail + 1)); echo "  FAIL $name (exit $got, want $want: $(head -c 300 "$TMP/out"))"; fi
}

echo "ui-tests-needed:"
try "docs only"                               0 "" README.md
try "a component"                             1 "" "$W/app/Row.tsx"
grep -q "$W/app/Row.tsx" "$TMP/out" && pass=$((pass + 1)) || { fail=$((fail + 1)); echo "  FAIL names the file"; }
try "a component, with a new check"           0 "" "$W/app/Row.tsx" "$W/ui-tests/a.spec.ts"
try "a component, with a new spec"            0 "" "$W/app/Row.tsx" "$W/ui-tests/b.spec.ts"
try "a deleted spec is no check"              1 "" "$W/app/Row.tsx" "-$W/ui-tests/a.spec.ts"
try "the fixtures alone are no check"         1 "" "$W/app/Row.tsx" "$W/ui-tests/fixtures.ts"
try "styles"                                  1 "" "$W/app/row.module.css"
try "the Tailwind config"                     1 "" "$W/tailwind.config.ts"
try "a page with brackets in its path"        1 "" "$W/app/concerts/[id]/page.tsx"
try "a deleted component"                     1 "" "-$W/app/Row.tsx"
try "an API route"                            0 "" "$W/app/api/x/route.ts"
try "lib used by a page"                      1 "" "$W/lib/tours.ts"
try "lib in a folder used by a page"          1 "" "$W/lib/flights/read.ts"
try "lib only the API uses"                   0 "" "$W/lib/job.ts"
try "lib with a longer name than one in use"  0 "" "$W/lib/tours2.ts"
try "a reason"                                0 $'## What\n\nNo UI test: only renames a variable.\n' "$W/app/Row.tsx"
try "a reason in bold, in a list"             0 '- **No UI test:** only renames a variable.' "$W/app/Row.tsx"
try "a reason with Windows line ends"         0 $'Text\r\nNo UI test: only renames a variable.\r\n' "$W/app/Row.tsx"
try "no reason given"                         1 $'No UI test:\n\nMore text about the change.' "$W/app/Row.tsx"
try "a word is no reason"                     1 'No UI test: n/a' "$W/app/Row.tsx"
try "in the middle of a sentence"             1 'It says `No UI test: <the reason goes here>`.' "$W/app/Row.tsx"
"$ROOT/tools/ui-tests-needed.py" --base nope --head HEAD >/dev/null 2>&1
[[ $? == 2 ]] && pass=$((pass + 1)) || { fail=$((fail + 1)); echo "  FAIL an unknown commit"; }

echo "passed $pass, failed $fail"
[[ $fail -eq 0 ]]
