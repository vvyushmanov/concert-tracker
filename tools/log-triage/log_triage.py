#!/usr/bin/env python3
"""log-triage: first-pass triage of a big log by Claude over the API.

Why it exists: reading a 50 MB log straight into a Claude Code session burns the
subscription's context and limits. This tool does the first pass on prepaid API
credits instead, cheaply, and returns a short report with line refs (L123).
After that, only the lines that matter get opened.

Pipeline:
  1. Compress locally, for free. Lines are grouped by template: timestamps,
     ids, IPs and counters are masked (HTTP status and error/exit codes are kept),
     each template is kept once with its count and first/last line. Repetitive
     logs usually shrink 10-100x.
  2. Count tokens (a free API call) and estimate the cost. If the estimate is
     over --max-cost (default $0.50), stop before spending anything. --max-cost is
     also a hard ceiling: each request's max_tokens is cut to what the rest of the
     budget pays for, and no request starts once the budget is used up.
  3. One Messages API call with a JSON schema for the report. A log too big for
     one request is split into parts, each part is triaged, and the partial
     reports are merged in one more call.

Credentials: only the dedicated key file (default ~/.claude/secrets/anthropic-triage.key,
override with --key-file or $LOG_TRIAGE_KEY_FILE). Never ANTHROPIC_API_KEY from the
environment. That variable would also switch Claude Code itself from the
subscription to API billing, so it must stay unset.

Usage:
  log-triage app.log                          # file(s); .gz is fine
  kubectl logs deploy/agent | log-triage -q "why did the crawl stop?"
  log-triage --show-compressed big.log        # offline: just the compressed view
  log-triage --dry-run big.log                # tokens + cost estimate, no generation
"""
from __future__ import annotations

import argparse
import gzip
import json
import math
import os
import re
import sys
import time
from dataclasses import dataclass, field
from pathlib import Path

DEFAULT_MODEL = "claude-haiku-5-5"
DEFAULT_KEY_FILE = Path.home() / ".claude" / "secrets" / "anthropic-triage.key"
DEFAULT_MAX_COST = 0.50
# Per-request input ceiling when the model has one flat price. Every model here has a 1M context.
MAX_CHUNK_TOKENS = 600_000
MAX_OUTPUT_TOKENS = 32_000  # thinking counts toward it too
EXPECTED_OUTPUT_TOKENS = 4_000  # used only for the up-front estimate
MIN_OUTPUT_TOKENS = 2_000       # a request that can't afford this many output tokens isn't sent
COUNT_MARGIN = 1.05             # count_tokens is an estimate: budget for a little more
# The API answered with an error status, so nothing was generated or billed: safe to retry.
# A broken connection or an error inside a stream may have been billed: never retried.
RETRY_STATUSES = {429, 500, 502, 503, 504, 529}
MAX_ATTEMPTS = 3
_sleep = time.sleep

# USD per 1M tokens: [(input-token ceiling for the tier, input $, output $), ...]
# Claude Haiku 5.5 charges a higher rate for prompts above 100K tokens.
PRICES = {
    "claude-haiku-5-5": [(100_000, 0.10, 0.50), (math.inf, 0.50, 2.50)],
    "claude-sonnet-5-5": [(math.inf, 2.00, 10.00)],
    "claude-opus-5-5": [(math.inf, 4.00, 20.00)],
}

SYSTEM = """You triage application and infrastructure logs for a software engineer.
The engineer will read only the raw lines you point to, so every claim needs line refs.

Input format: each line starts with its original location, `L<n>` (or `<file>:L<n>` for several files).
`(xN, last L<m>)` means the same line *template* (timestamps, ids, IPs and numbers masked)
occurred N times; only the first occurrence is shown and the last one was at L<m>.
Long lines are cut, marked `[+K chars]`.

Report:
- verdict: healthy, degraded, failing, or unclear.
- issues: real problems only, most severe first. Merge symptoms of one cause into one issue.
  For each: count, first/last ref, the refs that prove it, the most likely cause (say when it is a guess),
  and the next concrete check (a command, a file, a setting).
- timeline: the few events that explain what happened, in order.
- noise: repeated routine lines that are safe to ignore, so they are not mistaken for problems.
- answer: a direct answer if the engineer asked a question, otherwise an empty string.

Rules: cite only refs that appear in the input. Never invent log lines, counts, or causes the
log does not support. If the log looks healthy, say so; an empty issues list is a valid result."""

