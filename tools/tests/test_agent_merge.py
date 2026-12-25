#!/usr/bin/env python3
"""Tests for tools/agent-merge.py. GitHub is faked: no request leaves the machine.

Run: python3 tools/tests/test_agent_merge.py
"""
import importlib.util
import io
import json
import re
import sys
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tools"))
import issues  # noqa: E402

spec = importlib.util.spec_from_file_location("agent_merge", ROOT / "tools/agent-merge.py")
hook = importlib.util.module_from_spec(spec)
spec.loader.exec_module(hook)

REPO = issues.REPO
URL = f"https://github.com/{REPO}/pull"
# PR → the branch it goes into, and what it changes. 7 has the agent in it, the branch `agent` is 7.
PRS = {7: ("main", ["README.md", "agent/package.json"]), 8: ("main", ["concert-tracker/agent/x.ts", "docs/agent.md"]), 9: ("other", ["agent/main.js"]),
       10: ("main", [".github/workflows/agent.yml"])}


def gh(*args, stdin=None):
    if args[:2] == ("pr", "view"):
        number = 7 if args[2] == "agent" else int(args[2].rpartition("/")[2])
        return json.dumps({"number": number, "baseRefName": PRS[number][0]})
    return "\n".join(PRS[int(re.search(r"/pulls/(\d+)/files", args[2])[1])][1])


