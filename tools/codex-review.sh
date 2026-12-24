#!/usr/bin/env bash
# Independent review of the current branch, recorded so the PR gate lets the PR through.
# Codex reviews; when it can't (plan limit, no login, no CLI, an outage), Claude Opus 5.6
# at xhigh effort does, in a clean context.
#
#   tools/codex-review.sh [--base REF] [--force]
#
# - Reviews the committed range merge-base(base, HEAD)..HEAD. Without --base it picks the
#   base the way `gh pr create` does: git config branch.<current>.gh-merge-base, else
#   origin's default branch. The base is fetched first, and a branch name means its
#   origin/ copy, as in the PR.
# - The reviewer runs in a temporary detached worktree at the HEAD commit, so uncommitted
#   or untracked files in your checkout can't leak into (or hide from) the review.
# - If an earlier commit of this branch was already reviewed, it reviews only what came
#   after it. Fixing review findings then costs one short follow-up review, not a full
#   re-review. When the base was merged in since, what came with it is left out: only the
#   branch's own changes are reviewed, and how conflicts were resolved.
# - On success it stores the review as
#   <git-common-dir>/codex-reviews/<HEAD sha>_<merge-base sha>.md, the marker that
#   .claude/hooks/codex-pr-gate.py checks before `gh pr create`.
# - At most CODEX_REVIEW_MAX_ROUNDS (default 3) real reviews per branch; merging the base in
#   doesn't start the count anew, nor is it a round when that is all that is new.
#   Past that it calls no reviewer: it writes a marker that lists the commits since the
#   last real review as not reviewed (name them in the PR body), so the PR can go
#   ahead. --force runs one more round anyway; use it only when the user asks.
# - Model per round: a full review gets the strongest model at high effort (it finds the
#   most); a follow-up of a few fix commits gets the fast model at medium effort.
#   CODEX_REVIEW_MODEL / CODEX_REVIEW_EFFORT override both. The marker records what ran.
# - Fallback: `claude -p` (claude-opus-5-6, xhigh, every round) as a fresh read-only
#   session: no conversation, memory, CLAUDE.md, hooks, plugins or MCP servers loaded. The
#   marker says who reviewed and why it wasn't Codex. CODEX_REVIEW_REVIEWER=codex turns
#   the fallback off, =opus skips Codex; the default is auto.
# - Uses the local `codex` and `claude` CLIs and their logins (ChatGPT and Claude plans),
#   so it costs no API credits: API keys in the environment are not passed to Claude.
#
# A review takes minutes. Claude Code runs it in the background.
set -uo pipefail

base=""
force=0
max_rounds="${CODEX_REVIEW_MAX_ROUNDS:-3}"
reviewer="${CODEX_REVIEW_REVIEWER:-auto}"
opus_model=claude-opus-5-6 opus_effort=xhigh
case "$reviewer" in
  auto|codex|opus) ;;
  *) echo "CODEX_REVIEW_REVIEWER must be auto, codex or opus, not '$reviewer'" >&2; exit 2 ;;
esac
while [[ $# -gt 0 ]]; do
  case "$1" in
    --base) base="${2:?--base needs a ref}"; shift 2 ;;
    --force) force=1; shift ;;
    -h|--help) sed -n '2,/^set -/{/^set -/!p;}' "$0"; exit 0 ;;
    # Nothing is passed on to the reviewer: an option could change the model or effort behind
    # the marker, and `codex review --base` takes no custom prompt.
    *) echo "unknown argument: $1 (usage: $0 [--base REF] [--force])" >&2; exit 2 ;;
  esac
done

top="$(git rev-parse --show-toplevel)" || { echo "not in a git repository" >&2; exit 1; }
cd "$top"
if [[ "$reviewer" == codex ]] && ! command -v codex >/dev/null; then
  echo "codex CLI not found (npm i -g @openai/codex)" >&2; exit 1
