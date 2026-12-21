#!/usr/bin/env python3
"""PreToolUse hook: no `gh pr create` until Codex has reviewed what the PR proposes.

Claude Code sends the Bash command as JSON on stdin. Exit 0 lets it run. Exit 2 blocks it,
and stderr goes back to Claude as the reason.

For every `gh pr create` in the command (chained, piped, inside $(...), bash -c, eval):
  head = --head/-H, else the checked-out branch (which must already be pushed, unchanged)
  base = --base/-B, else git config branch.<head>.gh-merge-base, else origin's default branch
The head and base commits are read from origin itself (git ls-remote), not from local
remote-tracking refs, which can be stale. The PR is allowed only if
  <git-common-dir>/codex-reviews/<head sha>_<merge-base sha>.md
exists. tools/codex-review.sh writes that file after a successful review.

Anything the gate can't pin down (unparseable quoting, a branch name built from $VARs,
a fork head, --repo, origin unreachable) is blocked, not waved through.
Standard library only, so it runs on any python3.
"""
from __future__ import annotations

import json
import os
import re
import subprocess
import sys
from dataclasses import dataclass, field
from pathlib import Path

REVIEW_SCRIPT = Path(__file__).resolve().parents[2] / "tools" / "codex-review.sh"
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
    dynamic: bool = False  # contains $-expansion, command substitution or an unquoted glob
    started: bool = False


@dataclass
class Cmd:
    words: list[str]
    dynamic: list[bool]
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

    def _dollar(self, w: Word):
        """At a `$`: append the expansion's source text to the word and mark it dynamic."""
        s = self.s
        if s.startswith("$((", self.i) or s.startswith("$(", self.i):
            self.i += 2
            w.text += "$(" + self._sub(")") + ")"
            w.dynamic = True
        elif s.startswith("${", self.i):
            end = s.find("}", self.i)
            if end < 0:
                self.error("unterminated ${")
            w.text += s[self.i:end + 1]
            w.dynamic = True
            self.i = end + 1
        else:
            m = re.compile(r"\$([A-Za-z_][A-Za-z0-9_]*|[0-9@*#?$!-])").match(s, self.i)
            if m:
                w.text += m.group(0)
                w.dynamic = True
                self.i = m.end()
            else:
                w.text += "$"
                self.i += 1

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
                self._dollar(w)
            elif c == "`":
                self.i += 1
                w.text += "`" + self._sub("`") + "`"
                w.dynamic = True
            else:
                if c in "*?[":
                    w.dynamic = True
                w.text += c
                self.i += 1
        return w


def commands(tokens: list) -> list:
    """Split a token list into ("cmd", Cmd) and ("op", str) items, keeping ( ) for scoping."""
    out, words, dyn, subs = [], [], [], []

    def flush():
        if words or subs:
            out.append(("cmd", Cmd(list(words), list(dyn), list(subs))))
        words.clear(); dyn.clear(); subs.clear()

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
    flush()
    return out


# --- finding the PR creations ---------------------------------------------------------

@dataclass
class PrCreate:
    cwd: str | None  # None: a `cd` the gate couldn't follow
    args: list[str]
    dynamic: list[bool]
    env: dict


ASSIGN = re.compile(r"[A-Za-z_][A-Za-z0-9_]*=")


def find_pr_creates(src: str, cwd: str | None, depth: int = 0) -> list[PrCreate]:
    if depth > 5:
        raise ParseError("nested too deeply")
    found: list[PrCreate] = []
    _walk(commands(Lexer(src).tokens()), cwd, found, depth)
    return found


def _walk(items: list, cwd: str | None, found: list, depth: int):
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
            _walk(commands(sub), cwd, found, depth + 1)
        words, dyn = cmd.words, cmd.dynamic
        env = {}
        k = 0
        while k < len(words) and ASSIGN.match(words[k]):
            name, _, value = words[k].partition("=")
            env[name] = value
            k += 1
        words, dyn = words[k:], dyn[k:]
        if not words:
            continue
        name = os.path.basename(words[0])
        if name in ("cd", "pushd"):
            cwd = _cd(cwd, words[1:], dyn[1:])
            continue
        if name in SHELLS:
            script = _shell_c_arg(words, dyn)
            if script is not None:
                found.extend(find_pr_creates(script, cwd, depth + 1))
                continue
        if name == "eval":
            if any(dyn[1:]) and _mentions_pr_create(" ".join(words[1:])):
                raise ParseError("eval of a computed string that mentions gh pr create")
            found.extend(find_pr_creates(" ".join(words[1:]), cwd, depth + 1))
            continue
        # Any `gh pr create` in the words counts, also behind wrappers (timeout, env, xargs...).
        for j in range(len(words) - 2):
            if os.path.basename(words[j]) == "gh" and words[j + 1] == "pr" and words[j + 2] == "create" \
                    and not any(dyn[j:j + 3]):
                found.append(PrCreate(cwd, words[j + 3:], dyn[j + 3:], env))
                break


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
    return os.path.normpath(os.path.join(cwd, os.path.expanduser(target)))


# --- gh pr create arguments -----------------------------------------------------------

def parse_pr_args(args: list[str], dyn: list[bool]) -> dict[str, tuple[str, bool]]:
    """{flag name: (value, dynamic)}; the last occurrence wins, as in pflag."""
    vals: dict[str, tuple[str, bool]] = {}
    k = 0
    while k < len(args):
        a = args[k]
        if a == "--":
            break
        if a.startswith("--"):
            name, eq, value = a[2:].partition("=")
            if name in VALUE_LONG:
                if not eq:
                    k += 1
                    if k >= len(args):
                        raise Block(f"--{name} needs a value")
                    value, d = args[k], dyn[k]
                else:
                    d = dyn[k]
                vals[name] = (value, d)
        elif a.startswith("-") and len(a) > 1:
            for p in range(1, len(a)):
                flag = "-" + a[p]
                if flag in VALUE_FLAGS:
                    value, d = a[p + 1:], dyn[k]
                    if not value:
                        k += 1
                        if k >= len(args):
                            raise Block(f"{flag} needs a value")
                        value, d = args[k], dyn[k]
                    vals[VALUE_FLAGS[flag]] = (value, d)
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
        raise Block("gh pr create runs after a `cd` the gate can't follow. "
                    "Run it from the repository directory, with literal paths.")
    if not os.path.isdir(pr.cwd):
        return  # the cd fails, so gh never runs
    a = parse_pr_args(pr.args, pr.dynamic)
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
    marker = Path(common) / "codex-reviews" / f"{head_sha}_{mb}.md"
    if marker.is_file():
        return
    base_flag = "" if base == default else f" --base {base}"
    where = "" if local_sha else f" in a checkout of {head}"
    raise Block(
        f"Codex hasn't reviewed {head} at {head_sha[:7]} against {base} (merge base {mb[:7]}).\n"
        f"Run `{REVIEW_SCRIPT}{base_flag}`{where} (in the background: it takes minutes), "
        "fix each finding or say why not, push, and add a 'Codex review' section to the PR body. "
        "Then create the PR again."
    )


def main() -> int:
    try:
        data = json.load(sys.stdin)
        cmd = (data.get("tool_input") or {}).get("command") or ""
        if "gh" not in cmd or "create" not in cmd:  # fast path for every other Bash call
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
