#!/usr/bin/env python3
"""PreToolUse hook: no `gh pr create` until an independent review covers what the PR proposes.

Claude Code sends the Bash command as JSON on stdin. Exit 0 lets it run. Exit 2 blocks it,
and stderr goes back to Claude as the reason.

For every `gh pr create` in the command (chained, piped, inside $(...), bash -c, eval):
  head = --head/-H, else the checked-out branch (which must already be pushed, unchanged)
  base = --base/-B, else git config branch.<head>.gh-merge-base, else origin's default branch
The head and base commits are read from origin itself (git ls-remote), not from local
remote-tracking refs, which can be stale. The PR is allowed only if
  <git-common-dir>/codex-reviews/<head sha>_<merge-base sha>.md
exists. tools/codex-review.sh writes that file after a successful review, by Codex or, when
Codex is unavailable, by Claude Opus in a clean context.

The PR also needs a UI test when it changes the interface, or a line in its body that says why
not (tools/ui-tests-needed.py; CI runs the same check).

Anything the gate can't pin down (unparseable quoting, a branch name or a flag built by
the shell, a fork head, --repo/GH_REPO, origin unreachable) is blocked, not waved through.

Scope: a guardrail against skipping the review, not a sandbox. It reads the command
statically, so a command that switches branches before an implicit-head `gh pr create`,
a gh alias, or a script that runs gh can get past it. Pass --head to be exact.
Standard library only, so it runs on any python3.
"""
from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import tempfile
from dataclasses import dataclass, field
from pathlib import Path

REVIEW_SCRIPT = Path(__file__).resolve().parents[2] / "tools" / "codex-review.sh"
UI_TESTS_SCRIPT = REVIEW_SCRIPT.with_name("ui-tests-needed.py")
SHELLS = {"bash", "sh", "zsh", "dash", "ksh"}
# gh pr create flags that take a value (pflag: --x v, --x=v, -x v, -xv).
VALUE_FLAGS = {"-a": "assignee", "-B": "base", "-b": "body", "-F": "body-file", "-H": "head",
               "-l": "label", "-m": "milestone", "-p": "project", "-r": "reviewer", "-T": "template",
               "-t": "title", "-R": "repo"}
VALUE_LONG = set(VALUE_FLAGS.values()) | {"recover"}


class Block(Exception):
    """The PR may not be created; the message says why and what to do."""


class ParseError(Exception):
    pass


# --- a small shell lexer ------------------------------------------------------------
# Enough of POSIX sh to find each simple command and its real arguments: quotes, escapes,
# $(...) / backticks (lexed recursively), ${...}, heredocs, operators and redirections.

@dataclass
class Word:
    text: str = ""
    dynamic: bool = False  # contains $-expansion, command substitution or a glob
    split: bool = False    # ...outside double quotes, so the shell may split it into several words
    started: bool = False


@dataclass
class Cmd:
    words: list[str]
    dynamic: list[bool]
    split: list[bool]
    subs: list[list] = field(default_factory=list)  # token lists of nested $(...) / `...`


OPERATORS = ("&&", "||", ";;", "|&", ";", "|", "&", "\n", "(", ")")
REDIRECT = re.compile(r"\d*(<<<|<<-|<<|<>|>>|>&|<&|&>>|&>|>\||<|>)")


