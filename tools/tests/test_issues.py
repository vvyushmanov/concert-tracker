#!/usr/bin/env python3
"""Tests for tools/issues.py. GitHub is faked: no request leaves the machine.

Run: python3 tools/tests/test_issues.py
"""
import contextlib
import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import issues  # noqa: E402


def issue(number, body="", subs=(), edited=None, reopened=None):
    return {"number": number, "title": f"issue {number}", "body": body, "lastEditedAt": edited,
            "subIssues": {"nodes": [{"number": n, "state": s, "closedAt": at} for n, s, at in subs]},
            "timelineItems": {"nodes": [{"createdAt": reopened}] if reopened else []}}


class Text(unittest.TestCase):
    def test_named_issues(self):
        for text, want in [("Part of #65", [65]), ("Closes #20; part of #70", [20, 70]), ("fixes: #3", [3]),
                           ("Part of #65, #72 and #80.", [65, 72, 80]), ("see #12, like #13", []), (None, [])]:
            self.assertEqual(issues.named_issues(text), want, text)

    def boxes(self, text):
        return [(t, x) for _, t, x in issues.boxes(text)]

    def test_boxes_skip_code(self):
        self.assertEqual(self.boxes("- [ ] a\n```\n- [ ] in code\n```\n* [X]  b  c \r\n- no box\n  - [x] nested\n1. [ ] d\n2) [x] e"),
                         [(False, "a"), (True, "b c"), (True, "nested"), (False, "d"), (True, "e")])
        self.assertEqual(self.boxes("```foo```\n- [ ] a"), [(False, "a")])  # code inside a line
        self.assertEqual(self.boxes("````\n~~~\n```\n- [ ] in code\n````\n- [ ] a"), [(False, "a")])

    def test_tick(self):
        body = "## Scope\r\n- [ ] Step one: do it\r\n- [ ] Step two\r\n- [x] Step three\r\n"
        self.assertEqual(issues.tick({1: body}, "- [x] Step one\n- [ ] Step two\n- [x] something else"),
                         {1: (body.replace("[ ] Step one", "[x] Step one"), ["Step one: do it"])})

    def test_tick_leaves_what_is_unclear(self):
        body = "- [ ] Step one\n- [ ] Step one and a half\n"
        self.assertEqual(issues.tick({1: body}, "- [x] Step"), {})
        self.assertEqual(issues.tick({1: body}, "- [x] Step one")[1][1], ["Step one"])  # the exact one
        two = {1: "- [ ] Tests", 2: "- [ ] Tests for the scheduler"}
        self.assertEqual(issues.tick(two, "- [x] Tests"), {1: ("- [x] Tests", ["Tests"])})
        self.assertEqual(issues.tick(two, "- [x] Test"), {})
        self.assertEqual(issues.tick({**two, 1: "- [x] Tests"}, "- [x] Tests"), {})  # done already

    def test_merged_into_main_only(self):
        def run(merged, base):
            pr = {"merged": merged, "body": "Part of #5\n- [x] a", "base": {"ref": base, "repo": {"default_branch": "main"}}}
            calls = []

            def gh(*args, stdin=None):
                calls.append(stdin)
                return json.dumps(pr if args[1].endswith("/pulls/7") else {"body": "- [ ] a"})
            with mock.patch.object(issues, "gh", gh), contextlib.redirect_stdout(io.StringIO()):
                issues.merged(7)
            return [json.loads(c)["body"] for c in calls if c]
        self.assertEqual(run(True, "main"), ["- [x] a"])
        self.assertEqual(run(True, "feat/parent"), [])
        self.assertEqual(run(False, "main"), [])


class Sweep(unittest.TestCase):
    def sweep(self, *found, dry_run=False):
        with mock.patch.object(issues, "open_issues", return_value=list(found)), \
                mock.patch.object(issues, "gh") as gh, contextlib.redirect_stdout(io.StringIO()):
            closed = issues.sweep(dry_run)
        self.assertEqual([int(c.args[2]) for c in gh.call_args_list], [] if dry_run else closed)
        return closed

    def test_parents_follow(self):
        self.assertEqual(self.sweep(issue(1, subs=[(2, "OPEN", None)]), issue(3, "- [x] a"),
                                    issue(2, subs=[(3, "OPEN", None), (4, "CLOSED", "2026-01-01")])), [3, 2, 1])

    def test_what_stays_open(self):
        self.assertEqual(self.sweep(
            issue(1), issue(2, "just text"), issue(3, "- [x] a\n- [ ] b"), issue(4, subs=[(9, "OPEN", None)]),
            issue(5, "- [ ] after the release", subs=[(8, "CLOSED", "2026-01-01")])), [])

    def test_reopened_stays_open_until_something_changes(self):
        subs = [(9, "CLOSED", "2026-01-02")]
        self.assertEqual(self.sweep(issue(1, "- [x] a", edited="2026-01-01", reopened="2026-01-03"),
                                    issue(2, subs=subs, reopened="2026-01-03"), issue(3, "- [x] a", reopened="2026-01-03")), [])
        self.assertEqual(self.sweep(issue(1, "- [x] a", edited="2026-01-04", reopened="2026-01-03"),
                                    issue(2, subs=subs, reopened="2026-01-01")), [1, 2])

    def test_dry_run(self):
        self.assertEqual(self.sweep(issue(1, "- [x] a"), dry_run=True), [1])


