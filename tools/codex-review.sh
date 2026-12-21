#!/usr/bin/env bash
# Codex review of the current branch, recorded so the PR gate lets the PR through.
#
#   tools/codex-review.sh [--base REF] [extra review instructions...]
#
# - Reviews committed changes HEAD vs the base (default origin/main, fetched first).
# - If an earlier commit of this branch was already reviewed, it reviews only the
#   commits after it. Fixing review findings then costs one short follow-up review,
#   not a full re-review.
# - On success it stores the review as <git-common-dir>/codex-reviews/<HEAD sha>.md.
#   That marker is what .claude/hooks/codex-pr-gate.sh checks before `gh pr create`.
# - Uses the local `codex` CLI and its login (ChatGPT plan), so it costs no API credits.
#
# A review takes minutes. Claude Code runs it in the background.
set -uo pipefail

base=""
extra=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --base) base="${2:?--base needs a ref}"; shift 2 ;;
    -h|--help) sed -n '2,14p' "$0"; exit 0 ;;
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
git rev-parse -q --verify "$base^{commit}" >/dev/null || { echo "unknown base: $base" >&2; exit 1; }

sha="$(git rev-parse HEAD)"
reviews="$(git rev-parse --path-format=absolute --git-common-dir)/codex-reviews"
marker="$reviews/$sha.md"

if [[ -f "$marker" ]]; then
  echo "HEAD ${sha:0:7} was already reviewed: $marker"
  cat "$marker"
  exit 0
fi

if [[ -z "$(git rev-list "$base..HEAD")" ]]; then
  echo "nothing to review: HEAD has no commits that are not in $base" >&2
  exit 1
fi

# Newest already-reviewed commit on this branch (HEAD itself excluded) -> review only what came after.
diff_base="$base"
mode="full"
while read -r c; do
  if [[ -f "$reviews/$c.md" ]]; then diff_base="$c"; mode="follow-up"; break; fi
done < <(git rev-list --skip=1 "$base..HEAD")

if [[ -n "$(git status --porcelain)" ]]; then
  echo "warning: uncommitted changes are not part of this review" >&2
fi

echo "codex review ($mode): ${sha:0:7} vs ${diff_base:0:12}" >&2
out="$(mktemp)"; err="$(mktemp)"
trap 'rm -f "$out" "$err"' EXIT

codex review --base "$diff_base" "${extra[@]}" >"$out" 2>"$err"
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
  echo "- diff base: $diff_base ($mode review; branch base $base)"
  echo "- date: $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "- codex: $(codex --version 2>/dev/null | head -n1)"
  echo
  cat "$out"
} >"$marker"

cat "$out"
echo >&2
echo "saved: $marker" >&2
