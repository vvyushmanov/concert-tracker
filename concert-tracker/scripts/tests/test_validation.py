#!/usr/bin/env python3
"""
utils/validation.py: what a MusicBrainz id looks like. No network, no database.

    ~/lastfm-parser/venv/bin/python concert-tracker/scripts/tests/test_validation.py
"""
import sys

import testenv  # noqa: F401  (first: no real database, no network)

from utils.validation import is_musicbrainz_id

failures = 0


def check(cond, msg):
    global failures
    failures += not cond
    print(f"  {'✅' if cond else '❌'} {msg}")


MBID = '39a31de6-763d-48b6-a45c-f7cfad58ffd8'
check(is_musicbrainz_id(MBID) and is_musicbrainz_id(MBID.upper()), 'an MBID, in either case')
for other in ('A-ha-ha', '', MBID[:-1], MBID + '0', MBID.replace('-', '')):
    check(not is_musicbrainz_id(other), f'not one: {other!r}')

print('\n❌ FAIL' if failures else '\n✅ PASS')
sys.exit(1 if failures else 0)
