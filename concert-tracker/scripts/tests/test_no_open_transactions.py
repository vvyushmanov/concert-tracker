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
import os
import sys
import tempfile
import time
from unittest import mock

import testenv

from fake_http import FakeHTTP, lastfm_library, reply  # noqa: E402
from utils import setup_logging  # noqa: E402

setup_logging(verbose=False)

from sqlalchemy import text  # noqa: E402
from sqlalchemy.exc import OperationalError  # noqa: E402

import backfill_city_coords  # noqa: E402
import fetch_metadata  # noqa: E402
import recheck_mbids  # noqa: E402
import search_place  # noqa: E402
import sync_user_artists  # noqa: E402
from database.models import Artist, CityMapping, Concert, UserArtist, UserSetting  # noqa: E402
from database.writer import ConcertDatabaseWriter  # noqa: E402

TABLES = ('User', 'UserSetting', 'UserArtist', 'Artist', 'ArtistConcert', 'Concert', 'ConcertSource', 'CityMapping',
          'CityNormalized', 'Country', 'Setting', 'ProviderCooldown')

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

print('recheck_mbids.py')
fx.artist(P + 'Old', mbid=uuid(1), mbidSource='lastfm')
fx.artist(P + 'Older', mbid=uuid(2), mbidSource='lastfm')
let_go()
with SlowProviders() as http, tempfile.TemporaryDirectory() as tmp:
    http.on('musicbrainz.org', reply(200, {'artists': [], 'count': 0}))
    http.on(f'musicbrainz.org/ws/2/artist/{uuid(1)}', reply(200, {'id': uuid(1), 'name': 'Somebody'}))
    http.on(f'musicbrainz.org/ws/2/artist/{uuid(2)}', reply(200, {'id': uuid(2), 'name': 'Somebody'}))
    code = recheck_mbids.main(['--report', os.path.join(tmp, 'report.jsonl'), '--no-color-log'])
check(code == 0, f'exit 0 (got {code})')
http.report('musicbrainz.org')

print('fetch_metadata.py: MBIDs, images and playcounts')
user = fx.user('metadata')
for key, value in (('LASTFM_USER', 'someone'), ('LASTFM_API_KEY', 'k')):
    fx._add(UserSetting(userId=user.id, key=key, value=value, valueType='string'))
names = {'Found': None, 'Unknown': None, 'Both': None, 'Pictured': uuid(13), 'Covered': uuid(14)}
for name, mbid in names.items():
    fx.follow(user, fx.artist(P + name, mbid=mbid, mbidSource='musicbrainz' if mbid else None))
# fanart.tv is paused for a few more seconds when the run starts: the image phase waits for it.
with fx.engine.begin() as db:
    db.execute(text("INSERT INTO ProviderCooldown (provider, nextAttemptAt, reason, updatedAt) VALUES ('fanart', :t, 'x', 0)"),
               {'t': int(time.time()) + 25})
    db.execute(text("INSERT INTO Setting (`key`, value, valueType, createdAt, updatedAt) VALUES ('FANART_API_KEY', 'k', 'string', 0, 0) "
                    "ON DUPLICATE KEY UPDATE value = 'k'"))


def musicbrainz(params):
    found = P + 'Found'
    return reply(200, {'artists': [{'id': uuid(11), 'name': found, 'score': 100}] if found in params['query'] else []})


uid = user.id
let_go()
with SlowProviders() as http:
    http.on('musicbrainz.org', musicbrainz)
    http.on('musicbrainz.org/ws/2/release', reply(200, {'releases': [], 'release-count': 0}))
    http.on('fanart.tv', reply(200, {}))
    http.on(f'fanart.tv/v3/music/{uuid(13)}', reply(200, {'artistthumb': [{'url': 'https://img.example/a.jpg', 'likes': '1'}]}))
    http.on('audioscrobbler.com', lastfm_library([{'name': P + 'Both', 'playcount': '70', 'mbid': uuid(12)}], []))
    code = fetch_metadata.main(['--user-id', str(uid), '--refresh-playcounts', '--no-color-log'])
