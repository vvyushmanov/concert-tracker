#!/usr/bin/env python3
"""
Artist images: fanart.tv, then a Cover Art Archive front cover (#69). No network.

First the two lookups the cover needs (MusicBrainz releases, archive.org item):
which reply is an answer and which a failure. Then fetch_metadata.py end to end
against a test database with canned HTTP (tests/fake_http.py):

  - fanart.tv wins; a cover is taken only when fanart.tv has nothing;
  - imageSource says which it was;
  - "nothing found" is stamped only when every source answered;
  - a fallback cover is replaced once fanart.tv has something, never the reverse;
  - each provider has its own cooldown.

Needs a test database (tools/test-db.sh).

    ~/lastfm-parser/venv/bin/python concert-tracker/scripts/tests/test_artist_images.py
"""
import sys
import time
from unittest import mock

import testenv

from fake_http import FakeHTTP, reply, timeout  # noqa: E402
from utils import setup_logging  # noqa: E402

setup_logging(verbose=False)

from sqlalchemy import event, text  # noqa: E402
from sqlalchemy.engine import Engine  # noqa: E402

import fetch_metadata  # noqa: E402
from database.models import Artist, get_session  # noqa: E402
from services.artist_images import RECHECK_SECONDS, is_spotify_id, spotify_source  # noqa: E402
from services.cover_art_service import CoverArtService  # noqa: E402
from services.musicbrainz_service import MusicBrainzService  # noqa: E402
from services.provider_guard import ProviderGuard  # noqa: E402
from services.provider_result import Outcome  # noqa: E402
from services.spotify_ids import look_up  # noqa: E402
from services.spotify_service import SpotifyService  # noqa: E402
from utils.credentials import UserCredentials  # noqa: E402
from utils.validation import ValidationResult, ValidationStatus  # noqa: E402

failures = []


def check(cond, msg):
    print(f"  {'✅' if cond else '❌'} {msg}")
    if not cond:
        failures.append(msg)


def outcome_is(result, outcome, msg):
    check(result.outcome is outcome, f"{msg} → {outcome.value} (got {result.outcome.value}: {result.detail})")


def uuid(n):
    return f'dddddddd-0000-4000-8000-{n:012d}'


# -- MusicBrainz: which release's cover ------------------------------------------

def release(n, front=True, kind='Album', secondary=(), date='2020', status='Official', artists=1):
    return {'id': uuid(n), 'status': status, 'date': date,
            'cover-art-archive': {'front': front, 'artwork': front},
            'release-group': {'primary-type': kind, 'secondary-types': list(secondary)},
            'artist-credit': [{'name': f'artist {i}'} for i in range(artists)]}


def releases(*items, count=None):
    return reply(200, {'releases': list(items), 'release-count': len(items) if count is None else count})


def covers(*replies):
    with FakeHTTP() as http:
        http.on('musicbrainz.org/ws/2/release', *replies)
        result = MusicBrainzService().lookup_cover_releases(uuid(999))
    return result, http


print('MusicBrainz releases with a cover')
r, http = covers(releases(release(1, date='2015'), release(2, date='2021'), release(3, front=False, date='2025')))
check(r.found and r.value == [uuid(2), uuid(1)], f'newest first, only those with a front cover (got {r.value})')
check(http.calls[0][2]['artist'] == uuid(999) and http.calls[0][2]['inc'] == 'release-groups artist-credits',
      'asked by the artist MBID, "inc" with a space (sent as "+")')
r, _ = covers(releases(release(1, kind='Single', date='2025'), release(2, kind='EP', date='2024'),
                       release(3, secondary=['Compilation'], date='2026'), release(4, date='1999')))
