#!/usr/bin/env python3
"""
The writer meets another writer (#68). The ingest, a Last.fm sync and a manual follow
all look for a row and then insert it; the other one may commit in between. Nothing is
lost then, nothing is stored twice, and a record that fails leaves nothing behind.

The other writer is a second connection that commits right before a chosen statement
of the first, so each case happens every time.

Needs a test database (tools/test-db.sh); the geocoder is canned (fake_http.py).

    ~/lastfm-parser/venv/bin/python concert-tracker/scripts/tests/test_writer_races.py
"""
import sys
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager

import testenv
from fake_http import FakeHTTP, reply

from sqlalchemy import event, text
from sqlalchemy.engine import Engine

from database.models import Artist, ArtistConcert, CityMapping, CityNormalized, Concert, Country, UserArtist
from database.writer import ConcertDatabaseWriter
from sync_user_artists import upsert_lastfm_artists

P = '__test_races_'
failures = []


def check(cond, msg):
    print(f"  {'✅' if cond else '❌'} {msg}")
    if not cond:
        failures.append(msg)


fx = testenv.Fixtures('races')
user = fx.user()
germany = fx.country('Germany')
fx.city(P + 'Town')
NOW = 1_800_000_000


def rec(n, *performers, **fields):
    """A venue of its own per record: the same day, city and lineup there would be a repost."""
    return {'event_url': f'https://en.concerts-metal.com/concert_-_{P}{n}-98{n:04}.html', 'event_name': f'{P}{n}',
            'date_start': '2027-05-20', 'date_end': '2027-05-20', 'venue': f'Hall {n}', 'city': P + 'Town',
            'country': 'Germany', 'performers': [P + p for p in performers], 'ticket_links': [], **fields}


@contextmanager
def meanwhile(before, sql, times=1, **params):
    """Another connection runs `sql` and commits right before a statement that starts with
    `before`. Yields the list of times it did."""
    done = []

    @event.listens_for(Engine, 'before_cursor_execute')
    def step_in(conn, cursor, statement, *_):
        if statement.startswith(before) and len(done) < times and statement != sql:
            done.append(statement)
            with fx.engine.begin() as other:
                other.execute(text(sql), {'now': NOW, **params})
    try:
        yield done
    finally:
        event.remove(Engine, 'before_cursor_execute', step_in)


def write(*records, **options):
    with ConcertDatabaseWriter(geocode=False, **options) as writer:
        writer.write_concerts(list(records))
    fx.fresh()
    return writer


def count(model, **where):
    return fx.session.query(model).filter_by(**where).count()


def concert(n):
    return fx.session.query(Concert).filter_by(eventName=f'{P}{n}').one_or_none()


NEW_ARTIST = 'INSERT INTO Artist (name, createdAt, updatedAt) VALUES (:name, :now, :now)'

print('an artist is added by someone else between the look-up and the insert')
with meanwhile('INSERT INTO `Artist`', NEW_ARTIST, name=P + 'Shared') as met:
    w = write(rec(1, 'Opener', 'Shared'))
check(len(met) == 1 and not w.rejected and w.stats['errors'] == 0, f'the record is written ({w.rejected})')
check(count(Artist, name=P + 'Shared') == 1, 'one row of the artist')
check(concert(1) and count(ArtistConcert, concertId=concert(1).id) == 2, 'both artists are linked')
check((w.stats['concerts_created'], w.stats['artists_created']) == (1, 1),
      f"only what was committed is counted ({w.stats['concerts_created']}, {w.stats['artists_created']})")

print('the same for a city, its mapping and its country')
CITY = ('INSERT INTO CityNormalized (normalizedCity, countryId, createdAt, updatedAt) '
        'VALUES (:name, :country, :now, :now)')
name = ConcertDatabaseWriter(geocode=False).normalizer.preview(P + 'Newtown', 'Germany')
with meanwhile('INSERT INTO `CityNormalized`', CITY, name=name, country=germany.id) as met:
    w = write(rec(2, 'A', city=P + 'Newtown'))
check(len(met) == 1 and not w.rejected and concert(2), f'normalized city: the record is written ({w.rejected})')
check(count(CityNormalized, normalizedCity=name) == 1, 'normalized city: one row')

MAPPING = ('INSERT INTO CityMapping (originalCity, countryId, cityNormalizedId, source, createdAt, updatedAt) '
           "SELECT :spelling, countryId, id, 'text_normalized', :now, :now FROM CityNormalized "
           'WHERE normalizedCity = :name')
with meanwhile('INSERT INTO `CityMapping`', MAPPING, name=name, spelling=P + 'NEWTOWN') as met:
    w = write(rec(3, 'A', city=P + 'NEWTOWN'))
check(len(met) == 1 and not w.rejected and concert(3), f'mapping: the record is written ({w.rejected})')
check(count(CityMapping, originalCity=P + 'NEWTOWN') == 1, 'mapping: one row')

COUNTRY = "INSERT INTO Country (name, code, active, createdAt, updatedAt) VALUES ('Iceland', 'is', 0, :now, :now)"
with meanwhile('INSERT INTO `Country`', COUNTRY) as met:
    w = write(rec(4, 'A', country='Iceland'))
check(len(met) == 1 and not w.rejected and concert(4), f'country: the record is written ({w.rejected})')
check(count(Country, code='is') == 1, 'country: one row')

print('a row changes after the transaction read it (MariaDB error 1020)')
with meanwhile('UPDATE `Concert`', 'UPDATE Concert SET imageUrl = :url WHERE eventName = :name',
               url='https://test.example/new.jpg', name=f'{P}1') as met:
    w = write(rec(1, 'Opener', 'Shared', venue='Another hall'))
