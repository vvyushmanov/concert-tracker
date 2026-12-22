#!/usr/bin/env python3
"""
Provider outages against the real database (#63, #64). No network.

The jobs run end to end (fetch_metadata.py, sync_user_artists.py,
backfill_city_coords.py) with canned HTTP (tests/fake_http.py), and the test
checks what landed in the database:

  - a Last.fm failure (500, timeout, 429, error envelope on 200, a failed page)
    leaves every stored playcount as it was, and the job exits 2;
  - a MusicBrainz / fanart.tv / Nominatim failure stamps nothing "not found";
    three in a row store a cooldown that the next run honours;
  - only a genuine "not found" is stamped;
  - MBIDs are fill-only: a Last.fm MBID never replaces one already stored;
  - a playcount refresh never creates a follow;
  - the one-off cleanup clears only stamps inside its window.

Needs DATABASE_URL (MariaDB). Touches only its own rows (prefix __test_outage_)
and the ProviderCooldown rows, which it removes.

    ~/lastfm-parser/venv/bin/python concert-tracker/scripts/tests/test_provider_outage_db.py
"""
import contextlib
import io
import os
import re
import sys
import time
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from fake_http import FakeHTTP, reply, timeout  # noqa: E402
from utils import setup_logging  # noqa: E402

setup_logging(verbose=False)

from sqlalchemy import and_, text  # noqa: E402

import backfill_city_coords  # noqa: E402
import fetch_metadata  # noqa: E402
import sync_user_artists  # noqa: E402
from clear_outage_negative_cache import clear_stamps  # noqa: E402
from database.models import (  # noqa: E402
    Artist, CityMapping, CityNormalized, Country, User, UserArtist, get_session)
from services.artist_source_manager import ArtistSourceManager, LastfmUnavailable  # noqa: E402
from services.lastfm_service import LastFMService  # noqa: E402
from utils.credentials import UserCredentials  # noqa: E402
from utils.validation import ValidationResult, ValidationStatus  # noqa: E402

PREFIX = '__test_outage_'
PROVIDERS = ('musicbrainz', 'fanart', 'coverartarchive', 'nominatim', 'lastfm')
MBID_A = 'aaaaaaaa-0000-4000-8000-000000000001'
MBID_B = 'bbbbbbbb-0000-4000-8000-000000000002'
MBID_B_LASTFM = 'bbbbbbbb-0000-4000-8000-00000000ffff'
MBID_G = 'cccccccc-0000-4000-8000-000000000003'

NAMES = {k: PREFIX + k for k in ('Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon', 'Zeta')}
FOLLOWED = ('Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon')  # Zeta exists, not followed
START_PLAYS = {'Alpha': (500, 50), 'Beta': (400, 40), 'Gamma': (300, 30), 'Delta': (200, 20), 'Epsilon': (100, 10)}
CITIES = ('outagecity one', 'outagecity two', 'outagecity three', 'outagecity four')

failures = []
session = get_session()


def check(cond, msg):
    print(f"  {'✅' if cond else '❌'} {msg}")
    if not cond:
        failures.append(msg)


# -- seed and inspect ------------------------------------------------------------

def cleanup():
    session.rollback()
    user = session.query(User).filter_by(username=PREFIX + 'user').first()
    if user:
        session.query(UserArtist).filter_by(userId=user.id).delete()
        session.delete(user)
    session.query(Artist).filter(Artist.name.in_(list(NAMES.values()))).delete(synchronize_session=False)
    for cn in session.query(CityNormalized).filter(CityNormalized.normalizedCity.in_(CITIES)).all():
        session.query(CityMapping).filter_by(cityNormalizedId=cn.id).delete()
        session.delete(cn)
    clear_cooldowns()
    session.commit()


def clear_cooldowns():
    session.execute(text('DELETE FROM ProviderCooldown WHERE provider IN ({})'.format(
        ', '.join(f"'{p}'" for p in PROVIDERS))))
    session.commit()


