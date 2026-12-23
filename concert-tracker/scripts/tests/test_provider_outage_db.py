#!/usr/bin/env python3
"""
Last.fm fails, or answers, against a database (#63, #64). No network. The other providers:
tests/metadata-*.test.ts.

The jobs run end to end (refresh_playcounts.py, sync_user_artists.py) with canned
HTTP (tests/fake_http.py), and the test checks what landed in the database:

  - a Last.fm failure (500, timeout, 429, error envelope on 200, a failed page)
    leaves every stored playcount as it was, and the job exits 2;
  - MBIDs are fill-only: a Last.fm MBID never replaces one already stored, nor fills
    one that was rejected or an artist somebody took from Spotify; a refresh leaves those
    MusicBrainz wasn't asked about to it;
  - a playcount refresh never creates a follow.

Needs a test database (tools/test-db.sh).

    ~/lastfm-parser/venv/bin/python concert-tracker/scripts/tests/test_provider_outage_db.py
"""
import contextlib
import io
import sys
import time
from unittest import mock

import testenv

from fake_http import FakeHTTP, lastfm_library, lastfm_page, reply, timeout  # noqa: E402
from utils import setup_logging  # noqa: E402

setup_logging(verbose=False)

import refresh_playcounts  # noqa: E402
import sync_user_artists  # noqa: E402
from database.models import Artist, User, UserArtist  # noqa: E402
from services.lastfm_service import LastFMService  # noqa: E402
from utils.credentials import UserCredentials  # noqa: E402
from utils.validation import ValidationResult, ValidationStatus  # noqa: E402

PREFIX = '__test_outage_'
MBID_A = 'aaaaaaaa-0000-4000-8000-000000000001'
MBID_B = 'bbbbbbbb-0000-4000-8000-000000000002'
MBID_B_LASTFM = 'bbbbbbbb-0000-4000-8000-00000000ffff'
MBID_G = 'cccccccc-0000-4000-8000-000000000003'

NAMES = {k: PREFIX + k for k in ('Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon', 'Zeta')}
FOLLOWED = ('Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon')  # Zeta exists, not followed
START_PLAYS = {'Alpha': (500, 50), 'Beta': (400, 40), 'Gamma': (300, 30), 'Delta': (200, 20), 'Epsilon': (100, 10)}

failures = []
fx = testenv.Fixtures('outage')
session = fx.session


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
    session.commit()


def seed():
    """Fresh user, artists and follows."""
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


def read_at(user_id):
    """When Last.fm's numbers were read, for each follow (#165)."""
    fresh()
    return [at for (at,) in session.query(UserArtist.playcountAt).filter_by(userId=user_id)]


def start_plays():
    return {k: (pc, pc12, True) for k, (pc, pc12) in START_PLAYS.items()}


# -- canned providers ------------------------------------------------------------

def lf_artist(key, playcount, mbid=''):
    return {'name': NAMES[key], 'playcount': str(playcount), 'mbid': mbid}


GOOD_OVERALL = [lf_artist('Alpha', 900, MBID_A), lf_artist('Beta', 800, MBID_B_LASTFM),
                lf_artist('Gamma', 700, MBID_G), lf_artist('Zeta', 600), lf_artist('Epsilon', 50)]
GOOD_12M = [lf_artist('Alpha', 90), lf_artist('Epsilon', 5)]
GOOD_LIBRARY = lastfm_library(GOOD_OVERALL, GOOD_12M)


def credentials(user_id, lastfm_user='someone'):
    creds = UserCredentials(user_id=user_id, username=PREFIX + 'user', lastfm_api_key='lf-key',
                            lastfm_user=lastfm_user, min_playcount=40,
                            settings={})
    return creds, ValidationResult(ValidationStatus.VALID, 'test credentials')


# -- refresh_playcounts -----------------------------------------------------------

def refresh(user_id, lastfm, lastfm_user='someone'):
    with FakeHTTP() as http, mock.patch.object(refresh_playcounts, 'load_credentials',
                                               return_value=credentials(user_id, lastfm_user)):
        http.on('audioscrobbler.com', *lastfm)
        return refresh_playcounts.main(['--user-id', str(user_id), '--no-color-log'])