check(len(met) == 1 and not w.rejected and concert(1).venue == 'Another hall', f'the record is written ({w.rejected})')
check(concert(1).imageUrl == 'https://test.example/new.jpg', "the other's change is still there")

print('someone is faster every time')
with meanwhile('UPDATE `Concert`', 'UPDATE Concert SET updatedAt = updatedAt + 1 WHERE eventName = :name',
               times=99, name=f'{P}1') as met:
    w = write(rec(1, 'Opener', 'Shared', venue='Third hall'), rec(5, 'A'))
check(1 < len(met) < 10, f'it gives up after a few attempts ({len(met)})')
check([r['kind'] for r in w.rejected] == ['failed'], f'and hands the record back for a retry ({w.rejected})')
check(concert(1).venue == 'Another hall' and concert(5), 'nothing of it is stored, the next record is')
check(w.stats['concerts_updated'] == 0 and w.stats['errors'] == 1, 'it counts as an error, not as an update')

print('a record that fails late leaves no city behind')
w = write(rec(6, 'A', 'x' * 300, city=P + 'Halfway'))
check([r['kind'] for r in w.rejected] == ['failed'], f'an artist name too long for its column ({w.rejected})')
check(count(CityMapping, originalCity=P + 'Halfway') == 0 and not concert(6), 'neither its city nor its concert')
check(count(Artist, name=P + 'A') == 1, 'the artist from before is untouched')

print('a violated constraint that is not a race is not taken for one')
with ConcertDatabaseWriter(geocode=False) as writer:
    try:
        writer.in_transaction(lambda: writer.normalizer._get_or_create_city_normalized(P + 'Nowhere', 2_000_000))
        reason = None
    except Exception as e:
        reason = e
check(reason is not None and '1452' in str(reason), f'a country that does not exist: {type(reason).__name__}, said at once')

print('the geocoder is asked before anything is locked')


def nominatim(params):
    """Answers only after another writer has added the same new country."""
    with fx.engine.begin() as other:
        other.execute(text('SET innodb_lock_wait_timeout = 1'))
        other.execute(text(COUNTRY.replace('Iceland', 'Greenland').replace("'is'", "'gl'")), {'now': NOW})
    asked.append(params['q'])
    return reply(200, [{'lat': '64.1', 'lon': '-51.7', 'address': {}, 'extratags': {'population': '600000'}}])


asked = []
with FakeHTTP() as http, ConcertDatabaseWriter() as w:
    http.on('nominatim.openstreetmap.org', nominatim)
    w.write_concerts([rec(7, 'A', city='Racetown', country='Greenland'),
                      rec(8, 'B', city='Racetown', country='Greenland')])
fx.fresh()
check(len(asked) == 1 and not w.rejected, f'one question for two concerts ({asked}, {w.rejected})')
mapping = fx.session.query(CityMapping).filter_by(originalCity='Racetown').one_or_none()
check(mapping is not None and mapping.latitude == 64.1 and mapping.source == 'geocoded', 'with its coordinates')

print('a Last.fm sync meets the ingest')
library = {f'{P}lib {n}'.lower(): {'name': f'{P}Lib {n}', 'playcount': 100 + n, 'mbid': ''} for n in range(120)}
with meanwhile('INSERT INTO `Artist`', NEW_ARTIST, name=f'{P}Lib 70') as met, \
        ConcertDatabaseWriter(user_id=user.id) as w:
    synced = upsert_lastfm_artists(w, library, {}, min_playcount=1)
fx.fresh()
check(len(met) == 1 and synced == 120, f'all artists are synced ({synced})')
check(count(UserArtist, userId=user.id) == 120, f'and followed ({count(UserArtist, userId=user.id)})')
check(w.stats['user_artists_created'] == 120, f"counted once ({w.stats['user_artists_created']})")
check(count(Artist, name=f'{P}Lib 70') == 1, 'one row of the artist both added')
for entry in library.values():
    entry['playcount'] += 1000
with meanwhile('UPDATE `UserArtist`', 'UPDATE UserArtist SET recent = 1 WHERE userId = :user', user=user.id) as met, \
        ConcertDatabaseWriter(user_id=user.id) as w:
    upsert_lastfm_artists(w, library, {}, min_playcount=1)
fx.fresh()
new = fx.session.query(UserArtist).filter(UserArtist.userId == user.id, UserArtist.playcount >= 1100).count()
check(len(met) == 1 and new == 120, f'a followed artist changes meanwhile (1020): every new count is stored ({new})')

print('two writers with the same page at the same time')
page = [rec(20 + n, f'Head {n % 3}', f'Guest {n}', 'Everywhere', city=f'{P}Place {n % 4}') for n in range(12)]
with ThreadPoolExecutor(2) as pool:
    both = [f.result() for f in [pool.submit(
        lambda: (lambda w: (w.write_concerts(page), w.close(), w)[-1])(ConcertDatabaseWriter(geocode=False)))
        for _ in range(2)]]
fx.fresh()
check(all(not w.rejected for w in both), f'neither loses a record ({[w.rejected for w in both]})')
check(sum(w.stats['concerts_created'] for w in both) == 12, 'every concert is created once')
check(all(concert(20 + n) and count(ArtistConcert, concertId=concert(20 + n).id) == 3 for n in range(12)),
      'with all its artists')

print(f"\n{'❌ ' + str(len(failures)) + ' failure(s)' if failures else '✅ all passed'}")
sys.exit(1 if failures else 0)