def seed():
    """Fresh user, artists and follows; no cooldowns."""
    cleanup()
    now = int(time.time())
    user = User(username=PREFIX + 'user', hashedPassword='x', createdAt=now, updatedAt=now)
    session.add(user)
    session.flush()
    artists = {}
    for key, name in NAMES.items():
        a = Artist(name=name, mbid=MBID_B if key == 'Beta' else None,
                   mbidSource=None, createdAt=now, updatedAt=now)
        session.add(a)
        artists[key] = a
    session.flush()
    for key in FOLLOWED:
        pc, pc12 = START_PLAYS[key]
        session.add(UserArtist(userId=user.id, artistId=artists[key].id, playcount=pc,
                               playcount12month=pc12, recent=True, createdAt=now, updatedAt=now))
    session.commit()
    return user.id


def fresh():
    """End the test session's transaction: the jobs commit in their own sessions,
    and MariaDB's REPEATABLE READ would keep showing this one its old snapshot."""
    session.commit()
    session.expire_all()


def artist(key):
    fresh()
    return session.query(Artist).filter_by(name=NAMES[key]).one()


def plays(user_id):
    fresh()
    rows = (session.query(UserArtist, Artist).join(Artist, UserArtist.artistId == Artist.id)
            .filter(UserArtist.userId == user_id).all())
    return {a.name[len(PREFIX):]: (ua.playcount, ua.playcount12month, ua.recent) for ua, a in rows}


def start_plays():
    return {k: (pc, pc12, True) for k, (pc, pc12) in START_PLAYS.items()}


def cooldown(provider):
    fresh()
    row = session.execute(text('SELECT nextAttemptAt FROM ProviderCooldown WHERE provider = :p'),
                          {'p': provider}).first()
    session.commit()
    return row[0] if row else None


# -- canned providers ------------------------------------------------------------

def mb_by_name(found):
    """MusicBrainz search: an exact match for the names in ``found``, else no result."""
    def answer(params):
        name = re.match(r'artist:"(.*)"', params['query']).group(1)
        if name in found:
            return reply(200, {'artists': [{'id': found[name], 'name': name, 'score': 100}]})
        return reply(200, {'artists': []})
    return answer


# MusicBrainz's reply for an artist with no release: no Cover Art Archive image.
NO_RELEASES = reply(200, {'releases': [], 'release-count': 0})


def lf_page(artists, page, total_pages, total=None, per_page=None):
    """One user.gettopartists page. By default every page is full (perPage =
    this page's size) and total matches: a consistent library."""
    n = len(artists) if isinstance(artists, list) else 1
    per_page = per_page or max(n, 1)
    if total is None:
        total = n if total_pages <= 1 else per_page * total_pages
    return reply(200, {'topartists': {'artist': artists, '@attr': {
        'page': str(page), 'totalPages': str(total_pages), 'total': str(total), 'perPage': str(per_page)}}})


def lf_artist(key, playcount, mbid=''):
    return {'name': NAMES[key], 'playcount': str(playcount), 'mbid': mbid}


GOOD_OVERALL = [lf_artist('Alpha', 900, MBID_A), lf_artist('Beta', 800, MBID_B_LASTFM),
                lf_artist('Gamma', 700, MBID_G), lf_artist('Zeta', 600), lf_artist('Epsilon', 50)]
GOOD_12M = [lf_artist('Alpha', 90), lf_artist('Epsilon', 5)]


def lastfm_library(overall=GOOD_OVERALL, month12=GOOD_12M):
    def answer(params):
        items = month12 if params.get('period') == '12month' else overall
        return lf_page(items, int(params['page']), 1)
    return answer


def credentials(user_id, lastfm_user='someone'):
    creds = UserCredentials(user_id=user_id, username=PREFIX + 'user', lastfm_api_key='lf-key',
                            lastfm_user=lastfm_user, fanart_api_key='fa-key', min_playcount=40,
                            country_codes=[], settings={})
    return creds, ValidationResult(ValidationStatus.VALID, 'test credentials')


def run_metadata(user_id, mb, fanart, lastfm, refresh=True, releases=None):
    with FakeHTTP() as http, mock.patch.object(fetch_metadata, 'load_credentials',
                                               return_value=credentials(user_id)):
        http.on('musicbrainz.org', *mb)
        if releases:
            http.on('musicbrainz.org/ws/2/release', releases)
        http.on('fanart.tv', *fanart)
        http.on('audioscrobbler.com', *lastfm)
        argv = ['--user-id', str(user_id), '--no-color-log'] + (['--refresh-playcounts'] if refresh else [])
        code = fetch_metadata.main(argv)
    return code, http


