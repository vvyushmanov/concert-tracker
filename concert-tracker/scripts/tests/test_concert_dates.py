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

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from database.writer import ConcertDatabaseWriter  # noqa: E402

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
    today = ConcertDatabaseWriter.parse_date(None)
    check(today % DAY == 0, f"{tz}: a missing date falls back to a whole day, not the current time")

R = ConcertDatabaseWriter.parse_date_range
check(R({"date_start": "2027-03-15"}) == (MAR15, MAR15), "a missing end is the start day")
check(R({"date_start": "2027-03-15", "date_end": "2027-03-17"}) == (MAR15, MAR15 + 2 * DAY), "a festival keeps its end day")
check(R({"date_start": "2027-03-15", "date_end": "2027-03-14"}) == (MAR15, MAR15), "an end before the start is the start day")

print(f"\n{'FAILED' if failures else 'OK'}: {len(failures)} failure(s)")
sys.exit(1 if failures else 0)
