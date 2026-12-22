#!/usr/bin/env python3
"""
Another job changes a row while a provider is being asked about it (#90). No network.

MariaDB refuses to update a row that changed after the transaction's first read (error
1020), and a provider may take seconds to answer. So the jobs end their transaction before
they ask. The canned replies (tests/fake_http.py) make the change here, in a session of
their own, and the test checks what fetch_metadata.py and backfill_city_coords.py stored:

  - the changed artist gets what was found, and the ones after it too;
  - what the other job wrote stays;
  - a change in the instant between the last read and the write costs that artist only.

Needs a test database (tools/test-db.sh).

    ~/lastfm-parser/venv/bin/python concert-tracker/scripts/tests/test_concurrent_changes.py
"""
import re
import sys
from unittest import mock

import testenv

from fake_http import FakeHTTP, lastfm_library, reply  # noqa: E402
from utils import setup_logging  # noqa: E402

setup_logging(verbose=False)

from sqlalchemy import and_, text  # noqa: E402

import backfill_city_coords  # noqa: E402
import fetch_metadata  # noqa: E402
from database.models import Artist, CityMapping, UserArtist  # noqa: E402
from services import metadata_service  # noqa: E402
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


# -- fetch_metadata.py ---------------------------------------------------------------

def followed(label, names, **fields):
    """A user of this case's own, following a new artist per name."""
    user = fx.user(label)
    artists = {n: fx.artist(f'{P}{label}_{n}', **fields) for n in names}
    for a in artists.values():
        fx.follow(user, a, playcount=1)
    return user.id, {n: a.id for n, a in artists.items()}


def musicbrainz(label, known, meanwhile):
    """MusicBrainz knows the artists in ``known``. Before it answers about one in
    ``meanwhile``, that one's change is made."""
    def answer(params):
        name = re.match(r'artist:"(.*)"', params['query']).group(1).removeprefix(f'{P}{label}_')
        if name in meanwhile:
            meanwhile[name]()
        hits = [{'id': known[name], 'name': f'{P}{label}_{name}', 'score': 100}] if name in known else []
        return reply(200, {'artists': hits})
    return answer


def musicbrainz_replies(http, search):
    http.on('musicbrainz.org', search)
    http.on('musicbrainz.org/ws/2/release', reply(200, {'releases': [], 'release-count': 0}))


def run_metadata(user_id, search, lastfm=None, *args):
    creds = UserCredentials(user_id=user_id, username='x', lastfm_api_key='k' if lastfm else None,
                            lastfm_user='someone' if lastfm else None, fanart_api_key=None, min_playcount=40,
                            country_codes=[], settings={})
    with FakeHTTP() as http, mock.patch.object(fetch_metadata, 'load_credentials', return_value=(
            creds, ValidationResult(ValidationStatus.VALID, 'test credentials'))):
        musicbrainz_replies(http, search)
        if lastfm:
            http.on('audioscrobbler.com', lastfm)
        return fetch_metadata.main(['--user-id', str(user_id), '--no-color-log', *args])


def artist(artist_id):
    return fx.fresh().get(Artist, artist_id)


def touch(artist_id):
    return lambda: other_job('UPDATE Artist SET updatedAt = updatedAt + 1 WHERE id = :i', i=artist_id)


print('MusicBrainz: artists change while it is asked')
uid, ids = followed('mb', ('Changed', 'Next', 'Filled', 'Unknown', 'Last'))
code = run_metadata(uid, musicbrainz('mb', {'Changed': uuid(1), 'Next': uuid(2), 'Filled': uuid(3), 'Last': uuid(5)}, {
    'Changed': touch(ids['Changed']),
    'Filled': lambda: other_job("UPDATE Artist SET mbid = :m, mbidSource = 'lastfm' WHERE id = :i", m=uuid(33), i=ids['Filled']),
    'Unknown': touch(ids['Unknown']),
}))
check(artist(ids['Changed']).mbid == uuid(1), 'the changed artist gets its MBID')
check(artist(ids['Next']).mbid == uuid(2) and artist(ids['Last']).mbid == uuid(5), 'so do the artists after it')
check(artist(ids['Filled']).mbid == uuid(33), 'an MBID another job stored meanwhile stays')
check(artist(ids['Unknown']).mbidCheckedAt is not None, 'an artist MusicBrainz does not have is stamped, changed or not')
check(code == 0, f'exit 0 (got {code})')

real = metadata_service.set_artist_mbid


def changed_after_the_read(session, a, *args):
    if a.mbid is None and a.name.endswith('_Changed'):  # this read begins the transaction
        touch(a.id)()
    return real(session, a, *args)


def run_after_a_scan(user_id, search):
    """The same phase as parse_concerts.py runs it."""
    with FakeHTTP() as http:
        musicbrainz_replies(http, search)
        return metadata_service.fetch_artist_metadata(user_id=user_id)


