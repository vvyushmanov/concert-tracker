#!/usr/bin/env python3
"""Tests for tools/release-checklist.py. GitHub is faked: no request leaves the machine.

Run: python3 tools/tests/test_release_checklist.py
"""
import importlib.util
import json
import sys
import unittest
from pathlib import Path
from unittest import mock

TOOLS = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(TOOLS))
import issues  # noqa: E402

spec = importlib.util.spec_from_file_location("release_checklist", TOOLS / "release-checklist.py")
lists = importlib.util.module_from_spec(spec)
spec.loader.exec_module(lists)

OWNER = issues.REPO.split("/")[0]
SHA, OTHER = "a" * 40, "b" * 40
ITEMS = "What it is about.\n\n## Before the release\n\n- [ ] Maps\n- [ ] Music\n\n## After the release\n\n- [ ] Keys\n"


def checklist(items=ITEMS, build=SHA, number=5, tag="v1.6.0", login=OWNER, state="open", reason=None):
    return {"number": number, "title": f"Release {tag}: checklist", "body": f"Build: `{build}` (x)\n\n{items}", "state": state,
            "state_reason": reason, "user": {"login": login}, "html_url": f"https://github.com/{issues.REPO}/issues/{number}"}


class Case(unittest.TestCase):
    """`self.found` are the issues with the label, `self.sent` what was written to GitHub."""

    def setUp(self):
        self.found, self.sent = [], []
        self.draft_target = SHA
        patch = mock.patch.object(lists, "gh", self.gh)
        patch.start()
        self.addCleanup(patch.stop)

    def gh(self, *args, stdin=None):
        path = next((a for a in args if a.startswith("repos/")), "")
        if stdin:
            self.sent.append((path.rpartition("/")[2], json.loads(stdin)))
            return json.dumps({"html_url": "made"})
        if "/issues?" in path:
            return "\n".join(json.dumps(i) for i in self.found)
        if "/compare/" in path:
            return "diverged" if OTHER in path else "ahead"
        if "/commits/" in path:
            return {SHA[:7]: SHA, "main": OTHER}.get(path.rpartition("/")[2], path.rpartition("/")[2])
        if "/issues/" in path:
            return issues.CHECKLIST if path.endswith("/5") else "bug"
        if args[:2] == ("release", "view"):
            return self.draft_target if "targetCommitish" in args else "v1.5.0"
        return ""

    def problem(self, does):
        with self.assertRaises(lists.Problem) as caught:
            does()
        return str(caught.exception)


class Check(Case):
    def check(self, *found):
        self.found = list(found)
        return lists.check("v1.6.0", SHA)

    def test_ticked(self):
        ticked = ITEMS.replace("[ ] M", "[x] M")
        self.assertTrue(self.check(checklist(ticked)).endswith("/5"))  # what comes after the release may be open
        self.assertTrue(self.check(checklist(ticked.replace("\n", "\r\n"))))  # as GitHub's page saves it
        self.assertTrue(self.check(checklist(ticked.replace("## After the release", "- [x] Phone")
                                             .replace("[ ] Keys", "[x] Keys"), state="closed", reason="completed")))

    def test_open(self):
        said = self.problem(lambda: self.check(checklist(ITEMS.replace("[ ] Maps", "[x] Maps"))))
        self.assertIn("1 of 2", said)
        self.assertIn("- [ ] Music", said)
        self.assertNotIn("Keys", said)

    def test_not_the_list(self):
        ticked = ITEMS.replace("[ ]", "[x]")
        for found, said in [([], "no checklist"), ([checklist(ticked, build=OTHER)], "for the build " + OTHER),
                            ([checklist(ticked, login="somebody")], "no checklist"), ([checklist(ticked, tag="v1.6.00")], "no checklist"),
                            ([checklist(ticked, reason="not_planned")], "no checklist"),
                            ([checklist(ticked), checklist(ticked, number=6)], "several"),
                            ([checklist("- [x] a")], "no box"), ([checklist("## Before the release\n\nNothing.")], "no box")]:
            self.assertIn(said, self.problem(lambda: self.check(*found)))


