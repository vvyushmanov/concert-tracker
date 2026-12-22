#!/usr/bin/env bash
# Tests for .claude/hooks/codex-pr-gate.py (the PreToolUse hook that blocks
# `gh pr create` until Codex has reviewed exactly the range the PR proposes).
# `origin` is a local bare repo, so nothing touches the network.
#
# Run: bash tools/tests/test_codex_pr_gate.sh
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
GATE="$ROOT/.claude/hooks/codex-pr-gate.py"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

# origin (bare) <- REPO. Branches: main <- feat (2 commits, checked out),
# parent = feat~1 (a stacked-PR base), side (unreviewed), all pushed.
git init -q --bare -b main "$TMP/origin.git"
REPO="$TMP/repo"
git init -q -b main "$REPO"
git -C "$REPO" remote add origin "$TMP/origin.git"
gc() { git -C "$1" -c user.name=t -c user.email=t@t commit -q --allow-empty -m "$2"; }
gc "$REPO" base
git -C "$REPO" branch side
git -C "$REPO" switch -q -c feat
gc "$REPO" one
git -C "$REPO" branch parent
gc "$REPO" two
git -C "$REPO" switch -q side && gc "$REPO" side-work && git -C "$REPO" switch -q feat
git -C "$REPO" push -q origin main feat parent side 2>/dev/null
git -C "$REPO" fetch -q origin
SHA="$(git -C "$REPO" rev-parse HEAD)"
PARENT="$(git -C "$REPO" rev-parse parent)"
SIDE="$(git -C "$REPO" rev-parse side)"
MB="$(git -C "$REPO" merge-base main HEAD)"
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
check "on its own line is blocked"          2 "$(run_gate "$REPO" $'git status\ngh pr create --fill')"
check "inside \$(...) is blocked"            2 "$(run_gate "$REPO" 'url=$(gh pr create --fill)')"
check "inside bash -c is blocked"           2 "$(run_gate "$REPO" "bash -lc 'gh pr create --fill'")"
check "behind a wrapper is blocked"         2 "$(run_gate "$REPO" 'timeout 60 gh pr create --fill')"
check "after cd out of the repo passes"     0 "$(run_gate "$REPO" "cd $TMP && gh pr create --fill")"
check "after a computed cd is blocked"      2 "$(run_gate "$REPO" 'cd "$(mktemp -d)" && gh pr create --fill')" "cd"
check "--repo is blocked"                   2 "$(run_gate "$REPO" 'gh pr create -R other/repo --fill')" "--repo"
check "a computed --head is blocked"        2 "$(run_gate "$REPO" 'gh pr create --head "$(git branch --show-current)"')" "literal"
check "env-prefixed is blocked"             2 "$(run_gate "$REPO" 'GH_PROMPT_DISABLED=1 gh pr create --fill')"
check "piped body is blocked"               2 "$(run_gate "$REPO" 'cat body.md | gh pr create --body-file -')"
check "unparseable quoting is blocked"      2 "$(run_gate "$REPO" 'gh pr create --body "unterminated')" "--body-file"
check "outside a git repo passes"           0 "$(run_gate "$TMP" 'gh pr create --fill')"

# A review of HEAD against a stacked parent covers parent..HEAD only, not main..HEAD.
echo r >"$REVIEWS/${SHA}_${PARENT}.md"
check "review against another base is not enough" 2 "$(run_gate "$REPO" 'gh pr create --fill')"

echo r >"$REVIEWS/${SHA}_${MB}.md"
check "reviewed HEAD passes"                0 "$(run_gate "$REPO" 'gh pr create --fill')"
check "explicit --base main passes"         0 "$(run_gate "$REPO" 'gh pr create --base main --fill')"
check "--base=main passes"                  0 "$(run_gate "$REPO" 'gh pr create --base=main --fill')"
# Declined (see the gate's Scope note): a branch switch earlier in the same line. These still hold:
check "push before an implicit head passes"   0 "$(run_gate "$REPO" 'git push -u origin HEAD && gh pr create --fill')"
check "body from \$(cat) with an implicit head passes" 0 "$(run_gate "$REPO" $'gh pr create --title t --body "$(cat <<\'EOF\'\nhi\nEOF\n)"')"
check "explicit head after a switch is checked" 2 "$(run_gate "$REPO" 'git switch side && gh pr create -H side --fill')" "${SIDE:0:7}"
# gh flags before the subcommand, and the `new` alias.
check "gh -R before pr create is blocked"     2 "$(run_gate "$REPO" 'gh -R other/repo pr create --head side --fill')" "--repo"
check "gh --repo= before pr create is blocked" 2 "$(run_gate "$REPO" 'gh --repo=other/repo pr create --fill')" "--repo"
check "gh pr new is checked"                  2 "$(run_gate "$REPO" 'gh pr new --head side --fill')" "${SIDE:0:7}"
check "exported GH_REPO is blocked"           2 "$(run_gate "$REPO" 'export GH_REPO=other/repo; gh pr create --fill')" "--repo"
check "a computed gh subcommand is blocked"   2 "$(run_gate "$REPO" 'sub=pr; gh $sub create --fill')"
# Unquoted expansions can split into extra flags; quoted ones are one value.
check "unquoted \$opts in the arguments is blocked" 2 "$(run_gate "$REPO" "opts='--head side'; gh pr create \$opts --fill")" "quote"
check "a quoted computed flag word is blocked" 2 "$(run_gate "$REPO" 'gh pr create "$flag" --fill')"
check "unquoted computed title is blocked"    2 "$(run_gate "$REPO" 'gh pr create --title $t --fill')" "quote"
check "quoted computed body passes"           0 "$(run_gate "$REPO" 'gh pr create --title "$t" --body "$(cat notes.md)"')"
check "quoted --body=\$(...) passes"         0 "$(run_gate "$REPO" 'gh pr create --body="$(cat notes.md)" -t"$t"')"
check "a quoted computed short flag is blocked" 2 "$(run_gate "$REPO" 'gh pr create "-$x" --fill')"
# A failed cd followed by ; leaves the shell where it was.
check "cd to a missing dir is blocked"        2 "$(run_gate "$REPO" 'cd /nonexistent-dir; gh pr create --fill')"
check "explicit -B parent uses that range"  0 "$(run_gate "$REPO" 'gh pr create -B parent --fill')"
git -C "$REPO" config branch.feat.gh-merge-base parent
check "gh-merge-base config picks the base" 0 "$(run_gate "$REPO" 'gh pr create --fill')"
rm "$REVIEWS/${SHA}_${PARENT}.md"
check "gh-merge-base base without its review is blocked" 2 "$(run_gate "$REPO" 'gh pr create --fill')" "parent"
git -C "$REPO" config --unset branch.feat.gh-merge-base
check "-B parent without its review is blocked" 2 "$(run_gate "$REPO" 'gh pr create -B parent --fill')" "--base parent"

