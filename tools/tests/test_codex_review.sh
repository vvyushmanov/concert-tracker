#!/usr/bin/env bash
# Tests for tools/codex-review.sh, with a fake `codex` and `claude` on PATH (no network,
# no login).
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
echo "$(git diff --name-only "$3" HEAD | tr '\n' ' ')" >>"$FAKE_CODEX_FILES"
echo "head=$(git rev-parse HEAD) dirty=$(git status --porcelain | wc -l | tr -d ' ') top=$(git rev-parse --show-toplevel)" >>"$FAKE_CODEX_SEEN"
echo "progress noise" >&2
[[ -n "${FAKE_CODEX_ERROR:-}" ]] && echo "ERROR: $FAKE_CODEX_ERROR" >&2
[[ -n "${FAKE_CODEX_SILENT:-}" ]] || echo "FAKE REVIEW: 1 finding"
exit "${FAKE_CODEX_EXIT:-0}"
EOF

# Fake claude: records its arguments, its prompt, the checkout and the variables that must
# not reach it. $FAKE_CLAUDE picks the answer: ok (default), halfway, error, garbage.
cat >"$TMP/bin/claude" <<'EOF'
#!/usr/bin/env bash
[[ "$1" == "--version" ]] && { echo "claude fake"; exit 0; }
echo "$*" >>"$FAKE_CLAUDE_LOG"
cat >"$FAKE_CLAUDE_PROMPT"
echo "head=$(git rev-parse HEAD) dirty=$(git status --porcelain | wc -l | tr -d ' ') key=${ANTHROPIC_API_KEY:-} session=${CLAUDECODE:-}" >>"$FAKE_CLAUDE_SEEN"
case "${FAKE_CLAUDE:-ok}" in
  ok)      echo '{"is_error": false, "result": "- [P1] Fake finding: a.py:1\n\nREVIEW COMPLETE: 1 finding(s)"}' ;;
  halfway) echo '{"is_error": false, "result": "Let me look at the callers first."}' ;;
  error)   echo '{"is_error": true, "subtype": "success", "result": "usage limit reached"}'; exit 1 ;;
  garbage) echo 'not json' ;;
esac
EOF
chmod +x "$TMP/bin/codex" "$TMP/bin/claude"
export FAKE_CLAUDE_LOG="$TMP/claude.log" FAKE_CLAUDE_SEEN="$TMP/claude-seen.log" FAKE_CLAUDE_PROMPT="$TMP/claude-prompt.txt"
export PATH="$TMP/bin:$PATH" FAKE_CODEX_LOG="$TMP/codex.log" FAKE_CODEX_SEEN="$TMP/seen.log" FAKE_CODEX_MODEL="$TMP/model.log" FAKE_CODEX_FILES="$TMP/files.log"
unset CODEX_REVIEW_MODEL CODEX_REVIEW_EFFORT CODEX_REVIEW_REVIEWER CODEX_REVIEW_MAX_ROUNDS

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
claude_calls() { if [[ -f "$FAKE_CLAUDE_LOG" ]]; then wc -l <"$FAKE_CLAUDE_LOG" | tr -d ' '; else echo 0; fi; }

echo "codex-review:"
head1="$(git -C "$REPO" rev-parse HEAD)"
echo "uncommitted" >"$REPO/dirty.txt"     # must not leak into the review
rc="$(run --base main)"
[[ "$rc" == 0 && -f "$REVIEWS/${head1}_${MB}.md" ]] && ok "first review writes a marker for HEAD + merge base" || bad "first review (rc=$rc; $(cat "$TMP/err"))"
grep -q "^review --base $MB" "$FAKE_CODEX_LOG" && ok "first review diffs against the merge base" || bad "base arg: $(cat "$FAKE_CODEX_LOG")"
grep -q 'FAKE REVIEW' "$REVIEWS/${head1}_${MB}.md" && ok "marker holds the review text" || bad "marker content"
[[ "$(tail -n1 "$FAKE_CODEX_MODEL")" == "model=gpt-6.3-astra effort=high" ]] && ok "a full review uses the strong model at high effort" || bad "full model: $(tail -n1 "$FAKE_CODEX_MODEL")"
grep -q '^- model: gpt-6.3-astra (effort high)' "$REVIEWS/${head1}_${MB}.md" && ok "the marker records model and effort" || bad "marker model: $(head -9 "$REVIEWS/${head1}_${MB}.md")"
grep -q '^- reviewer: codex$' "$REVIEWS/${head1}_${MB}.md" && [[ "$(claude_calls)" == 0 ]] && ok "Codex works: it is the reviewer, Claude isn't called" || bad "reviewer: $(head -9 "$REVIEWS/${head1}_${MB}.md")"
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