fi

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
is_review() { ! grep -qE '^- (round limit|nothing new):' "$1"; }
# Reviews of a branch this one was started from are no rounds of this one. Where there is no
# name to go by (a detached HEAD, now or then, or an old marker), they count.
is_ours() {
  local theirs
  theirs="$(sed -n 's/^- branch: //p' "$1" | head -n1)"
  [[ -z "$branch" || -z "$theirs" || "$theirs" == none || "$theirs" == "$branch" ]]
}

if [[ -f "$marker" ]] && ! { ((force)) && is_waiver "$marker"; }; then
  echo "HEAD ${sha:0:7} was already reviewed against ${mb:0:7}: $marker"
  cat "$marker"
  exit 0
fi

if [[ "$mb" == "$sha" ]]; then
  echo "nothing to review: HEAD has no commits that are not in $base" >&2
  exit 1
fi

# Real reviews of the commits before HEAD. The newest one is where this review starts, also
# when it was another branch's; only this branch's count as rounds. Markers of the round
# limit, or that there was nothing new, are no reviews. A review against another merge base
# counts when the base has moved on since; one against a stacked parent covered less.
diff_base="$mb"
review_sha="$sha"
reviewed_mb=""
clean=0
rounds=0
while read -r c; do
  found=""
  for m in "$reviews/${c}_"*.md; do
    [[ -f "$m" ]] && is_review "$m" || continue
    old_mb="$(basename "$m" .md)" old_mb="${old_mb#*_}"
    [[ "$old_mb" == "$mb" ]] && { found="$m" found_mb="$mb"; break; }
    git merge-base --is-ancestor "$old_mb" "$mb" 2>/dev/null && found="$m" found_mb="$old_mb"
  done
  [[ -n "$found" ]] || continue
  [[ -n "$reviewed_mb" ]] || { diff_base="$c"; reviewed_mb="$found_mb"; }
  is_ours "$found" && rounds=$((rounds + 1))
done < <(git rev-list --skip=1 "$mb..$sha")

# The base was merged in after the last review. What is new is the difference to that commit
# with the new base merged into it (with its conflicts, if any), and HEAD on top of that.
if [[ -n "$reviewed_mb" && "$reviewed_mb" != "$mb" ]]; then
  commit() { git -c user.name=review -c user.email=review@localhost commit-tree "$@"; }
  tree="$(git -c core.quotePath=false merge-tree --write-tree --name-only --no-messages "$diff_base" "$mb" 2>/dev/null)" && clean=1 || clean=0
  conflicts="${tree#*$'\n'}" tree="${tree%%$'\n'*}"
  # git keeps a file that one side changed and the other deleted, and marks nothing in it. Without
  # it here, the review sees that the branch kept it.
  if ((!clean)); then
    index="$(mktemp -u)"
    GIT_INDEX_FILE="$index" git read-tree "$tree" 2>/dev/null && while IFS= read -r f; do
      git cat-file -e "$mb:$f" 2>/dev/null || GIT_INDEX_FILE="$index" git update-index --force-remove -- "$f"
    done <<<"$conflicts" && tree="$(GIT_INDEX_FILE="$index" git write-tree)"
    rm -f "$index"
  fi
  if merged="$(commit "$tree" -p "$diff_base" -p "$mb" -m "$base merged into ${diff_base:0:7}" 2>/dev/null)"; then
    review_sha="$(git log --reverse --format=%B "$merged..$sha" | commit "$sha^{tree}" -p "$merged")"
    diff_base="$merged"
  else
    diff_base="$mb" reviewed_mb="" clean=0
  fi
