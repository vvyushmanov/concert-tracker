#!/usr/bin/env python3
"""
Concert days are stored as midnight UTC whatever the process time zone (#31).

A naive strptime().timestamp() used the local zone: rows ingested by a process
at UTC+4 landed on 20:00 UTC of the day before. No database needed.

    ~/lastfm-parser/venv/bin/python concert-tracker/scripts/tests/test_concert_dates.py
"""
import calendar
import os
import sys
import time

import testenv  # noqa: F401  (first: no real database, no network)

from database.writer import NO_LINEUP, ConcertDatabaseWriter  # noqa: E402

MAR15 = calendar.timegm((2027, 3, 15, 0, 0, 0))
DAY = 86400

failures = []


def check(cond, msg):
    print(f"  {'✅' if cond else '❌'} {msg}")
    if not cond:
        failures.append(msg)


for tz in ("America/New_York", "UTC", "Asia/Tbilisi"):
    os.environ["TZ"] = tz
    time.tzset()
    check(ConcertDatabaseWriter.parse_date("2027-03-15") == MAR15, f"{tz}: 2027-03-15 is midnight UTC")

R = ConcertDatabaseWriter.parse_date_range
check(R({"date_start": "2027-03-15"}) == (MAR15, None), "a missing end is none, not the start day")
check(R({"date_start": "2027-03-15", "date_end": "soon"}) == (MAR15, None), "nor is one that can't be read")
check(R({"date_start": "2027-03-15", "date_end": "2027-03-17"}) == (MAR15, MAR15 + 2 * DAY), "a festival keeps its end day")
check(R({"date_start": "2027-03-15", "date_end": "2027-03-14"}) == (MAR15, MAR15), "an end before the start is the start day")

RECORD = {"event_url": "https://test.example/1", "performers": ["A"], "city": "Berlin", "country": "Germany"}
for bad in (None, "", " ", "2027-03-15T20:00:00", "1804982400", "2027-02-30", "0001-01-01", "2038-01-20"):
    problem = ConcertDatabaseWriter.record_problem({**RECORD, "date_start": bad})
    check(problem is not None and problem.startswith("date_start: "), f"date_start {bad!r} is refused ({problem})")
check(ConcertDatabaseWriter.record_problem({**RECORD, "date_start": "2027-03-15"}) is None, "a day is accepted")
bare = {**RECORD, "performers": [], "date_start": None}
check(ConcertDatabaseWriter.record_problem(bare) == NO_LINEUP, "neither lineup nor date: announced early, not refused")

print(f"\n{'FAILED' if failures else 'OK'}: {len(failures)} failure(s)")
sys.exit(1 if failures else 0)
