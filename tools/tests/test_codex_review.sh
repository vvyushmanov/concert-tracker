#!/usr/bin/env bash
# Tests for tools/codex-review.sh, with a fake `codex` on PATH (no network, no login).
#
# Run: bash tools/tests/test_codex_review.sh
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
REVIEW="$ROOT/tools/codex-review.sh"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

# Fake codex: records its arguments, prints a review, exits with $FAKE_CODEX_EXIT.
mkdir -p "$TMP/bin"
cat >"$TMP/bin/codex" <<'EOF'
#!/usr/bin/env bash
echo "$*" >>"$FAKE_CODEX_LOG"
echo "progress noise" >&2
echo "FAKE REVIEW: 1 finding"
exit "${FAKE_CODEX_EXIT:-0}"
EOF
chmod +x "$TMP/bin/codex"
export PATH="$TMP/bin:$PATH" FAKE_CODEX_LOG="$TMP/codex.log"

REPO="$TMP/repo"
git init -q -b main "$REPO"
gc() { git -C "$REPO" -c user.name=t -c user.email=t@t commit -q --allow-empty -m "$1"; }
gc base
git -C "$REPO" switch -q -c feat
gc one
gc two
REVIEWS="$(git -C "$REPO" rev-parse --path-format=absolute --git-common-dir)/codex-reviews"

pass=0 fail=0
ok()  { pass=$((pass + 1)); echo "  ok   $1"; }
bad() { fail=$((fail + 1)); echo "  FAIL $1"; }
run() { (cd "$REPO" && "$REVIEW" "$@") >"$TMP/out" 2>"$TMP/err"; echo $?; }
calls() { grep -c '^review' "$FAKE_CODEX_LOG" 2>/dev/null || echo 0; }

echo "codex-review:"
head1="$(git -C "$REPO" rev-parse HEAD)"
rc="$(run --base main)"
[[ "$rc" == 0 && -f "$REVIEWS/$head1.md" ]] && ok "first review writes a marker for HEAD" || bad "first review (rc=$rc; $(cat "$TMP/err"))"
grep -q '^review --base main' "$FAKE_CODEX_LOG" && ok "first review diffs against the base" || bad "base arg: $(cat "$FAKE_CODEX_LOG")"
grep -q 'FAKE REVIEW' "$REVIEWS/$head1.md" && ok "marker holds the review text" || bad "marker content"
grep -q 'FAKE REVIEW' "$TMP/out" && ok "review is printed" || bad "stdout: $(cat "$TMP/out")"

n="$(calls)"; rc="$(run --base main)"
[[ "$rc" == 0 && "$(calls)" == "$n" ]] && ok "already reviewed HEAD is not re-run" || bad "re-run (rc=$rc)"

gc three
head2="$(git -C "$REPO" rev-parse HEAD)"
rc="$(run --base main)"
[[ "$rc" == 0 && -f "$REVIEWS/$head2.md" ]] && ok "follow-up commit gets its own marker" || bad "follow-up (rc=$rc)"
last_review="$(grep '^review' "$FAKE_CODEX_LOG" | tail -n1)"
[[ "$last_review" == "review --base $head1"* ]] && ok "follow-up reviews only the new commits" || bad "incremental base: $last_review"

gc four
head3="$(git -C "$REPO" rev-parse HEAD)"
rc="$(FAKE_CODEX_EXIT=1 run --base main)"
[[ "$rc" != 0 && ! -f "$REVIEWS/$head3.md" ]] && ok "failed review leaves no marker" || bad "failure path (rc=$rc)"

git -C "$REPO" switch -q main
rc="$(run --base main)"
[[ "$rc" != 0 ]] && grep -qi 'nothing to review' "$TMP/err" && ok "no commits vs base is an error" || bad "empty range (rc=$rc; $(cat "$TMP/err"))"

echo "passed $pass, failed $fail"
[[ $fail -eq 0 ]]
