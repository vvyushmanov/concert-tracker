#!/usr/bin/env python3
"""tools/test-db.sh: when the tests' database is replaced before a run, and what is said when it died in one (#382).
Docker is a script here that answers what the test wants, and writes down what it was asked to remove.

Run: python3 tools/tests/test_test_db.py
"""
import fcntl
import os
import subprocess
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / "test-db.sh"
DOCKER = """#!/bin/bash
case "$1" in
  stats) echo "$MEMORY" ;;
  exec) echo "$CONNECTED" ;;
  inspect) [[ -n "$STATE" ]] && echo "$STATE" ;;
  info) exit "$NO_DOCKER" ;;
  rm) echo "$@" >>"$REMOVED" ;;
esac
"""


class TestDb(unittest.TestCase):
    def setUp(self):
        own = tempfile.TemporaryDirectory()
        self.addCleanup(own.cleanup)
        self.dir = Path(own.name)
        self.removed = self.dir / "removed"
        docker = self.dir / "docker"
        docker.write_text(DOCKER)
        docker.chmod(0o755)

    def run_it(self, what, memory="80.12%", connected="0", state="", no_docker="0"):
        env = {**os.environ, "PATH": f"{self.dir}:{os.environ['PATH']}", "TMPDIR": str(self.dir), "REMOVED": str(self.removed),
               "MEMORY": memory, "CONNECTED": connected, "STATE": state, "NO_DOCKER": no_docker}
        return subprocess.run([SCRIPT, what], env=env, capture_output=True, text=True, check=True)

    def test_replaced_when_full_and_nobody_uses_it(self):
        for memory, connected, is_removed in [("69.99%", "0", False), ("95.10%", "2", False), ("", "0", False), ("70.00%", "0", True)]:
            with self.subTest(memory=memory, connected=connected):
                self.run_it("renew", memory=memory, connected=connected)
                self.assertEqual(self.removed.exists(), is_removed)

    def test_another_run_keeps_it(self):
        with open(self.run_it("lock").stdout.strip(), "w") as held:
            fcntl.flock(held, fcntl.LOCK_SH)
            self.run_it("renew")
            self.assertFalse(self.removed.exists())
        self.run_it("renew")
        self.assertTrue(self.removed.exists())

    def test_a_dead_one_is_named(self):
        for state, no_docker, said in [
            ("true false 0", "0", None), ("", "1", None),
            ("false true 137", "0", "out of memory"), ("false false 137", "0", "exit code 137"), ("", "0", "its container is gone"),
        ]:
            with self.subTest(state=state, no_docker=no_docker):
                err = self.run_it("died", state=state, no_docker=no_docker).stderr
                if said is None:
                    self.assertEqual(err, "")
                else:
                    self.assertIn(f"died during the run ({said})", err)


if __name__ == "__main__":
    unittest.main()
