#!/usr/bin/env python3
"""Keeps the issues true to the work, so that nobody has to remember it.

  issues.py hook          After a Bash command of Claude Code (PostToolUse, JSON on stdin): an issue
                          named in a commit's subject, "(#65)", or in a new PR, "Part of #65", is In
                          Progress on the roadmap, and so are its parents.
  issues.py merged <pr>   The boxes a PR merged into main has in its text as "- [x] ..." are ticked in the issues
                          it names. The start of a box's text is enough.
  issues.py sweep [--dry-run]
                          Closes every open issue that is done: it has sub-issues or boxes, all of them
                          closed or ticked. Then its parent, if that was the last one.

The last two run in .github/workflows/issues.yml. GitHub itself closes an issue whose PR says
"Closes #65", and moves closed issues to Done. The roadmap is a private project that a workflow's token
can't see, so In Progress is set from here, with the login of whoever runs `gh`.

Something an issue still waits for is an unticked box in it. An issue somebody reopened stays open until
its text or its sub-issues change.
"""
from __future__ import annotations

import importlib.util
import json
import os
import re
import subprocess
import sys
from pathlib import Path

REPO = os.environ.get("GITHUB_REPOSITORY") or "vvyushmanov/concert-tracker"
PROJECT = 3  # "Concert Tracker Roadmap"

BOX = re.compile(r"^(\s*(?:[-*+]|\d+[.)])\s+\[)([ xX])(\]\s+)(.*?)\s*$")
FENCE = re.compile(r"^\s*(`{3,}|~{3,})(.*)$")
LIST = r"(#\d+(?:(?:\s*,\s*(?:and\s+)?|\s+and\s+)#\d+)*)"
NAMES = re.compile(r"\b(?:part of|close[sd]?|fix(?:e[sd])?|resolve[sd]?):?\s+" + LIST, re.I)
COMMIT_ISSUE = re.compile(r"\(#(\d+)\)")
# The words of a command, joined by \0: git, its own options, commit.
GIT_COMMIT = re.compile(r"(?:^|[\0/])git(?:\0-[Cc]\0[^\0]*|\0-[^\0]*)*\0commit(?=\0|$)")
CHECKLIST = "release-checklist"  # the label of a release's checklist (tools/release-checklist.py): only the user ticks it
PR_URL = re.compile(r"https://github\.com/" + re.escape(REPO) + r"/pull/(\d+)")


def gh(*args: str, stdin: str | None = None) -> str:
    done = subprocess.run(["gh", *args], input=stdin, capture_output=True, text=True, timeout=60)
    if done.returncode:
        raise RuntimeError(f"gh {' '.join(args[:3])}: {done.stderr.strip() or done.stdout.strip()}")
    return done.stdout


def graphql(query: str, **variables) -> dict:
    owner, name = REPO.split("/")
    body = {"query": query, "variables": {"owner": owner, "name": name, **variables}}
    return json.loads(gh("api", "graphql", "--input", "-", stdin=json.dumps(body)))["data"]


# --- the text of an issue or a PR ---------------------------------------------------------

def boxes(text: str) -> list[tuple[int, bool, str]]:
    """(line number, ticked, text) of every box that isn't in a code block."""
    found, fence = [], None
    for i, line in enumerate((text or "").splitlines()):
        mark = FENCE.match(line)
        if fence:
            if mark and mark[1].startswith(fence) and not mark[2].strip():
                fence = None
        elif mark and not (mark[1][0] == "`" and "`" in mark[2]):  # else it is code inside a line
            fence = mark[1]
        elif m := BOX.match(line):
            found.append((i, m[2] != " ", " ".join(m[4].split())))
    return found


def named_issues(text: str) -> list[int]:
    """The issues a PR's text says it closes or is part of."""
    return sorted({int(n) for m in NAMES.finditer(text or "") for n in re.findall(r"#(\d+)", m[1])})


def tick(texts: dict[int, str], pr_text: str) -> dict[int, tuple[str, list[str]]]:
    """texts: issue → its text. For the issues with a box the PR's text has ticked: the new text, and
    which boxes. All issues at once, so that a box meant for one never ticks a similar one in another."""
    lines = {n: text.splitlines(keepends=True) for n, text in texts.items()}
    ticked: dict[int, list[str]] = {}
    for _, done, wanted in boxes(pr_text):
        if not done or not wanted:
            continue
        hits = [(n, i, was, box) for n, text in texts.items() for i, was, box in boxes(text) if box.startswith(wanted)]
        hits = [h for h in hits if h[3] == wanted] or hits
        if len(hits) != 1 or hits[0][2]:
            continue  # no box of these issues, or it could be several, or it is ticked already
        n, i, _, box = hits[0]
        lines[n][i] = lines[n][i].replace("[ ]", "[x]", 1)
        ticked.setdefault(n, []).append(box)
    return {n: ("".join(lines[n]), done) for n, done in ticked.items()}


# --- merged -------------------------------------------------------------------------------