check(r.value == [uuid(4), uuid(2), uuid(1)], f'studio album, then EP, then single (got {r.value})')
r, _ = covers(releases(release(1, artists=2, date='2025'), release(2, kind='Single', date='2001')))
check(r.value[0] == uuid(2), 'their own single before a split album with another band')
r, _ = covers(releases(release(1, status='Bootleg', date='2025'), release(2, date='2001')))
check(r.value[0] == uuid(2), 'an official release before a bootleg')
r, _ = covers(releases())
outcome_is(r, Outcome.NOT_FOUND, 'no releases')
r, _ = covers(releases(release(1, front=False)))
outcome_is(r, Outcome.NOT_FOUND, 'releases, none with a front cover')
r, http = covers(releases(release(1, front=False), count=2), releases(release(2), count=2))
check(r.value == [uuid(2)] and [c[2]['offset'] for c in http.calls] == [0, 1], 'the cover is on page 2')
r, _ = covers(releases(release(1, kind='Single', date='1990'), count=2), releases(release(2), count=2))
check(r.value == [uuid(2), uuid(1)], 'a better cover on page 2 wins over one on page 1')
r, http = covers(*[releases(release(n), count=900) for n in range(1, 9)])
check(r.found and len(http.calls) == 5, f'at most 5 pages once there is a cover (got {len(http.calls)})')
r, http = covers(*[releases(release(n, front=False), count=7) for n in range(1, 8)])
check(r.not_found and len(http.calls) == 7, f'"none" only after every page (got {r.outcome.value} after {len(http.calls)} of 7)')
r, _ = covers(*[releases(release(n, front=n == 7), count=7) for n in range(1, 8)])
check(r.found and r.value == [uuid(7)], 'the only cover is on page 7: found')
r, _ = covers(releases(release(1, front=False), count=2), reply(503))
outcome_is(r, Outcome.RETRYABLE, 'page 2 fails: not a "no cover"')
r, _ = covers(releases(release(1, front=False), count=5), releases(count=5))
outcome_is(r, Outcome.RETRYABLE, 'an empty page before the last')
r, _ = covers(reply(404, {'error': 'Not Found', 'help': 'x'}))
outcome_is(r, Outcome.NOT_FOUND, "MusicBrainz's own 404: no artist with this MBID")
r, _ = covers(reply(404, text='<html>404</html>'))
outcome_is(r, Outcome.CONFIG_ERROR, 'a bare 404 page is not an answer')
for body, what in (({'releases': None, 'release-count': 0}, 'no list'), ({'releases': []}, 'no count'),
                   ({'releases': [{'id': 'x'}], 'release-count': 1}, 'a release without a valid id'),
                   ({'releases': [{'id': uuid(1)}], 'release-count': 1}, 'a release without the cover flag')):
    r, _ = covers(reply(200, body))
    outcome_is(r, Outcome.RETRYABLE, what)


# -- archive.org: the cover itself --------------------------------------------------

def index(*images):
    return reply(200, {'images': list(images), 'release': 'x'})


def image(n, front=True, sizes=('250', '500', '1200')):
    return {'id': n, 'front': front, 'thumbnails': {s: 'https://x' for s in sizes}}


def archive(download, metadata=None):
    with FakeHTTP() as http:
        http.on('archive.org/download', *download)
        if metadata:
            http.on('archive.org/metadata', metadata)
        result = CoverArtService().lookup_front(uuid(1))
    return result, http


print('Cover Art Archive (archive.org)')
ITEM = f'mbid-{uuid(1)}'
r, _ = archive([index(image(7, front=False), image(42))])
check(r.found and r.value == (f'https://archive.org/download/{ITEM}/{ITEM}-42_thumb500.jpg', 'frontcover'),
      f'the front image, straight from archive.org (got {r.value})')
r, _ = archive([index(image(7, front=False))])
outcome_is(r, Outcome.NOT_FOUND, 'no front image')
r, _ = archive([index(image(7, sizes=('250',)))])
outcome_is(r, Outcome.NOT_FOUND, 'no 500 px version')
r, _ = archive([reply(404, text='<html>')], reply(200, {}))
outcome_is(r, Outcome.NOT_FOUND, '404 and archive.org says there is no such item')
r, _ = archive([reply(403, text='<html>')], reply(200, {'is_dark': True}))
outcome_is(r, Outcome.NOT_FOUND, '403 for an item taken down')
r, _ = archive([reply(404, text='<html>')], reply(200, {'files': [{'name': 'a.jpg'}]}))
outcome_is(r, Outcome.NOT_FOUND, '404 and the item has no index.json')
r, _ = archive([reply(404, text='<html>')], reply(200, {'files': [{'name': 'index.json'}]}))
outcome_is(r, Outcome.RETRYABLE, '404 for an index that exists')
for status in (403, 404):
    r, _ = archive([reply(status, text='<html>')], reply(503, headers={'Retry-After': '90'}))
    outcome_is(r, Outcome.RETRYABLE, f'{status} that archive.org does not explain')
    check(r.retry_after == 90 and r.status == 503, "and the metadata reply's Retry-After counts")
