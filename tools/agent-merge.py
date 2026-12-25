#!/usr/bin/env python3
"""The user is asked before a merge that rolls the agent out to production (#354).

A merge to main goes to staging. One that changes what is in ROLLS_OUT starts .github/workflows/agent.yml, and
Flux gives production the new agent at once. So a yes to a merge is not yet a yes to that.

A hook of Claude Code (PreToolUse, JSON on stdin), before a Bash command and before the app's tool for auto-merge.
It looks up what the PR changes. If the agent is among it, Claude Code asks the user, also in auto mode, and the
question says why. Every other merge goes on. A guardrail that reads the command, no more: it doesn't see what is
pushed to a PR after auto-merge was switched on, nor a merge on GitHub's page.
"""
from __future__ import annotations

import importlib.util
import json
import re
import subprocess
import sys
from pathlib import Path

import issues
from issues import PR_URL, REPO, gh

ROLLS_OUT = ("agent/", ".github/workflows/agent.yml")  # the paths agent.yml runs for on main
APP_TOOL = "mcp__ccd_pr__set_auto_merge"
SWITCHES = {"-m", "--merge", "-s", "--squash", "-r", "--rebase", "-d", "--delete-branch", "--admin", "--auto"}
PLAIN = f"Run a plain `gh pr merge <number> --repo {REPO} --merge`."
COMPUTED = re.compile(r"[$`]")

spec = importlib.util.spec_from_file_location("release_checklist", Path(__file__).with_name("release-checklist.py"))
commands = importlib.util.module_from_spec(spec)
spec.loader.exec_module(commands)


class Problem(Exception):
    """Why it can't tell what would be merged."""


def without_repo(args: list[str], dynamic: list[bool]) -> tuple[str | None, list[str], list[bool]]:
    """gh takes -R anywhere: what it names, as owner/name, and the other arguments."""
    repo, k = None, 0
    args, dynamic = list(args), list(dynamic)
    while k < len(args):
        name, eq, rest = args[k].partition("=")
        if name in ("-R", "--repo"):
            repo, take = (rest, 1) if eq else ("".join(args[k + 1:k + 2]), 2)
            del args[k:k + take], dynamic[k:k + take]
        else:
            k += 1
    return repo and re.sub(r"^(https?://)?(github\.com/)?|(\.git)?/?$", "", repo), args, dynamic


def merged_by(args: list[str], dynamic: list[bool], place: str, command: str) -> str | None:
    """The PR of this repository one call of gh merges: its number, address or branch. None: it merges none."""
    repo, args, dynamic = without_repo(args, dynamic)
    if args[:1] == ["api"]:
        # The mutation may be in a variable or come on stdin, so it is looked for in the whole command
        if any(a.endswith("graphql") for a in args) and re.search(r"\b(mergePullRequest|enablePullRequestAutoMerge|enqueuePullRequest)\b", command):
            raise Problem("can't tell which PR this merges")
        method = next((a for a in args if re.fullmatch(r"(-X=?|--method=)put", a, re.I)), None) or commands.value(args, "-X", "--method") or ""
        path = next((m for a in args if (m := re.fullmatch(r"/?repos/(.+)/pulls/([^/]+)/merge", a))), None)
        if not path or not method.lower().endswith("put"):
            return None
        if path[1] in ("{owner}/{repo}", ":owner/:repo"):
            ours = issues.is_ours(place)
        else:
            ours = path[1] == REPO or COMPUTED.search(path[1])
        which = path[2] if ours else None
    elif args[:2] == ["pr", "merge"]:
        if any(a in ("--disable-auto", "--help", "-h") for a in args):
            return None
        at = commands.positional(args, SWITCHES)[2:]
        which = args[at[0]] if at else None
        if which and (address := re.match(r"https?://github\.com/(.+)/pull/", which)):
            if address[1] != REPO and not COMPUTED.search(address[1]):
                return None
            if COMPUTED.search(which):
                raise Problem("the shell computes which PR this merges")
            return which
        # A repository in a variable is most likely this one
        if not (repo == REPO or COMPUTED.search(repo) if repo else issues.is_ours(place)):
            return None
        if at and dynamic[at[0]]:
            raise Problem("the shell computes which PR this merges")
        which = which or subprocess.run(["git", "-C", place, "branch", "--show-current"], capture_output=True, text=True).stdout.strip()
        if not which:
            raise Problem("no PR is named and no branch is checked out")
    else:
        return None
    if which and COMPUTED.search(which):
        raise Problem("the shell computes which PR this merges")
    return which


def rolls_out(which: str) -> tuple[int, list[str]]:
    """The PR's number, and what its merge changes of the agent. Nothing, if it isn't one into main."""
    pr = json.loads(gh("pr", "view", which, "--repo", REPO, "--json", "number,baseRefName"))
    if pr["baseRefName"] != "main":
        return pr["number"], []
    names = gh("api", "--paginate", f"repos/{REPO}/pulls/{pr['number']}/files?per_page=100", "-q", ".[] | .filename, (.previous_filename // empty)")
    return pr["number"], [name for name in names.splitlines() if name.startswith(ROLLS_OUT)]


def merges(event: dict) -> list[str]:
    """The PRs a tool call merges."""
    given = event.get("tool_input") or {}
    if event.get("tool_name") == APP_TOOL:
        url = str(given.get("url") or "")
        return [url] if given.get("enabled") and PR_URL.match(url) else []
    command = given.get("command") or ""
    if not re.search(r"\bgh\b", command) or not re.search(r"merge|enqueue", command, re.I):  # fast path for every other command
        return []
    gate = issues.shell()
    try:
        calls = list(commands.gh_calls(gate, command, event.get("cwd") or "."))
    except gate.ParseError as e:
        if re.search(r"\bgh\b.*\bmerge\b", command):
            raise Problem(f"can't read this command ({e})")
        return []
    return [which for call in calls if (which := merged_by(*call, command))]


def question(event: dict) -> str | None:
    """What the user is asked before a tool call. None: nothing."""
    found = [(number, names) for number, names in map(rolls_out, dict.fromkeys(merges(event))) if names]
    if not found:
        return None
    what = "; ".join(f"PR {number} changes {', '.join(names[:3])}{f' and {len(names) - 3} more' if len(names) > 3 else ''}" for number, names in found)
    return f"This rolls the agent out to PRODUCTION at once, not to staging only. {what}. Allow it only if that is what you want now."


def main() -> int:
    try:
        event = json.load(sys.stdin)
        asked = question(event)
        if asked and event.get("permission_mode") == "bypassPermissions":  # nobody may be asked there
            print(f"agent-merge: blocked. {asked} In this mode the user can't be asked: they can merge it on GitHub.", file=sys.stderr)
            return 2
        if asked:
            print(json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "ask", "permissionDecisionReason": asked}}))
        return 0
    except Problem as e:
        print(f"agent-merge: blocked, {e}. {PLAIN}", file=sys.stderr)
    except Exception as e:  # a broken check must not let the agent through
        print(f"agent-merge: {type(e).__name__}: {e}; blocked to be safe", file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main())
