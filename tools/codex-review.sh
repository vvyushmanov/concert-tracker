#!/usr/bin/env bash
# Codex review of the current branch, recorded so the PR gate lets the PR through.
#
#   tools/codex-review.sh [--base REF] [extra review instructions...]
#
# - Reviews the committed range merge-base(base, HEAD)..HEAD. The base defaults to
#   origin/main (fetched first); a branch name prefers its origin/ copy, as the PR does.
# - Codex runs in a temporary detached worktree at the HEAD commit, so uncommitted
#   or untracked files in your checkout can't leak into (or hide from) the review.
# - If an earlier commit of this branch was already reviewed against the same merge
#   base, it reviews only the commits after it. Fixing review findings then costs one
#   short follow-up review, not a full re-review.
# - On success it stores the review as
#   <git-common-dir>/codex-reviews/<HEAD sha>_<merge-base sha>.md, the marker that
#   .claude/hooks/codex-pr-gate.sh checks before `gh pr create`.
# - Uses the local `codex` CLI and its login (ChatGPT plan), so it costs no API credits.
#
# A review takes minutes. Claude Code runs it in the background.
set -uo pipefail

base=""
extra=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --base) base="${2:?--base needs a ref}"; shift 2 ;;
    -h|--help) sed -n '2,18p' "$0"; exit 0 ;;
    *) extra+=("$1"); shift ;;
  esac
done

top="$(git rev-parse --show-toplevel)" || { echo "not in a git repository" >&2; exit 1; }
cd "$top"
command -v codex >/dev/null || { echo "codex CLI not found (npm i -g @openai/codex)" >&2; exit 1; }

if [[ -z "$base" ]]; then
  base="origin/main"
  git fetch -q origin main 2>/dev/null || echo "warning: could not fetch origin/main, using the local copy" >&2
fi
# Same rule as the gate: a branch name means its pushed copy when there is one.
base_sha="$(git rev-parse -q --verify "refs/remotes/origin/$base^{commit}" || git rev-parse -q --verify "$base^{commit}")" \
  || { echo "unknown base: $base" >&2; exit 1; }

sha="$(git rev-parse HEAD)"
mb="$(git merge-base "$base_sha" "$sha")" || { echo "HEAD and $base share no history" >&2; exit 1; }
reviews="$(git rev-parse --path-format=absolute --git-common-dir)/codex-reviews"
marker="$reviews/${sha}_${mb}.md"

if [[ -f "$marker" ]]; then
  echo "HEAD ${sha:0:7} was already reviewed against ${mb:0:7}: $marker"
  cat "$marker"
  exit 0
fi

if [[ "$mb" == "$sha" ]]; then
  echo "nothing to review: HEAD has no commits that are not in $base" >&2
  exit 1
fi

# Newest commit of this range already reviewed against the same merge base (HEAD excluded)
# -> review only what came after it.
diff_base="$mb"
mode="full"
while read -r c; do
  if [[ -f "$reviews/${c}_${mb}.md" ]]; then diff_base="$c"; mode="follow-up"; break; fi
done < <(git rev-list --skip=1 "$mb..$sha")

[[ -z "$(git status --porcelain)" ]] || echo "note: uncommitted changes are left out; reviewing commit ${sha:0:7} only" >&2

out="$(mktemp)"; err="$(mktemp)"; wt="$(mktemp -d)"
cleanup() {
  git worktree remove --force "$wt" >/dev/null 2>&1
  rm -rf "$wt" "$out" "$err"
  git worktree prune >/dev/null 2>&1
}
trap cleanup EXIT
git worktree add -q --detach "$wt" "$sha" || { echo "could not create a worktree at ${sha:0:7}" >&2; exit 1; }

echo "codex review ($mode): ${sha:0:7} vs ${diff_base:0:12} (branch base $base, merge base ${mb:0:7})" >&2
(cd "$wt" && codex review --base "$diff_base" "${extra[@]}") >"$out" 2>"$err"
rc=$?
if [[ $rc -ne 0 ]]; then
  echo "codex review failed (exit $rc). Last lines of its log:" >&2
  tail -n 20 "$err" >&2
  exit "$rc"
fi

mkdir -p "$reviews"
{
  echo "# Codex review of ${sha:0:7}"
  echo
  echo "- commit: $sha"
  echo "- merge base: $mb (branch base $base)"
  echo "- diff base: $diff_base ($mode review)"
  echo "- date: $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "- codex: $(codex --version 2>/dev/null | head -n1)"
  echo
  cat "$out"
} >"$marker.tmp" && mv "$marker.tmp" "$marker"

cat "$out"
echo >&2
echo "saved: $marker" >&2