class Write(Case):
    def test_new(self):
        self.assertEqual(lists.write("v1.6.0", SHA[:7], ITEMS), "made")
        (where, issue), = self.sent
        self.assertEqual((where, issue["title"], issue["labels"]), ("issues", "Release v1.6.0: checklist", [issues.CHECKLIST]))
        self.assertEqual(lists.BUILD.search(issue["body"])[1], SHA)
        self.assertEqual([t for _, _, t in lists.before(issue["body"])], ["Maps", "Music"])

    def test_change_keeps_what_the_user_ticked(self):
        self.found = [checklist(ITEMS.replace("[ ]", "[x]"), state="closed", reason="completed")]
        lists.write("v1.6.0", SHA, ITEMS.replace("Music", "Music, on a phone"))
        (where, issue), = self.sent
        self.assertEqual((where, issue["state"]), ("5", "open"))
        self.assertEqual([(done, t) for _, done, t in issues.boxes(issue["body"])],
                         [(True, "Maps"), (False, "Music, on a phone"), (True, "Keys")])

    def rebuild(self, body, commit):
        """The list as it was, written again for a build. What is under "Before the release" then."""
        self.found, self.sent = [{**checklist(), "body": body}], []
        lists.write("v1.6.0", commit, ITEMS)
        body = self.sent[0][1]["body"]
        self.assertEqual(lists.BUILD.search(body)[1], commit)
        return body, [(done, t.split("compare/")[-1][:83] if t.startswith("**Another") else t) for _, done, t in lists.before(body)]

    def test_another_build_wants_another_look(self):
        first, second, third = SHA, "c" * 40, "d" * 40
        ticked = [(True, "Maps"), (True, "Music")]
        body, todo = self.rebuild(checklist(ITEMS.replace("[ ]", "[x]"))["body"], second)
        self.assertEqual(todo, [(False, f"{first}...{second}"), *ticked])
        self.assertEqual(self.rebuild(body, second)[1], todo)  # written again: the box stays
        self.assertEqual(self.rebuild(body.replace("\n", "\r\n"), third)[1][0], (False, f"{first}...{third}"))  # never looked at the second
        looked = body.replace("- [ ] **Another", "- [x] **Another")
        self.assertEqual(self.rebuild(looked, second)[1], [(True, f"{first}...{second}"), *ticked])
        self.assertEqual(self.rebuild(looked, third)[1], [(False, f"{second}...{third}"), *ticked])
        self.assertEqual(len(self.rebuild(checklist()["body"], second)[1]), 2)  # nothing ticked yet: nothing to ask

    def test_refused(self):
        for tag, commit, items, said in [("1.6", SHA, ITEMS, "vX.Y.Z"), ("v1.6.0", SHA, "- [ ] a", "heading"),
                                         ("v1.6.0", SHA, ITEMS.replace("[ ] Maps", "[x] Maps"), "Only the user"),
                                         ("v1.6.0", SHA, ITEMS.replace("Keys", "Maps"), "same text"), ("v1.6.0", OTHER, ITEMS, "not on main")]:
            self.assertIn(said, self.problem(lambda: lists.write(tag, commit, items)))
        self.assertEqual(self.sent, [])


