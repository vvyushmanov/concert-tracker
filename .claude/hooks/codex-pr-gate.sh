#!/usr/bin/env bash
# PreToolUse hook: no `gh pr create` until Codex has reviewed the exact commit.
#
# Why: Codex (a different model family) gives an independent second opinion on
# every change before it becomes a PR. This hook makes that a hard rule for
# Claude Code, like a required status check, but local and before the PR exists.
#
# How it decides:
#   1. Claude Code sends the pending Bash call as JSON on stdin. settings.json
#      already filters on `Bash(gh pr create*)`; this script re-checks so a
#      mention inside a string (`echo "gh pr create"`) doesn't count.
#   2. A review run by tools/codex-review.sh leaves a marker named after the
#      reviewed commit: <git-common-dir>/codex-reviews/<sha>.md. The marker sits
#      in the shared .git dir, so every worktree sees it and nothing is committed.
#   3. Marker for HEAD present -> allow (exit 0). Missing -> block (exit 2);
#      Claude Code shows our stderr to Claude as the reason.
#
# A new commit after the review needs a new marker. tools/codex-review.sh then
# reviews only what changed since the last reviewed commit.
set -uo pipefail

# settings.json only runs this hook for `gh pr create` calls, so failing closed here
# blocks nothing else.
if ! command -v jq >/dev/null; then
  echo "Blocked: codex-pr-gate needs jq to read the hook input (apt install jq)." >&2
  exit 2
fi

input="$(cat)"
cmd="$(jq -r '.tool_input.command // ""' <<<"$input")"
cwd="$(jq -r '.cwd // ""' <<<"$input")"
[[ -n "$cwd" && -d "$cwd" ]] || cwd="$PWD"

# Split the command line into simple commands (on && || ; | and newlines), drop
# leading VAR=value assignments, and look for one that *starts* with gh pr create.
is_pr_create=0
while IFS= read -r seg; do
  seg="$(sed -E 's/^[[:space:]]+//; :a; s/^[A-Za-z_][A-Za-z0-9_]*=("[^"]*"|'"'"'[^'"'"']*'"'"'|[^[:space:]]*)[[:space:]]+//; ta' <<<"$seg")"
  if [[ "$seg" =~ ^gh[[:space:]]+pr[[:space:]]+create([[:space:]]|$) ]]; then
    is_pr_create=1
    break
  fi
done < <(sed -E 's/(&&|\|\||;|\|)/\n/g' <<<"$cmd")
[[ $is_pr_create -eq 1 ]] || exit 0

# Not in a git repo: nothing to check (gh will fail on its own).
sha="$(git -C "$cwd" rev-parse HEAD 2>/dev/null)" || exit 0
common="$(git -C "$cwd" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)" || exit 0
marker="$common/codex-reviews/$sha.md"

[[ -f "$marker" ]] && exit 0

cat >&2 <<EOF
Blocked: Codex has not reviewed HEAD ${sha:0:7} yet (no $marker).
Run the review first (takes a few minutes, run it in the background):
  tools/codex-review.sh            # diff vs origin/main, or only the new commits since the last review
  tools/codex-review.sh --base REF # another base branch
Then go through every finding: fix it, or say why not. Put a short
"Codex review" section in the PR body (findings / fixed / declined + why), then retry.
EOF
exit 2
