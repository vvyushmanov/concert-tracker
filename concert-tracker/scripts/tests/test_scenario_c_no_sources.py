#!/usr/bin/env python3
"""
Scenario C: no Last.fm, no followed artists, no --no-filter.

There is nothing to filter by: ArtistSourceManager says so, and
parse_concerts.py stops with exit code 1 and tells the user what to do, before
it asks the source site for anything.

Needs a test database (tools/test-db.sh).

    ~/lastfm-parser/venv/bin/python concert-tracker/scripts/tests/test_scenario_c_no_sources.py
"""
import sys

import testenv

from database.models import UserActiveCountry
from services import ArtistSourceManager

failures = []


def check(cond, msg):
    print(f"  {'✅' if cond else '❌'} {msg}")
    if not cond:
        failures.append(msg)


fx = testenv.Fixtures('scenc')
user = fx.user()

print('ArtistSourceManager')
manager = ArtistSourceManager(session=fx.session, user_id=user.id, lastfm_service=None, lastfm_user=None,
                              min_playcount=40)
check(manager.has_any_source() is False, 'no source at all')
check(manager.has_lastfm() is False, 'Last.fm: no')
check(manager.has_user_artist() is False, 'followed artists: no')
check(manager.get_source_summary() == 'No artist sources available', f'summary: {manager.get_source_summary()}')

print('parse_concerts.py')
fx.session.add(UserActiveCountry(userId=user.id, countryId=fx.country('Germany').id))
fx.session.commit()
done = testenv.run_script('parse_concerts.py', '--user-id', str(user.id), '--no-color-log', timeout=60)
log = done.stdout + done.stderr
check(done.returncode == 1, f'exit 1 (got {done.returncode})')
check('no artist sources available' in log, 'says why')
check('--no-filter' in log and 'Last.fm' in log and 'UserArtist' in log, 'names the three ways out')
check('Traceback' not in log and 'reach the network' not in log, 'no crash, and no request')
if failures:
    print(log)

print(f"\n{'FAILED: ' + str(len(failures)) if failures else 'All checks passed'}")
sys.exit(1 if failures else 0)