class Lexer:
    def __init__(self, src: str):
        self.s = src
        self.i = 0
        self.heredocs: list[tuple[str, bool]] = []  # (delimiter, strip_tabs) waiting for a newline
        self.subs: list[list] = []                  # substitutions of the word being read

    def error(self, msg: str):
        raise ParseError(f"{msg} (at offset {self.i})")

    def tokens(self, until_paren: bool = False) -> list:
        """Tokens: ("word", Word, subs) / ("op", str). Stops after the `)` that closes $( when asked."""
        out: list = []
        depth = 0
        s = self.s
        while self.i < len(s):
            c = s[self.i]
            if c in " \t\r":
                self.i += 1
                continue
            if s.startswith("\\\n", self.i):
                self.i += 2
                continue
            if c == "#":
                while self.i < len(s) and s[self.i] != "\n":
                    self.i += 1
                continue
            if c == "\n":
                self.i += 1
                self._read_heredoc_bodies()
                out.append(("op", "\n"))
                continue
            m = REDIRECT.match(s, self.i)
            if m:
                op = m.group(1)
                self.i = m.end()
                self._skip_blanks()
                self.subs = []
                out.append(("word", Word(), self.subs))  # carries $(...) found in the target
                if op in ("<<", "<<-"):
                    w = self._word()
                    if not w.started:
                        self.error("heredoc without a delimiter")
                    self.heredocs.append((w.text, op == "<<-"))
                elif op in (">&", "<&") and re.match(r"\d+|-", s[self.i:]):
                    self.i += len(re.match(r"\d+|-", s[self.i:]).group(0))
                else:
                    self._word()  # the redirection target is not an argument
                continue
            op = next((o for o in OPERATORS if s.startswith(o, self.i)), None)
            if op:
                self.i += len(op)
                if op == "(":
                    depth += 1
                elif op == ")":
                    if until_paren and depth == 0:
                        return out
                    depth -= 1
                    if depth < 0:
                        self.error("unbalanced )")
                out.append(("op", op))
                continue
            self.subs = []
            w = self._word()
            out.append(("word", w, self.subs))
        if until_paren:
            self.error("unterminated $(")
        if self.heredocs:
            self.error("unterminated heredoc")
        return out

    def _skip_blanks(self):
        while self.i < len(self.s) and self.s[self.i] in " \t":
            self.i += 1

    def _read_heredoc_bodies(self):
        while self.heredocs:
            delim, strip = self.heredocs.pop(0)
            while True:
                if self.i >= len(self.s):
                    self.error(f"heredoc {delim!r} is never closed")
                end = self.s.find("\n", self.i)
                end = len(self.s) if end < 0 else end
                line = self.s[self.i:end]
                self.i = min(end + 1, len(self.s))
                if (line.lstrip("\t") if strip else line) == delim:
                    break

    def _sub(self, closing: str) -> str:
        """Lex the inside of $( ... ) or ` ... ` and return its source text."""
        start = self.i
        if closing == ")":
            inner = Lexer(self.s)
            inner.i = self.i
            self.subs.append(inner.tokens(until_paren=True))
            self.i = inner.i
            return self.s[start:self.i - 1]
        end = start
        while True:
            end = self.s.find("`", end)
            if end < 0:
                self.error("unterminated backtick")
            if self.s[end - 1] != "\\":
                break
            end += 1
        body = self.s[start:end].replace("\\`", "`")
        self.subs.append(Lexer(body).tokens())
        self.i = end + 1
        return body

    def _dollar(self, w: Word) -> bool:
        """At a `$`: append the expansion's source text to the word and mark it dynamic."""
        s = self.s
        if s.startswith("$((", self.i) or s.startswith("$(", self.i):
            self.i += 2
            w.text += "$(" + self._sub(")") + ")"
            w.dynamic = True
            return True
        elif s.startswith("${", self.i):
            end = s.find("}", self.i)
            if end < 0:
                self.error("unterminated ${")
            w.text += s[self.i:end + 1]
            w.dynamic = True
            self.i = end + 1
            return True
        else:
            m = re.compile(r"\$([A-Za-z_][A-Za-z0-9_]*|[0-9@*#?$!-])").match(s, self.i)
            if m:
                w.text += m.group(0)
                w.dynamic = True
                self.i = m.end()
                return True
            w.text += "$"
            self.i += 1
            return False

    def _word(self) -> Word:
        s = self.s
        w = Word()
        while self.i < len(s):
            c = s[self.i]
            if c in " \t\r\n;&|()<>":
                break
            w.started = True
            if c == "\\":
                if s.startswith("\\\n", self.i):
                    self.i += 2
                    continue
                w.text += s[self.i + 1:self.i + 2]
                self.i += 2
            elif c == "'":
                end = s.find("'", self.i + 1)
                if end < 0:
                    self.error("unterminated single quote")
                w.text += s[self.i + 1:end]
                self.i = end + 1
            elif s.startswith("$'", self.i):
                m = re.compile(r"\$'((?:[^'\\]|\\.)*)'", re.S).match(s, self.i)
                if not m:
                    self.error("unterminated $'")
                w.text += m.group(1).encode().decode("unicode_escape", "replace")
                self.i = m.end()
            elif c == '"':
                self.i += 1
                while True:
                    if self.i >= len(s):
                        self.error("unterminated double quote")
                    d = s[self.i]
                    if d == '"':
                        self.i += 1
                        break
                    if d == "\\" and self.i + 1 < len(s) and s[self.i + 1] in '$`"\\\n':
                        if s[self.i + 1] != "\n":
                            w.text += s[self.i + 1]
                        self.i += 2
                    elif d == "$":
                        self._dollar(w)
                    elif d == "`":
                        self.i += 1
                        w.text += "`" + self._sub("`") + "`"
                        w.dynamic = True
                    else:
                        w.text += d
                        self.i += 1
            elif c == "$":
                w.split |= self._dollar(w)
            elif c == "`":
                self.i += 1
                w.text += "`" + self._sub("`") + "`"
                w.dynamic = w.split = True
            else:
                if c in "*?[":
                    w.dynamic = w.split = True
                w.text += c
                self.i += 1
        return w