def merged(number: int) -> None:
    pr = json.loads(gh("api", f"repos/{REPO}/pulls/{number}"))
    if not pr["merged"] or pr["base"]["ref"] != pr["base"]["repo"]["default_branch"]:
        print(f"PR {number} is not merged into the default branch")
        return
    named = named_issues(pr["body"])
    found = {n: json.loads(gh("api", f"repos/{REPO}/issues/{n}")) for n in named}
    texts = {n: i["body"] or "" for n, i in found.items() if CHECKLIST not in [label["name"] for label in i.get("labels", [])]}
    changed = tick(texts, pr["body"] or "")
    for n, (text, _) in changed.items():
        gh("api", "-X", "PATCH", f"repos/{REPO}/issues/{n}", "--input", "-", stdin=json.dumps({"body": text}))
    for n in named:
        ticked = changed.get(n, ("", []))[1]
        print(f"#{n}: {len(ticked)} box(es) ticked", *ticked, sep="\n  ")


# --- sweep --------------------------------------------------------------------------------

OPEN_ISSUES = """query($owner:String!,$name:String!,$after:String){repository(owner:$owner,name:$name){
  issues(states:OPEN,first:50,after:$after){pageInfo{hasNextPage endCursor} nodes{
    number title body lastEditedAt subIssues(first:100){nodes{number state closedAt}}
    timelineItems(last:1,itemTypes:[REOPENED_EVENT]){nodes{... on ReopenedEvent{createdAt}}}}}}}"""


def open_issues() -> list[dict]:
    found, after = [], None
    while True:
        page = graphql(OPEN_ISSUES, after=after)["repository"]["issues"]
        found += page["nodes"]
        if not page["pageInfo"]["hasNextPage"]:
            return found
        after = page["pageInfo"]["endCursor"]


def why_done(issue: dict) -> str | None:
    """What makes this open issue a finished one, or None."""
    subs, own = issue["subIssues"]["nodes"], boxes(issue["body"])
    if not subs and not own:
        return None
    if any(s["state"] == "OPEN" for s in subs) or not all(ticked for _, ticked, _ in own):
        return None
    reopened = [e["createdAt"] for e in issue["timelineItems"]["nodes"]]
    changed = [t for t in [issue["lastEditedAt"], *(s["closedAt"] for s in subs)] if t]
    if reopened and reopened[0] >= max(changed, default=""):
        return None
    parts = [f"{'all' if len(subs) > 1 else 'its'} {len(subs)} sub-issue{'s are' if len(subs) > 1 else ' is'} closed"] if subs else []
    parts += ["every box is ticked"] if own else []
    return " and ".join(parts)


def sweep(dry_run: bool = False) -> list[int]:
    issues, closed = open_issues(), []
    while True:
        ready = [(i, why) for i in issues if i["number"] not in closed and (why := why_done(i))]
        if not ready:
            break
        for issue, why in ready:
            number = issue["number"]
            print(f"#{number} {issue['title']}: {why}{' (dry run)' if dry_run else ', closing'}")
            if not dry_run:
                gh("issue", "close", str(number), "--repo", REPO, "--reason", "completed", "--comment",
                   f"{why[0].upper()}{why[1:]}, so this is done. If something is left, reopen it and add "
                   "that as an unticked box.")
            closed.append(number)
            for other in issues:
                for sub in other["subIssues"]["nodes"]:
                    if sub["number"] == number:
                        sub["state"] = "CLOSED"
                        sub["closedAt"] = "9999"  # just now: later than any reopening
    print(f"{len(issues)} open, {len(closed)} done")
    return closed


# --- hook ---------------------------------------------------------------------------------

ON_ROADMAP = """query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){
  issueOrPullRequest(number:$number){... on Issue{state body parent{number}
    projectItems(first:10){nodes{id project{id number field(name:"Status"){
      ... on ProjectV2SingleSelectField{id options{id name}}}}
      fieldValueByName(name:"Status"){... on ProjectV2ItemFieldSingleSelectValue{name}}}}}}}}"""
SET_STATUS = """mutation($project:ID!,$item:ID!,$field:ID!,$option:String!){updateProjectV2ItemFieldValue(
  input:{projectId:$project,itemId:$item,fieldId:$field,value:{singleSelectOptionId:$option}}){clientMutationId}}"""


def shell():
    """The hook that guards `gh pr create`: it can read a shell command properly."""
    spec = importlib.util.spec_from_file_location(
        "codex_pr_gate", Path(__file__).resolve().parents[1] / ".claude/hooks/codex-pr-gate.py")
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module  # its dataclasses look themselves up there
    spec.loader.exec_module(module)
    return module


def is_ours(place: str) -> bool:
    """Whether a directory is a checkout of this repository."""
    origin = subprocess.run(["git", "-C", place, "remote", "get-url", "origin"], capture_output=True, text=True)
    return re.search(rf"[:/]{re.escape(REPO)}(\.git)?/?$", origin.stdout.strip()) is not None


