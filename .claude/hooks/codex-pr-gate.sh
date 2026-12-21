#!/usr/bin/env bash
# PreToolUse hook: no `gh pr create` until Codex has reviewed exactly what the PR proposes.
#
# Why: Codex (a different model family) gives an independent second opinion on
# every change before it becomes a PR. This hook makes that a hard rule for
# Claude Code, like a required status check, but local and before the PR exists.
#
# How it decides:
#   1. Claude Code sends the pending Bash call as JSON on stdin. settings.json
#      already filters on `Bash(gh pr create*)`; this script re-checks so a
#      mention inside a string (`echo "gh pr create"`) doesn't count.
#   2. What the PR proposes is the range merge-base(base, head)..head:
#      head = --head/-H if given (owner:branch ok), else the current checkout;
#      base = --base/-B if given, else the remote's default branch.
#   3. tools/codex-review.sh leaves a marker for each range it reviewed:
#      <git-common-dir>/codex-reviews/<head sha>_<merge-base sha>.md. It sits in
#      the shared .git dir, so every worktree sees it and nothing is committed.
#   4. Marker present -> allow (exit 0). Missing, or the branch can't be resolved
#      -> block (exit 2); Claude Code shows our stderr to Claude as the reason.
#
# A new commit, or a different base (e.g. a stacked PR retargeted to main), needs
# a new review. tools/codex-review.sh then reviews only what isn't covered yet.
set -uo pipefail

block() { echo "Blocked: $*" >&2; exit 2; }

# settings.json only runs this hook for `gh pr create` calls, so failing closed here
# blocks nothing else.
command -v jq >/dev/null || block "codex-pr-gate needs jq to read the hook input (apt install jq)."

input="$(cat)"
cmd="$(jq -r '.tool_input.command // ""' <<<"$input")"
cwd="$(jq -r '.cwd // ""' <<<"$input")"
[[ -n "$cwd" && -d "$cwd" ]] || cwd="$PWD"

# Split the command line into simple commands (on && || ; | and newlines), drop
# leading VAR=value assignments, and find the one that *starts* with gh pr create.
pr=""
while IFS= read -r seg; do
  seg="$(sed -E 's/^[[:space:]]+//; :a; s/^[A-Za-z_][A-Za-z0-9_]*=("[^"]*"|'"'"'[^'"'"']*'"'"'|[^[:space:]]*)[[:space:]]+//; ta' <<<"$seg")"
  if [[ "$seg" =~ ^gh[[:space:]]+pr[[:space:]]+create([[:space:]]|$) ]]; then
    pr="$seg"
    break
  fi
done < <(sed -E 's/(&&|\|\||;|\|)/\n/g' <<<"$cmd")
[[ -n "$pr" ]] || exit 0

g() { git -C "$cwd" "$@"; }
# Not in a git repo: nothing to check (gh will fail on its own).
g rev-parse --git-dir >/dev/null 2>&1 || exit 0
common="$(g rev-parse --path-format=absolute --git-common-dir)"

# --head/-H and --base/-B, in every spelling gh accepts. Branch names have no spaces,
# so whitespace tokens are enough; quotes around the value are stripped.
head_arg="" base_arg=""
read -ra toks <<<"$pr"
for ((i = 0; i < ${#toks[@]}; i++)); do
  t="${toks[i]}" next="${toks[i + 1]:-}"
  case "$t" in
    --head=*) head_arg="${t#--head=}" ;;
    --head|-H) head_arg="$next" ;;
    -H?*) head_arg="${t#-H}" ;;
    --base=*) base_arg="${t#--base=}" ;;
    --base|-B) base_arg="$next" ;;
    -B?*) base_arg="${t#-B}" ;;
  esac
done
unquote() { local v="${1#[\"\']}"; printf '%s' "${v%[\"\']}"; }
head_arg="$(unquote "$head_arg")"
base_arg="$(unquote "$base_arg")"

# A branch as the PR will see it: the pushed copy if there is one, else the local branch.
resolve() { g rev-parse -q --verify "refs/remotes/origin/$1^{commit}" || g rev-parse -q --verify "refs/heads/$1^{commit}"; }

if [[ -n "$head_arg" ]]; then
  head_branch="${head_arg#*:}"   # owner:branch -> branch
  sha="$(resolve "$head_branch")" \
    || block "can't find branch '$head_branch' (from --head) locally, so its review can't be checked. Fetch it or run from its checkout."
  where="branch $head_branch"
else
  sha="$(g rev-parse HEAD)"
  where="HEAD"
fi

if [[ -n "$base_arg" ]]; then
  base_sha="$(resolve "$base_arg")" || block "can't find base branch '$base_arg' (from --base) locally. Fetch it first."
  base_name="$base_arg"
else
  base_sha="" base_name=""
  for ref in refs/remotes/origin/HEAD refs/remotes/origin/main refs/heads/main refs/heads/master; do
    if base_sha="$(g rev-parse -q --verify "$ref^{commit}")"; then base_name="${ref#refs/*/}"; break; fi
  done
  [[ -n "$base_sha" ]] || block "can't tell which branch the PR targets; pass --base."
fi

mb="$(g merge-base "$base_sha" "$sha")" || block "$where and $base_name share no history."
marker="$common/codex-reviews/${sha}_${mb}.md"
[[ -f "$marker" ]] && exit 0

[[ "$where" == "HEAD" ]] && run_in="" || run_in=" (in a checkout of $head_branch)"
[[ -n "$base_arg" ]] && base_flag=" --base $base_arg" || base_flag=""
cat >&2 <<EOF
Blocked: Codex has not reviewed $where ${sha:0:7} against $base_name (merge base ${mb:0:7}) yet.
Run the review first$run_in. It takes a few minutes: run it in the background.
  tools/codex-review.sh$base_flag
Then go through every finding: fix it, or say why not. Put a short
"Codex review" section in the PR body (findings / fixed / declined + why), then retry.
EOF
exit 2