class Hook(Case):
    def setUp(self):
        super().setUp()
        patch = mock.patch.object(issues, "is_ours", lambda place: place != "/tmp")
        patch.start()
        self.addCleanup(patch.stop)

    def allowed(self, command):
        lists.before_command(command, "/")

    def test_release(self):
        publish = [f"gh release create v1.6.0 --target {SHA} --title v1.6.0 --notes-file x.md",
                   f"cd / && gh release create --target={SHA[:7]} v1.6.0", "gh release edit v1.6.0 --draft=false",
                   f"(cd /tmp && ls); gh release create v1.6.0 --target {SHA}", f"bash -c 'gh release create v1.6.0 --target {SHA}'", f"gh -R {issues.REPO} release create v1.6.0 --target {SHA}"]
        for command in publish:
            self.found = [checklist()]
            self.assertIn("2 of 2", self.problem(lambda: self.allowed(command)))
            self.found = [checklist(ITEMS.replace("[ ] M", "[x] M"))]
            self.allowed(command)
        self.found = []
        for command in ["gh release edit v1.6.0-rc.1 --tag v1.6.0 --draft=false", f"gh release create -F- v1.6.0 --target {SHA}"]:
            self.assertIn("no checklist", self.problem(lambda: self.allowed(command)), command)
        self.found = [checklist(ITEMS.replace("[ ] M", "[x] M"))]
        self.draft_target = "main"  # the draft is for whatever main is by then
        self.assertIn("not for " + OTHER, self.problem(lambda: self.allowed("gh release edit v1.6.0 --draft=false")))
        self.assertIn("--target", self.problem(lambda: self.allowed("gh release create v1.6.0 --generate-notes")))
        self.assertIn("--target", self.problem(lambda: self.allowed('gh release create v1.6.0 --target "$SHA"')))
        self.assertIn("tag", self.problem(lambda: self.allowed('gh release create "$TAG" --generate-notes')))

    def test_not_a_release(self):
        for command in [f"gh release create v1.6.0 --draft --target {SHA}", "gh release edit v1.6.0 --notes-file x.md",
                        'gh release create v1.6.0-rc.1 --prerelease --target main --notes "$(cat x.md)"', "gh release view v1.6.0", "gh release list", "echo 'gh release create v1.6.0'",
                        "git commit -m 'docs: gh release create v1.6.0'", "cat <<'EOF'\ngh release create v1.6.0\nEOF",
                        "cd /tmp && gh release create v1.6.0", "gh release create v1.6.0 -R someone/else"]:
            self.allowed(command)

    def test_only_the_user_ticks(self):
        api = f"repos/{issues.REPO}/issues/5"
        for command in ["gh issue edit 5 --body-file x.md", f"cd /tmp && gh issue edit --body x https://github.com/{issues.REPO}/issues/5",
                        "gh issue edit 6 5 --body x", "gh issue edit -tTitle 5 --body x", f"cd /tmp; gh api -X PATCH {api} -F body=@x.md", f"gh api {api} --input x.json",
                        "gh api -X PATCH repos/{owner}/{repo}/issues/5 --raw-field=body=x"]:
            self.assertIn("only the user", self.problem(lambda: self.allowed(command)), command)
        for command in ['gh issue edit "$n" --body-file x.md', f'gh api -X PATCH "repos/{issues.REPO}/issues/$n" -F body=@x.md',
                        'cd /tmp && gh api -X PATCH "repos/$REPO/issues/5" -F body=@x.md']:
            self.assertIn("number out", self.problem(lambda: self.allowed(command)), command)
        for command in ["gh issue edit 6 --body-file x.md", "gh issue edit 5 --add-label bug", 'gh issue edit "$n" --add-label bug', f"gh api {api}",
                        "gh issue edit 5 --body x -R someone/else", 'gh issue edit "$n" --body x -R someone/else', 'cd /tmp && gh issue edit "$n" --body x',
                        'gh api -X PATCH "repos/a/b/issues/$n" -F body=@x.md', "gh api -X PATCH repos/a/b/issues/5 -F body=@x.md", f"gh api -X PATCH {api}/labels -f name=5",
                        "gh issue comment 5 --body-file x.md", "gh issue view 5"]:
            self.allowed(command)


class Merged(unittest.TestCase):
    def test_a_pr_ticks_no_checklist(self):
        pr = {"merged": True, "body": "Part of #5\n- [x] Maps", "base": {"ref": "main", "repo": {"default_branch": "main"}}}
        with mock.patch.object(issues, "gh", side_effect=lambda *args, stdin=None: json.dumps(
                pr if "pulls" in args[1] else {**checklist(), "labels": [{"name": issues.CHECKLIST}]})) as gh, mock.patch("builtins.print"):
            issues.merged(7)
        self.assertEqual(gh.call_count, 2)  # read both, wrote nothing


if __name__ == "__main__":
    unittest.main()
