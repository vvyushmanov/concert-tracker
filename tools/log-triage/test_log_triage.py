"""Tests for log_triage.py. No network: the Anthropic client is replaced by a fake.

Run: ~/lastfm-parser/venv/bin/python -m unittest tools/log-triage/test_log_triage.py -v
"""
import json
import os
import sys
import tempfile
import unittest
from contextlib import contextmanager
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parent))
import log_triage as lt  # noqa: E402

REPORT = {
    "verdict": "failing",
    "summary": "Ingest fails on every batch since 10:02.",
    "answer": "",
    "issues": [{
        "title": "DB connection refused",
        "severity": "error",
        "count": 37,
        "first_ref": "L3",
        "last_ref": "L120",
        "evidence_refs": ["L3", "L120"],
        "likely_cause": "MariaDB pod restarting",
        "next_step": "kubectl describe pod db-0",
    }],
    "timeline": [{"ref": "L3", "event": "first ECONNREFUSED"}],
    "noise": ["healthcheck 200 every 10s"],
}


class FakeMessages:
    """Stands in for client.messages: count_tokens + stream(...).get_final_message()."""

    def __init__(self, token_counts, replies, stop_reason="end_turn", usage_in=50_000, usage_out=2_000,
                 stream_errors=(), count_errors=()):
        self.token_counts = list(token_counts)  # returned by successive count_tokens calls (last one repeats)
        self.stream_errors = list(stream_errors)  # raised by the first stream calls, in order (None: succeed)
        self.count_errors = list(count_errors)
        self.replies = list(replies)            # JSON payloads returned by successive streams
        self.stop_reason = stop_reason
        self.usage_in, self.usage_out = usage_in, usage_out
        self.count_calls = []
        self.stream_calls = []

    def count_tokens(self, **kw):
        self.count_calls.append(kw)
        if self.count_errors and (err := self.count_errors.pop(0)):
            raise err
        n = self.token_counts.pop(0) if len(self.token_counts) > 1 else self.token_counts[0]
        return SimpleNamespace(input_tokens=n)

    @contextmanager
    def stream(self, **kw):
        self.stream_calls.append(kw)
        if self.stream_errors and (err := self.stream_errors.pop(0)):
            raise err
        payload = self.replies.pop(0)
        msg = SimpleNamespace(
            content=[SimpleNamespace(type="thinking", thinking=""),
                     SimpleNamespace(type="text", text=json.dumps(payload))],
            stop_reason=self.stop_reason,
            stop_details=SimpleNamespace(category="cyber", explanation="x") if self.stop_reason == "refusal" else None,
            usage=SimpleNamespace(input_tokens=self.usage_in, output_tokens=self.usage_out,
                                  cache_read_input_tokens=0, cache_creation_input_tokens=0),
            _request_id="req_test",
        )
        yield SimpleNamespace(get_final_message=lambda: msg)


class APIStatusError(Exception):  # shaped like anthropic's: the API answered with an error status
    def __init__(self, status_code):
        super().__init__(f"status {status_code}")
        self.status_code = status_code
        self.response = SimpleNamespace(headers={})


class APIConnectionError(Exception):  # same name as anthropic's: the connection broke
    pass


def fake_client(token_counts=(10_000,), replies=(REPORT,), stop_reason="end_turn", **usage):
    return SimpleNamespace(messages=FakeMessages(token_counts, replies, stop_reason, **usage))