_SEVERITIES = ["critical", "error", "warning", "info"]
REPORT_SCHEMA = {
    "type": "object",
    "properties": {
        "verdict": {"type": "string", "enum": ["healthy", "degraded", "failing", "unclear"]},
        "summary": {"type": "string"},
        "answer": {"type": "string"},
        "issues": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "title": {"type": "string"},
                    "severity": {"type": "string", "enum": _SEVERITIES},
                    "count": {"type": "integer"},
                    "first_ref": {"type": "string"},
                    "last_ref": {"type": "string"},
                    "evidence_refs": {"type": "array", "items": {"type": "string"}},
                    "likely_cause": {"type": "string"},
                    "next_step": {"type": "string"},
                },
                "required": ["title", "severity", "count", "first_ref", "last_ref",
                             "evidence_refs", "likely_cause", "next_step"],
                "additionalProperties": False,
            },
        },
        "timeline": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {"ref": {"type": "string"}, "event": {"type": "string"}},
                "required": ["ref", "event"],
                "additionalProperties": False,
            },
        },
        "noise": {"type": "array", "items": {"type": "string"}},
    },
    "required": ["verdict", "summary", "answer", "issues", "timeline", "noise"],
    "additionalProperties": False,
}


class TriageError(Exception):
    """Anything the user has to act on. The message says what to do."""


class BudgetExceeded(TriageError):
    pass


# --- 1. local compression -----------------------------------------------------

_MASKS = [
    (re.compile(r"\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:[.,]\d+)?(?:Z|[+-]\d{2}:?\d{2})?"), "<TS>"),
    (re.compile(r"\b\d{2}:\d{2}:\d{2}(?:[.,]\d+)?\b"), "<T>"),
    (re.compile(r"\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b", re.I), "<UUID>"),
    (re.compile(r"\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b"), "<IP>"),
    (re.compile(r"\b0x[0-9a-f]+\b|\b[0-9a-f]{12,}\b", re.I), "<HEX>"),
]
_NUMBER = re.compile(r"\d+")
# A number right after one of these words is an outcome, not a counter: keep it.
_CODE_WORD = re.compile(r"(?i)\b(?:status|code|errno|exit|exited|signal|rc|http(?:/\d(?:\.\d)?)?)[\s:=]*$")


def _mask_number(m: re.Match) -> str:
    num, line = m.group(0), m.string
    if _CODE_WORD.search(line[max(0, m.start() - 24):m.start()]):
        return num
    before = line[m.start() - 1] if m.start() else " "
    after = line[m.end()] if m.end() < len(line) else " "
    # A standalone 1xx-5xx is almost always an HTTP status ("GET /x 500"); "500ms" is not standalone.
    if len(num) == 3 and num[0] in "12345" and not (before.isalnum() or before in "._-/") \
            and not (after.isalnum() or after in "._-"):
        return num
    return "<N>"


def mask(line: str) -> str:
    """The line's template: volatile parts replaced, so repeats of one message compare equal.
    Status and error codes are kept: `GET /x 200` and `GET /x 500` must stay different lines."""
    s = line.strip()
    for rx, token in _MASKS:
        s = rx.sub(token, s)
    return _NUMBER.sub(_mask_number, s)


@dataclass
class Compressed:
    lines: list[str]
    raw_lines: int
    raw_chars: int

    @property
    def text(self) -> str:
        return "\n".join(self.lines)

    @property
    def unique_lines(self) -> int:
        return len(self.lines)


