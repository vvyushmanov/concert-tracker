#!/usr/bin/env python3
"""
A migration gets through while a job waits for a provider (#130). No network.

ALTER TABLE waits for every transaction that has read the table, and every new read then
waits behind it: a job that keeps a transaction open while a provider takes its time stops
the site. So here an ALTER is made on every table a job reads, each time the job asks a
provider or sleeps between two requests, and it must not have to wait.

Needs a test database (tools/test-db.sh).

    ~/lastfm-parser/venv/bin/python concert-tracker/scripts/tests/test_no_open_transactions.py
"""
import sys
from unittest import mock

import testenv

from fake_http import FakeHTTP, lastfm_library, reply  # noqa: E402
from utils import setup_logging  # noqa: E402

setup_logging(verbose=False)

from sqlalchemy import text  # noqa: E402
from sqlalchemy.exc import OperationalError  # noqa: E402

import refresh_playcounts  # noqa: E402
import sync_user_artists  # noqa: E402
from database.models import Artist, Concert, UserArtist, UserSetting  # noqa: E402

TABLES = ('User', 'UserSetting', 'UserArtist', 'Artist', 'ArtistConcert', 'Concert', 'ConcertSource', 'CityMapping',
          'CityNormalized', 'Country', 'Setting')

fx = testenv.Fixtures('open_tx')
P = fx.prefix
failures = []
migrations = fx.engine.connect().execution_options(isolation_level='AUTOCOMMIT')
migrations.execute(text('SET SESSION lock_wait_timeout = 1'))


def check(cond, msg):
    print(f"  {'✅' if cond else '❌'} {msg}")
    if not cond:
        failures.append(msg)


def uuid(n):
    return f'cccccccc-0000-4000-8000-{n:012d}'


def blocked_tables():
    """The tables an ALTER can't have now. FORCE rebuilds a table as it is."""
    blocked = []
    for table in TABLES:
        try:
            migrations.execute(text(f'ALTER TABLE `{table}` FORCE'))
        except OperationalError as e:
            if e.orig.args[0] != 1205:
                raise
            blocked.append(table)
    return blocked


class SlowProviders(FakeHTTP):
    """Canned replies; a migration comes in during every request and every pause."""

    def __init__(self):
        super().__init__()
        self.waits = []    # what the job waited for
        self.blocked = {}  # wait -> the tables it kept from the migration

    def _migrate(self, wait):
        self.waits.append(wait)
        tables = blocked_tables()
        if tables:
            self.blocked.setdefault(wait, tables)

    def _request(self, session, method, url, **kwargs):
        self._migrate(url.split('/')[2])
        return super()._request(session, method, url, **kwargs)

    def __enter__(self):
        super().__enter__()
        pause = mock.patch('time.sleep', lambda s: (self.sleeps.append(s), self._migrate('a pause')))
        pause.start()
        self._patches.append(pause)
        return self

    def report(self, *asked):
        for host in asked:
            check(host in self.waits, f'{host} was asked')
        check(not self.blocked, f'no migration had to wait ({len(self.waits)} came in)' if not self.blocked
              else f'a migration had to wait: {self.blocked}')


def let_go():
    """The test's own session must hold nothing either."""
    fx.session.commit()


CONTROL = 'the control: a transaction that has read Artist and Concert'
print(CONTROL)
fx.session.query(Artist).first(), fx.session.query(Concert).first()
check(blocked_tables() == ['Artist', 'Concert'], 'a migration of both waits')
let_go()
check(blocked_tables() == [], 'and not once it has ended')

print('refresh_playcounts.py')
user = fx.user('metadata')
for key, value in (('LASTFM_USER', 'someone'), ('LASTFM_API_KEY', 'k')):
    fx._add(UserSetting(userId=user.id, key=key, value=value, valueType='string'))
both = fx.artist(P + 'Both', mbidCheckedAt=5)  # MusicBrainz doesn't know them
fx.follow(user, both)
uid, both = user.id, both.id
let_go()
with SlowProviders() as http:
    library = lastfm_library([{'name': P + 'Both', 'playcount': '70', 'mbid': uuid(12)}], [])
    http.on('audioscrobbler.com', reply(503), library)
    code = refresh_playcounts.main(['--user-id', str(uid), '--no-color-log'])
check(code == 0, f'exit 0 (got {code})')
check(fx.fresh().get(Artist, both).mbid == uuid(12), 'an MBID stored')
check(fx.session.query(UserArtist).filter_by(userId=uid, artistId=both).one().playcount == 70, 'playcounts stored')
http.report('ws.audioscrobbler.com', 'a pause')

print('sync_user_artists.py')
let_go()
with SlowProviders() as http:
    http.on('audioscrobbler.com', lastfm_library([{'name': P + 'Synced', 'playcount': '70', 'mbid': ''}], []))
    code = sync_user_artists.main(['--user-id', str(uid), '--no-color-log'])
check(code == 0 and fx.fresh().query(Artist).filter_by(name=P + 'Synced').count() == 1, f'the artist is there, exit 0 (got {code})')
http.report('ws.audioscrobbler.com')

migrations.close()
print()
if failures:
    print(f'❌ {len(failures)} check(s) failed')
    sys.exit(1)
print('✅ no job keeps a migration waiting')