class MaskTest(unittest.TestCase):
    def test_masks_volatile_parts(self):
        a = lt.mask("2026-12-21T10:02:03.123Z ERROR ingest batch 4411 failed id=3f2a9c1e-1b2c-4d5e-8f90-1234567890ab from 10.42.0.17:3306")
        b = lt.mask("2026-12-21T11:15:59.001Z ERROR ingest batch 12 failed id=00000000-1111-2222-3333-444444444444 from 10.42.0.9:3306")
        self.assertEqual(a, b)
        self.assertIn("ERROR ingest batch", a)

    def test_status_and_error_codes_are_kept(self):
        # a 200 followed by 500s must not be reported as repeated 200s
        self.assertNotEqual(lt.mask("GET /health 200 3ms"), lt.mask("GET /health 500 3ms"))
        self.assertNotEqual(lt.mask("(HTTP 500) retry"), lt.mask("(HTTP 503) retry"))
        self.assertNotEqual(lt.mask("process exited with code 0"), lt.mask("process exited with code 137"))
        self.assertNotEqual(lt.mask("open failed errno=13"), lt.mask("open failed errno=2"))
        self.assertNotEqual(lt.mask("status: 404"), lt.mask("status: 200"))
        # ordinary counters still collapse
        self.assertEqual(lt.mask("batch 4411 done in 1200 ms"), lt.mask("batch 12 done in 87 ms"))

    def test_different_messages_stay_different(self):
        self.assertNotEqual(lt.mask("ERROR db down"), lt.mask("WARN db slow"))


class CompressTest(unittest.TestCase):
    def test_dedups_in_first_seen_order_with_line_refs(self):
        lines = [
            "10:00:01 INFO start",
            "10:00:02 ERROR conn refused 10.0.0.1",
            "10:00:03 ERROR conn refused 10.0.0.2",
            "10:00:04 INFO tick 1",
            "10:00:05 ERROR conn refused 10.0.0.3",
        ]
        c = lt.compress([("app.log", lines)])
        self.assertEqual(c.raw_lines, 5)
        self.assertEqual(c.unique_lines, 3)
        out = c.text.splitlines()
        self.assertEqual(out[0], "L1: 10:00:01 INFO start")
        self.assertEqual(out[1], "L2 (x3, last L5): 10:00:02 ERROR conn refused 10.0.0.1")
        self.assertEqual(out[2], "L4: 10:00:04 INFO tick 1")

    def test_long_lines_are_truncated(self):
        c = lt.compress([("a", ["x" * 5000])], max_line_chars=100)
        self.assertLess(len(c.text), 200)
        self.assertIn("[+4900 chars]", c.text)

    def test_multiple_files_get_file_prefixed_refs(self):
        c = lt.compress([("web", ["boom"]), ("db", ["boom"])])
        self.assertIn("web:L1", c.text)
        self.assertIn("db:L1", c.text)  # same text, different file: not merged

    def test_same_named_files_keep_distinct_names(self):
        self.assertEqual(lt.source_names(["pod-a/app.log", "pod-b/app.log", "x/db.log"]),
                         ["pod-a/app.log", "pod-b/app.log", "db.log"])

    def test_blank_lines_are_skipped(self):
        c = lt.compress([("a", ["", "x", "   "])])
        self.assertEqual(c.unique_lines, 1)


class PriceTest(unittest.TestCase):
    def test_haiku_has_a_long_prompt_tier(self):
        self.assertAlmostEqual(lt.cost_usd("claude-haiku-5-5", 100_000, 1_000), 100_000 * 0.10 / 1e6 + 1_000 * 0.50 / 1e6)
        self.assertAlmostEqual(lt.cost_usd("claude-haiku-5-5", 200_000, 1_000), 200_000 * 0.50 / 1e6 + 1_000 * 2.50 / 1e6)

    def test_other_models(self):
        self.assertAlmostEqual(lt.cost_usd("claude-sonnet-5-5", 1e6, 1e6), 12.0)
        self.assertAlmostEqual(lt.cost_usd("claude-opus-5-5", 1e6, 1e6), 24.0)

    def test_default_chunks_stay_in_the_cheap_tier(self):
        # Haiku bills the whole request at 5x above 100K prompt tokens: split before that.
        self.assertLess(lt.default_chunk_tokens("claude-haiku-5-5"), 100_000)
        self.assertGreater(lt.default_chunk_tokens("claude-sonnet-5-5"), 100_000)

    def test_unknown_model_is_refused(self):
        with self.assertRaises(lt.TriageError):
            lt.cost_usd("claude-made-up", 1, 1)