# The base moves on and is merged in: the count goes on, and only the branch's own changes are reviewed.
put() { printf '%s\n' "$2" >"$REPO/$1"; git -C "$REPO" add "$1"; gc "$1"; }
on_main() { git -C "$REPO" switch -q main; put "$@"; git -C "$REPO" switch -q moved; }
git -C "$REPO" switch -q -c moved main
export CODEX_REVIEW_MAX_ROUNDS=3
put ours.txt 1
run --base main >/dev/null
on_main theirs.txt 1
git -C "$REPO" -c user.name=t -c user.email=t@t merge -q --no-edit main
put fix.txt 1
moved1="$(git -C "$REPO" rev-parse HEAD)"
n="$(calls)"; rc="$(run --base main)"
marker_moved="$REVIEWS/${moved1}_$(git -C "$REPO" rev-parse main).md"
[[ "$rc" == 0 && "$(calls)" == $((n + 1)) && "$(tail -n1 "$FAKE_CODEX_FILES")" == "fix.txt " ]] \
  && ok "after the base was merged in, only the branch's new changes are reviewed" || bad "moved base (rc=$rc): $(tail -n1 "$FAKE_CODEX_FILES")"
grep -q '^- round: 2 of 3' "$marker_moved" && ok "...and it is the next round, not the first" || bad "moved round: $(head -8 "$marker_moved")"
on_main theirs.txt 3
git -C "$REPO" -c user.name=t -c user.email=t@t merge -q --no-edit main
n="$(calls)"; rc="$(run --base main)"
[[ "$rc" == 0 && "$(calls)" == "$n" && -f "$REVIEWS/$(git -C "$REPO" rev-parse HEAD)_$(git -C "$REPO" rev-parse main).md" ]] && grep -q '^- nothing new' "$TMP/out" \
  && ok "only the base merged in: a marker, no reviewer and no round" || bad "clean merge (rc=$rc; calls $n -> $(calls)): $(cat "$TMP/out")"
on_main ours.txt 2
git -C "$REPO" -c user.name=t -c user.email=t@t merge -q --no-edit main >/dev/null 2>&1
put ours.txt 3
rc="$(run --base main)"
[[ "$rc" == 0 && "$(tail -n1 "$FAKE_CODEX_FILES")" == "ours.txt " ]] && ok "how a conflict was resolved is reviewed" || bad "conflict (rc=$rc): $(tail -n1 "$FAKE_CODEX_FILES")"
on_main theirs.txt 2
git -C "$REPO" -c user.name=t -c user.email=t@t merge -q --no-edit main
put last.txt 1
n="$(calls)"; rc="$(run --base main)"
[[ "$rc" == 0 && "$(calls)" == "$n" ]] && grep -q 'round limit reached' "$TMP/err" && grep -q ' last.txt$' "$TMP/out" && ! grep -q ' theirs.txt$' "$TMP/out" \
  && ok "merging the base in doesn't get around the limit, and its commits aren't listed" || bad "limit after a merge (rc=$rc): $(cat "$TMP/out")"
