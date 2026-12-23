#!/usr/bin/env python3
"""
Which artist it is on Spotify (services/spotify_ids.py, #178), with a canned MusicBrainz.

Needs a test database (tools/test-db.sh):
    ~/lastfm-parser/venv/bin/python concert-tracker/scripts/tests/test_spotify_ids.py
"""
import sys
import time

import testenv
from fake_http import FakeHTTP, reply

import recheck_mbids
from database.models import Artist, ArtistConcert, Concert
from services import spotify_ids
from services.musicbrainz_service import MusicBrainzService
from services.provider_guard import ProviderGuard
from services.spotify_ids import look_up

failures = 0


def check(cond, msg):
    global failures
    failures += not cond
    print(("  ✅ " if cond else "  ❌ ") + msg)


fx = testenv.Fixtures('spotifyids')
NOW = int(time.time())
ID = '3o2dn2O0FCVsWDFSh8qxgG'
OTHER = '2ye2Wgw4gimLv2eAKyk1NB'


def mbid(n):
    return f'39a31de6-763d-48b6-a45c-{n:012d}'


def links(*urls, ended=()):
    return reply(200, {'relations': [{'type': 'free streaming', 'ended': u in ended, 'url': {'resource': u}} for u in urls]})


print('reading the links')
on = 'https://open.spotify.com/artist/'
with FakeHTTP(links=True) as http:
    for what, answer, expected in (
        ('among others', links('https://www.sabaton.net/', on + ID), ID),
        ('with a language in it', links('https://open.spotify.com/intl-de/artist/' + ID), ID),
        ('the first of two', links(on + ID, on + OTHER), ID),
        ('one that has ended is no link', links(on + OTHER, on + ID, ended=(on + OTHER,)), ID),
        ('an album is no artist', links('https://open.spotify.com/album/' + ID), None),
        ('no links', links(), None),
        ('an MBID MusicBrainz does not have', reply(404, {'error': 'Not Found'}), None),
    ):
        http.on('musicbrainz.org', answer)
        got = MusicBrainzService().lookup_spotify_id(mbid(0))
        check(not got.failed and got.value == expected, f'{what}: {got.value} {got.detail}')
    http.on('musicbrainz.org', reply(200, {'name': 'X'}))
    check(MusicBrainzService().lookup_spotify_id(mbid(0)).failed, 'a reply without links is a failure, not "none"')

print('looking up')
names = ['plain', 'upcoming', 'followed', 'no-mbid', 'has-one', 'asked', 'asked-long-ago']
artists = {name: fx.artist('__test_spotifyids_' + name) for name in names}
for n, name in enumerate(names):
    artists[name].mbid = None if name == 'no-mbid' else mbid(n)
artists['has-one'].spotifyId = OTHER
artists['asked'].spotifyCheckedAt = NOW - 86400
artists['asked-long-ago'].spotifyCheckedAt = NOW - 40 * 86400
fx.follow(fx.user(), artists['followed'])
city = fx.city('Spotifyville', 'Germany')
concert = Concert(eventName='x', eventUrl='https://example.org/spotifyids', dateStart=NOW + 86400, dateEnd=NOW + 86400, venue='x',
                  performers='[]', ticketLinks='[]', cityMappingId=city.id, countryId=city.countryId, createdAt=NOW, updatedAt=NOW)
fx.session.add(concert)
fx.session.flush()
fx.session.add(ArtistConcert(artistId=artists['upcoming'].id, concertId=concert.id, isPrimary=True, createdAt=NOW))
fx.session.commit()


def rows():
    return {a.name.replace('__test_spotifyids_', ''): a for a in fx.fresh().query(Artist).filter(Artist.name.like('__test_spotifyids_%'))}


def run(*replies, limit=None):
    session = fx.fresh()
    with FakeHTTP(links=True) as http:
        http.on('musicbrainz.org', *replies)
        report = look_up(session, session.query(Artist).filter(Artist.name.like('__test_spotifyids_%')).all(),
                         MusicBrainzService(), ProviderGuard('musicbrainz', session), limit)
    return report, [path.split('/')[-1] for _, path, _ in http.calls]


report, asked = run(links(on + ID), links(), limit=2)
check(asked == [mbid(2), mbid(1)], f'who is followed first, then an upcoming concert (got {asked})')
check((report.found, report.without, report.waiting) == (1, 1, 2), f'the rest waits for the next run (got {report})')
now = rows()
check((now['followed'].spotifyId, now['followed'].spotifyIdSource, now['followed'].spotifyCheckedAt) == (ID, 'musicbrainz', None), 'the ID is stored')
check(now['upcoming'].spotifyId is None and now['upcoming'].spotifyCheckedAt >= NOW, 'and so is that there is none')

report, asked = run(reply(500))
check(set(asked) == {mbid(0), mbid(6)}, f'not asked: no MBID, has an ID, asked lately (got {sorted(set(asked))})')
now = rows()
check(report.failed == 2 and now['plain'].spotifyCheckedAt is None and now['asked-long-ago'].spotifyCheckedAt == NOW - 40 * 86400,
      f'a failure stores nothing (got {report})')
report, asked = run(links(on + ID))
check(report.found == 2 and rows()['has-one'].spotifyId == OTHER, 'the next run asks again, and an ID stays')

print('the MBID was a stranger\'s')
row = {'id': artists['followed'].id, 'name': artists['followed'].name, 'mbid': mbid(2), 'new_mbid': mbid(9)}
recheck_mbids.apply_report(fx.fresh(), [{**row, 'verdict': recheck_mbids.REPLACE}])
a = rows()['followed']
check((a.mbid, a.spotifyId, a.spotifyIdSource) == (mbid(9), None, None), f'then so was the link (got {a.spotifyId})')
recheck_mbids.apply_report(fx.fresh(), [{**row, 'id': artists['plain'].id, 'name': artists['plain'].name, 'mbid': mbid(0), 'verdict': recheck_mbids.MERGED}])
check(rows()['plain'].spotifyId == ID, 'a merged one is the same artist')

sys.exit(1 if failures else 0)