lastfm_failures = {
    'HTTP 500': [reply(500)],
    'timeout': [timeout()],
    '429 with Retry-After': [reply(429, headers={'Retry-After': '5'})],
    'error 29 envelope on HTTP 200': [reply(200, {'error': 29, 'message': 'Rate Limit Exceeded'})],
    'page 2 of 2 fails': [lambda p: lastfm_page(GOOD_OVERALL, 1, 2) if p['page'] == 1 else reply(503)],
    'empty page 2 of 3': [lambda p: lastfm_page(GOOD_OVERALL, 1, 3) if p['page'] == 1 else lastfm_page([], int(p['page']), 3)],
}
for label, lf in lastfm_failures.items():
    print(f'refresh_playcounts: {label}')
    uid = seed()
    code = refresh(uid, lf)
    check(code == 2, f'exit 2 (got {code})')
    check(plays(uid) == start_plays() and not any(read_at(uid)), 'every playcount as it was, and not said to be new')

print('refresh_playcounts: Last.fm is not configured')
code = refresh(uid, [], lastfm_user=None)
check(code == 0 and plays(uid) == start_plays(), f'nobody is asked, nothing changes, exit 0 (got {code})')

print('refresh_playcounts: Last.fm answers')
fetch = LastFMService.fetch_all_user_artists


def fetch_long_ago(self, *args, **kwargs):
    """As when it took its time."""
    library = fetch(self, *args, **kwargs)
    library.asked_at -= 600
    return library


session.query(Artist).filter_by(name=NAMES['Gamma']).update({'mbidCheckedAt': 5})
session.commit()
with mock.patch.object(LastFMService, 'fetch_all_user_artists', fetch_long_ago):
    code = refresh(uid, [GOOD_LIBRARY])
check(code == 0, f'exit 0 (got {code})')
g = artist('Gamma')
check(g.mbid == MBID_G and g.mbidSource == 'lastfm' and g.mbidCheckedAt is None,
      'Gamma, whom MusicBrainz does not know: Last.fm fills its MBID (and clears the stamp)')
check(artist('Alpha').mbid is None, f"Alpha, whom it was not asked about yet: not Last.fm's (got {artist('Alpha').mbid})")
check(artist('Beta').mbid == MBID_B, "Beta: Last.fm's different MBID does not replace the stored one")
p = plays(uid)
check(p['Alpha'] == (900, 90, True), f"Alpha playcounts refreshed (got {p['Alpha']})")
check(p['Beta'] == (800, 0, False), f"Beta: matched by name, no plays this year (got {p['Beta']})")
check(p['Delta'] == (0, 0, False), f"Delta: absent from a complete library → 0 (got {p['Delta']})")
check(p['Epsilon'] == (50, 5, True), f"Epsilon (got {p['Epsilon']})")
check(all(at and time.time() - 700 < at < time.time() - 500 for at in read_at(uid)),
      f'every number has the time Last.fm was asked, a 0 too (got {read_at(uid)})')
check(set(p) == set(FOLLOWED), 'no follow created for Zeta (in the library, not followed)')

for whose, fields in {
    'an MBID that was a stranger\'s (#78)': {'mbidSource': 'rejected'},
    'whom a user took from Spotify (#179)': {'spotifyId': '3o2dn2O0FCVsWDFSh8qxgG', 'spotifyIdSource': 'user'},
}.items():
    uid = seed()
    session.query(Artist).filter_by(name=NAMES['Gamma']).update({'mbidCheckedAt': 5, **fields})
    session.commit()
    code = refresh(uid, [GOOD_LIBRARY])
    check(code == 0 and artist('Gamma').mbid is None and plays(uid)['Gamma'][0] == 700,
          f"{whose}: Last.fm's MBID is refused, its playcount is not (exit {code}, {artist('Gamma').mbid}, {plays(uid)['Gamma']})")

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
code = run_sync(uid, [lambda p: lastfm_page(GOOD_OVERALL, 1, 2) if p['page'] == 1 else reply(500)])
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
code = run_sync(uid, [GOOD_LIBRARY])
p = plays(uid)
check(code == 0 and p['Alpha'] == (900, 90, True), f'a good reply syncs (exit {code}, Alpha {p.get("Alpha")})')
check(p['Delta'] == (200, 20, True), 'sync leaves a follow that is not in the library alone')

print()
if failures:
    print(f'❌ {len(failures)} check(s) failed')
    sys.exit(1)
print('✅ all provider outage DB checks passed')