r, _ = archive([reply(403, text='<html>')], reply(403, text='<html>'))
outcome_is(r, Outcome.RETRYABLE, '403 for everything (we are banned): a cooldown, not a "bad key"')
r, http = archive([reply(503)])
outcome_is(r, Outcome.RETRYABLE, '503')
check(http.count('archive.org') == 3, 'retried 3 times in all')
r, _ = archive([timeout()])
outcome_is(r, Outcome.RETRYABLE, 'timeout')
for body, what in (([], 'not an object'), ({'images': None}, 'no list'), ({'images': [{'id': 1}]}, 'no front flag'),
                   ({'images': [dict(image(1), id='../x')]}, 'an id that is not a number')):
    r, _ = archive([reply(200, body)])
    outcome_is(r, Outcome.RETRYABLE, what)


# -- fetch_metadata.py ------------------------------------------------------------

PREFIX = '__test_image_'
fx = testenv.Fixtures('image')
session = fx.session
FANART_URL = 'https://assets.fanart.tv/fanart/a.jpg'
COVER_URL = f'https://archive.org/download/{ITEM}/{ITEM}-42_thumb500.jpg'
ARTIST_MBID = uuid(500)

FANART_HAS = reply(200, {'artistthumb': [{'url': FANART_URL, 'likes': '1'}]})
FANART_NONE = reply(200, {})
COVER_HAS = (releases(release(1)), index(image(42)))
COVER_NONE = (releases(), None)


def cleanup():
    session.rollback()
    session.query(Artist).filter(Artist.name.like(PREFIX.replace('_', r'\_') + '%')).delete(synchronize_session=False)
    session.execute(text('DELETE FROM ProviderCooldown'))
    session.commit()


def seed(**columns):
    """One artist with an MBID; returns its id."""
    cleanup()
    now = int(time.time())
    a = Artist(**{'name': PREFIX + 'a', 'mbid': ARTIST_MBID, 'createdAt': now, 'updatedAt': now, **columns})
    session.add(a)
    session.commit()
    return a.id


def run(artist_id, fanart, cover, *flags, fanart_key='fa-key', spotify=None):
    """fetch_metadata.py for one artist → (artist, exit code, http)."""
    creds = UserCredentials(user_id=None, username=None, lastfm_api_key=None, lastfm_user=None,
                            fanart_api_key=fanart_key, min_playcount=40, settings={},
                            spotify_app=('client', 'secret') if spotify else None)
    with FakeHTTP() as http, mock.patch.object(
            fetch_metadata, 'load_credentials',
            return_value=(creds, ValidationResult(ValidationStatus.VALID, 'test'))):
        http.on('fanart.tv', fanart)
        mb_reply, archive_reply = cover
        http.on('musicbrainz.org/ws/2/release', mb_reply)
        if archive_reply:
            http.on('archive.org', archive_reply)
        if spotify:
            http.on('accounts.spotify.com', TOKEN).on('api.spotify.com', spotify)
        code = fetch_metadata.main(['--artist-id', str(artist_id), '--no-color-log', *flags])
    session.commit()  # end our snapshot: the job committed in its own session
    session.expire_all()
    return session.get(Artist, artist_id), code, http


def state(a):
    return a.imageUrl, a.imageSource, a.imageCheckedAt is not None


def cooldowns():
    session.commit()
    return {r[0] for r in session.execute(text('SELECT provider FROM ProviderCooldown'))}