# A branch started from this one, which had its three rounds, has its own, and begins where they ended.
git -C "$REPO" switch -q -c child HEAD~1
put child.txt 1
n="$(calls)"; rc="$(run --base main)"
[[ "$rc" == 0 && "$(calls)" == $((n + 1)) && "$(tail -n1 "$FAKE_CODEX_FILES")" == "child.txt " && "$(tail -n1 "$FAKE_CODEX_MODEL")" == "model=gpt-6.3-astra effort=high" ]] \
  && grep -q '^- round: 1 of 3' "$REVIEWS/$(git -C "$REPO" rev-parse HEAD)_$(git -C "$REPO" rev-parse main).md" \
  && ok "a branch on top of a reviewed one starts with round 1, a full review of its own commits" || bad "child (rc=$rc; calls $n -> $(calls)): $(tail -n1 "$FAKE_CODEX_FILES")"

# Kept a file that main deleted: a conflict that leaves no trace in the merged files.
git -C "$REPO" switch -q -c kept main
put kept.txt 1
git -C "$REPO" switch -q main
git -C "$REPO" merge -q --ff-only kept
git -C "$REPO" switch -q kept
put kept.txt 2
run --base main >/dev/null
git -C "$REPO" switch -q main
git -C "$REPO" rm -q kept.txt
gc "delete kept.txt"
git -C "$REPO" switch -q --detach kept
git -C "$REPO" -c user.name=t -c user.email=t@t merge -q --no-edit main >/dev/null 2>&1
git -C "$REPO" add kept.txt
gc "keep it"
n="$(calls)"; rc="$(run --base main)"
kept_marker="$REVIEWS/$(git -C "$REPO" rev-parse HEAD)_$(git -C "$REPO" rev-parse main).md"
[[ "$rc" == 0 && "$(calls)" == $((n + 1)) && "$(tail -n1 "$FAKE_CODEX_FILES")" == "kept.txt " ]] && ok "a deleted file that was kept is reviewed" || bad "modify/delete (rc=$rc; calls $n -> $(calls)): $(tail -n1 "$FAKE_CODEX_FILES")"
grep -q '^- round: 2 of 3' "$kept_marker" && ok "a detached HEAD goes on with the count" || bad "detached: $(head -8 "$kept_marker")"
git -C "$REPO" switch -q feat
git -C "$REPO" branch -q -f main "$MB"

gc four
head3="$(git -C "$REPO" rev-parse HEAD)"
marker3="$REVIEWS/${head3}_${MB}.md"
export CODEX_REVIEW_MAX_ROUNDS=9
rc="$(CODEX_REVIEW_REVIEWER=codex FAKE_CODEX_EXIT=1 run --base main)"
[[ "$rc" != 0 && ! -f "$marker3" && "$(claude_calls)" == 0 ]] && ok "REVIEWER=codex: a failed review leaves no marker and doesn't fall back" || bad "failure path (rc=$rc)"
[[ "$(git -C "$REPO" worktree list | wc -l)" == 1 ]] && ok "temporary worktree is removed after a failure too" || bad "worktrees left after failure"

# Codex unavailable: Claude Opus reviews instead. A review that didn't finish is no review.
for answer in halfway error garbage; do
  rc="$(FAKE_CODEX_EXIT=1 FAKE_CLAUDE=$answer run --base main)"
  [[ "$rc" != 0 && ! -f "$marker3" ]] && ok "both reviewers fail ($answer): no marker" || bad "fallback $answer (rc=$rc)"
  grep -q 'progress noise' "$TMP/err" && grep -q '^opus review failed' "$TMP/err" && ok "...and both logs are shown" || bad "logs $answer: $(cat "$TMP/err")"
done
rc="$(ANTHROPIC_API_KEY=sk-test CLAUDECODE=1 FAKE_CODEX_EXIT=1 FAKE_CODEX_ERROR="You've hit your usage limit." run --base main)"
[[ "$rc" == 0 && -f "$marker3" ]] && grep -q 'Fake finding' "$marker3" && ok "Codex at its limit: Opus reviews and the marker is written" || bad "fallback (rc=$rc; $(cat "$TMP/err"))"
grep -q "^- reviewer: opus (codex failed (exit 1): ERROR: You've hit your usage limit.)" "$marker3" && grep -q '^- model: claude-opus-5-6 (effort xhigh)' "$marker3" \
  && ok "the marker says who reviewed and why" || bad "fallback marker: $(head -12 "$marker3")"
