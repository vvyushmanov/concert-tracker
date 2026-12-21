#!/usr/bin/env bash
# Tests for .claude/hooks/codex-pr-gate.sh (the PreToolUse hook that blocks
# `gh pr create` until Codex has reviewed the exact commit being proposed,
# against the base the PR targets).
#
# Run: bash tools/tests/test_codex_pr_gate.sh
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
GATE="$ROOT/.claude/hooks/codex-pr-gate.sh"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

# A throwaway repo: main <- feat (current checkout, 2 commits), `parent` = feat~1
# (a stacked-PR base), plus an unreviewed side branch.
REPO="$TMP/repo"
git init -q -b main "$REPO"
gc() { git -C "$REPO" -c user.name=t -c user.email=t@t commit -q --allow-empty -m "$1"; }
gc base
git -C "$REPO" branch side
git -C "$REPO" switch -q -c feat
gc one
git -C "$REPO" branch parent
gc two
SHA="$(git -C "$REPO" rev-parse HEAD)"
PARENT="$(git -C "$REPO" rev-parse parent)"
MB="$(git -C "$REPO" merge-base main HEAD)"
git -C "$REPO" switch -q side && gc side-work && git -C "$REPO" switch -q feat
SIDE="$(git -C "$REPO" rev-parse side)"
REVIEWS="$(git -C "$REPO" rev-parse --path-format=absolute --git-common-dir)/codex-reviews"
mkdir -p "$REVIEWS"

pass=0 fail=0
# run_gate <cwd> <command>: feeds the hook the JSON Claude Code would send.
run_gate() {
  jq -n --arg cwd "$1" --arg cmd "$2" \
    '{hook_event_name:"PreToolUse", tool_name:"Bash", cwd:$cwd, tool_input:{command:$cmd}}' \
    | "$GATE" >"$TMP/out" 2>"$TMP/err"
  echo $?
}
check() { # check <name> <expected-exit> <actual-exit> [stderr-substring]
  local name="$1" want="$2" got="$3" needle="${4:-}"
  if [[ "$got" == "$want" ]] && { [[ -z "$needle" ]] || grep -qF -- "$needle" "$TMP/err"; }; then
    pass=$((pass + 1)); echo "  ok   $name"
  else
    fail=$((fail + 1)); echo "  FAIL $name (exit $got, want $want; stderr: $(head -c 300 "$TMP/err"))"
  fi
}

echo "codex-pr-gate:"
check "unrelated command passes"            0 "$(run_gate "$REPO" 'git status')"
check "string mention is not a PR create"   0 "$(run_gate "$REPO" 'echo "gh pr create"')"
check "gh pr view passes"                   0 "$(run_gate "$REPO" 'gh pr view 12')"
check "pr create without review is blocked" 2 "$(run_gate "$REPO" 'gh pr create --fill')" "${SHA:0:7}"
check "block message says how to review"    2 "$(run_gate "$REPO" 'gh pr create --fill')" "tools/codex-review.sh"
check "chained after cd is blocked"         2 "$(run_gate "$REPO" "cd $REPO && gh pr create -t x -b y")"
check "env-prefixed is blocked"             2 "$(run_gate "$REPO" 'GH_PROMPT_DISABLED=1 gh pr create --fill')"
check "piped body is blocked"               2 "$(run_gate "$REPO" 'cat body.md | gh pr create --body-file -')"
check "outside a git repo passes"           0 "$(run_gate "$TMP" 'gh pr create --fill')"

# A review of HEAD against a stacked parent covers parent..HEAD only, not main..HEAD.
echo r >"$REVIEWS/${SHA}_${PARENT}.md"
check "review against another base is not enough" 2 "$(run_gate "$REPO" 'gh pr create --fill')"

echo r >"$REVIEWS/${SHA}_${MB}.md"
check "reviewed HEAD passes"                0 "$(run_gate "$REPO" 'gh pr create --fill')"
check "explicit --base main passes"         0 "$(run_gate "$REPO" 'gh pr create --base main --fill')"
check "explicit -B parent uses that range"  0 "$(run_gate "$REPO" 'gh pr create -B parent --fill')"
rm "$REVIEWS/${SHA}_${PARENT}.md"
check "-B parent without its review is blocked" 2 "$(run_gate "$REPO" 'gh pr create -B parent --fill')" "--base parent"

# --head picks the branch to check, not the current checkout.
check "--head of an unreviewed branch is blocked" 2 "$(run_gate "$REPO" 'gh pr create --head side --fill')" "${SIDE:0:7}"
check "--head=owner:branch is resolved"     0 "$(run_gate "$REPO" 'gh pr create --head=someone:feat --fill')"
check "unknown --head is blocked"           2 "$(run_gate "$REPO" 'gh pr create -H nope --fill')" "nope"
git -C "$REPO" switch -q side
check "reviewed --head passes from another checkout" 0 "$(run_gate "$REPO" 'gh pr create -H feat --fill')"
git -C "$REPO" switch -q feat

gc fix
check "new commit after review is blocked"  2 "$(run_gate "$REPO" 'gh pr create --fill')"

echo "passed $pass, failed $fail"
[[ $fail -eq 0 ]]
