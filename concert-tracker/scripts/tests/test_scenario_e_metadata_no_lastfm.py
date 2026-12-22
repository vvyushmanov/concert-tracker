#!/usr/bin/env python3
"""
Scenario E: fetch_metadata.py without Last.fm and fanart.tv.

MusicBrainz alone fills the MBIDs, and an image comes from a release cover (#69);
the playcount phase is skipped with a message, not an error, and stored playcounts
stay as they were.

Needs a test database (tools/test-db.sh); MusicBrainz is canned (fake_http.py).

    ~/lastfm-parser/venv/bin/python concert-tracker/scripts/tests/test_scenario_e_metadata_no_lastfm.py
"""
import contextlib
import io
import re
import sys

import testenv
from fake_http import FakeHTTP, reply

import fetch_metadata
from database.models import Artist, UserArtist
from services import ArtistMetadataService

failures = []


def check(cond, msg):
    print(f"  {'✅' if cond else '❌'} {msg}")
    if not cond:
        failures.append(msg)


P = '__test_scene_'
KNOWN = {P + 'Metal': '65f4f0c5-ef9e-490c-aee3-909e7ae6b2ab',
         P + 'Maiden': 'ca891d65-d9b0-4258-89f7-e6ba29d83767',
         P + 'Sabbath': '5182c1d9-c7d2-4dad-afa0-ccfeada921a8',
         P + 'Theater': '28503ab7-8bf2-4666-a7bd-2644bfc7cb1d'}
UNKNOWN = P + 'Nobody'
RELEASE = 'dddddddd-0000-4000-8000-000000000001'


def musicbrainz(params):
    name = re.match(r'artist:"(.*)"', params['query']).group(1)
    return reply(200, {'artists': [{'id': KNOWN[name], 'name': name, 'score': 100}] if name in KNOWN else []})


def releases(params):
    """Metal has a release with a front cover, the others have none."""
    found = [{'id': RELEASE, 'status': 'Official', 'date': '2020', 'cover-art-archive': {'front': True},
              'release-group': {'primary-type': 'Album', 'secondary-types': []}, 'artist-credit': [{'name': 'x'}]}
             ] if params['artist'] == KNOWN[P + 'Metal'] else []
    return reply(200, {'releases': found, 'release-count': len(found)})


def mbids():
    return dict(fx.fresh().query(Artist.name, Artist.mbid).filter(Artist.name.in_([*KNOWN, UNKNOWN])).all())


fx = testenv.Fixtures('scene')
user = fx.user()
artists = {name: fx.artist(name) for name in [*KNOWN, UNKNOWN]}
for a in artists.values():
    fx.follow(user, a, playcount=5, playcount12month=1, recent=True)

print('ArtistMetadataService, one artist')
service = ArtistMetadataService(lastfm_api_key=None, fanart_api_key=None, lastfm_user=None)
check(not service.has_lastfm() and not service.has_fanart(), 'neither Last.fm nor fanart.tv')
with FakeHTTP() as http:
    http.on('musicbrainz.org', musicbrainz)
    report = service.bulk_repair_mbids(fx.session, [artists[P + 'Theater']])
check((report.repaired, report.failed) == (1, 0), f'repaired (got {report.repaired}, failed {report.failed})')
check(mbids()[P + 'Theater'] == KNOWN[P + 'Theater'], 'its MBID is stored')

print('fetch_metadata.py, the whole job')
log = io.StringIO()
with FakeHTTP() as http, contextlib.redirect_stderr(log):
    http.on('musicbrainz.org', musicbrainz)
    http.on('musicbrainz.org/ws/2/release', releases)
    http.on('archive.org/download', reply(200, {'images': [
        {'id': 42, 'front': True, 'thumbnails': {'500': 'https://x'}}]}))
    code = fetch_metadata.main(['--user-id', str(user.id), '--refresh-playcounts', '--no-color-log'])
log = log.getvalue()
check(code == 0, f'exit 0 (got {code})')
check({h for h, _, _ in http.calls} == {'musicbrainz.org', 'archive.org'}, 'neither Last.fm nor fanart.tv was asked')
check(mbids() == {**KNOWN, UNKNOWN: None}, 'MBIDs from MusicBrainz, none for the artist it does not know')
images = {name: url for name, url in fx.fresh().query(Artist.name, Artist.imageUrl)
          .filter(Artist.name.in_([*KNOWN, UNKNOWN])) if url}
check(list(images) == [P + 'Metal'] and RELEASE in images[P + 'Metal'], f'the one release cover is an image (got {images})')
check('PHASE 3: Playcount Refresh SKIPPED' in log, 'playcounts skipped, and it says so')
stats = fx.fresh().query(UserArtist.playcount, UserArtist.playcount12month, UserArtist.recent).filter_by(userId=user.id).all()
check(stats == [(5, 1, True)] * 5, 'stored playcounts untouched')
if failures:
    print(log)

print(f"\n{'FAILED: ' + str(len(failures)) if failures else 'All checks passed'}")
sys.exit(1 if failures else 0)