def commands(tokens: list) -> list:
    """Split a token list into ("cmd", Cmd) and ("op", str) items, keeping ( ) for scoping."""
    out, words, dyn, split, subs = [], [], [], [], []

    def flush():
        if words or subs:
            out.append(("cmd", Cmd(list(words), list(dyn), list(split), list(subs))))
        words.clear(); dyn.clear(); split.clear(); subs.clear()

    for t in tokens:
        if t[0] == "op":
            flush()
            out.append(t)
        else:
            _, w, wsubs = t
            subs.extend(wsubs)
            if w.started:
                words.append(w.text)
                dyn.append(w.dynamic)
                split.append(w.split)
    flush()
    return out


# --- finding the PR creations ---------------------------------------------------------

@dataclass
class PrCreate:
    cwd: str | None  # None: a `cd` the gate couldn't follow
    args: list[str]
    dynamic: list[bool]
    split: list[bool]
    env: dict


ASSIGN = re.compile(r"[A-Za-z_][A-Za-z0-9_]*=")


def find_pr_creates(src: str, cwd: str | None, depth: int = 0, env: dict | None = None) -> list[PrCreate]:
    if depth > 5:
        raise ParseError("nested too deeply")
    found: list[PrCreate] = []
    _walk(commands(Lexer(src).tokens()), cwd, found, depth, {} if env is None else env)
    return found


def _walk(items: list, cwd: str | None, found: list, depth: int, shell_env: dict):
    stack = []
    for kind, val in items:
        if kind == "op":
            if val == "(":
                stack.append(cwd)
            elif val == ")" and stack:
                cwd = stack.pop()
            continue
        cmd: Cmd = val
        for sub in cmd.subs:
            _walk(commands(sub), cwd, found, depth + 1, shell_env)
        words, dyn, split = cmd.words, cmd.dynamic, cmd.split
        env = {}
        k = 0
        while k < len(words) and ASSIGN.match(words[k]):
            name, _, value = words[k].partition("=")
            env[name] = value
            k += 1
        words, dyn, split = words[k:], dyn[k:], split[k:]
        if not words:
            shell_env.update(env)  # NAME=value on its own: counts for later commands
            continue
        name = os.path.basename(words[0])
        if name in ("cd", "pushd"):
            cwd = _cd(cwd, words[1:], dyn[1:])
            continue
        if name == "popd":
            cwd = None
            continue
        if name == "export":
            shell_env.update(w.partition("=")[::2] for w in words[1:] if ASSIGN.match(w))
            continue
        if name in SHELLS:
            script = _shell_c_arg(words, dyn)
            if script is not None:
                found.extend(find_pr_creates(script, cwd, depth + 1, shell_env))
                continue
        if name == "eval":
            if any(dyn[1:]) and _mentions_pr_create(" ".join(words[1:])):
                raise ParseError("eval of a computed string that mentions gh pr create")
            found.extend(find_pr_creates(" ".join(words[1:]), cwd, depth + 1, shell_env))
            continue
        # Any `gh pr create` in the words counts, also behind wrappers (timeout, env, xargs...).
        for j in range(len(words)):
            if os.path.basename(words[j]) == "gh" and not dyn[j]:
                idx = _gh_pr_create_args(words, dyn, j)
                if idx is not None:
                    found.append(PrCreate(cwd, [words[i] for i in idx], [dyn[i] for i in idx],
                                          [split[i] for i in idx], {**shell_env, **env}))
                    break


