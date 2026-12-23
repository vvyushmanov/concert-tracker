#!/usr/bin/env python3
"""No release reaches production before the user has gone through its checklist.

The checklist is an issue, "Release v1.6.0: checklist", with the label `release-checklist`. It names the
build it is for. What is under "Before the release" has to be ticked, all of it; what is under "After the
release" can wait. The user ticks the boxes, on the phone or anywhere else, and nobody else does.

  release-checklist.py write v1.6.0 --commit <sha> --items <file>
                          Makes the issue, or changes it. The file has the two headings and their boxes. A
                          box the user has ticked stays ticked as long as its text is the same. For another
                          build one more box asks whether what has changed since needs another look; write
                          anew what it surely does, so that it is open again.
  release-checklist.py check v1.6.0 --commit <sha>
                          Exit 0 if the user is through with the list of exactly this build. release.yml
                          asks before it gives an image to production.
  release-checklist.py hook
                          Before a Bash command of Claude Code (PreToolUse, JSON on stdin): the same check
                          before `gh release create` and `gh release edit --draft=false`, and no changing
                          of a checklist but with `write`. A guardrail that reads the command, no more:
                          release.yml is what holds.
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path
from typing import Iterator

import issues
from issues import CHECKLIST as LABEL, REPO, boxes, gh

BEFORE, AFTER = "## Before the release", "## After the release"
TAG = re.compile(r"v\d+\.\d+\.\d+")
BUILD = re.compile(r"^Build: `([0-9a-f]{40})`", re.M)
# The box for a build that isn't the one the user began with: whether it is ticked, from which build, to which.
REBUILT = re.compile(r"^- \[([ xX])\] \*\*Another build\.\*\*.*/compare/([0-9a-f]{40})\.\.\.([0-9a-f]{40})\).*$", re.M)
# The flags of gh release create and edit that have no value.
SWITCHES = {"-d", "--draft", "-p", "--prerelease", "--generate-notes", "--latest", "--verify-tag", "--notes-from-tag", "--fail-on-no-commits"}


class Problem(Exception):
    """Why it doesn't go on, and what to do."""


# --- the issue ----------------------------------------------------------------------------

def find(tag: str) -> dict | None:
    """The checklist of a release. Anybody can open an issue in a public repository, so it is one of the owner's."""
    lines = gh("api", "--paginate", f"repos/{REPO}/issues?labels={LABEL}&state=all&per_page=100", "-q", ".[] | tojson")
    found = [i for i in map(json.loads, lines.splitlines()) if i["title"] == f"Release {tag}: checklist"
             and i["user"]["login"] == REPO.split("/")[0] and i["state_reason"] != "not_planned"]
    if len(found) > 1:
        raise Problem(f"{tag} has several checklists: " + ", ".join(i["html_url"] for i in found)
                      + ". Close all but one as not planned.")
    return found[0] if found else None


def before(text: str) -> list[tuple[int, bool, str]]:
    """The boxes that have to be ticked before the release."""
    lines = [line.strip() for line in (text or "").splitlines()]
    if BEFORE not in lines:
        return []
    start = lines.index(BEFORE)
    end = lines.index(AFTER) if AFTER in lines[start:] else len(lines)
    return [box for box in boxes(text) if start < box[0] < end]


def full(commit: str) -> str:
    """The whole SHA of what may be a short one or a branch."""
    return gh("api", f"repos/{REPO}/commits/{commit}", "-q", ".sha").strip()


def check(tag: str, commit: str) -> str:
    """The address of the checklist the user is through with; a Problem otherwise."""
    issue = find(tag)
    if not issue:
        raise Problem(f"{tag} has no checklist, so nobody has looked at it. Make one for the user: "
                      f"tools/release-checklist.py write {tag} --commit {commit} --items <file>")
    url, text = issue["html_url"], issue["body"] or ""
    build = BUILD.search(text)
    if not build or build[1] != commit:
        raise Problem(f"The checklist of {tag} is for the build {build[1] if build else '(none named)'}, not for {commit}: {url}")
    todo = before(text)
    if not todo:
        raise Problem(f"The checklist of {tag} has no box under \"{BEFORE[3:]}\": {url}")
    if left := [t for _, ticked, t in todo if not ticked]:
        raise Problem(f"The user isn't through with the checklist of {tag}, {len(left)} of {len(todo)} are open: {url}\n"
                      + "\n".join(f"- [ ] {t}" for t in left))
    return url