print('fetch_metadata: which source')
a, code, http = run(seed(), FANART_HAS, COVER_HAS)
check(state(a) == (FANART_URL, 'fanart', False) and code == 0, f'fanart.tv has one: taken (got {state(a)}, exit {code})')
check(http.count('musicbrainz.org') == 0, 'and no other source is asked')
a, code, _ = run(seed(), FANART_NONE, COVER_HAS)
check(state(a) == (COVER_URL, 'coverart', True) and code == 0,
      f'fanart.tv has none: the front cover, and fanart.tv\'s "none" is stamped (got {state(a)}, exit {code})')
a, code, _ = run(seed(), FANART_NONE, COVER_NONE)
check(state(a) == (None, None, True) and code == 0, f'nobody has one: stamped (got {state(a)}, exit {code})')
a, code, http = run(a.id, FANART_HAS, COVER_HAS)
check(not http.calls and a.imageUrl is None, 'stamped: nobody is asked within the window')

print('fetch_metadata: no fanart.tv key')
a, code, _ = run(seed(), FANART_NONE, COVER_HAS, fanart_key=None)
check(state(a) == (COVER_URL, 'coverart', False) and code == 0, f'the cover, fanart.tv has not answered (got {state(a)})')
a, code, http = run(a.id, FANART_HAS, COVER_HAS, fanart_key=None)
check(not http.calls and code == 0, 'still no key: nobody could do better, nobody is asked')
a, code, _ = run(a.id, FANART_HAS, COVER_HAS)
check(state(a) == (FANART_URL, 'fanart', False), 'the key is there: the next run replaces the cover')
a, code, _ = run(seed(), FANART_NONE, COVER_NONE, fanart_key=None)
left = (a.imageCheckedAt or 0) + RECHECK_SECONDS - time.time()
check(80000 < left <= 86400, f'no cover either: asked again in a day, not in 30 (got {left / 3600:.1f} h)')
a, code, http = run(a.id, FANART_HAS, COVER_HAS, fanart_key=None)
check(not http.calls, 'and not before')

print('fetch_metadata: which source, continued')
a, code, http = run(seed(mbid=None, mbidCheckedAt=int(time.time())), FANART_HAS, COVER_HAS)
check(not http.calls and a.imageUrl is None, 'no MBID: no lookup by name')
a, code, _ = run(seed(), FANART_NONE,
                 (releases(release(1), release(2, date='2001')),
                  lambda _p, seen=[]: (seen.append(1), index(image(7, front=False)) if len(seen) == 1 else index(image(42)))[1]))
check(a.imageSource == 'coverart' and uuid(2) in a.imageUrl, "the best release's cover is missing: the next one's")

print('fetch_metadata: a source that does not answer')
a, code, _ = run(seed(), FANART_NONE, (reply(503), None))
check(state(a) == (None, None, False) and code == 2, f'MusicBrainz down: no stamp, exit 2 (got {state(a)}, exit {code})')
busy = [reply(503, headers={'Retry-After': '1'})] * 5
a, code, http = run(seed(), FANART_NONE, (lambda _p, left=[*busy, releases(release(1))]: left.pop(0), index(image(42))))
check(state(a) == (COVER_URL, 'coverart', True) and code == 0 and not cooldowns(),
      f'MusicBrainz only busy: asked until it answers, no pause (got {state(a)}, exit {code}, {cooldowns()})')
a, code, _ = run(seed(), FANART_NONE, (releases(release(1)), reply(503)))
check(state(a) == (None, None, False) and code == 2, f'archive.org down: no stamp, exit 2 (got {state(a)}, exit {code})')
a, code, _ = run(seed(), reply(500), COVER_NONE)
check(state(a) == (None, None, False) and code == 2, 'fanart.tv down, no cover: no stamp, exit 2')
a, code, _ = run(seed(), reply(500), COVER_HAS)
check(state(a) == (COVER_URL, 'coverart', False) and code == 2,
      f'fanart.tv down: the cover, but fanart.tv is asked again next run (got {state(a)}, exit {code})')
a, code, http = run(a.id, FANART_HAS, COVER_HAS)
check(state(a) == (FANART_URL, 'fanart', False) and http.count('musicbrainz.org') == 0, 'next run: fanart.tv replaces the cover')
a, code, _ = run(seed(), FANART_NONE, (releases(release(1)), reply(429, headers={'Retry-After': '3600'})))
check(cooldowns() == {'coverartarchive'}, f'a long Retry-After pauses only the archive (got {cooldowns()})')
a, code, http = run(a.id, FANART_NONE, COVER_HAS)
check(http.count('fanart.tv') == 1 and http.count('archive.org') == 0 and http.count('musicbrainz.org') == 0
      and code == 2 and a.imageCheckedAt is None, 'next run: fanart.tv is asked, the paused archive is not, no stamp')