# -- fetch_metadata ----------------------------------------------------------------

print('fetch_metadata: every provider down')
uid = seed()
code, http = run_metadata(uid, [reply(503)], [reply(429)], [reply(500)])
check(code == 2, f'exit 2 (got {code})')
check(plays(uid) == start_plays(), 'every playcount as it was')
check(all(artist(k).mbid is None and artist(k).mbidCheckedAt is None for k in ('Alpha', 'Gamma', 'Delta', 'Epsilon')),
      'no MBID and no "not found" stamp on a MusicBrainz 503')
check(artist('Beta').imageUrl is None and artist('Beta').imageCheckedAt is None, 'no image stamp on a fanart.tv 429')
check(http.count('musicbrainz.org') == 9, f'3 lookups x 3 attempts, then the breaker (got {http.count("musicbrainz.org")})')
check((cooldown('musicbrainz') or 0) > time.time(), 'MusicBrainz cooldown stored')

print('fetch_metadata: the next run honours the cooldown')
code, http = run_metadata(uid, [mb_by_name({NAMES['Alpha']: MBID_A})], [reply(200, {})],
                          [lastfm_library()], refresh=False)
check(http.count('musicbrainz.org') == 0, 'no MusicBrainz call while in cooldown')
check(code == 2, f'skipped lookups → exit 2 (got {code})')
check(artist('Alpha').mbidCheckedAt is None, 'skipped artists are not stamped')
clear_cooldowns()

lastfm_failures = {
    'HTTP 500': [reply(500)],
    'timeout': [timeout()],
    '429 with Retry-After': [reply(429, headers={'Retry-After': '5'})],
    'error 29 envelope on HTTP 200': [reply(200, {'error': 29, 'message': 'Rate Limit Exceeded'})],
    'page 2 of 2 fails': [lambda p: lf_page(GOOD_OVERALL, 1, 2) if p['page'] == 1 else reply(503)],
    'empty page 2 of 3': [lambda p: lf_page(GOOD_OVERALL, 1, 3) if p['page'] == 1 else lf_page([], int(p['page']), 3)],
}
for label, lf in lastfm_failures.items():
    print(f'fetch_metadata --refresh-playcounts, Last.fm: {label}')
    uid = seed()
    code, _ = run_metadata(uid, [mb_by_name({})], [reply(200, {})], lf, releases=NO_RELEASES)
    check(code == 2, f'exit 2 (got {code})')
    check(plays(uid) == start_plays(), 'every playcount as it was')
    if label == 'HTTP 500':
        check(all(artist(k).mbidCheckedAt for k in ('Alpha', 'Gamma', 'Delta', 'Epsilon')),
              'MusicBrainz answered "no such artist": stamped')
        check(artist('Beta').imageCheckedAt is not None and artist('Beta').imageUrl is None,
              'fanart.tv answered "no images" (200 {}) and there is no cover: stamped')

print('fetch_metadata: every provider answers')
uid = seed()
with FakeHTTP() as http, mock.patch.object(fetch_metadata, 'load_credentials', return_value=credentials(uid)):
    http.on('musicbrainz.org', mb_by_name({NAMES['Alpha']: MBID_A}))
    http.on('musicbrainz.org/ws/2/release', NO_RELEASES)
    http.on('fanart.tv', reply(200, {}))  # Alpha's new MBID: no images
    http.on(f'fanart.tv/v3/music/{MBID_B}', reply(200, {'artistthumb': [{'url': 'https://img/beta.jpg', 'likes': '3'}]}))
    http.on('audioscrobbler.com', lastfm_library())
    code = fetch_metadata.main(['--user-id', str(uid), '--no-color-log', '--refresh-playcounts'])
check(code == 0, f'exit 0 (got {code})')
a = artist('Alpha')
check(a.mbid == MBID_A and a.mbidSource == 'musicbrainz', 'Alpha: MBID from MusicBrainz')
g = artist('Gamma')
check(g.mbid == MBID_G and g.mbidSource == 'lastfm' and g.mbidCheckedAt is None,
      'Gamma: MusicBrainz has none, Last.fm fills it (and clears the stamp)')