artists = {a.name.removeprefix(P): a for a in fx.fresh().query(Artist)}
check(code == 0, f'exit 0 (got {code})')
check(artists['Found'].mbid == uuid(11) and artists['Both'].mbid == uuid(12), 'MBIDs stored')
check(artists['Unknown'].mbidCheckedAt is not None, 'an artist without one stamped')
check(artists['Pictured'].imageUrl == 'https://img.example/a.jpg' and artists['Covered'].imageCheckedAt is not None, 'images stored')
check(fx.session.query(UserArtist).filter_by(userId=uid, artistId=artists['Both'].id).one().playcount == 70, 'playcounts stored')
http.report('musicbrainz.org', 'webservice.fanart.tv', 'ws.audioscrobbler.com', 'a pause')

print('sync_user_artists.py')
let_go()
with SlowProviders() as http:
    http.on('audioscrobbler.com', lastfm_library([{'name': P + 'Synced', 'playcount': '70', 'mbid': ''}], []))
    code = sync_user_artists.main(['--user-id', str(uid), '--no-color-log'])
check(code == 0 and fx.fresh().query(Artist).filter_by(name=P + 'Synced').count() == 1, f'the artist is there, exit 0 (got {code})')
http.report('ws.audioscrobbler.com')

PLACE = {'lat': '52.5', 'lon': '13.4', 'name': 'Testburg', 'addresstype': 'city', 'address': {'country': 'Germany'}}
print('backfill_city_coords.py')
for name in ('Here', 'There'):
    fx.city(P + name, latitude=None, longitude=None)
let_go()
with SlowProviders() as http:
    http.on('nominatim.openstreetmap.org', reply(200, [PLACE]))
    code = backfill_city_coords.main([])
left = fx.fresh().query(CityMapping).filter(CityMapping.originalCity.in_([P + 'Here', P + 'There']), CityMapping.latitude.is_(None)).count()
check(code == 0 and left == 0, f'coordinates stored, exit 0 (got {code})')
http.report('nominatim.openstreetmap.org')

print('search_place.py')
let_go()
with SlowProviders() as http:
    http.on('nominatim.openstreetmap.org', reply(200, [PLACE]))
    code = search_place.main(['--query', 'Testburg'])
check(code == 0, f'exit 0 (got {code})')
http.report('nominatim.openstreetmap.org')

print('the writer, when it looks new cities up itself (INGEST_GEOCODE=1)')
let_go()
with SlowProviders() as http:
    http.on('nominatim.openstreetmap.org', lambda params: reply(200, [
        {**PLACE, 'lat': '60.1' if 'North' in params['q'] else '40.1'}]))
    http.on('overpass-api.de', reply(200, {'elements': []}))
    with ConcertDatabaseWriter(geocode=True) as writer:
        writer.write_concerts([
            {'event_name': P + city, 'event_url': f'https://test.example/{P}{city}', 'date_start': '2027-06-15', 'venue': 'Hall',
             'city': P + city, 'country': 'Germany', 'performers': [P + 'Band']} for city in ('North', 'South')])
        http.report('nominatim.openstreetmap.org', 'overpass-api.de')
        check(blocked_tables() == [], 'nothing stays open after the last record')
        check(writer.stats['concerts_created'] == 2, 'both concerts stored')
        # A filtered crawl saves an empty list until it meets a followed artist
        writer.session.query(Artist).count()
        check(blocked_tables() == ['Artist'], 'a read of the caller holds its table')
        writer.write_concerts([])
        check(blocked_tables() == [], 'and ends with the next save, also of nothing')

migrations.close()
print()
if failures:
    print(f'❌ {len(failures)} check(s) failed')
    sys.exit(1)
print('✅ no job keeps a migration waiting')
