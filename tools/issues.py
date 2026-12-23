#!/usr/bin/env python3
"""Keeps the issues true to the work, so that nobody has to remember it.

  issues.py hook          After a Bash command of Claude Code (PostToolUse, JSON on stdin): an issue
                          named in a commit, "(#65)", or in a new PR, "Part of #65", is In Progress on
                          the roadmap, and so are its parents.
  issues.py merged <pr>   The boxes a merged PR has in its text as "- [x] ..." are ticked in the issues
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

import json
import os
import re
import subprocess
import sys

REPO = os.environ.get("GITHUB_REPOSITORY") or "vvyushmanov/concert-tracker"
PROJECT = 3  # "Concert Tracker Roadmap"

BOX = re.compile(r"^(\s*[-*+] \[)([ xX])(\]\s+)(.*?)\s*$")
FENCE = re.compile(r"^\s*(```|~~~)")
LIST = r"(#\d+(?:(?:\s*,\s*(?:and\s+)?|\s+and\s+)#\d+)*)"
NAMES = re.compile(r"\b(?:part of|close[sd]?|fix(?:e[sd])?|resolve[sd]?):?\s+" + LIST, re.I)
COMMIT = re.compile(r"\bgit\b[^\n]*\bcommit\b")
COMMIT_ISSUE = re.compile(r"\(#(\d+)\)")
PR_CREATE = re.compile(r"\bgh\b[^\n]*\bpr\s+(?:create|new)\b")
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
    found, fenced = [], False
    for i, line in enumerate((text or "").splitlines()):
        if FENCE.match(line):
            fenced = not fenced
        elif not fenced and (m := BOX.match(line)):
            found.append((i, m[2] != " ", " ".join(m[4].split())))
    return found


def named_issues(text: str) -> list[int]:
    """The issues a PR's text says it closes or is part of."""
    return sorted({int(n) for m in NAMES.finditer(text or "") for n in re.findall(r"#(\d+)", m[1])})


def tick(issue_text: str, pr_text: str) -> tuple[str, list[str]]:
    """The issue's text with the boxes ticked that the PR's text has ticked, and which they were."""
    lines, ticked = issue_text.splitlines(keepends=True), []
    for _, done, wanted in boxes(pr_text):
        if not done or not wanted:
            continue
        hits = [(i, text) for i, was, text in boxes(issue_text) if not was and text.startswith(wanted)]
        exact = [h for h in hits if h[1] == wanted]
        if len(exact or hits) != 1:
            continue  # none of this issue's boxes, or it could be several
        i, text = (exact or hits)[0]
        lines[i] = re.sub(r"\[ \]", "[x]", lines[i], count=1)
        ticked.append(text)
    return "".join(lines), ticked


# --- merged -------------------------------------------------------------------------------

def merged(number: int) -> None:
    pr = json.loads(gh("api", f"repos/{REPO}/pulls/{number}"))
    if not pr["merged"]:
        print(f"PR {number} is not merged")
        return
    for issue in named_issues(pr["body"]):
        data = json.loads(gh("api", f"repos/{REPO}/issues/{issue}"))
        text, ticked = tick(data["body"] or "", pr["body"])
        if ticked:
            gh("api", "-X", "PATCH", f"repos/{REPO}/issues/{issue}", "--input", "-",
               stdin=json.dumps({"body": text}))
        print(f"#{issue}: {len(ticked)} box(es) ticked", *ticked, sep="\n  ")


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


def start(number: int) -> str | None:
    """Puts an open issue and its parents In Progress, unless they already are. The issue's text."""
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
            if project["number"] != PROJECT or (item["fieldValueByName"] or {}).get("name") not in (None, "Todo"):
                continue
            option = next(o["id"] for o in project["field"]["options"] if o["name"] == "In Progress")
            json.loads(gh("api", "graphql", "--input", "-", stdin=json.dumps({"query": SET_STATUS, "variables": {
                "project": project["id"], "item": item["id"], "field": project["field"]["id"], "option": option}})))
        number = (issue["parent"] or {}).get("number")
    return text


def after_command(command: str, output: str) -> str | None:
    """What a Bash command says about issues, done. Returns what Claude should know, if anything."""
    if COMMIT.search(command):
        for number in sorted({int(n) for n in COMMIT_ISSUE.findall(command)}):
            start(number)
    if not PR_CREATE.search(command) or not (url := PR_URL.search(output)):
        return None
    text = json.loads(gh("api", f"repos/{REPO}/pulls/{url[1]}"))["body"] or ""
    named = named_issues(text)
    if not named:
        return (f"PR {url[1]} names no issue. If it belongs to one, add `Closes #<n>` or `Part of #<n>` to its "
                f"text: gh api -X PATCH repos/{REPO}/pulls/{url[1]} -F body=@<file>.")
    notes = []
    for number in named:
        issue = start(number)
        left = [t for _, ticked, t in boxes(issue or "") if not ticked]
        if left and not tick(issue, text)[1] and not re.search(rf"\b(?:close|fix|resolve)\w*:?\s+#{number}\b", text, re.I):
            notes.append(f"Open boxes of #{number}:\n" + "\n".join(f"- [ ] {t}" for t in left))
    if not notes:
        return None
    return (f"PR {url[1]} ticks no box of its issue. Those it completes belong in its text as `- [x] <start of the "
            "box>`: they are ticked in the issue at the merge, and with the last one the issue is closed. "
            "If it completes none, leave it.\n" + "\n".join(notes))


def hook() -> None:
    event = json.load(sys.stdin)
    command = (event.get("tool_input") or {}).get("command") or ""
    if not (COMMIT.search(command) or PR_CREATE.search(command)):
        return
    response = event.get("tool_response")
    output = response.get("stdout") or "" if isinstance(response, dict) else str(response or "")
    try:
        note = after_command(command, output)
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
