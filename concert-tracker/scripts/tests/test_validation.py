#!/usr/bin/env python3
"""
utils/validation.py: what a ValidationResult says and at which level, and what a
MusicBrainz id looks like. No network, no database.

    ~/lastfm-parser/venv/bin/python concert-tracker/scripts/tests/test_validation.py
"""
import logging
import sys
from unittest import mock

import testenv  # noqa: F401  (first: no real database, no network)

from utils.validation import ValidationResult, ValidationStatus, is_musicbrainz_id

failures = 0


def check(cond, msg):
    global failures
    failures += not cond
    print(f"  {'✅' if cond else '❌'} {msg}")


for status, valid, level in ((ValidationStatus.VALID, True, 'info'), (ValidationStatus.WARNING, True, 'warning'),
                             (ValidationStatus.ERROR, False, 'error')):
    result = ValidationResult(status, 'what is wrong', ['first way out', 'second'])
    log = mock.Mock(spec=logging.Logger)
    result.log(log)
    check(result.is_valid() is valid and result.is_error() is not valid, f'{status.name}: valid is {valid}')
    check([c[0] for c in log.method_calls] == [level], f'{status.name}: logged as {level}')
    text = str(result)
    check(all(t in text for t in ('what is wrong', '1. first way out', '2. second')), 'with its message and suggestions')

MBID = '39a31de6-763d-48b6-a45c-f7cfad58ffd8'
check(is_musicbrainz_id(MBID) and is_musicbrainz_id(MBID.upper()), 'an MBID, in either case')
for other in ('A-ha-ha', '', MBID[:-1], MBID + '0', MBID.replace('-', '')):
    check(not is_musicbrainz_id(other), f'not one: {other!r}')

print('\n❌ FAIL' if failures else '\n✅ PASS')
sys.exit(1 if failures else 0)