def _gh_pr_create_args(words: list[str], dyn: list[bool], j: int) -> list[int] | None:
    """If words[j:] is `gh [flags] pr [flags] create|new ...`, the indexes of its arguments
    (flags given before the subcommand, such as -R, included)."""
    k, pos, flags = j + 1, [], []
    while k < len(words) and len(pos) < 2:
        if dyn[k]:
            if pos == ["pr"] or {"pr", "create", "new"} & set(words[k + 1:k + 3]):
                raise ParseError("the gh subcommand is computed by the shell")
            return None
        w = words[k]
        if w.startswith("-") and len(w) > 1:
            flags.append(k)
            if w in ("-R", "--repo") and k + 1 < len(words):
                flags.append(k + 1)
                k += 1
        else:
            pos.append(w)
        k += 1
    if pos in (["pr", "create"], ["pr", "new"]):
        return flags + list(range(k, len(words)))
    return None


def _shell_c_arg(words: list[str], dyn: list[bool]) -> str | None:
    for k in range(1, len(words)):
        w = words[k]
        if w.startswith("-") and not w.startswith("--") and "c" in w[1:]:
            if k + 1 >= len(words):
                return None
            if dyn[k + 1] and _mentions_pr_create(words[k + 1]):
                raise ParseError(f"{words[0]} -c with a computed script that mentions gh pr create")
            return words[k + 1]
        if not w.startswith("-"):
            return None
    return None


def _mentions_pr_create(text: str) -> bool:
    return re.search(r"\bpr\b.*\bcreate\b", text, re.S) is not None


def _cd(cwd: str | None, args: list[str], dyn: list[bool]) -> str | None:
    args = [a for a in args if a not in ("-L", "-P", "--")]
    if not args:
        return os.path.expanduser("~")
    target = args[0]
    if target == "-" or cwd is None:
        return None
    if dyn[0]:
        if re.search(r"\$\(|`|[*?\[]", target):
            return None
        target = os.path.expandvars(target)
        if "$" in target:
            return None
    path = os.path.normpath(os.path.join(cwd, os.path.expanduser(target)))
    # A cd that fails leaves the shell where it was, and `cd x; gh ...` still runs gh.
    return path if os.path.isdir(path) else None


# --- gh pr create arguments -----------------------------------------------------------

def _literal_value_flag(word: str) -> bool:
    """`--name=<value>` or `-X<value>` whose flag part is written out (only the value is computed)."""
    if word.startswith("--"):
        name, eq, _ = word[2:].partition("=")
        return bool(eq) and name in VALUE_LONG
    return len(word) > 2 and word[0] == "-" and word[:2] in VALUE_FLAGS