for label, n, run in (('job', 10, run_metadata), ('scan', 40, run_after_a_scan)):
    print(f'MusicBrainz: an artist changes in the instant before the write ({label})')
    uid, ids = followed(label, ('Changed', 'Next'))
    with mock.patch.object(metadata_service, 'set_artist_mbid', changed_after_the_read):
        code = run(uid, musicbrainz(label, {'Changed': uuid(n + 1), 'Next': uuid(n + 2)}, {}))
    check(artist(ids['Next']).mbid == uuid(n + 2), 'the next artist gets its MBID')
    check(artist(ids['Changed']).mbid is None and artist(ids['Changed']).mbidCheckedAt is None,
          'this one is left as it was, to be asked about again')
    want = fetch_metadata.EXIT_FAILED if label == 'job' else metadata_service.EXIT_PARTIAL
    check(code == want, f'and it says so: exit {want} (got {code})')

print('Last.fm: artists and follows change while the library is fetched')
uid, ids = followed('lf', ('One', 'Two'))
library = lastfm_library([{'name': f'{P}lf_{n}', 'playcount': '70', 'mbid': uuid(m)} for n, m in (('One', 21), ('Two', 22))], [])


def lastfm_meanwhile(sql, **values):
    def answer(params):
        other_job(sql, **values)
        return library(params)
    return answer


code = run_metadata(uid, musicbrainz('lf', {}, {}),
                    lastfm_meanwhile('UPDATE Artist SET updatedAt = updatedAt + 1 WHERE id IN (:a, :b)', a=ids['One'], b=ids['Two']))
check((artist(ids['One']).mbid, artist(ids['Two']).mbid) == (uuid(21), uuid(22)), 'their MBIDs are stored')
check(code == 0, f'exit 0 (got {code})')

uid, ids = followed('plays', ('One',), mbid=uuid(31), imageUrl='https://img/x.jpg', imageSource='fanart')
library = lastfm_library([{'name': f'{P}plays_One', 'playcount': '70', 'mbid': ''}], [])
code = run_metadata(uid, musicbrainz('plays', {}, {}),
                    lastfm_meanwhile('UPDATE UserArtist SET updatedAt = updatedAt + 1 WHERE userId = :u', u=uid), '--refresh-playcounts')
plays = fx.fresh().query(UserArtist).filter_by(userId=uid).one().playcount
check(plays == 70 and code == 0, f'the playcounts are refreshed, exit 0 (got {plays}, {code})')

# -- backfill_city_coords.py -----------------------------------------------------------

print('Nominatim: cities change while it is asked')
KEYS = ('changed', 'pinned', 'moved', 'nowhere', 'last')
city = {k: fx.city(f'{P}{k}', latitude=None, longitude=None) for k in KEYS}
mid = {k: m.id for k, m in city.items()}
elsewhere = fx.city(f'{P}elsewhere').cityNormalizedId
meanwhile = {
    'changed': ('UPDATE CityMapping SET updatedAt = updatedAt + 1 WHERE id = :i', {}),
    'pinned': ('UPDATE CityMapping SET latitude = 1, longitude = 2 WHERE id = :i', {}),
    'moved': ('UPDATE CityMapping SET cityNormalizedId = :c WHERE id = :i', {'c': elsewhere}),
    'nowhere': ('UPDATE CityMapping SET updatedAt = updatedAt + 1 WHERE id = :i', {}),
}


def nominatim(params):
    key = params['q'].split(',')[0].removeprefix(P)
    if key in meanwhile:
        sql, values = meanwhile[key]
        other_job(sql, i=mid[key], **values)
    return reply(200, [] if key == 'nowhere' else [{'lat': '52.5', 'lon': '13.4', 'address': {'city': 'x'}}])


pending = backfill_city_coords.pending_coords_filter
with FakeHTTP() as http, mock.patch.object(backfill_city_coords, 'pending_coords_filter',
                                           lambda now: and_(pending(now), CityMapping.id.in_(list(mid.values())))):
    http.on('nominatim.openstreetmap.org', nominatim)
    code = backfill_city_coords.main([])
session = fx.fresh()
now = {k: session.get(CityMapping, i) for k, i in mid.items()}
check(now['changed'].latitude == 52.5 and now['changed'].source == 'geocoded', 'the changed city gets its coordinates')
check(now['last'].latitude == 52.5, 'so does the last one')
check((now['pinned'].latitude, now['pinned'].longitude) == (1, 2) and now['pinned'].source == 'manual', 'coordinates set meanwhile stay')
check(now['moved'].latitude is None, "a name that belongs to another city now doesn't get this one's")
check(now['nowhere'].coordsCheckedAt is not None, 'a city Nominatim does not have is stamped, changed or not')
check(code == 0, f'exit 0 (got {code})')

print()
if failures:
    print(f'❌ {len(failures)} check(s) failed')
    sys.exit(1)
print('✅ all concurrent change checks passed')
