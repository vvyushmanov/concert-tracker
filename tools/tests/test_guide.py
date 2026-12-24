#!/usr/bin/env python3
"""The guide for Claude Code stays short and true (#255): CLAUDE.md, which every session reads whole, and
.claude/rules/, whose files load when one is opened that their `paths` name.

Run: python3 tools/tests/test_guide.py
"""
import re
import subprocess
import unittest
from pathlib import Path, PurePosixPath

ROOT = Path(__file__).resolve().parents[2]
GUIDE = ROOT / "CLAUDE.md"
RULES = sorted((ROOT / ".claude/rules").glob("*.md"))
FILES = subprocess.run(["git", "ls-files", "--cached", "--others", "--exclude-standard"], cwd=ROOT,
                       capture_output=True, text=True, check=True).stdout.splitlines()

# In bytes. Too long? Move what only some files need into .claude/rules/, and say nothing twice.
MOST_GUIDE = 20_000
MOST_RULES = 8_000
# Names in the text that aren't files of this repository.
NOT_FILES = {"page.json"}


def braces(pattern):
    """`a/{b,c}.ts` → `a/b.ts`, `a/c.ts`."""
    found = re.search(r"\{([^{}]*)\}", pattern)
    if not found:
        return [pattern]
    return [p for part in found[1].split(",") for p in braces(pattern[:found.start()] + part + pattern[found.end():])]


def matcher(pattern):
    """A glob as a regular expression: `**/` is any folders, `*` stays within one."""
    out = re.escape(pattern).replace(r"\*\*/", "(?:.*/)?").replace(r"\*\*", ".*").replace(r"\*", "[^/]*")
    return re.compile(out + r"\Z")


def paths_of(rule):
    text = rule.read_text()
    front = re.match(r"---\npaths:\n((?:  - \"[^\"]+\"\n)+)---\n", text)
    return re.findall(r'"([^"]+)"', front[1]) if front else []


class Guide(unittest.TestCase):
    def test_short(self):
        self.assertLessEqual(GUIDE.stat().st_size, MOST_GUIDE, "CLAUDE.md is too long: every session pays for it")
        for rule in RULES:
            self.assertLessEqual(rule.stat().st_size, MOST_RULES, rule.name)

    def test_every_rule_loads(self):
        self.assertTrue(RULES)
        for rule in RULES:
            patterns = [p for path in paths_of(rule) for p in braces(path)]
            self.assertTrue(patterns, f"{rule.name} has no `paths` as a list of quoted patterns: it would load always")
            for pattern in patterns:
                want = matcher(pattern)
                self.assertTrue(any(want.match(f) for f in FILES), f"{rule.name}: no file matches {pattern}")

    def test_the_guide_names_every_rule(self):
        named = set(re.findall(r"\.claude/rules/([\w-]+\.md)", GUIDE.read_text()))
        self.assertEqual(named, {rule.name for rule in RULES})

    def test_files_it_names_exist(self):
        name = re.compile(r"[\w.\[\]/-]+\.(?:tsx?|py|sh|ya?ml|cnf|json|prisma|md|js)\Z")
        for file in [GUIDE, *RULES]:
            for quoted in re.findall(r"`([^`\n]+)`", file.read_text()):
                for word in quoted.split():
                    if not name.match(word) or word in NOT_FILES or "*" in word:
                        continue
                    parts = PurePosixPath(word.removeprefix("./")).parts
                    there = any(PurePosixPath(f).parts[-len(parts):] == parts for f in FILES)
                    self.assertTrue(there, f"{file.name} names {word}, which isn't there")

    def test_the_map_is_right(self):
        tree = next(block for block in re.findall(r"```\n(.*?)```", GUIDE.read_text(), re.S) if "├──" in block)
        folders, count = [], 0
        for line in tree.splitlines():
            branch = re.match(r"[│├└─ ]*", line)[0]
            depth = len(branch) // 4
            # Two spaces end the names of a line, after them comes what they are
            for name in re.split(r"\s{2,}", line[len(branch):])[0].split(", "):
                path = "".join(folders[:depth]) + name
                want = matcher(path + "**" if path.endswith("/") else path)
                self.assertTrue(any(want.match(f) for f in FILES), f"CLAUDE.md's map names {path}, which isn't there")
                count += 1
            folders[depth:] = [name]
        self.assertGreater(count, 40)


if __name__ == "__main__":
    unittest.main()