class KeyTest(unittest.TestCase):
    def test_missing_key_file_explains_how_to_create_it(self):
        with self.assertRaises(lt.TriageError) as e:
            lt.load_api_key(Path("/nonexistent/anthropic-triage.key"))
        self.assertIn("platform.claude.com", str(e.exception))

    def test_env_key_is_never_used_as_a_fallback(self):
        os.environ["ANTHROPIC_API_KEY"] = "sk-ant-from-env"
        try:
            with self.assertRaises(lt.TriageError):
                lt.load_api_key(Path("/nonexistent/key"))
        finally:
            del os.environ["ANTHROPIC_API_KEY"]

    def test_reads_and_strips_key(self):
        with tempfile.NamedTemporaryFile("w", delete=False) as f:
            f.write("sk-ant-test\n")
        try:
            self.assertEqual(lt.load_api_key(Path(f.name)), "sk-ant-test")
        finally:
            os.unlink(f.name)


class TriageTest(unittest.TestCase):
    def setUp(self):
        self.sleeps = []
        lt._sleep = self.sleeps.append
        # letters, not digits: digits are masked, and 40 distinct templates are needed to split
        self.compressed = lt.compress([("app.log", [f"event {chr(65 + i % 26)}{chr(65 + i // 26)} failed"
                                                    for i in range(40)])])

    def test_single_call_returns_report_and_cost(self):
        client = fake_client()
        res = lt.triage(client, self.compressed, question="why?", model="claude-haiku-5-5", max_cost=0.50)
        self.assertEqual(res.report["verdict"], "failing")
        self.assertEqual(len(client.messages.stream_calls), 1)
        call = client.messages.stream_calls[0]
        self.assertEqual(call["model"], "claude-haiku-5-5")
        self.assertEqual(call["output_config"]["format"]["type"], "json_schema")
        self.assertIn("why?", call["messages"][0]["content"])
        self.assertIn("<log>", call["messages"][0]["content"])
        self.assertAlmostEqual(res.cost_usd, lt.cost_usd("claude-haiku-5-5", 50_000, 2_000))

    def test_over_budget_is_blocked_before_any_generation(self):
        client = fake_client(token_counts=(5_000_000,))
        with self.assertRaises(lt.BudgetExceeded) as e:
            lt.triage(client, self.compressed, question="", model="claude-opus-5-5", max_cost=0.50)
        self.assertEqual(client.messages.stream_calls, [])
        self.assertIn("--max-cost", str(e.exception))

    def test_big_input_is_split_then_merged(self):
        # first count: whole log is over the per-request budget -> 3 chunks + 1 merge call
        client = fake_client(token_counts=(250_000, 90_000), replies=(REPORT, REPORT, REPORT, REPORT))
        res = lt.triage(client, self.compressed, question="", model="claude-haiku-5-5",
                        max_cost=5.0, chunk_tokens=100_000)
        calls = client.messages.stream_calls
        self.assertEqual(len(calls), 4)
        self.assertIn("partial reports", calls[-1]["messages"][0]["content"])
        self.assertEqual(res.calls, 4)

    def test_output_is_capped_to_what_the_budget_allows(self):
        # Opus, 100K in: $0.40 input leaves $0.10 of a $0.50 budget for output.
        client = fake_client(token_counts=(100_000,))
        lt.triage(client, self.compressed, question="", model="claude-opus-5-5", max_cost=0.50)
        max_out = client.messages.stream_calls[0]["max_tokens"]
        self.assertLessEqual(100_000 * 4.0 / 1e6 + max_out * 20.0 / 1e6, 0.50)
        self.assertGreater(max_out, 1_000)

    def test_spending_stops_when_the_budget_is_used_up(self):
        # the first part turns out far bigger than counted: no further request may start
        client = fake_client(token_counts=(250_000, 90_000), replies=(REPORT,) * 4, usage_in=1_200_000)
        with self.assertRaises(lt.BudgetExceeded):
            lt.triage(client, self.compressed, question="", model="claude-haiku-5-5",
                      max_cost=0.60, chunk_tokens=100_000)
        self.assertEqual(len(client.messages.stream_calls), 1)

    def test_a_big_first_part_gets_the_budget_it_needs(self):
        # 3 parts: 95K + 10K + 10K tokens on Opus. The whole run fits in $0.85, but an equal
        # third of it can't pay for the first part's input alone.
        counts = (250_000, 95_000, 10_000, 10_000, 95_000, 10_000, 10_000, 15_000)
        client = fake_client(token_counts=counts, replies=(REPORT,) * 4, usage_in=10_000, usage_out=2_000)
        res = lt.triage(client, self.compressed, question="", model="claude-opus-5-5",
                        max_cost=0.85, chunk_tokens=100_000)
        self.assertEqual(len(client.messages.stream_calls), 4)
        self.assertGreaterEqual(client.messages.stream_calls[0]["max_tokens"], lt.MIN_OUTPUT_TOKENS)
        self.assertLessEqual(res.cost_usd, 0.85)

    def test_a_run_that_cannot_finish_stops_before_spending(self):
        # Parts of 20K, 20K, 80K tokens on Opus; the first costs far more than counted. What is
        # left would still pay for part 2, but not for parts 2 and 3: stop before part 2.
        counts = (250_000, 20_000, 20_000, 80_000, 20_000, 20_000, 80_000, 15_000)
        client = fake_client(token_counts=counts, replies=(REPORT,) * 4, usage_in=118_500, usage_out=2_000)
        with self.assertRaises(lt.BudgetExceeded):
            lt.triage(client, self.compressed, question="", model="claude-opus-5-5",
                      max_cost=1.00, chunk_tokens=100_000)
        self.assertEqual(len(client.messages.stream_calls), 1)

    def test_error_status_is_retried(self):
        # 429/5xx/529 come back before any generation: nothing billed, safe to retry
        client = fake_client(stream_errors=(APIStatusError(529), APIStatusError(429)))
        res = lt.triage(client, self.compressed, question="", model="claude-haiku-5-5", max_cost=0.50)
        self.assertEqual(len(client.messages.stream_calls), 3)
        self.assertEqual(res.calls, 1)
        self.assertEqual(len(self.sleeps), 2)

    def test_broken_connection_is_not_retried(self):
        # the request may have run and been billed: a retry could break the ceiling
        client = fake_client(stream_errors=(APIConnectionError("reset"),))
        with self.assertRaises(lt.TriageError) as e:
            lt.triage(client, self.compressed, question="", model="claude-haiku-5-5", max_cost=0.50)
        self.assertEqual(len(client.messages.stream_calls), 1)
        self.assertIn("billed", str(e.exception))

    def test_error_mid_stream_is_not_retried(self):
        # an error event inside a 200 stream: output may already be billed
        client = fake_client(stream_errors=(APIStatusError(200),))
        with self.assertRaises(lt.TriageError):
            lt.triage(client, self.compressed, question="", model="claude-haiku-5-5", max_cost=0.50)
        self.assertEqual(len(client.messages.stream_calls), 1)

    def test_token_counting_is_retried(self):
        # count_tokens is free, so any transient failure is retried
        client = fake_client(count_errors=(APIConnectionError("reset"), APIStatusError(503)))
        lt.triage(client, self.compressed, question="", model="claude-haiku-5-5", max_cost=0.50)
        self.assertEqual(len(client.messages.stream_calls), 1)

    def test_refusal_is_reported_not_parsed(self):
        client = fake_client(stop_reason="refusal")
        with self.assertRaises(lt.TriageError) as e:
            lt.triage(client, self.compressed, question="", model="claude-haiku-5-5", max_cost=0.50)
        self.assertIn("refus", str(e.exception))

    def test_truncated_reply_is_an_error(self):
        client = fake_client(stop_reason="max_tokens")
        with self.assertRaises(lt.TriageError):
            lt.triage(client, self.compressed, question="", model="claude-haiku-5-5", max_cost=0.50)


class RenderTest(unittest.TestCase):
    def test_markdown_has_verdict_issues_and_refs(self):
        md = lt.render_markdown(REPORT)
        self.assertIn("failing", md)
        self.assertIn("DB connection refused", md)
        self.assertIn("L3", md)
        self.assertIn("kubectl describe pod db-0", md)


if __name__ == "__main__":
    unittest.main()