[[ "$(tail -n1 "$FAKE_CLAUDE_LOG")" == *"--model claude-opus-5-6 --effort xhigh"*"--safe-mode --restricted"* ]] && ok "Opus runs at xhigh with no customizations" || bad "claude args: $(tail -n1 "$FAKE_CLAUDE_LOG")"
[[ "$(tail -n1 "$FAKE_CLAUDE_LOG")" == *"--permission-mode dontAsk"* && "$(tail -n1 "$FAKE_CLAUDE_LOG")" != *allowed* ]] && ok "Opus gets no Bash allow rules (git options can write files)" || bad "allow rules: $(tail -n1 "$FAKE_CLAUDE_LOG")"
[[ "$(tail -n1 "$FAKE_CLAUDE_SEEN")" == "head=$head3 dirty=0 key= session=" ]] && ok "Opus sees the committed HEAD, no API key and no parent session" || bad "claude saw: $(tail -n1 "$FAKE_CLAUDE_SEEN")"
grep -q "git diff $head4 $head3" "$FAKE_CLAUDE_PROMPT" && ok "the prompt names the range since the last round" || bad "prompt: $(head -5 "$FAKE_CLAUDE_PROMPT")"

# An Opus round counts like a Codex one: the next review starts after it.
gc six
head6="$(git -C "$REPO" rev-parse HEAD)"
rc="$(run --base main)"
[[ "$rc" == 0 && "$(grep '^review' "$FAKE_CODEX_LOG" | tail -n1)" == "review --base $head3"* ]] && ok "Codex picks up after an Opus round" || bad "after opus (rc=$rc)"
rm "$REVIEWS/${head6}_${MB}.md"
rc="$(FAKE_CODEX_SILENT=1 run --base main)"
[[ "$rc" == 0 ]] && grep -q '^- reviewer: opus (codex returned no review (exit 0))' "$REVIEWS/${head6}_${MB}.md" && ok "an empty Codex answer is a failure, not a clean review" || bad "silent codex (rc=$rc)"
rm "$REVIEWS/${head6}_${MB}.md"
n="$(calls)"; rc="$(CODEX_REVIEW_REVIEWER=opus run --base main)"
[[ "$rc" == 0 && "$(calls)" == "$n" ]] && ok "REVIEWER=opus skips Codex" || bad "reviewer=opus (rc=$rc)"
rm "$REVIEWS/${head6}_${MB}.md"
mkdir "$TMP/nocodex" && for t in git bash env python3 grep sed tail head cut cat mktemp rm mkdir mv date dirname tr wc; do ln -s "$(command -v "$t")" "$TMP/nocodex/$t"; done
ln -s "$TMP/bin/claude" "$TMP/nocodex/claude"
rc="$(PATH="$TMP/nocodex" run --base main)"
[[ "$rc" == 0 ]] && grep -q '^- reviewer: opus (codex CLI not found)' "$REVIEWS/${head6}_${MB}.md" && ok "no codex CLI: Opus reviews" || bad "no codex (rc=$rc; $(cat "$TMP/err"))"
rc="$(CODEX_REVIEW_REVIEWER=gpt run --base main)"
[[ "$rc" == 2 ]] && ok "an unknown reviewer is refused" || bad "unknown reviewer (rc=$rc)"
unset CODEX_REVIEW_MAX_ROUNDS

git -C "$REPO" switch -q main
rc="$(run --base main)"
[[ "$rc" != 0 ]] && grep -qi 'nothing to review' "$TMP/err" && ok "no commits vs base is an error" || bad "empty range (rc=$rc; $(cat "$TMP/err"))"

echo "passed $pass, failed $fail"
[[ $fail -eq 0 ]]