def compress(sources, max_line_chars: int = 2000) -> Compressed:
    """sources: [(name, iterable of lines)]. Refs are L<n>, or <name>:L<n> for several sources."""
    multi = len(sources) > 1
    groups: dict[tuple[str, str], list] = {}  # key -> [first_ref, last_ref, count, first_text]
    raw_lines = raw_chars = 0
    for name, lines in sources:
        for n, line in enumerate(lines, 1):
            raw_lines += 1
            raw_chars += len(line)
            text = line.rstrip("\r\n")
            if not text.strip():
                continue
            ref = f"{name}:L{n}" if multi else f"L{n}"
            key = (name if multi else "", mask(text))
            g = groups.get(key)
            if g is None:
                groups[key] = [ref, ref, 1, text]
            else:
                g[1] = ref
                g[2] += 1
    out = []
    for first, last, count, text in groups.values():
        if len(text) > max_line_chars:
            text = f"{text[:max_line_chars]} …[+{len(text) - max_line_chars} chars]"
        head = first if count == 1 else f"{first} (x{count}, last {last})"
        out.append(f"{head}: {text}")
    return Compressed(lines=out, raw_lines=raw_lines, raw_chars=raw_chars)


# --- 2. money -----------------------------------------------------------------

def prices(model: str, input_tokens: float) -> tuple[float, float]:
    """(input, output) USD per 1M tokens for a request with this many input tokens."""
    tiers = PRICES.get(model)
    if tiers is None:
        raise TriageError(f"no price for model {model!r}; known: {', '.join(PRICES)}")
    return next((i, o) for ceiling, i, o in tiers if input_tokens <= ceiling)


def cost_usd(model: str, input_tokens: float, output_tokens: float) -> float:
    in_price, out_price = prices(model, input_tokens)
    return input_tokens * in_price / 1e6 + output_tokens * out_price / 1e6


def default_chunk_tokens(model: str) -> int:
    """Largest request worth sending. If the model's price jumps above some prompt size
    (Haiku 5.5: 5x above 100K), stay 10% under that step: several cheap requests plus
    a merge cost far less than one expensive request."""
    first_ceiling = PRICES[model][0][0] if model in PRICES else math.inf
    return int(first_ceiling * 0.9) if first_ceiling != math.inf else MAX_CHUNK_TOKENS


def load_api_key(path: Path) -> str:
    """The dedicated triage key, from its file only (see the module docstring for why not env)."""
    if not path.is_file():
        raise TriageError(
            f"no API key file at {path}.\n"
            "Create a key named 'claude-triage' at https://platform.claude.com/settings/keys, then:\n"
            f"  install -m 600 /dev/null {path} && $EDITOR {path}"
        )
    key = path.read_text().strip()
    if not key:
        raise TriageError(f"{path} is empty")
    return key


# --- 3. the API calls -----------------------------------------------------------

@dataclass
class Plan:
    chunks: list[str]
    input_tokens: int
    estimated_usd: float
    prompts: list[str] = field(default_factory=list)  # the request text for each chunk
    chunk_inputs: list[int] = field(default_factory=list)  # its counted input tokens


@dataclass
class Result:
    report: dict
    cost_usd: float = 0.0
    calls: int = 0
    input_tokens: int = 0
    output_tokens: int = 0
    request_ids: list[str] = field(default_factory=list)


def _output_config(effort: str | None) -> dict:
    cfg = {"format": {"type": "json_schema", "schema": REPORT_SCHEMA}}
    if effort:
        cfg["effort"] = effort
    return cfg


def _log_prompt(question: str, log_text: str, part: str = "") -> str:
    ask = f"The engineer asks: {question}\n\n" if question else ""
    return f"{ask}{part}<log>\n{log_text}\n</log>"


def _split(lines: list[str], parts: int) -> list[str]:
    """Consecutive slices of roughly equal size in characters."""
    total = sum(len(s) + 1 for s in lines)
    target = total / parts
    chunks, cur, size = [], [], 0
    for s in lines:
        if cur and size + len(s) + 1 > target and len(chunks) < parts - 1:
            chunks.append("\n".join(cur))
            cur, size = [], 0
        cur.append(s)
        size += len(s) + 1
    if cur:
        chunks.append("\n".join(cur))
    return chunks


def _transient(e: Exception) -> bool:
    return getattr(e, "status_code", None) in RETRY_STATUSES


def _wait(e: Exception, attempt: int) -> float:
    try:
        return min(float(e.response.headers.get("retry-after")), 60.0)
    except (AttributeError, TypeError, ValueError):
        return float(2 ** attempt)