def write(tag: str, commit: str, items: str) -> str:
    if not TAG.fullmatch(tag):
        raise Problem(f"{tag} is not vX.Y.Z")
    if not before(items):
        raise Problem(f"The items need the heading \"{BEFORE}\" with boxes under it")
    if any(ticked for _, ticked, _ in boxes(items)):
        raise Problem("Only the user ticks a box: write them all as `- [ ]`")
    texts = [text for _, _, text in boxes(items)]
    if len(set(texts)) < len(texts):
        raise Problem("Two boxes have the same text, so a tick of one would count for both")
    commit = full(commit)
    if gh("api", f"repos/{REPO}/compare/{commit}...main", "-q", ".status").strip() not in ("ahead", "identical"):
        raise Problem(f"{commit} is not on main")
    last = gh("release", "view", "--repo", REPO, "--json", "tagName", "-q", ".tagName").strip()
    issue = find(tag)
    old = (issue["body"] or "").replace("\r\n", "\n") if issue else ""
    done = {t for _, ticked, t in boxes(old) if ticked}
    lines = items.strip().splitlines()
    for i, _, text in boxes(items.strip()):
        if text in done:
            lines[i] = lines[i].replace("[ ]", "[x]", 1)
    build, rebuilt = BUILD.search(old), REBUILT.search(old)
    if build and build[1] != commit and any(ticked for _, ticked, _ in before(old)):
        since = rebuilt[2] if rebuilt and rebuilt[1] == " " else build[1]  # the last one the user has looked at
        again = (f"- [ ] **Another build.** Nothing in [what has changed](https://github.com/{REPO}/compare/{since}...{commit}) "
                 "since you ticked the others needs another look, or you have looked again.")
    else:
        again = rebuilt[0] if rebuilt and rebuilt[3] == commit else None
    if again:
        start = next(i for i, line in enumerate(lines) if line.strip() == BEFORE)
        lines[start + 1:start + 1] = ["", again]
    body = "\n".join([
        f"Build: `{commit}` ([what changed since {last}](https://github.com/{REPO}/compare/{last}...{commit}))", "",
        f"{tag} goes to production when every box under \"{BEFORE[3:]}\" is ticked; `release.yml` checks it. Look at "
        "it on staging. Something is wrong: leave its box empty and say what you saw, here or to Claude.", "", *lines, ""])
    if issue:
        state = "open" if any(not ticked for _, ticked, _ in boxes(body)) else issue["state"]
        gh("api", "-X", "PATCH", f"repos/{REPO}/issues/{issue['number']}", "--input", "-",
           stdin=json.dumps({"body": body, "state": state}))
        return issue["html_url"]
    gh("label", "create", LABEL, "--repo", REPO, "--force", "--color", "0E8A16",
       "--description", "What the user looks at before a release")
    made = json.loads(gh("api", f"repos/{REPO}/issues", "--input", "-", stdin=json.dumps(
        {"title": f"Release {tag}: checklist", "body": body, "labels": [LABEL]})))
    gh("project", "item-add", str(issues.PROJECT), "--owner", REPO.split("/")[0], "--url", made["html_url"])
    return made["html_url"]


# --- hook ---------------------------------------------------------------------------------

def gh_calls(gate, command: str, cwd: str, depth: int = 0) -> Iterator[tuple[list[str], list[bool], str]]:
    """The arguments of every `gh` a Bash command runs, which of them the shell computes, and where it runs."""
    def look(tokens, place):
        outside = []  # where the shell was before each open "("
        for kind, cmd in gate.commands(tokens):
            if kind != "cmd":
                if cmd == "(":
                    outside.append(place)
                elif cmd == ")" and outside:
                    place = outside.pop()
                continue
            for sub in cmd.subs:
                yield from look(sub, place)
            words, dynamic = cmd.words, cmd.dynamic
            if words[:1] == ["cd"]:
                place = gate._cd(place, words[1:], dynamic[1:]) or cwd
            script = gate._shell_c_arg(words, dynamic) if words and Path(words[0]).name in gate.SHELLS else None
            if words[:1] == ["eval"]:
                script = " ".join(words[1:])
            if script and depth < 5:
                yield from gh_calls(gate, script, place, depth + 1)
            for k, word in enumerate(words):
                if Path(word).name == "gh":
                    yield words[k + 1:], dynamic[k + 1:], place
                    break
    yield from look(gate.Lexer(command).tokens(), cwd)


def value(args: list[str], *flags: str) -> str | None:
    """What a flag is set to: --flag x, --flag=x."""
    for k, arg in enumerate(args):
        name, eq, rest = arg.partition("=")
        if name in flags:
            return rest if eq else (args[k + 1] if k + 1 < len(args) else "")
    return None