print('fetch_metadata: a stored image')
old = int(time.time()) - RECHECK_SECONDS - 60
cover = {'imageUrl': COVER_URL, 'imageSource': 'coverart'}
a, code, _ = run(seed(**cover, imageCheckedAt=old), FANART_HAS, COVER_HAS)
check(state(a) == (FANART_URL, 'fanart', False), f'a cover past the window: fanart.tv replaces it (got {state(a)})')
a, code, http = run(seed(**cover, imageCheckedAt=old), FANART_NONE, COVER_HAS)
check(a.imageUrl == COVER_URL and a.imageCheckedAt > old and http.count('musicbrainz.org') == 0,
      'fanart.tv still has none: the cover stays, stamped again, not looked up again')
a, code, http = run(seed(**cover, imageCheckedAt=int(time.time())), FANART_HAS, COVER_HAS)
check(not http.calls and a.imageUrl == COVER_URL, 'a cover inside the window: nobody is asked')
for source in ('fanart', None):
    stored = {'imageUrl': 'https://assets.fanart.tv/fanart/old.jpg', 'imageSource': source}
    a, code, http = run(seed(**stored), FANART_HAS, COVER_HAS)
    check(not http.calls, f'a fanart.tv image (imageSource {source}): left alone')
    a, code, http = run(seed(**stored), FANART_NONE, COVER_HAS, '--force')
    check(a.imageUrl == stored['imageUrl'] and http.count('musicbrainz.org') == 0,
          f'--force (imageSource {source}): never replaced by a cover')
    a, code, _ = run(seed(**stored), FANART_HAS, COVER_HAS, '--force')
    check(state(a) == (FANART_URL, 'fanart', False), f'--force (imageSource {source}): the new fanart.tv image')

print("Spotify's photos (#181)")
ID, ID2 = '3o2dn2O0FCVsWDFSh8qxgG', '1cvBhXDDg27LGvbC3SAzoK'
PHOTO = 'https://i.scdn.co/image/wide'
TOKEN = reply(200, {'access_token': 'token', 'token_type': 'Bearer', 'expires_in': 3600})


def photo(*urls):
    return reply(200, {'artists': [url and {'id': 'x', 'images': [{'url': url, 'width': 640}, {'url': url + '-small', 'width': 160}]} for url in urls]})


PHOTO_HAS, PHOTO_NONE = photo(PHOTO), reply(200, {'artists': [{'id': ID, 'images': []}]})
now = int(time.time())
a, code, http = run(seed(spotifyId=ID), FANART_NONE, COVER_HAS, spotify=PHOTO_HAS)
check(state(a) == (PHOTO, 'spotify', True) and code == 0 and http.count('musicbrainz.org') == 0,
      f'before a cover: the widest one (got {state(a)}, exit {code})')