def _count(client, model: str, content: str, effort: str | None) -> int:
    """Input tokens of one request. The endpoint is free, so every transient failure is retried."""
    for attempt in range(MAX_ATTEMPTS):
        try:
            return client.messages.count_tokens(
                model=model, system=SYSTEM, output_config=_output_config(effort),
                messages=[{"role": "user", "content": content}],
            ).input_tokens
        except Exception as e:
            broken = type(e).__name__ in ("APIConnectionError", "APITimeoutError")
            if not (_transient(e) or broken) or attempt == MAX_ATTEMPTS - 1:
                raise
            _sleep(_wait(e, attempt))
    raise AssertionError("unreachable")


def _part_header(i: int, n: int) -> str:
    return f"This is part {i} of {n} of one log; refs are global.\n\n"


def _merge_reserve(model: str, parts: int) -> float:
    return cost_usd(model, parts * EXPECTED_OUTPUT_TOKENS + 2_000, EXPECTED_OUTPUT_TOKENS)


def _floor(model: str, input_tokens: int) -> float:
    """The least one request can cost: its input plus the smallest useful output."""
    return cost_usd(model, input_tokens * COUNT_MARGIN, MIN_OUTPUT_TOKENS)


def plan(client, compressed: Compressed, question: str, model: str,
         chunk_tokens: int | None = None, effort: str | None = None) -> Plan:
    """Count tokens (free endpoint) and decide on one request or split + merge."""
    chunk_tokens = chunk_tokens or default_chunk_tokens(model)
    whole = _log_prompt(question, compressed.text)
    counted = _count(client, model, whole, effort)
    if counted <= chunk_tokens:
        return Plan([compressed.text], counted, cost_usd(model, counted, EXPECTED_OUTPUT_TOKENS),
                    [whole], [counted])
    parts = math.ceil(counted * 1.1 / chunk_tokens)
    chunks = _split(compressed.lines, parts)
    n = len(chunks)
    prompts = [_log_prompt(question, c, _part_header(i, n)) for i, c in enumerate(chunks, 1)]
    inputs = [_count(client, model, p, effort) for p in prompts]
    est = sum(cost_usd(model, k, EXPECTED_OUTPUT_TOKENS) for k in inputs) + _merge_reserve(model, n)
    return Plan(chunks, sum(inputs), est, prompts, inputs)


def _ask(client, model: str, content: str, effort: str | None, res: Result, budget: float) -> dict:
    """One request that can't cost more than `budget` USD: input is counted first (free),
    and max_tokens is cut to what the rest of the budget pays for."""
    messages = [{"role": "user", "content": content}]
    n_in = _count(client, model, content, effort) * COUNT_MARGIN
    in_price, out_price = prices(model, n_in)
    left_for_output = budget - n_in * in_price / 1e6
    max_tokens = min(MAX_OUTPUT_TOKENS, max(0, int(left_for_output / out_price * 1e6)))
    if max_tokens < MIN_OUTPUT_TOKENS:
        need = n_in * in_price / 1e6 + MIN_OUTPUT_TOKENS * out_price / 1e6
        raise BudgetExceeded(
            f"stopped after {res.calls} request(s) (${res.cost_usd:.3f} spent): the next one needs "
            f"~${need:.3f} but only ${max(budget, 0):.3f} of --max-cost is left for it. Raise --max-cost."
        )
    for attempt in range(MAX_ATTEMPTS):
        try:
            with client.messages.stream(
                model=model,
                max_tokens=max_tokens,
                system=SYSTEM,
                messages=messages,
                output_config=_output_config(effort),
            ) as stream:
                msg = stream.get_final_message()
            break
        except Exception as e:
            if _transient(e) and attempt < MAX_ATTEMPTS - 1:
                _sleep(_wait(e, attempt))
                continue
            if _transient(e) or not hasattr(e, "status_code") or e.status_code == 200:
                why = ("still failing after retries" if _transient(e)
                       else f"interrupted ({type(e).__name__}: {e})")
                raise TriageError(
                    f"request {res.calls + 1} {why}. An interrupted request may have been billed, so it "
                    f"is not retried automatically (${res.cost_usd:.3f} spent before it). Run again if needed."
                ) from e
            raise
    u = msg.usage
    used_in = u.input_tokens + (u.cache_read_input_tokens or 0) + (u.cache_creation_input_tokens or 0)
    res.calls += 1
    res.input_tokens += used_in
    res.output_tokens += u.output_tokens
    res.cost_usd += cost_usd(model, used_in, u.output_tokens)
    res.request_ids.append(getattr(msg, "_request_id", "") or "")
    if msg.stop_reason == "refusal":
        d = msg.stop_details
        raise TriageError(f"the model refused this log (category: {getattr(d, 'category', None)}); "
                          "try a smaller excerpt or another --model")
    if msg.stop_reason == "max_tokens":
        why = ("ask a narrower -q question" if max_tokens == MAX_OUTPUT_TOKENS
               else "that is all --max-cost allowed; raise it")
        raise TriageError(f"the report was cut off at {max_tokens} output tokens; {why}")
    if msg.stop_reason not in ("end_turn", "stop_sequence"):
        raise TriageError(f"unexpected stop_reason {msg.stop_reason!r}")
    text = next(b.text for b in msg.content if b.type == "text")
    return json.loads(text)


