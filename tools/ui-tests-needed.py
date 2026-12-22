#!/usr/bin/env python3
"""A change of what users see comes with a UI test: exit 1 when it doesn't.

  tools/ui-tests-needed.py --base <commit> --head <commit> [--body-file <PR text>]

Run by the hook that guards `gh pr create` (.claude/hooks/codex-pr-gate.py) and by CI
(ci.yml, job `check`), so nobody has to remember it. From base to head:

  the interface   files in concert-tracker/app/ except app/api/, the Tailwind config, and
                  files in lib/ that a file in app/ (again without api/) imports
  a UI test       a concert-tracker/ui-tests/*.spec.ts added or changed

An interface change that needs no new check (nobody can see it, or a test covers it already)
says so in the PR's text, on a line of its own, with the reason:

  No UI test: <reason>

Exit 0: fine, 1: a UI test is missing, 2: could not tell. Standard library only.
"""
from __future__ import annotations

import argparse
import re
import subprocess
import sys
from pathlib import Path

WEB = "concert-tracker/"
REASON = re.compile(r"^[ \t>*_-]*no ui tests?\b[ \t*_]*:[ \t*_]*(\S.{14,})$", re.I | re.M)


def git(*args: str, ok: tuple[int, ...] = (0,)) -> str:
    r = subprocess.run(["git", "-c", "core.quotePath=false", *args], capture_output=True, text=True)
    if r.returncode not in ok:
        raise RuntimeError(f"git {args[0]} failed: {r.stderr.strip()[:300]}")
    return r.stdout


def in_app(path: str) -> bool:
    return path.startswith(WEB + "app/") and not path.startswith(WEB + "app/api/")


def imported_by_app(path: str, commit: str) -> bool:
    name = re.sub(r"\.(tsx?|css)$", "", path.removeprefix(WEB))
    found = git("grep", "-lF", "-e", f"'@/{name}'", "-e", f'"@/{name}"', commit, "--",
                WEB + "app", f":(exclude){WEB}app/api", ok=(0, 1))
    return bool(found.strip())


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", required=True)
    ap.add_argument("--head", required=True)
    ap.add_argument("--body-file")
    a = ap.parse_args()

    # --no-renames: a renamed file is its old path deleted and its new one added.
    changed = [line.split("\t", 1) for line in
               git("diff", "--name-status", "--no-renames", a.base, a.head).splitlines()]
    if any(s != "D" and re.fullmatch(WEB + r"ui-tests/.+\.spec\.ts", p) for s, p in changed):
        return 0
    seen = [p for s, p in changed if in_app(p) or p.startswith(WEB + "tailwind.config.")
            or (p.startswith(WEB + "lib/") and imported_by_app(p, a.base if s == "D" else a.head))]
    if not seen:
        return 0
    if a.body_file:
        reason = REASON.search(Path(a.body_file).read_text(encoding="utf-8").replace("\r", ""))
        if reason:
            print(f"No UI test, says the PR: {reason.group(1).strip()}")
            return 0
    print("The interface changes and no UI test does:\n"
          + "".join(f"  {p}\n" for p in seen[:15])
          + (f"  … and {len(seen) - 15} more\n" if len(seen) > 15 else "")
          + "Add or change a check in concert-tracker/ui-tests/*.spec.ts (run: tools/ui-tests.sh).\n"
            "If nobody can see the change, or a test covers it already, say so in the PR's text on "
            "a line of its own: `No UI test: <reason>`.")
    return 1


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (RuntimeError, OSError, UnicodeDecodeError) as e:
        print(f"ui-tests-needed: {e}", file=sys.stderr)
        sys.exit(2)
