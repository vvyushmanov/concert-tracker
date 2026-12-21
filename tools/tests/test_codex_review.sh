#!/usr/bin/env bash
# Tests for tools/codex-review.sh, with a fake `codex` on PATH (no network, no login).
#
# Run: bash tools/tests/test_codex_review.sh
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
REVIEW="$ROOT/tools/codex-review.sh"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

# Fake codex: records its arguments and what the checkout it runs in looks like,
# prints a review, exits with $FAKE_CODEX_EXIT.
mkdir -p "$TMP/bin"
cat >"$TMP/bin/codex" <<'EOF'
#!/usr/bin/env bash
[[ "$1" == "--version" ]] && { echo "codex-cli fake"; exit 0; }
model=default effort=default
while [[ "$1" != "review" && $# -gt 0 ]]; do   # global options come before the subcommand
  case "$1" in
    -m) model="$2"; shift 2 ;;
    -c) [[ "$2" == model_reasoning_effort=* ]] && effort="${2#*=}"; shift 2 ;;
    *) shift ;;
  esac
done
echo "$*" >>"$FAKE_CODEX_LOG"
# Like the real CLI (0.179.0): --base and a custom prompt are mutually exclusive.
[[ "$1" == review && "$2" == --base && $# -gt 3 ]] && { echo "error: --base cannot be used with [PROMPT]" >&2; exit 2; }
echo "model=$model effort=$effort" >>"$FAKE_CODEX_MODEL"
echo "head=$(git rev-parse HEAD) dirty=$(git status --porcelain | wc -l | tr -d ' ') top=$(git rev-parse --show-toplevel)" >>"$FAKE_CODEX_SEEN"
echo "progress noise" >&2
echo "FAKE REVIEW: 1 finding"
exit "${FAKE_CODEX_EXIT:-0}"
EOF
chmod +x "$TMP/bin/codex"
export PATH="$TMP/bin:$PATH" FAKE_CODEX_LOG="$TMP/codex.log" FAKE_CODEX_SEEN="$TMP/seen.log" FAKE_CODEX_MODEL="$TMP/model.log"
unset CODEX_REVIEW_MODEL CODEX_REVIEW_EFFORT

REPO="$TMP/repo"
git init -q -b main "$REPO"
gc() { git -C "$REPO" -c user.name=t -c user.email=t@t commit -q --allow-empty -m "$1"; }
gc base
git -C "$REPO" switch -q -c feat
gc one
gc two
REVIEWS="$(git -C "$REPO" rev-parse --path-format=absolute --git-common-dir)/codex-reviews"
MB="$(git -C "$REPO" merge-base main feat)"

pass=0 fail=0
ok()  { pass=$((pass + 1)); echo "  ok   $1"; }
bad() { fail=$((fail + 1)); echo "  FAIL $1"; }
run() { (cd "$REPO" && "$REVIEW" "$@") >"$TMP/out" 2>"$TMP/err"; echo $?; }
calls() { grep -c '^review' "$FAKE_CODEX_LOG" 2>/dev/null || echo 0; }

echo "codex-review:"
head1="$(git -C "$REPO" rev-parse HEAD)"
echo "uncommitted" >"$REPO/dirty.txt"     # must not leak into the review
rc="$(run --base main)"
[[ "$rc" == 0 && -f "$REVIEWS/${head1}_${MB}.md" ]] && ok "first review writes a marker for HEAD + merge base" || bad "first review (rc=$rc; $(cat "$TMP/err"))"
grep -q "^review --base $MB" "$FAKE_CODEX_LOG" && ok "first review diffs against the merge base" || bad "base arg: $(cat "$FAKE_CODEX_LOG")"
grep -q 'FAKE REVIEW' "$REVIEWS/${head1}_${MB}.md" && ok "marker holds the review text" || bad "marker content"
[[ "$(tail -n1 "$FAKE_CODEX_MODEL")" == "model=gpt-6.3-astra effort=high" ]] && ok "a full review uses the strong model at high effort" || bad "full model: $(tail -n1 "$FAKE_CODEX_MODEL")"
grep -q '^- model: gpt-6.3-astra (effort high)' "$REVIEWS/${head1}_${MB}.md" && ok "the marker records model and effort" || bad "marker model: $(head -9 "$REVIEWS/${head1}_${MB}.md")"
grep -q 'FAKE REVIEW' "$TMP/out" && ok "review is printed" || bad "stdout: $(cat "$TMP/out")"
seen="$(tail -n1 "$FAKE_CODEX_SEEN")"
[[ "$seen" == "head=$head1 dirty=0 "* ]] && ok "codex sees exactly the committed HEAD, no local changes" || bad "seen: $seen"
[[ "$seen" != *"top=$REPO" ]] && ok "codex runs outside the user's checkout" || bad "ran in the checkout: $seen"
[[ "$(git -C "$REPO" worktree list | wc -l)" == 1 ]] && ok "temporary worktree is removed" || bad "worktrees left: $(git -C "$REPO" worktree list)"
rm "$REPO/dirty.txt"

n="$(calls)"; rc="$(run --base main)"
[[ "$rc" == 0 && "$(calls)" == "$n" ]] && ok "already reviewed HEAD is not re-run" || bad "re-run (rc=$rc)"

# Reviewing against a stacked parent covers less than main..HEAD: not reusable for main.
rm -f "$REVIEWS"/*
n="$(calls)"; rc="$(run --base feat~1)"
[[ "$rc" == 0 && "$(calls)" == $((n + 1)) ]] && ok "review against a stacked parent runs" || bad "parent review (rc=$rc)"
n="$(calls)"; rc="$(run --base main)"
last_review="$(grep '^review' "$FAKE_CODEX_LOG" | tail -n1)"
[[ "$rc" == 0 && "$(calls)" == $((n + 1)) && "$last_review" == "review --base $MB"* ]] \
  && ok "then a review against main is a full one, not the cached parent review" || bad "stacked reuse: rc=$rc $last_review"

gc three
head2="$(git -C "$REPO" rev-parse HEAD)"
rc="$(run --base main)"
[[ "$rc" == 0 && -f "$REVIEWS/${head2}_${MB}.md" ]] && ok "follow-up commit gets its own marker" || bad "follow-up (rc=$rc)"
last_review="$(grep '^review' "$FAKE_CODEX_LOG" | tail -n1)"
[[ "$last_review" == "review --base $head1"* ]] && ok "follow-up reviews only the new commits" || bad "incremental base: $last_review"
[[ "$(tail -n1 "$FAKE_CODEX_MODEL")" == "model=gpt-6.2-sol effort=medium" ]] && ok "a follow-up uses the fast model at medium effort" || bad "follow-up model: $(tail -n1 "$FAKE_CODEX_MODEL")"

# Arguments the script doesn't know are refused before Codex runs: an option could change
# the model or effort behind the marker, and `codex review --base` takes no prompt.
rm "$REVIEWS/${head2}_${MB}.md"
n="$(calls)"
rc="$(run --base main -c model_reasoning_effort=low)"
[[ "$rc" != 0 && "$(calls)" == "$n" && ! -f "$REVIEWS/${head2}_${MB}.md" ]] \
  && ok "an unknown option is refused before Codex runs" || bad "unknown option (rc=$rc, calls $n -> $(calls))"
rc="$(run --base main focus on the parser edge cases)"
[[ "$rc" != 0 && "$(calls)" == "$n" && ! -f "$REVIEWS/${head2}_${MB}.md" ]] \
  && ok "review instructions are refused before Codex runs" || bad "instructions (rc=$rc, calls $n -> $(calls))"

# CODEX_REVIEW_MODEL / CODEX_REVIEW_EFFORT override both kinds of round.
rm -f "$REVIEWS/${head2}_${MB}.md"
rc="$(CODEX_REVIEW_MODEL=gpt-6.2-astra CODEX_REVIEW_EFFORT=xhigh run --base main)"
[[ "$rc" == 0 && "$(tail -n1 "$FAKE_CODEX_MODEL")" == "model=gpt-6.2-astra effort=xhigh" ]] \
  && ok "model and effort can be overridden" || bad "override (rc=$rc): $(tail -n1 "$FAKE_CODEX_MODEL")"

# Without --base: the base gh pr create would use.
git -C "$REPO" branch stackbase "$head1"
git -C "$REPO" config branch.feat.gh-merge-base stackbase
rc="$(run)"
[[ "$rc" == 0 && -f "$REVIEWS/${head2}_${head1}.md" ]] && ok "no --base: the branch's gh-merge-base" || bad "gh-merge-base (rc=$rc; $(cat "$TMP/err"))"
git -C "$REPO" config --unset branch.feat.gh-merge-base
n="$(calls)"; rc="$(run)"
[[ "$rc" == 0 && "$(calls)" == "$n" ]] && grep -q "against ${MB:0:7}" "$TMP/out" \
  && ok "no --base and no gh-merge-base: the default branch" || bad "default base (rc=$rc; $(cat "$TMP/out"))"

# Round limit: rounds 1 and 2 against main ran (head1, head2). With a limit of 2 the next
# commit is not sent to Codex; the marker records it as unreviewed.
gc five
head4="$(git -C "$REPO" rev-parse HEAD)"
n="$(calls)"; rc="$(CODEX_REVIEW_MAX_ROUNDS=2 run --base main)"
[[ "$rc" == 0 && "$(calls)" == "$n" ]] && grep -q 'round limit' "$REVIEWS/${head4}_${MB}.md" \
  && ok "past the round limit: no Codex call, a marker that says so" || bad "limit (rc=$rc; calls $n -> $(calls))"
grep -q "${head4:0:7} five" "$REVIEWS/${head4}_${MB}.md" && ok "the limit marker lists the unreviewed commits" || bad "limit list: $(cat "$REVIEWS/${head4}_${MB}.md")"
grep -qi 'round limit' "$TMP/out" && ok "the limit is printed" || bad "limit output: $(cat "$TMP/out")"
n="$(calls)"; rc="$(CODEX_REVIEW_MAX_ROUNDS=2 run --base main --force)"
last_review="$(grep '^review' "$FAKE_CODEX_LOG" | tail -n1)"
[[ "$rc" == 0 && "$(calls)" == $((n + 1)) && "$last_review" == "review --base $head2"* ]] \
  && ok "--force runs one more round, from the last real review" || bad "force (rc=$rc; $last_review)"
grep -q '^- round: 3' "$REVIEWS/${head4}_${MB}.md" && ok "markers record the round number" || bad "round: $(head -8 "$REVIEWS/${head4}_${MB}.md")"

gc four
head3="$(git -C "$REPO" rev-parse HEAD)"
rc="$(CODEX_REVIEW_MAX_ROUNDS=9 FAKE_CODEX_EXIT=1 run --base main)"
[[ "$rc" != 0 && ! -f "$REVIEWS/${head3}_${MB}.md" ]] && ok "failed review leaves no marker" || bad "failure path (rc=$rc)"
[[ "$(git -C "$REPO" worktree list | wc -l)" == 1 ]] && ok "temporary worktree is removed after a failure too" || bad "worktrees left after failure"

git -C "$REPO" switch -q main
rc="$(run --base main)"
[[ "$rc" != 0 ]] && grep -qi 'nothing to review' "$TMP/err" && ok "no commits vs base is an error" || bad "empty range (rc=$rc; $(cat "$TMP/err"))"

echo "passed $pass, failed $fail"
[[ $fail -eq 0 ]]