def committed(command: str, cwd: str) -> list[int]:
    """The issues in the subjects of the commits made in this repository in the last ten minutes, where
    a Bash command has just run `git commit`. Its own text may be about anything, and it may have made
    several or moved on to another branch, so git's record of HEAD says what was committed. An issue of
    an earlier commit is In Progress already."""
    gate, places = shell(), set()

    def look(tokens, place, depth=0):
        for kind, cmd in gate.commands(tokens):
            if kind != "cmd" or depth > 5:
                continue
            words = cmd.words
            if words[:1] == ["cd"]:
                place = gate._cd(place, words[1:], cmd.dynamic[1:]) or cwd
            git = GIT_COMMIT.search("\0".join(words))
            if git:
                there = re.search(r"\0-C\0([^\0]+)", git[0])
                # cwd too: the hook runs after the command, so a relative `cd` may be in it already.
                places.update({cwd, os.path.join(place, os.path.expanduser(there[1])) if there else place})
            for sub in cmd.subs:
                look(sub, place, depth + 1)

    look(gate.Lexer(command).tokens(), cwd)
    found = set()
    for place in filter(os.path.isdir, places):
        if is_ours(place):
            made = subprocess.run(["git", "-C", place, "log", "-g", "-30", "--since=10 minutes ago", "--format=%gs"],
                                  capture_output=True, text=True)
            for entry in made.stdout.splitlines():
                if entry.startswith("commit"):  # "commit: <subject>", "commit (amend): ..."
                    found.update(int(n) for n in COMMIT_ISSUE.findall(entry))
    return sorted(found)


def start(number: int) -> str | None:
    """Puts an open issue and its parents In Progress, unless they already are (one that was reopened
    may still say Done). The issue's text."""
    text = None
    seen = set()
    while number and number not in seen:
        seen.add(number)
        issue = graphql(ON_ROADMAP, number=number)["repository"]["issueOrPullRequest"]
        if not issue or issue["state"] != "OPEN":  # {} for a pull request
            break
        text = issue["body"] if text is None else text
        for item in issue["projectItems"]["nodes"]:
            project = item["project"]
            if project["number"] != PROJECT or (item["fieldValueByName"] or {}).get("name") == "In Progress":
                continue
            option = next(o["id"] for o in project["field"]["options"] if o["name"] == "In Progress")
            json.loads(gh("api", "graphql", "--input", "-", stdin=json.dumps({"query": SET_STATUS, "variables": {
                "project": project["id"], "item": item["id"], "field": project["field"]["id"], "option": option}})))
        number = (issue["parent"] or {}).get("number")
    return text


def after_command(command: str, output: str, cwd: str) -> str | None:
    """What a Bash command says about issues, done. Returns what Claude should know, if anything."""
    if "commit" in command:
        for number in committed(command, cwd):
            start(number)
    url = PR_URL.search(output)
    if not url or not shell().find_pr_creates(command, None):
        return None
    text = json.loads(gh("api", f"repos/{REPO}/pulls/{url[1]}"))["body"] or ""
    named = named_issues(text)
    if not named:
        return (f"PR {url[1]} names no issue. If it belongs to one, add `Closes #<n>` or `Part of #<n>` to its "
                f"text: gh api -X PATCH repos/{REPO}/pulls/{url[1]} -F body=@<file>.")
    notes = []
    texts = {number: start(number) or "" for number in named}
    done = tick(texts, text)
    for number in named:
        left = [t for _, ticked, t in boxes(texts[number]) if not ticked]
        if left and number not in done and not re.search(rf"\b(?:close|fix|resolve)\w*:?\s+#{number}\b", text, re.I):
            notes.append(f"Open boxes of #{number}:\n" + "\n".join(f"- [ ] {t}" for t in left))
    if not notes:
        return None
    return (f"PR {url[1]} ticks no box of its issue. Those it completes belong in its text as `- [x] <start of the "
            "box>`: they are ticked in the issue at the merge, and with the last one the issue is closed. "
            "If it completes none, leave it.\n" + "\n".join(notes))


def hook() -> None:
    event = json.load(sys.stdin)
    command = (event.get("tool_input") or {}).get("command") or ""
    if "git" not in command and "gh" not in command:
        return
    response = event.get("tool_response")
    output = response.get("stdout") or "" if isinstance(response, dict) else str(response or "")
    try:
        note = after_command(command, output, event.get("cwd") or os.getcwd())
    except Exception as e:  # the command itself is done: say it, never fail it
        note = f"tools/issues.py could not update the roadmap: {e}"
    if note:
        print(json.dumps({"hookSpecificOutput": {"hookEventName": "PostToolUse", "additionalContext": note}}))


def main(argv: list[str]) -> int:
    if argv == ["hook"]:
        hook()
    elif argv and argv[0] == "sweep" and argv[1:] in ([], ["--dry-run"]):
        sweep(dry_run=bool(argv[1:]))
    elif len(argv) == 2 and argv[0] == "merged" and argv[1].isdigit():
        merged(int(argv[1]))
    else:
        print(__doc__, file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