def parse_pr_args(args: list[str], dyn: list[bool], split: list[bool]) -> dict[str, tuple[str, bool]]:
    """{flag name: (value, dynamic)}; the last occurrence wins, as in pflag.

    A word the shell computes may turn into flags (`$opts` -> `--head side`), so one is
    allowed only as the quoted value of a flag."""
    vals: dict[str, tuple[str, bool]] = {}

    def value_at(k: int, flag: str) -> tuple[str, bool]:
        if k >= len(args):
            raise Block(f"{flag} needs a value")
        if split[k]:
            raise Block(f"the value of {flag} ({args[k]!r}) has an unquoted expansion that the shell may "
                        "split into extra arguments; quote it.")
        return args[k], dyn[k]

    k = 0
    while k < len(args):
        a = args[k]
        if dyn[k] and (split[k] or not _literal_value_flag(a)):
            raise Block(f"argument {a!r} is computed by the shell and could expand into flags such as "
                        "--head; write it out, or quote it as the value of a flag.")
        if a == "--":
            break
        if a.startswith("--"):
            name, eq, value = a[2:].partition("=")
            if name in VALUE_LONG:
                if eq:
                    vals[name] = (value, dyn[k])
                else:
                    k += 1
                    vals[name] = value_at(k, f"--{name}")
        elif a.startswith("-") and len(a) > 1:
            for p in range(1, len(a)):
                flag = "-" + a[p]
                if flag in VALUE_FLAGS:
                    if a[p + 1:]:
                        vals[VALUE_FLAGS[flag]] = (a[p + 1:], dyn[k])
                    else:
                        k += 1
                        vals[VALUE_FLAGS[flag]] = value_at(k, flag)
                    break
        k += 1
    return vals


# --- git --------------------------------------------------------------------------------

def git(cwd: str, *args: str) -> str | None:
    r = subprocess.run(["git", "-C", cwd, *args], capture_output=True, text=True)
    return r.stdout.strip() if r.returncode == 0 else None


def origin_refs(cwd: str, *refs: str) -> dict[str, str]:
    """Current values on origin: {"symref:HEAD": "main", "HEAD": sha, "refs/heads/x": sha, ...}."""
    r = subprocess.run(["git", "-C", cwd, "ls-remote", "--symref", "origin", "HEAD", *refs],
                       capture_output=True, text=True, timeout=20,
                       env={**os.environ, "GIT_TERMINAL_PROMPT": "0"})
    if r.returncode != 0:
        raise Block(f"could not read branches from origin (git ls-remote failed: {r.stderr.strip()[:200]}); "
                    "the gate can't tell what the PR would contain. Retry when origin is reachable.")
    out: dict[str, str] = {}
    for line in r.stdout.splitlines():
        left, _, ref = line.partition("\t")
        if left.startswith("ref: "):
            out["symref:HEAD"] = left[5:].removeprefix("refs/heads/")
        else:
            out[ref] = left
    return out


def check(pr: PrCreate) -> None:
    if pr.cwd is None:
        raise Block("gh pr create runs after a `cd` the gate can't follow (computed, `-`, popd, or to a "
                    "directory that doesn't exist yet). Run it from the repository directory, with literal paths.")
    a = parse_pr_args(pr.args, pr.dynamic, pr.split)
    if "repo" in a or "GH_REPO" in pr.env or os.environ.get("GH_REPO"):
        raise Block("gh pr create --repo / GH_REPO: the gate only checks PRs to this repository's origin. "
                    "Drop --repo and run it from a checkout of the repository.")
    common = git(pr.cwd, "rev-parse", "--path-format=absolute", "--git-common-dir")
    if common is None:
        return  # not a git repository: gh has nothing to open a PR from
    for flag in ("head", "base"):
        if flag in a and a[flag][1]:
            raise Block(f"--{flag} {a[flag][0]!r} is computed by the shell; "
                        "the gate needs a literal branch name. Write the branch name out.")
    if "head" in a:
        head = a["head"][0]
        if ":" in head:
            raise Block(f"--head {head}: a head on another owner's fork can't be checked against this "
                        "repository's reviews. Push the branch to origin and pass --head <branch>.")
        local_sha = None
    else:
        head = git(pr.cwd, "symbolic-ref", "-q", "--short", "HEAD")
        if not head:
            raise Block("HEAD is detached, so gh can't tell which branch the PR is for. "
                        "Pass --head <branch>.")
        local_sha = git(pr.cwd, "rev-parse", "HEAD")
    base = a["base"][0] if "base" in a else git(pr.cwd, "config", f"branch.{head}.gh-merge-base")

    refs = origin_refs(pr.cwd, f"refs/heads/{head}", *([f"refs/heads/{base}"] if base else []))
    default = refs.get("symref:HEAD")
    if not base:
        if not default or "HEAD" not in refs:
            raise Block("could not tell origin's default branch; pass --base <branch>.")
        base, base_sha = default, refs["HEAD"]
    else:
        base_sha = refs.get(f"refs/heads/{base}")
    head_sha = refs.get(f"refs/heads/{head}")
    if not head_sha:
        raise Block(f"origin has no branch {head!r}. Review it with {REVIEW_SCRIPT}, push it, "
                    "then create the PR.")
    if not base_sha:
        raise Block(f"origin has no branch {base!r} to merge into.")
    if local_sha and local_sha != head_sha:
        raise Block(f"the checked-out {head} is at {local_sha[:7]} but origin/{head} is at {head_sha[:7]}: "
                    "push (or pull) first, so the PR shows what was reviewed.")
    for sha, what in ((head_sha, f"origin/{head}"), (base_sha, f"origin/{base}")):
        if git(pr.cwd, "cat-file", "-e", f"{sha}^{{commit}}") is None:
            raise Block(f"{what} is at {sha[:7]}, which this checkout hasn't fetched, so it can't have "
                        f"been reviewed here. Run `git fetch origin`, check out that commit, and review it.")
    mb = git(pr.cwd, "merge-base", base_sha, head_sha)
    if not mb:
        raise Block(f"{head} and {base} share no history.")
    check_ui_tests(pr.cwd, mb, head_sha, a)
    marker = Path(common) / "codex-reviews" / f"{head_sha}_{mb}.md"
    if marker.is_file():
        return
    base_flag = "" if base == default else f" --base {base}"
    where = "" if local_sha else f" in a checkout of {head}"
    raise Block(
        f"No independent review of {head} at {head_sha[:7]} against {base} (merge base {mb[:7]}).\n"
        f"Run `{REVIEW_SCRIPT}{base_flag}`{where} (in the background: it takes minutes), "
        "fix each finding or say why not, push, and add a 'Codex review' section to the PR body "
        "('Opus review' if the script fell back to Opus). "
        "Then create the PR again."
    )