# Flag-like text inside quoted values is not a flag; separators inside quotes don't split.
check "--base inside a quoted body is ignored" 0 "$(run_gate "$REPO" 'gh pr create --base main --body "compare --base parent here"')"
check "--base inside a heredoc body is ignored" 0 "$(run_gate "$REPO" $'gh pr create --body "$(cat <<\'EOF\'\nsee -B parent; and --head side\nEOF\n)" --base main')"
check "a ; inside a quoted title does not hide --base" 2 "$(run_gate "$REPO" 'gh pr create --title "a; b" --base parent')" "--base parent"

# --head picks the branch to check, not the current checkout.
check "--head of an unreviewed branch is blocked" 2 "$(run_gate "$REPO" 'gh pr create --head side --fill')" "${SIDE:0:7}"
check "owner:branch heads are blocked"      2 "$(run_gate "$REPO" 'gh pr create --head=someone:feat --fill')" "someone:feat"
check "unknown --head is blocked"           2 "$(run_gate "$REPO" 'gh pr create -H nope --fill')" "nope"
git -C "$REPO" branch local-only
check "unpushed --head is blocked"          2 "$(run_gate "$REPO" 'gh pr create -H local-only --fill')" "push"
git -C "$REPO" switch -q side
check "reviewed --head passes from another checkout" 0 "$(run_gate "$REPO" 'gh pr create -H feat --fill')"
git -C "$REPO" switch -q feat
check "every PR create in a command is checked" 2 "$(run_gate "$REPO" 'gh pr create --fill && gh pr create -H side --fill')" "${SIDE:0:7}"
git -C "$REPO" switch -q --detach HEAD
check "detached HEAD without --head is blocked" 2 "$(run_gate "$REPO" 'gh pr create --fill')" "--head"
git -C "$REPO" switch -q feat

# A local commit after the review: origin still has the reviewed one, but the checkout
# no longer matches what the PR would show.
gc "$REPO" fix
check "unpushed local commits are blocked"  2 "$(run_gate "$REPO" 'gh pr create --fill')" "push"
git -C "$REPO" reset -q --hard "$SHA"

# The PR proposes what is on origin, not the local snapshot of it.
CLONE2="$TMP/clone2"
git clone -q "$TMP/origin.git" "$CLONE2" && git -C "$CLONE2" switch -q feat
gc "$CLONE2" pushed-elsewhere && git -C "$CLONE2" push -q origin feat 2>/dev/null
check "a newer remote tip of the head is blocked" 2 "$(run_gate "$REPO" 'gh pr create -H feat --fill')"

# A reviewed change of the interface also needs a UI test, or a reason in the PR's text.
git -C "$REPO" switch -q -c ui main
mkdir -p "$REPO/concert-tracker/app" "$REPO/concert-tracker/ui-tests"
echo 1 >"$REPO/concert-tracker/app/Row.tsx" && git -C "$REPO" add -A && gc "$REPO" row
git -C "$REPO" push -q origin ui 2>/dev/null
echo r >"$REVIEWS/$(git -C "$REPO" rev-parse HEAD)_${MB}.md"
printf 'Text\n\nNo UI test: only renames a variable.\n' >"$TMP/reason.md"
echo Text >"$TMP/plain.md"
check "an interface change without a UI test is blocked" 2 "$(run_gate "$REPO" "gh pr create -H ui --body-file $TMP/plain.md")" "app/Row.tsx"
check "...also when the text is not known"    2 "$(run_gate "$REPO" 'gh pr create -H ui --fill')" "--body-file"
check "...or computed by the shell"           2 "$(run_gate "$REPO" "gh pr create -H ui --body \"\$(cat $TMP/reason.md)\"")" "--body-file"
check "...with a reason in the body file it passes" 0 "$(run_gate "$REPO" "gh pr create -H ui --body-file $TMP/reason.md")"
check "...with a reason in --body it passes"  0 "$(run_gate "$REPO" "gh pr create -H ui --body 'No UI test: only renames a variable.'")"
echo 1 >"$REPO/concert-tracker/ui-tests/row.spec.ts" && git -C "$REPO" add -A && gc "$REPO" test
git -C "$REPO" push -q origin ui 2>/dev/null
echo r >"$REVIEWS/$(git -C "$REPO" rev-parse HEAD)_${MB}.md"
check "...with a UI test it passes"           0 "$(run_gate "$REPO" "gh pr create -H ui --body-file $TMP/plain.md")"

echo "passed $pass, failed $fail"
[[ $fail -eq 0 ]]