class Hook(unittest.TestCase):
    def setUp(self):
        for patch in (mock.patch.object(hook, "gh", gh), mock.patch.object(issues, "is_ours", lambda place: place != "/tmp"),
                      mock.patch.object(hook.subprocess, "run", lambda *a, **k: mock.Mock(stdout="agent\n"))):
            patch.start()
            self.addCleanup(patch.stop)

    def run_hook(self, command=None, **event):
        """The exit code, what the user is asked, and what Claude is told."""
        event = {"tool_name": "Bash", "tool_input": {"command": command}, "cwd": "/", "permission_mode": "auto", **event}
        with mock.patch("sys.stdin", io.StringIO(json.dumps(event))), mock.patch("sys.stdout", io.StringIO()) as out, mock.patch("sys.stderr", io.StringIO()) as err:
            code = hook.main()
        said = json.loads(out.getvalue())["hookSpecificOutput"] if out.getvalue() else {}
        self.assertIn(said.get("permissionDecision"), (None, "ask"))
        return code, said.get("permissionDecisionReason"), err.getvalue()

    def test_asks(self):
        for command in ["gh pr merge 7 --merge", "gh pr merge --auto --merge 7", f"gh pr merge {URL}/7 -m", f"cd /tmp && gh pr merge {URL.replace('https', 'http')}/7 -m", f"cd /tmp && gh pr merge 7 --repo {REPO} --merge",
                        f'R={REPO}; gh pr merge 7 --repo $R --merge --match-head-commit "$H"', f"gh -R {REPO} pr merge 7", "gh pr merge --merge", "gh pr merge agent -s",
                        "gh pr merge -t 8 7", "gh pr merge 8 --merge && gh pr merge 7 --merge", "bash -c 'gh pr merge 7 --merge'", "x=$(gh pr merge 7 -m)",
                        f"gh api -X PUT repos/{REPO}/pulls/7/merge", "gh api --method=PUT repos/{owner}/{repo}/pulls/7/merge -f merge_method=merge",
                        'gh api -XPUT "repos/$R/pulls/7/merge"', "gh api -X PUT repos/:owner/:repo/pulls/7/merge", f"cd /tmp && gh pr -R {REPO} merge 7 --merge",
                        f"cd /tmp && gh --repo={REPO} pr merge 7", f"cd /tmp && gh pr merge 7 --repo github.com/{REPO}", f"cd /tmp && gh pr merge 7 -R https://github.com/{REPO}.git"]:
            code, asked, _ = self.run_hook(command)
            self.assertEqual(code, 0, command)
            self.assertIn("PRODUCTION", asked or "", command)
            self.assertIn("PR 7 changes agent/package.json", asked, command)
        self.assertIn("PR 10", self.run_hook("gh pr merge 10 --merge")[1])

    def test_goes_on(self):
        for command in ["gh pr merge 8 --merge", "gh pr merge 9 --merge", "gh pr merge 7 --disable-auto", "gh pr merge --help", "gh pr view 7 --json mergedAt",
                        "gh pr merge 7 -R someone/else", "cd /tmp && gh pr merge 7", "gh pr merge https://github.com/a/b/pull/7", f"gh api repos/{REPO}/pulls/7/merge",
                        "gh api -X PUT repos/a/b/pulls/7/merge", "echo 'gh pr merge 7'", "git commit -m 'gh pr merge 7'", "cat <<'EOF'\ngh pr merge 7\nEOF", "git merge origin/main", "ls",
                        "gh api graphql -f query='{viewer{login}}' # no merge", "gh pr -R someone/else merge 7", 'for n in 7 8; do gh pr merge "https://github.com/a/b/pull/$n" -m; done', "gh pr view 7 --json body -q .body | grep mergePullRequest"]:
            self.assertEqual(self.run_hook(command), (0, None, ""), command)

    def test_blocked_when_it_cant_tell(self):
        for command in ['for n in 7 8; do gh pr merge "$n" --merge; done', "gh pr merge $(cat n) --merge", f'gh api -X PUT "repos/{REPO}/pulls/$n/merge"',
                        "gh api graphql -f query='mutation{enablePullRequestAutoMerge(input:{}){clientMutationId}}'", "gh pr merge 7 --merge 'open",
                        f'for n in 7 8; do gh pr merge "{URL}/$n" --merge; done', 'gh pr merge "https://github.com/$R/pull/7" --merge',
                        "gh api /graphql -f query='mutation{mergePullRequest(input:{}){clientMutationId}}'",
                        "gh api graphql --input - <<'EOF'\n{\"query\":\"mutation{mergePullRequest(input:{}){clientMutationId}}\"}\nEOF",
                        "Q='mutation{enablePullRequestAutoMerge(input:{}){clientMutationId}}'; gh api graphql -f query=\"$Q\""]:
            code, asked, said = self.run_hook(command)
            self.assertEqual((code, asked), (2, None), command)
            self.assertIn("gh pr merge <number>", said, command)
        with mock.patch.object(hook, "gh", side_effect=RuntimeError("no network")):
            self.assertEqual(self.run_hook("gh pr merge 8 --merge")[0], 2)

    def test_the_apps_auto_merge(self):
        def tool(enabled, url):
            return self.run_hook(tool_name=hook.APP_TOOL, tool_input={"enabled": enabled, "url": url})
        self.assertIn("PR 7", tool(True, f"{URL}/7")[1])
        for enabled, url in [(True, f"{URL}/8"), (False, f"{URL}/7"), (True, "https://github.com/a/b/pull/7")]:
            self.assertEqual(tool(enabled, url), (0, None, ""))

    def test_nobody_to_ask(self):
        code, asked, said = self.run_hook("gh pr merge 7 --merge", permission_mode="bypassPermissions")
        self.assertEqual((code, asked), (2, None))
        self.assertIn("on GitHub", said)

    def test_the_paths_are_the_workflows(self):
        on_main = re.search(r"  push:\n    branches: \[main\]\n    paths: (\[.*\])\n", (ROOT / ".github/workflows/agent.yml").read_text())
        self.assertEqual([p.removesuffix("**") for p in json.loads(on_main[1])], list(hook.ROLLS_OUT))

    def test_it_is_switched_on(self):
        settings = json.loads((ROOT / ".claude/settings.json").read_text())["hooks"]["PreToolUse"]
        on = {tool for group in settings for tool in group["matcher"].split("|") if any("agent-merge.py" in h["command"] for h in group["hooks"])}
        self.assertEqual(on, {"Bash", hook.APP_TOOL})


if __name__ == "__main__":
    unittest.main()