b = artist('Beta')
check(b.mbid == MBID_B, "Beta: Last.fm's different MBID does not replace the stored one")
check(b.imageUrl == 'https://img/beta.jpg', 'Beta: image stored')
check(a.imageUrl is None and a.imageCheckedAt is not None, 'Alpha: no images for its new MBID, stamped')
p = plays(uid)
check(p['Alpha'] == (900, 90, True), f"Alpha playcounts refreshed (got {p['Alpha']})")
check(p['Beta'] == (800, 0, False), f"Beta: matched by name, no plays this year (got {p['Beta']})")
check(p['Delta'] == (0, 0, False), f"Delta: absent from a complete library → 0 (got {p['Delta']})")
check(p['Epsilon'] == (50, 5, True), f"Epsilon (got {p['Epsilon']})")
check(set(p) == set(FOLLOWED), 'no follow created for Zeta (in the library, not followed)')

# -- sync_user_artists ------------------------------------------------------------


def run_sync(user_id, lastfm, lastfm_user='someone'):
    with FakeHTTP() as http, mock.patch.object(sync_user_artists, 'load_credentials',
                                               return_value=credentials(user_id, lastfm_user)):
        http.on('audioscrobbler.com', *lastfm)
        return sync_user_artists.main(['--user-id', str(user_id), '--no-color-log'])


print('sync_user_artists')
uid = seed()
code = run_sync(uid, [reply(503)])
check(code == 2, f'Last.fm 503 → exit 2 (got {code})')
check(plays(uid) == start_plays(), 'nothing changed')
code = run_sync(uid, [reply(200, {'error': 29, 'message': 'Rate Limit Exceeded'})])
check(code == 2 and plays(uid) == start_plays(), 'error 29 on HTTP 200 → exit 2, nothing changed')
code = run_sync(uid, [lambda p: lf_page(GOOD_OVERALL, 1, 2) if p['page'] == 1 else reply(500)])
check(code == 2 and plays(uid) == start_plays(), 'a failed page → exit 2, nothing changed')
code = run_sync(uid, [reply(400, {'error': 6, 'message': 'User not found'})])
check(code == 4, f'unknown Last.fm user → exit 4 (got {code})')
out = io.StringIO()
with contextlib.redirect_stdout(out):
    code = run_sync(uid, [reply(403, {'error': 33, 'message': 'Pro Required'})])
check(code == 4 and 'SYNC_ERROR' in out.getvalue() and 'Pro Required' in out.getvalue(),
      f'refused key (error 33) → exit 4 with Last.fm\'s message for the UI (got {code})')
check(plays(uid) == start_plays(), 'nothing changed')
code = run_sync(uid, [reply(500)], lastfm_user=None)
check(code == 4, f'not configured → exit 4 (got {code})')
code = run_sync(uid, [lastfm_library()])
p = plays(uid)
check(code == 0 and p['Alpha'] == (900, 90, True), f'a good reply syncs (exit {code}, Alpha {p.get("Alpha")})')
check(p['Delta'] == (200, 20, True), 'sync leaves a follow that is not in the library alone')

print('parse_concerts artist sources')
uid = seed()
with FakeHTTP() as http:
    http.on('audioscrobbler.com', reply(500))
    asm = ArtistSourceManager(session, uid, LastFMService('lf-key'), 'someone', min_playcount=40)
    try:
        asm.fetch_filtering_artists()
        check(False, 'Last.fm down: LastfmUnavailable raised')
    except LastfmUnavailable:
        check(True, 'Last.fm down: LastfmUnavailable raised (the scraper stops, writes nothing)')
check(plays(uid) == start_plays(), 'nothing changed')

# -- backfill_city_coords -----------------------------------------------------------


