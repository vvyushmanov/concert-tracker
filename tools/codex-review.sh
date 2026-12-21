#!/usr/bin/env bash
# Codex review of the current branch, recorded so the PR gate lets the PR through.
#
#   tools/codex-review.sh [--base REF] [--force] [review instructions...]
#
# - Reviews the committed range merge-base(base, HEAD)..HEAD. Without --base it picks the
#   base the way `gh pr create` does: git config branch.<current>.gh-merge-base, else
#   origin's default branch. The base is fetched first, and a branch name means its
#   origin/ copy, as in the PR.
# - Codex runs in a temporary detached worktree at the HEAD commit, so uncommitted
#   or untracked files in your checkout can't leak into (or hide from) the review.
# - If an earlier commit of this branch was already reviewed against the same merge
#   base, it reviews only the commits after it. Fixing review findings then costs one
#   short follow-up review, not a full re-review.
# - On success it stores the review as
#   <git-common-dir>/codex-reviews/<HEAD sha>_<merge-base sha>.md, the marker that
#   .claude/hooks/codex-pr-gate.py checks before `gh pr create`.
# - At most CODEX_REVIEW_MAX_ROUNDS (default 3) real reviews per branch and merge base.
#   Past that it doesn't call Codex: it writes a marker that lists the commits since the
#   last real review as not reviewed by Codex (name them in the PR body), so the PR can go
#   ahead. --force runs one more round anyway; use it only when the user asks.
# - Model per round: a full review gets the strongest model at high effort (it finds the
#   most); a follow-up of a few fix commits gets the fast model at medium effort.
#   CODEX_REVIEW_MODEL / CODEX_REVIEW_EFFORT override both. The marker records what ran.
# - Uses the local `codex` CLI and its login (ChatGPT plan), so it costs no API credits.
#
# A review takes minutes. Claude Code runs it in the background.
set -uo pipefail

base=""
force=0
max_rounds="${CODEX_REVIEW_MAX_ROUNDS:-3}"
extra=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --base) base="${2:?--base needs a ref}"; shift 2 ;;
    --force) force=1; shift ;;
    -h|--help) sed -n '2,27p' "$0"; exit 0 ;;
    # Codex options would change the model or effort behind the marker: not passed on.
    -*) echo "unknown option: $1 (words after the options are review instructions)" >&2; exit 2 ;;
    *) extra+=("$1"); shift ;;
  esac
done

top="$(git rev-parse --show-toplevel)" || { echo "not in a git repository" >&2; exit 1; }
cd "$top"
command -v codex >/dev/null || { echo "codex CLI not found (npm i -g @openai/codex)" >&2; exit 1; }

# Same base as `gh pr create` without --base (and as the PR gate checks).
branch="$(git symbolic-ref -q --short HEAD || true)"
[[ -n "$base" || -z "$branch" ]] || base="$(git config "branch.$branch.gh-merge-base" || true)"
if [[ -z "$base" ]]; then
  base="$(git ls-remote --symref origin HEAD 2>/dev/null | sed -n 's|^ref: refs/heads/\(.*\)	.*|\1|p')"
  [[ -n "$base" ]] || base="$(git symbolic-ref -q --short refs/remotes/origin/HEAD | sed 's|^origin/||')"
  [[ -n "$base" ]] || base=main
fi
if git check-ref-format --branch "$base" >/dev/null 2>&1; then
  git fetch -q origin "$base" 2>/dev/null || echo "warning: could not fetch origin/$base, using the local copy" >&2
fi
# Same rule as the gate: a branch name means its pushed copy when there is one.
base_sha="$(git rev-parse -q --verify "refs/remotes/origin/$base^{commit}" || git rev-parse -q --verify "$base^{commit}")" \
  || { echo "unknown base: $base" >&2; exit 1; }

sha="$(git rev-parse HEAD)"
mb="$(git merge-base "$base_sha" "$sha")" || { echo "HEAD and $base share no history" >&2; exit 1; }
reviews="$(git rev-parse --path-format=absolute --git-common-dir)/codex-reviews"
marker="$reviews/${sha}_${mb}.md"

is_waiver() { grep -q '^- round limit:' "$1"; }

if [[ -f "$marker" ]] && ! { ((force)) && is_waiver "$marker"; }; then
  echo "HEAD ${sha:0:7} was already reviewed against ${mb:0:7}: $marker"
  cat "$marker"
  exit 0
fi

if [[ "$mb" == "$sha" ]]; then
  echo "nothing to review: HEAD has no commits that are not in $base" >&2
  exit 1
fi

# Real reviews of this branch against the same merge base (HEAD excluded). The newest one
# is where a follow-up review starts; round-limit markers don't count as reviews.
diff_base="$mb"
mode="full"
rounds=0
while read -r c; do
  m="$reviews/${c}_${mb}.md"
  [[ -f "$m" ]] && ! is_waiver "$m" || continue
  ((rounds == 0)) && { diff_base="$c"; mode="follow-up"; }
  rounds=$((rounds + 1))
done < <(git rev-list --skip=1 "$mb..$sha")
round=$((rounds + 1))

# Full review: the strongest model, thorough. Follow-up: a small diff, the fast model.
if [[ "$mode" == full ]]; then model=gpt-6.3-astra effort=high; else model=gpt-6.2-sol effort=medium; fi
model="${CODEX_REVIEW_MODEL:-$model}"
effort="${CODEX_REVIEW_EFFORT:-$effort}"

if ((rounds >= max_rounds && !force)); then
  mkdir -p "$reviews"
  {
    echo "# Codex review of ${sha:0:7} skipped: round limit"
    echo
    echo "- commit: $sha"
    echo "- merge base: $mb (branch base $base)"
    echo "- round limit: $rounds of $max_rounds rounds already ran for this branch"
    echo "- date: $(date -u +%Y-%m-%dT%H:%M:%SZ)"
    echo
    echo "Not reviewed by Codex (list these in the PR body's Codex review section):"
    echo
    git log --format='- %h %s' "$diff_base..$sha"
  } >"$marker.tmp" && mv "$marker.tmp" "$marker"
  cat "$marker"
  echo >&2
  echo "round limit reached: Codex was not called. --force runs another round (only if the user asks)." >&2
  exit 0
fi

[[ -z "$(git status --porcelain)" ]] || echo "note: uncommitted changes are left out; reviewing commit ${sha:0:7} only" >&2

out="$(mktemp)"; err="$(mktemp)"; wt="$(mktemp -d)"
cleanup() {
  git worktree remove --force "$wt" >/dev/null 2>&1
  rm -rf "$wt" "$out" "$err"
  git worktree prune >/dev/null 2>&1
}
trap cleanup EXIT
git worktree add -q --detach "$wt" "$sha" || { echo "could not create a worktree at ${sha:0:7}" >&2; exit 1; }

echo "codex review round $round of $max_rounds ($mode, $model at $effort effort): ${sha:0:7} vs ${diff_base:0:12} (branch base $base, merge base ${mb:0:7})" >&2
prompt=()
((${#extra[@]})) && prompt=("${extra[*]}")   # one prompt argument, as `codex review` takes
(cd "$wt" && codex -m "$model" -c "model_reasoning_effort=$effort" review --base "$diff_base" "${prompt[@]}") >"$out" 2>"$err"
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
  echo "- round: $round of $max_rounds"
  echo "- model: $model (effort $effort)"
  echo "- date: $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "- codex: $(codex --version 2>/dev/null | head -n1)"
  echo
  cat "$out"
} >"$marker.tmp" && mv "$marker.tmp" "$marker"

cat "$out"
echo >&2
echo "saved: $marker" >&2
