#!/usr/bin/env python3
"""
A run that is killed keeps what it found, and the next one goes on from there (#65). No network.

A release, a deadline or a crash can end fetch_metadata.py at
any moment. So both run here in a process of their own that is killed with SIGKILL while a
provider is asked, and then once more:

  - every answer the killed run got is stored, "there is no such artist / city" too;
  - the next run starts at once (a dead run holds no lock) and asks only about the rest.

Also what the exit code says when an answer can't be saved, or when another run is on it.

Needs a test database (tools/test-db.sh).

    ~/lastfm-parser/venv/bin/python concert-tracker/scripts/tests/test_stopped_runs.py
"""
import os
import re
import signal
import sys
from unittest import mock

import testenv

from fake_http import FakeHTTP, reply  # noqa: E402
from utils import setup_logging  # noqa: E402

setup_logging(verbose=False)

from sqlalchemy.exc import OperationalError  # noqa: E402

import fetch_metadata  # noqa: E402
from database.models import Artist  # noqa: E402
from services import metadata_service  # noqa: E402
from utils.job_lock import release_lock, take_lock  # noqa: E402

fx = testenv.Fixtures('stopped')
P = fx.prefix
failures = []


def check(cond, msg):
    print(f"  {'✅' if cond else '❌'} {msg}")
    if not cond:
        failures.append(msg)


def uuid(n):
    return f'dddddddd-0000-4000-8000-{n:012d}'


def killed(run):
    """Run ``run()`` in a process of its own; was it killed (and didn't end by itself)?"""
    sys.stdout.flush()
    pid = os.fork()
    if pid == 0:
        try:
            run()
        finally:
            os._exit(0)  # never back into the test
    _, status = os.waitpid(pid, 0)
    return os.WIFSIGNALED(status) and os.WTERMSIG(status) == signal.SIGKILL


def die():
    os.kill(os.getpid(), signal.SIGKILL)


def cannot_save(*args, **kwargs):
    raise OperationalError('UPDATE', {}, Exception('the database is gone'))


# -- fetch_metadata.py ---------------------------------------------------------------

user = fx.user('metadata')
ids = {}
for n in ('Known', 'Unknown', 'Third', 'Fourth'):  # asked in this order
    artist = fx.artist(P + n)
    fx.follow(user, artist)
    ids[n] = artist.id
uid = user.id
fx.session.commit()


def metadata(die_at=None):
    """fetch_metadata.py for the user → (exit code, the artists MusicBrainz was asked about)."""
    asked = []

    def musicbrainz(params):
        name = re.match(r'artist:"(.*)"', params['query']).group(1).removeprefix(P)
        if name == die_at:
            die()
        asked.append(name)
        return reply(200, {'artists': [{'id': uuid(1), 'name': P + name, 'score': 100}] if name == 'Known' else []})

    with FakeHTTP() as http:
        http.on('musicbrainz.org', musicbrainz)
        http.on('musicbrainz.org/ws/2/release', reply(200, {'releases': [], 'release-count': 0}))
        code = fetch_metadata.main(['--user-id', str(uid), '--no-color-log'])
    return code, list(dict.fromkeys(asked))


def artists():
    session = fx.fresh()
    return {n: session.get(Artist, i) for n, i in ids.items()}


print('fetch_metadata.py is killed at the third of four artists')
check(killed(lambda: metadata(die_at='Third')), 'it was killed')
now = artists()
check(now['Known'].mbid == uuid(1), 'the MBID it found is stored')
check(now['Unknown'].mbidCheckedAt is not None, 'so is the answer that MusicBrainz has no such artist')
check(now['Third'].mbidCheckedAt is None and now['Fourth'].mbidCheckedAt is None, 'nothing is stored for the rest')

print('The next run can not save what it learns about the third')
stamp = metadata_service.stamp_no_mbid
with mock.patch.object(metadata_service, 'stamp_no_mbid',
                       lambda session, artist_id, at: (cannot_save if artist_id == ids['Third'] else stamp)(session, artist_id, at)):
    code, asked = metadata()
now = artists()
check(asked == ['Third', 'Fourth'], f'it asks only about the rest (got {asked})')
check(code == 1, f'exit 1: a write failed (got {code})')
check(now['Third'].mbidCheckedAt is None and now['Fourth'].mbidCheckedAt is not None, 'the fourth is stored all the same')

print('And the one after it')
code, asked = metadata()
check(asked == ['Third'] and code == 0, f'asks about the third again, exit 0 (got {asked}, {code})')
check(artists()['Third'].mbidCheckedAt is not None, 'and stores the answer')

print('Another run is on it')
lock = take_lock(fetch_metadata.LOCK_PATH)
code, asked = metadata()
check(code == 3 and asked == [], f'exit 3, nobody is asked (got {code}, {asked})')
release_lock(lock)

print()
if failures:
    print(f'❌ {len(failures)} check(s) failed')
    sys.exit(1)
print('✅ a stopped run loses nothing')