def triage(client, compressed: Compressed, question: str, model: str = DEFAULT_MODEL,
           max_cost: float = DEFAULT_MAX_COST, chunk_tokens: int | None = None,
           effort: str | None = None) -> Result:
    p = plan(client, compressed, question, model, chunk_tokens, effort)
    if p.estimated_usd > max_cost:
        raise BudgetExceeded(
            f"estimated ${p.estimated_usd:.3f} for {p.input_tokens:,} input tokens "
            f"({len(p.chunks)} request(s) on {model}) is over --max-cost ${max_cost:.2f}. "
            "Raise --max-cost, cut the log (time range, grep), or ask a narrower question."
        )
    res = Result(report={})
    if len(p.chunks) == 1:
        res.report = _ask(client, model, p.prompts[0], effort, res, budget=max_cost)
        return res
    # --max-cost is a hard ceiling. Before each part, what is left must still pay for every
    # remaining part's input and minimum output plus the merge; otherwise stop now rather
    # than pay for a run that can't finish. The current part gets its own minimum plus an
    # equal share of the slack, and the merge gets whatever remains.
    n = len(p.chunks)
    merge_reserve = _merge_reserve(model, n)
    floors = [_floor(model, k) for k in p.chunk_inputs]
    partials = []
    for i, prompt in enumerate(p.prompts):
        slack = max_cost - res.cost_usd - merge_reserve - sum(floors[i:])
        if slack < 0:
            raise BudgetExceeded(
                f"stopped after {res.calls} request(s) (${res.cost_usd:.3f} spent): the remaining "
                f"{n - i} part(s) and the merge need ~${sum(floors[i:]) + merge_reserve:.3f}, "
                f"but only ${max_cost - res.cost_usd:.3f} of --max-cost is left. Raise --max-cost."
            )
        partials.append(_ask(client, model, prompt, effort, res, budget=floors[i] + slack / (n - i)))
    ask = f"The engineer asks: {question}\n\n" if question else ""
    merge = (f"{ask}Merge these partial reports, one per consecutive part of the same log, into one report. "
             "Combine issues with the same cause (sum counts, keep the earliest first_ref and latest last_ref).\n\n"
             f"<partial reports>\n{json.dumps(partials, ensure_ascii=False)}\n</partial reports>")
    res.report = _ask(client, model, merge, effort, res, budget=max_cost - res.cost_usd)
    return res


# --- output -------------------------------------------------------------------

def render_markdown(r: dict) -> str:
    out = [f"**Verdict: {r['verdict']}.** {r['summary']}"]
    if r.get("answer"):
        out += ["", f"**Answer:** {r['answer']}"]
    if r["issues"]:
        out += ["", "### Issues"]
        for i, it in enumerate(r["issues"], 1):
            span = it["first_ref"] if it["first_ref"] == it["last_ref"] else f"{it['first_ref']} → {it['last_ref']}"
            out.append(f"{i}. **[{it['severity']}] {it['title']}** (x{it['count']}, {span})")
            out.append(f"   - likely cause: {it['likely_cause']}")
            out.append(f"   - evidence: {', '.join(it['evidence_refs'])}")
            out.append(f"   - next: {it['next_step']}")
    if r["timeline"]:
        out += ["", "### Timeline"] + [f"- {t['ref']}: {t['event']}" for t in r["timeline"]]
    if r["noise"]:
        out += ["", "### Noise (safe to ignore)"] + [f"- {n}" for n in r["noise"]]
    return "\n".join(out)