def check_ui_tests(cwd: str, base_sha: str, head_sha: str, a: dict[str, tuple[str, bool]]) -> None:
    args = [sys.executable, str(UI_TESTS_SCRIPT), "--base", base_sha, "--head", head_sha]
    text = None
    if "body-file" in a and not a["body-file"][1] and a["body-file"][0] != "-":
        path = Path(cwd, os.path.expanduser(a["body-file"][0]))
        text = path.read_text(encoding="utf-8") if path.is_file() else None
    elif "body" in a:
        text = a["body"][0]
    with tempfile.NamedTemporaryFile("w", suffix=".md", encoding="utf-8") as body:
        if text is not None:
            body.write(text)
            body.flush()
            args += ["--body-file", body.name]
        r = subprocess.run(args, cwd=git(cwd, "rev-parse", "--show-toplevel") or cwd, capture_output=True, text=True)
    if r.returncode != 0:
        known = text is not None and not ("body" in a and "body-file" not in a and a["body"][1])
        unread = "" if known or r.returncode != 1 else (
            "\n(The PR's text was not read: write it to a file and pass --body-file <file>.)")
        raise Block((r.stdout + r.stderr).strip() + unread)


def main() -> int:
    try:
        data = json.load(sys.stdin)
        cmd = (data.get("tool_input") or {}).get("command") or ""
        if "gh" not in cmd or not re.search(r"create|new", cmd):  # fast path for every other Bash call
            return 0
        cwd = data.get("cwd") or os.getcwd()
        try:
            prs = find_pr_creates(cmd, cwd)
        except ParseError as e:
            raise Block(f"can't parse this command reliably ({e}), so the gate can't tell what the PR "
                        "proposes. Write the body to a file and run a plain "
                        "`gh pr create --base <branch> --head <branch> --title ... --body-file <file>`.")
        for pr in prs:
            check(pr)
        return 0
    except Block as e:
        print(f"codex-pr-gate: blocked. {e}", file=sys.stderr)
        return 2
    except Exception as e:  # a broken gate must not wave PRs through
        print(f"codex-pr-gate: internal error ({type(e).__name__}: {e}); blocking to be safe.", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