def positional(args: list[str], switches: set[str] = frozenset()) -> list[int]:
    """Which arguments are neither a flag nor its value."""
    found, k = [], 0
    while k < len(args):
        if not args[k].startswith("-"):
            found.append(k)
        elif "=" not in args[k] and args[k] not in switches and (args[k].startswith("--") or len(args[k]) == 2):
            k += 1  # else it is -tTitle
        k += 1
    return found


def look_at(args: list[str], dynamic: list[bool], place: str) -> None:
    """One call of gh. Raises a Problem if it may not run."""
    repo = value(args, "-R", "--repo")
    if args[:1] in (["-R"], ["--repo"]):
        args, dynamic = args[2:], dynamic[2:]
    here = repo == REPO or (repo is None and issues.is_ours(place))
    if args[:1] == ["release"] and args[1:2] and args[1] in ("create", "new", "edit"):
        draft = next((a for a in reversed(args) if a in ("-d", "--draft") or a.startswith("--draft=")), None)
        publishes = draft == "--draft=false" or (draft is None and args[1] != "edit")
        at = positional(args, SWITCHES)[2:]
        if not here or not publishes or not at:
            return
        name = args[at[0]]
        tag = value(args, "--tag") or name
        if dynamic[at[0]] or "$" in tag or "`" in tag:
            raise Problem("write the release's tag out: the hook can't tell which checklist to look at")
        if not TAG.fullmatch(tag):
            return  # release.yml gives production vX.Y.Z only
        target = value(args, "--target")
        if not target and args[1] == "edit":
            target = gh("release", "view", name, "--repo", REPO, "--json", "targetCommitish", "-q", ".targetCommitish").strip()
        if not target or "$" in target or "`" in target:
            raise Problem(f"name the build: --target <the whole SHA of the checklist of {tag}>")
        check(tag, full(target))
        return
    if args[:2] == ["issue", "edit"] and any(a.partition("=")[0] in ("-b", "--body", "-F", "--body-file") for a in args):
        edited = positional(args, {"--remove-milestone"})[2:]
    elif args[:1] == ["api"] and any(a.partition("=")[0] == "--input" or re.match(r"(-[fF]|--(raw-)?field=)?body=", a) for a in args):
        edited = [k for k, a in enumerate(args) if re.match(r"/?repos/.*/issues/[^/]+$", a)]
    else:
        return
    for issue in (args[k] for k in edited):
        named = re.match(r"(?:https://github\.com/|/?repos/)(.+)/issues/", issue)
        if named and named[1] != "{owner}/{repo}":
            if named[1] != REPO and not re.search(r"[$`]", named[1]):
                continue
        elif not here:
            continue
        if re.search(r"[$`]", issue):
            raise Problem("write the repository and the issue's number out: the hook can't tell whether it is the checklist of a release")
        number = issue.rpartition("/")[2].lstrip("#")
        if number.isdigit() and LABEL in gh("api", f"repos/{REPO}/issues/{number}", "-q", "[.labels[]?.name] | join(\" \")").split():
            raise Problem(f"{number} is the checklist of a release: only the user ticks it. To change its items: "
                          "tools/release-checklist.py write")


def before_command(command: str, cwd: str) -> None:
    if "gh" not in command or not re.search(r"\b(release|issues?)\b", command):  # fast path for every other command
        return
    gate = issues.shell()
    try:
        calls = list(gh_calls(gate, command, cwd))
    except gate.ParseError as e:
        if re.search(r"\bgh\s+release\s+(create|new|edit)\b", command):
            raise Problem(f"can't read this command ({e}). Run a plain `gh release create vX.Y.Z --target <sha> …`.")
        return
    for call in calls:
        look_at(*call)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("what", choices=["write", "check", "hook"])
    parser.add_argument("tag", nargs="?")
    parser.add_argument("--commit")
    parser.add_argument("--items", type=Path)
    a = parser.parse_args()
    if a.what == "hook":
        try:
            event = json.load(sys.stdin)
            before_command((event.get("tool_input") or {}).get("command") or "", event.get("cwd") or ".")
            return 0
        except Problem as e:
            print(f"release-checklist: blocked. {e}", file=sys.stderr)
        except Exception as e:  # a broken check must not let a release through
            print(f"release-checklist: {type(e).__name__}: {e}; blocked to be safe", file=sys.stderr)
        return 2
    if not a.tag or not a.commit or (a.what == "write" and not a.items):
        parser.error("write needs a tag, --commit and --items; check needs a tag and --commit")
    try:
        print(write(a.tag, a.commit, a.items.read_text(encoding="utf-8")) if a.what == "write"
              else f"The user is through with the checklist: {check(a.tag, a.commit)}")
        return 0
    except (Problem, RuntimeError) as e:
        print(f"{'::error::' if a.what == 'check' else ''}{e}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