fi
if ((clean)) && git diff --quiet "$diff_base" "$review_sha"; then
  {
    echo "# Nothing new in ${sha:0:7}"
    echo
    echo "- commit: $sha"
    echo "- merge base: $mb (branch base $base)"
    echo "- nothing new: since the last review only $base was merged in, without conflicts"
    echo "- date: $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  } >"$marker.tmp" && mv "$marker.tmp" "$marker"
  cat "$marker"
  exit 0
fi
if ((rounds > 0)) && [[ -n "$reviewed_mb" ]]; then mode=follow-up; else mode=full; fi
round=$((rounds + 1))

# Full review: the strongest model, thorough. Follow-up: a small diff, the fast model.
if [[ "$mode" == full ]]; then model=gpt-6.3-astra effort=high; else model=gpt-6.2-sol effort=medium; fi
model="${CODEX_REVIEW_MODEL:-$model}"
effort="${CODEX_REVIEW_EFFORT:-$effort}"

if ((rounds >= max_rounds && !force)); then
  mkdir -p "$reviews"
  {
    echo "# Review of ${sha:0:7} skipped: round limit"
    echo
    echo "- commit: $sha"
    echo "- merge base: $mb (branch base $base)"
    echo "- round limit: $rounds of $max_rounds rounds already ran for this branch"
    echo "- date: $(date -u +%Y-%m-%dT%H:%M:%SZ)"
    echo
    echo "Not reviewed (list these in the PR body's review section):"
    echo
    git log --format='- %h %s' "$diff_base..$sha"
  } >"$marker.tmp" && mv "$marker.tmp" "$marker"
  cat "$marker"
  echo >&2
  echo "round limit reached: no reviewer was called. --force runs another round (only if the user asks)." >&2
  exit 0
fi

[[ -z "$(git status --porcelain)" ]] || echo "note: uncommitted changes are left out; reviewing commit ${sha:0:7} only" >&2

out="$(mktemp)"; err="$(mktemp)"; opus_err="$(mktemp)"; wt="$(mktemp -d)"
cleanup() {
  git worktree remove --force "$wt" >/dev/null 2>&1
  rm -rf "$wt" "$out" "$err" "$opus_err"
  git worktree prune >/dev/null 2>&1
}
trap cleanup EXIT
git worktree add -q --detach "$wt" "$review_sha" || { echo "could not create a worktree at ${sha:0:7}" >&2; exit 1; }

announce() {
  echo "$1 review round $round of $max_rounds ($mode, $2 at $3 effort): ${sha:0:7} vs ${diff_base:0:12} (branch base $base, merge base ${mb:0:7})" >&2
}

run_codex() {
  announce codex "$model" "$effort"
  (cd "$wt" && codex -m "$model" -c "model_reasoning_effort=$effort" review --base "$diff_base") >"$out" 2>"$err"
}

opus_prompt() {
  cat <<EOF
You are the independent reviewer of a pull request. You haven't seen the author's reasoning, and you owe the change no benefit of the doubt.

The change is \`git diff $diff_base $review_sha\` (commits: \`git log $diff_base..$review_sha\`). The current directory is a read-only checkout of its last commit.
EOF
  [[ "$mode" == follow-up ]] && cat <<EOF
Everything before $diff_base was reviewed in an earlier round, and these commits mostly fix its findings. Review only these commits: do they do what they say, and do they break anything?
EOF
  cat <<'EOF'

Read the whole diff, then the code around it: callers of what changed, the tests, the schema, the config. CLAUDE.md in the repository root describes the project's conventions, and its table names the files in .claude/rules/ to read for the parts that changed.

Report every bug this change introduces or makes worse that the author would fix if they knew: wrong results, crashes, lost or corrupted data, races, security holes, broken deploys or migrations, tests that can't fail. Report what AGENTS.md lists under "Review guidelines" too. Check each one against the code before you report it, and drop it if the code already handles it. Leave out style, naming, wishes, and problems that were there before.

For each finding, most severe first:
- [P0|P1|P2|P3] Title: path/to/file:line
  What goes wrong, with the concrete input or state that triggers it, and what would fix it.

If there are none, say so in one sentence. No praise and no summary of the change.
End with one line of exactly this form: REVIEW COMPLETE: <number of findings> finding(s)
EOF
}

# A fresh Claude session that can only read the checkout: file tools stay inside it
# (--restricted), and Bash runs only what Claude Code itself knows to be read-only. No
# --allowedTools: a pattern like `git diff *` would also allow --output=<any file>, and
# `git grep -O` runs a program. The caller's CLAUDE_* and
# ANTHROPIC_* variables are dropped: they tie it to the session that runs this script, and an
# API key would bill API credits instead of the plan.
run_opus() {
  local clean=() name raw rc
  command -v claude >/dev/null || { echo "claude CLI not found" >"$opus_err"; return 127; }
  announce opus "$opus_model" "$opus_effort"
  while IFS= read -r name; do clean+=(-u "$name"); done < <(compgen -e | grep -E '^(CLAUDE|ANTHROPIC)')
  raw="$(cd "$wt" && opus_prompt | env ${clean[@]+"${clean[@]}"} CLAUDE_CODE_DISABLE_AUTO_MEMORY=1 \
    claude -p --model "$opus_model" --effort "$opus_effort" \
      --safe-mode --restricted --strict-mcp-config --no-session-persistence \
      --tools "Read,Grep,Glob,Bash" --permission-mode dontAsk \
      --output-format json 2>"$opus_err")"
  rc=$?
  # Exit 0 isn't enough: the answer must be a finished review, not an error or a half-way stop.
  printf '%s' "$raw" | python3 -c '
import json, re, sys
raw = sys.stdin.read()
try:
    r = json.loads(raw)
    text = (r.get("result") or "").strip()
except (ValueError, AttributeError):
    sys.exit("claude did not print a JSON result: " + raw[:300])
if r.get("is_error"):
    sys.exit("claude: " + (text or str(r.get("subtype"))))
if not re.search(r"^\W*REVIEW COMPLETE: \d+ finding", text, re.M):
    sys.exit("claude stopped before the end of the review: " + text[-300:])
print(text)
' >"$out" 2>>"$opus_err" || return $((rc ? rc : 1))
  return "$rc"
}

who="" why=""
if [[ "$reviewer" == opus ]]; then
  why="CODEX_REVIEW_REVIEWER=opus"
elif ! command -v codex >/dev/null; then
  why="codex CLI not found"
else
  run_codex; rc=$?
  if [[ $rc -eq 0 && -s "$out" ]]; then
    who=codex
  else
    if [[ $rc -eq 0 ]]; then
      why="codex returned no review (exit 0)"
    else
      why="$(grep -iE '^error' "$err" | tail -n1 | cut -c1-300)"
      why="codex failed (exit $rc)${why:+: $why}"
    fi
    echo "$why. Last lines of its log:" >&2
    tail -n 20 "$err" >&2
    [[ "$reviewer" != codex ]] || exit $((rc ? rc : 1))
  fi
fi
if [[ -z "$who" ]]; then
  echo "Codex is not the reviewer this time: $why" >&2
  run_opus; rc=$?
  if [[ $rc -ne 0 ]]; then
    echo "opus review failed (exit $rc). Last lines of its log:" >&2
    tail -n 20 "$opus_err" >&2
    exit "$rc"
  fi
  who=opus model="$opus_model" effort="$opus_effort"
fi

mkdir -p "$reviews"
{
  if [[ "$who" == codex ]]; then echo "# Codex review of ${sha:0:7}"; else echo "# Opus review of ${sha:0:7} (instead of Codex)"; fi
  echo
  echo "- commit: $sha"
  echo "- branch: ${branch:-none}"
  echo "- merge base: $mb (branch base $base)"
  echo "- diff base: $diff_base ($mode review)"
  echo "- round: $round of $max_rounds"
  echo "- reviewer: $who${why:+ ($why)}"
  echo "- model: $model (effort $effort)"
  echo "- date: $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "- cli: $("$([[ "$who" == codex ]] && echo codex || echo claude)" --version 2>/dev/null | head -n1)"
  echo
  cat "$out"
} >"$marker.tmp" && mv "$marker.tmp" "$marker"

cat "$out"
echo >&2
echo "saved: $marker" >&2
