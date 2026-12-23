#!/usr/bin/env python3
"""
Another job changes a row while Last.fm is being asked (#90). No network.

MariaDB refuses to update a row that changed after the transaction's first read (error
1020), and a provider may take seconds to answer. So a job ends its transaction before
it asks. The canned replies (tests/fake_http.py) make the change here, in a session of
their own, and the test checks what refresh_playcounts.py stored.

Needs a test database (tools/test-db.sh).

    ~/lastfm-parser/venv/bin/python concert-tracker/scripts/tests/test_concurrent_changes.py
"""
import sys
from unittest import mock

import testenv

from fake_http import FakeHTTP, lastfm_library  # noqa: E402
from utils import setup_logging  # noqa: E402

setup_logging(verbose=False)

from sqlalchemy import text  # noqa: E402

import refresh_playcounts  # noqa: E402
from database.models import Artist, UserArtist  # noqa: E402
from utils.credentials import UserCredentials  # noqa: E402
from utils.validation import ValidationResult, ValidationStatus  # noqa: E402

fx = testenv.Fixtures('concurrent')
P = fx.prefix
failures = []


def check(cond, msg):
    print(f"  {'✅' if cond else '❌'} {msg}")
    if not cond:
        failures.append(msg)


def uuid(n):
    return f'aaaaaaaa-0000-4000-8000-{n:012d}'


def other_job(sql, **params):
    """A committed change by somebody else."""
    with fx.engine.begin() as db:
        db.execute(text(sql), params)


def followed(label, names, **fields):
    """A user of this case's own, following a new artist per name."""
    user = fx.user(label)
    artists = {n: fx.artist(f'{P}{label}_{n}', **fields) for n in names}
    for a in artists.values():
        fx.follow(user, a, playcount=1)
    return user.id, {n: a.id for n, a in artists.items()}


def refresh(user_id, lastfm):
    creds = UserCredentials(user_id=user_id, username='x', lastfm_api_key='k', lastfm_user='someone', min_playcount=40, settings={})
    with FakeHTTP() as http, mock.patch.object(refresh_playcounts, 'load_credentials', return_value=(
            creds, ValidationResult(ValidationStatus.VALID, 'test credentials'))):
        http.on('audioscrobbler.com', lastfm)
        return refresh_playcounts.main(['--user-id', str(user_id), '--no-color-log'])


def artist(artist_id):
    return fx.fresh().get(Artist, artist_id)


print('Last.fm: artists and follows change while the library is fetched')
uid, ids = followed('lf', ('One', 'Two'), mbidCheckedAt=5)  # MusicBrainz doesn't know them
library = lastfm_library([{'name': f'{P}lf_{n}', 'playcount': '70', 'mbid': uuid(m)} for n, m in (('One', 21), ('Two', 22))], [])


def lastfm_meanwhile(sql, **values):
    def answer(params):
        other_job(sql, **values)
        return library(params)
    return answer


code = refresh(uid, lastfm_meanwhile('UPDATE Artist SET updatedAt = updatedAt + 1 WHERE id IN (:a, :b)', a=ids['One'], b=ids['Two']))
check((artist(ids['One']).mbid, artist(ids['Two']).mbid) == (uuid(21), uuid(22)), 'the artists: their MBIDs are stored')
check(code == 0, f'exit 0 (got {code})')


def plays(user_id):
    return [n for (n,) in fx.fresh().query(UserArtist.playcount).filter_by(userId=user_id).order_by(UserArtist.artistId)]


uid, ids = followed('plays', ('One', 'Two'), mbid=None)
library = lastfm_library([{'name': f'{P}plays_{n}', 'playcount': '70', 'mbid': ''} for n in ids], [])
code = refresh(uid, lastfm_meanwhile('UPDATE UserArtist SET updatedAt = updatedAt + 1 WHERE userId = :u', u=uid))
check(plays(uid) == [70, 70] and code == 0, f'the follows: the playcounts are refreshed, exit 0 (got {plays(uid)}, {code})')

print('A follow changes, or goes, in the instant before the write')
real = refresh_playcounts.LastFMService.lookup_artist_playcounts


def meanwhile(sql, **values):
    """Once: after the transaction has read, before it writes."""
    todo = [lambda: other_job(sql, **values)]

    def lookup(*args):
        while todo:
            todo.pop()()
        return real(*args)
    return mock.patch.object(refresh_playcounts.LastFMService, 'lookup_artist_playcounts', lookup)


for what, sql, want in (('changed', 'UPDATE UserArtist SET updatedAt = updatedAt + 1, playcount = 5 WHERE userId = :u AND artistId = :a', [70, 70]),
                        ('gone', 'DELETE FROM UserArtist WHERE userId = :u AND artistId = :a', [70])):
    other_job('UPDATE UserArtist SET playcount = 1 WHERE userId = :u', u=uid)
    with meanwhile(sql, u=uid, a=ids['One']):
        code = refresh(uid, library)
    check(plays(uid) == want and code == 0, f'{what}: the whole of it again, exit 0 (got {plays(uid)}, {code})')

print()
if failures:
    print(f'❌ {len(failures)} check(s) failed')
    sys.exit(1)
print('✅ all concurrent change checks passed')