a, code, http = run(seed(spotifyId=ID), FANART_HAS, COVER_HAS, spotify=PHOTO_HAS)
check(state(a)[:2] == (FANART_URL, 'fanart') and http.count('spotify') == 0, 'after fanart.tv')
a, code, http = run(seed(spotifyId=ID), FANART_NONE, COVER_HAS, spotify=PHOTO_NONE)
check(state(a) == (COVER_URL, 'coverart', True), f'none there: the cover (got {state(a)})')
a, code, http = run(seed(spotifyId=ID), FANART_NONE, COVER_HAS, spotify=reply(200, {'artists': [None]}))
check(state(a) == (COVER_URL, 'coverart', True), 'an artist Spotify does not have any more: the same')
a, code, http = run(seed(), FANART_NONE, COVER_HAS, spotify=PHOTO_HAS)
check(state(a) == (COVER_URL, 'coverart', True) and http.count('spotify') == 0, 'no ID: not asked, and that is an answer')
a, code, http = run(seed(mbid=None, mbidCheckedAt=now, spotifyId=ID, spotifyIdSource='user'), FANART_HAS, COVER_HAS, spotify=PHOTO_HAS)
check(state(a) == (PHOTO, 'spotify', True) and http.count('fanart.tv') == 0, f'an ID and no MBID: only Spotify is asked (got {state(a)})')
a, code, http = run(seed(spotifyId=ID), FANART_NONE, COVER_HAS, spotify=PHOTO_HAS, fanart_key=None)
check(state(a) == (PHOTO, 'spotify', True), 'no fanart.tv key: the photo, and it is settled')
a, code, http = run(seed(spotifyId=ID, **cover, imageCheckedAt=old), FANART_NONE, COVER_HAS, spotify=PHOTO_HAS)
check(state(a) == (PHOTO, 'spotify', True), 'replaces a cover')
stored = {'spotifyId': ID, 'imageUrl': 'https://i.scdn.co/image/old', 'imageSource': 'spotify'}
a, code, http = run(seed(**stored, imageCheckedAt=now), FANART_HAS, COVER_HAS, spotify=PHOTO_HAS)
check(not http.calls, 'one of this month: left alone')
a, code, http = run(seed(**stored, imageCheckedAt=old), FANART_NONE, COVER_HAS, spotify=PHOTO_HAS)
check(state(a) == (PHOTO, 'spotify', True), 'a month later: the photo of today, the old address may be dead')
a, code, http = run(seed(**stored, imageCheckedAt=old), FANART_HAS, COVER_HAS, spotify=PHOTO_HAS)
check(a.imageSource == 'fanart', "or fanart.tv's")
a, code, http = run(seed(**stored, imageCheckedAt=old), FANART_NONE, COVER_HAS)
check(a.imageUrl == stored['imageUrl'] and a.imageCheckedAt > old, 'the key is gone: the photo stays')
a, code, http = run(seed(**stored, imageCheckedAt=old), FANART_NONE, COVER_HAS, spotify=PHOTO_NONE)
check(state(a) == (COVER_URL, 'coverart', True) and code == 0, f'the photo was taken down: the cover (got {state(a)}, exit {code})')
a, code, http = run(seed(**stored, imageCheckedAt=old), FANART_NONE, COVER_NONE, spotify=PHOTO_NONE)
check(state(a) == (None, None, True) and code == 0, f'and without a cover none, not a dead address (got {state(a)}, exit {code})')
a, code, http = run(seed(**stored, imageCheckedAt=old), FANART_NONE, (reply(503), None), spotify=PHOTO_NONE)
check(a.imageUrl == stored['imageUrl'] and a.imageCheckedAt == old and code == 2, 'who has a cover is not known: nothing changes yet')
a, code, http = run(seed(spotifyId='z' * 22), FANART_NONE, COVER_HAS, spotify=PHOTO_HAS)
check(state(a) == (COVER_URL, 'coverart', True) and http.count('spotify') == 0 and code == 0, f'no ID that can be one: not asked, it would spoil the answer for all others (got {state(a)}, exit {code}, {http.calls})')
check(is_spotify_id('7N42dgm5tFLK9N8MT7fHC7') and not is_spotify_id('7N42dgm5tFLK9N8MT7fHC8') and is_spotify_id(ID), 'the largest one there is')
a, code, http = run(seed(spotifyId=ID), FANART_NONE, COVER_HAS)
check(state(a) == (COVER_URL, 'coverart', True), 'no key: the cover, and it is settled')
for key, wanted, what in (('SPOTIFY_CLIENT_SECRET', True, 'half a key is none'),
                          ('SPOTIFY_CLIENT_ID', False, 'a key that was saved while the run was at work: the next one asks')):
    session.execute(text("INSERT INTO Setting (`key`, value, valueType, createdAt, updatedAt) VALUES (:key, 'x', 'string', 0, 0)"), {'key': key})
    session.commit()
    a, code, http = run(seed(spotifyId=ID), FANART_NONE, COVER_HAS)
    check(state(a) == (COVER_URL, 'coverart', wanted), what)
session.execute(text("DELETE FROM Setting WHERE `key` LIKE 'SPOTIFY_CLIENT_%'"))
session.commit()