def source_names(paths: list[str]) -> list[str]:
    """Short names for line refs: the file name, or the path as given when two files share a name."""
    base = [Path(p).name for p in paths]
    return [p if base.count(b) > 1 else b for p, b in zip(paths, base)]


def _read_sources(paths: list[str]):
    if not paths or paths == ["-"]:
        return [("stdin", sys.stdin.read().splitlines())]
    sources = []
    for p, name in zip(paths, source_names(paths)):
        opener = gzip.open if p.endswith(".gz") else open
        with opener(p, "rt", encoding="utf-8", errors="replace") as f:
            sources.append((name, f.read().splitlines()))
    return sources


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(prog="log-triage", description=__doc__.split("\n\n")[0],
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("paths", nargs="*", help="log files (.gz ok); none or '-' = stdin")
    ap.add_argument("-q", "--question", default="", help="what you want to know")
    ap.add_argument("--model", default=DEFAULT_MODEL, choices=sorted(PRICES))
    ap.add_argument("--effort", choices=["low", "medium", "high", "xhigh", "max"])
    ap.add_argument("--max-cost", type=float, default=DEFAULT_MAX_COST, help="USD; refuse above (default 0.50)")
    ap.add_argument("--max-line-chars", type=int, default=2000)
    ap.add_argument("--key-file", type=Path,
                    default=Path(os.environ.get("LOG_TRIAGE_KEY_FILE", DEFAULT_KEY_FILE)))
    ap.add_argument("--json", action="store_true", help="print the raw JSON report")
    ap.add_argument("--show-compressed", action="store_true", help="print the compressed log; no API call")
    ap.add_argument("--dry-run", action="store_true", help="count tokens and estimate cost; no generation")
    a = ap.parse_args(argv)

    c = compress(_read_sources(a.paths), max_line_chars=a.max_line_chars)
    print(f"log-triage: {c.raw_lines:,} lines / {c.raw_chars / 1e6:.1f} MB -> "
          f"{c.unique_lines:,} distinct lines / {len(c.text) / 1e3:.0f} KB", file=sys.stderr)
    if a.show_compressed:
        print(c.text)
        return 0
    if not c.lines:
        print("log-triage: the input is empty", file=sys.stderr)
        return 1

    import anthropic  # only needed from here on

    try:
        # The explicit key must be the only credential this process can use.
        for var in ("ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY", "ANTHROPIC_PROFILE"):
            os.environ.pop(var, None)
        # No SDK retries: a retried paid request could be billed twice. _count/_ask retry
        # only what is known to be unbilled.
        client = anthropic.Anthropic(api_key=load_api_key(a.key_file), max_retries=0, timeout=900)
        if a.dry_run:
            p = plan(client, c, a.question, a.model, effort=a.effort)
            print(f"log-triage: {p.input_tokens:,} input tokens, {len(p.chunks)} request(s), "
                  f"estimated ${p.estimated_usd:.3f} on {a.model}", file=sys.stderr)
            return 0
        res = triage(client, c, a.question, a.model, a.max_cost, effort=a.effort)
    except BudgetExceeded as e:
        print(f"log-triage: {e}", file=sys.stderr)
        return 2
    except TriageError as e:
        print(f"log-triage: {e}", file=sys.stderr)
        return 1
    except anthropic.AuthenticationError:
        print(f"log-triage: the key in {a.key_file} was rejected (revoked or mistyped?)", file=sys.stderr)
        return 1
    except anthropic.RateLimitError:
        print("log-triage: rate limited; try again in a minute", file=sys.stderr)
        return 1
    except anthropic.APIStatusError as e:
        print(f"log-triage: API error {e.status_code}: {e.message} (request {e.request_id})", file=sys.stderr)
        return 1
    except anthropic.APIConnectionError as e:
        print(f"log-triage: network error: {e}", file=sys.stderr)
        return 1

    print(json.dumps(res.report, indent=2, ensure_ascii=False) if a.json else render_markdown(res.report))
    print(f"log-triage: {a.model}, {res.calls} call(s), {res.input_tokens:,} in / {res.output_tokens:,} out, "
          f"${res.cost_usd:.4f}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