class Hook(unittest.TestCase):
    """What a Bash command starts, and what Claude is told."""

    def run_hook(self, command, output="", pr="", bodies=None, cwd="/"):
        self.started = []

        def start(number):
            self.started.append(number)
            return (bodies or {}).get(number, "")

        event = {"cwd": cwd, "tool_input": {"command": command}, "tool_response": {"stdout": output}}
        out = io.StringIO()
        with mock.patch.object(issues, "start", start), mock.patch.object(issues.sys, "stdin", io.StringIO(json.dumps(event))), \
                mock.patch.object(issues, "gh", return_value=json.dumps({"body": pr})), contextlib.redirect_stdout(out):
            issues.hook()
        return json.loads(out.getvalue())["hookSpecificOutput"]["additionalContext"] if out.getvalue() else ""

    def create(self, pr, bodies=None):
        return self.run_hook("cd x && gh pr create --base main --body-file f",
                             f"https://github.com/{issues.REPO}/pull/7\n", pr, bodies)

    def test_commit(self):
        with tempfile.TemporaryDirectory() as tmp:
            def git(name, *args, **env):
                subprocess.run(["git", "-C", f"{tmp}/{name}", "-c", "user.name=t", "-c", "user.email=t@t", *args],
                               check=True, capture_output=True, env={**os.environ, **env})

            def repo(name, origin, *messages):
                Path(tmp, name, "sub").mkdir(parents=True)
                git(name, "init", "-q", "-b", "main")
                git(name, "remote", "add", "origin", origin)
                old = "2026-01-01T00:00:00Z"
                git(name, "commit", "--allow-empty", "-m", "old (#1)", GIT_COMMITTER_DATE=old)
                git(name, "switch", "-qc", "work")
                for message in messages:
                    git(name, "commit", "--allow-empty", "-m", message)
                git(name, "switch", "-q", "main")  # as after `git commit ... && git switch main`
            mine = f"https://github.com/{issues.REPO}.git"
            repo("a", mine, "feat: a (#65)\n\nLike (#12).", "fix: b (#66)")
            repo("b", "git@github.com:someone/else.git", "b (#67)")
            repo("c", mine)
            for cwd, command, want in [
                    ("a", "git add -A && git commit -qm x && git switch -q main", [65, 66]),
                    ("a", "git commit -qF msg.txt && git push", [65, 66]),
                    ("a/sub", "cd sub && git commit -m x", [65, 66]),       # cwd has the cd already
                    ("a", "cd .. && git commit -m x", [65, 66]),
                    ("c", f"cd {tmp}/a && git commit -m x", [65, 66]),
                    ("c", f"cd {tmp}/b; git -C ../a commit -m x", [65, 66]),
                    ("b", "git commit -m 'b (#67)'", []),                   # another repository
                    ("c", "git commit -m 'c (#68)' | tail -1", []),         # it failed
                    ("a", "cat > f <<'E'\nafter git commit (#66)\nE", []), ("a", "git log --grep commit", [])]:
                self.run_hook(command, cwd=f"{tmp}/{cwd}")
                self.assertEqual(self.started, want, command)

    def test_other_commands_ask_nothing(self):
        self.run_hook('gh issue view 65; echo "(#65)"')
        self.assertEqual(self.started, [])

    def test_pr(self):
        body = {65: "- [ ] Step one\n- [x] Step zero"}
        self.assertIn("- [ ] Step one", self.create("Part of #65", body))
        self.assertEqual(self.started, [65])
        self.assertEqual(self.create("Part of #65\n- [x] Step one", body), "")
        self.assertEqual(self.create("Closes #65", body), "")
        self.assertIn("names no issue", self.create("Text only"))

    def test_a_failure_is_told_not_raised(self):
        with mock.patch.object(issues, "after_command", side_effect=RuntimeError("no network")):
            self.assertIn("no network", self.run_hook('git commit -m "a (#65)"'))


class Start(unittest.TestCase):
    def start(self, number, found):
        """found: number → (state, status, parent). The numbers set In Progress."""
        def graphql(query, number):
            state, status, parent = found[number]
            if state is None:
                return {"repository": {"issueOrPullRequest": {}}} if status else {"repository": {"issueOrPullRequest": None}}
            field = {"id": "F", "options": [{"id": "t", "name": "Todo"}, {"id": "p", "name": "In Progress"}]}
            return {"repository": {"issueOrPullRequest": {
                "state": state, "body": f"text {number}", "parent": {"number": parent} if parent else None,
                "projectItems": {"nodes": [{"id": number, "project": {"id": "P", "number": issues.PROJECT, "field": field},
                                            "fieldValueByName": {"name": status} if status else None}]}}}}
        done = []

        def gh(*args, stdin):
            v = json.loads(stdin)["variables"]
            self.assertEqual(v["option"], "p")
            done.append(v["item"])
            return "{}"
        with mock.patch.object(issues, "graphql", graphql), mock.patch.object(issues, "gh", gh):
            self.text = issues.start(number)
        return done

    def test_the_parents_too(self):
        self.assertEqual(self.start(3, {3: ("OPEN", "Todo", 2), 2: ("OPEN", "In Progress", 1), 1: ("OPEN", None, None)}), [3, 1])
        self.assertEqual(self.text, "text 3")

    def test_reopened(self):
        self.assertEqual(self.start(3, {3: ("OPEN", "Done", None)}), [3])

    def test_closed_or_no_issue(self):
        self.assertEqual(self.start(3, {3: ("CLOSED", "Done", None)}), [])
        self.assertEqual(self.start(3, {3: (None, True, None)}), [])   # a pull request
        self.assertEqual(self.start(3, {3: (None, None, None)}), [])   # no such number


if __name__ == "__main__":
    unittest.main()