for answer, paused, what in ((reply(500), set(), 'down'), (reply(429, headers={'Retry-After': '7200'}), {'spotify'}, 'enough of us'),
                             (reply(200, {'error': 'x'}), set(), 'talking nonsense'), (reply(403), set(), 'refusing')):
    a, code, http = run(seed(spotifyId=ID), FANART_NONE, COVER_HAS, spotify=answer)
    check(state(a) == (COVER_URL, 'coverart', False) and code == 2 and cooldowns() == paused,
          f'{what}: the cover, and Spotify is asked again (got {state(a)}, exit {code}, {cooldowns()})')
TOKEN = reply(400, {'error': 'invalid_client'})
a, code, http = run(seed(spotifyId=ID), FANART_NONE, COVER_HAS, spotify=PHOTO_HAS)
check(state(a) == (COVER_URL, 'coverart', False) and code == 2 and http.count('api.spotify.com') == 0, 'a wrong key: the same, and nobody is asked for')

asked = []


def answer_all(params):
    asked.append(params['ids'].split(','))
    return photo(*(None if i.endswith('7') else f'https://i.scdn.co/image/{i}' for i in asked[-1]))


many = [f'{i:022d}' for i in range(120)]
with FakeHTTP() as http:
    http.on('accounts.spotify.com', reply(200, {'access_token': 'token', 'expires_in': 3600})).on('api.spotify.com', answer_all)
    source = spotify_source(SpotifyService('client', 'secret'), ProviderGuard('spotify', session))
    source.expect(many)
    got = [source.lookup(i) for i in many]
check([len(ids) for ids in asked] == [50, 50, 20] and sorted(sum(asked, [])) == many, f'50 at once, each asked once (got {[len(i) for i in asked]})')
check([r.value[0][-22:] if r.found else None for r in got] == [None if i.endswith('7') else i for i in many], 'and each gets their own')
check(http.count('accounts.spotify.com') == 1, 'one access token for all')

session.execute(text('DELETE FROM ProviderCooldown'))
aid = seed(imageCheckedAt=now)
with FakeHTTP(links=True) as http:
    http.on('musicbrainz.org/ws/2/url', lambda p: reply(200, {'urls': [
        {'resource': 'https://open.spotify.com/artist/' + ID, 'relations': [{'artist': {'id': ARTIST_MBID}}]}]}))
    look_up(session, [session.get(Artist, aid)], MusicBrainzService(), ProviderGuard('musicbrainz', session))
session.commit()
a = session.get(Artist, aid)
check(a.spotifyId == ID and a.imageCheckedAt is None, 'who gets an ID is asked about again')

print('A change while the providers answer')
aid = seed()


def replace_mbid(_params):
    with get_session() as other:
        other.execute(text('UPDATE Artist SET mbid = :m WHERE id = :i'), {'m': uuid(501), 'i': aid})
        other.commit()
    return FANART_HAS


a, code, _ = run(aid, replace_mbid, COVER_HAS)
check(a.mbid == uuid(501) and a.imageUrl is None, "the MBID was replaced meanwhile: the old one's image is not stored")
aid = seed(spotifyId=ID)
touched = []


@event.listens_for(Engine, 'before_cursor_execute')
def touch(_conn, _cursor, statement, *_):
    """Another job changes the row just before the image is stored, as saving a key does."""
    if statement.startswith('UPDATE `Artist`') and 'imageUrl' in statement and not touched:
        touched.append(statement)
        with fx.engine.begin() as other:
            other.execute(text('UPDATE Artist SET updatedAt = updatedAt + 1 WHERE id = :i'), {'i': aid})


try:
    a, code, _ = run(aid, FANART_NONE, COVER_HAS)
finally:
    event.remove(Engine, 'before_cursor_execute', touch)
check(touched and a.imageUrl == COVER_URL and code == 0, f'something else of the row changed: the image is stored (got {state(a)}, exit {code})')

print()
if failures:
    print(f'❌ {len(failures)} check(s) failed:')
    for f in failures:
        print(f'   - {f}')
    sys.exit(1)
print('✅ all artist image checks passed')