def seed_cities():
    cleanup()
    now = int(time.time())
    country = session.query(Country).filter_by(code='de').first()
    if not country:
        country = Country(name='Germany', code='de', createdAt=now, updatedAt=now)
        session.add(country)
        session.flush()
    ids = []
    for city in CITIES:
        cn = CityNormalized(normalizedCity=city, countryId=country.id, createdAt=now, updatedAt=now)
        session.add(cn)
        session.flush()
        m = CityMapping(originalCity=city.title(), countryId=country.id, cityNormalizedId=cn.id,
                        source='text_normalized', createdAt=now, updatedAt=now)
        session.add(m)
        session.flush()
        ids.append(m.id)
    session.commit()
    return ids


def run_backfill(ids, *nominatim):
    only_ours = lambda now: and_(original_filter(now), CityMapping.id.in_(ids))  # noqa: E731
    with FakeHTTP() as http, mock.patch.object(backfill_city_coords, 'pending_coords_filter', only_ours):
        http.on('nominatim.openstreetmap.org', *nominatim)
        return backfill_city_coords.main(['--limit', '50']), http


def mappings(ids):
    fresh()
    return [session.get(CityMapping, i) for i in ids]


original_filter = backfill_city_coords.pending_coords_filter
place = {'lat': '52.5', 'lon': '13.4', 'address': {'city': 'x'}}

print('backfill_city_coords')
ids = seed_cities()
code, http = run_backfill(ids, reply(503))
check(code == 2, f'Nominatim 503 → exit 2 (got {code})')
check(all(m.coordsCheckedAt is None and m.latitude is None for m in mappings(ids)), 'nothing stamped')
check(http.count('nominatim') == 9, f'3 cities x 3 attempts, then the breaker (got {http.count("nominatim")})')
check((cooldown('nominatim') or 0) > time.time(), 'Nominatim cooldown stored')
code, http = run_backfill(ids, reply(200, [place]))
check(http.count('nominatim') == 0 and code == 2, 'the next pass honours the cooldown')
clear_cooldowns()

ids = seed_cities()
code, _ = run_backfill(ids, reply(200, text='<html>'))
check(code == 2 and all(m.coordsCheckedAt is None for m in mappings(ids)), 'malformed replies: exit 2, nothing stamped')
clear_cooldowns()
ids = seed_cities()
code, _ = run_backfill(ids, reply(200, []))
check(code == 0 and all(m.coordsCheckedAt and m.latitude is None for m in mappings(ids)), 'no match: stamped, exit 0')
ids = seed_cities()
code, _ = run_backfill(ids, reply(200, [place]), reply(503))
ms = mappings(ids)
check(code == 2, f'one found, then failures → exit 2 (got {code})')
check(ms[0].latitude == 52.5 and all(m.latitude is None and m.coordsCheckedAt is None for m in ms[1:]),
      'the found city has coordinates, the failed ones nothing')
clear_cooldowns()

# -- clear_outage_negative_cache ----------------------------------------------------

print('clear_outage_negative_cache')
uid = seed()
future = int(time.time()) + 10_000  # stamps no real row has: only ours are in the window
for key, mbid, mbid_ts, img_ts in (('Alpha', None, future, None), ('Gamma', None, future - 5000, None),
                                    ('Beta', MBID_B, None, future), ('Delta', MBID_G, None, future)):
    a = artist(key)
    a.mbid, a.mbidCheckedAt, a.imageCheckedAt = mbid, mbid_ts, img_ts
artist('Delta').imageUrl = 'https://img/delta.jpg'
session.commit()
counts = clear_stamps(session, since=future - 1000)
check(counts == {'mbid': 1, 'image': 1, 'coords': 0}, f'dry run counts (got {counts})')
check(artist('Alpha').mbidCheckedAt == future, 'dry run changes nothing')
counts = clear_stamps(session, since=future - 1000, apply=True)
check(artist('Alpha').mbidCheckedAt is None, 'a "no MBID" stamp in the window cleared')
check(artist('Gamma').mbidCheckedAt == future - 5000, 'a stamp before the window kept')
check(artist('Beta').imageCheckedAt is None, 'a "no image" stamp in the window cleared')
check(artist('Delta').imageCheckedAt == future, 'an artist that has an image keeps its stamp')

cleanup()
session.close()
print()
if failures:
    print(f'❌ {len(failures)} check(s) failed')
    sys.exit(1)
print('✅ all provider outage DB checks passed')
