#!/usr/bin/env python3
"""
Which artist it is on Spotify (services/spotify_ids.py, #178), with a canned MusicBrainz.

Needs a test database (tools/test-db.sh):
    ~/lastfm-parser/venv/bin/python concert-tracker/scripts/tests/test_spotify_ids.py
"""
import sys
import time
from unittest import mock

import testenv
from fake_http import FakeHTTP, reply

from database.artist_mbid import SOURCE_LASTFM, set_artist_mbid
from database.models import Artist, ArtistConcert, Concert, ProviderCooldown
from services import spotify_ids
from services.metadata_service import ArtistMetadataService, MbidRepairReport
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


def search(ids, ended=(), alone=False):
    """MusicBrainz's `url`, for {MBID: [Spotify ID, ...]}: the search, and the look at what it found."""
    def answer(params):
        if 'query' in params:
            return reply(200, {'urls': [{'resource': on + i, 'relation-list': [{'relations': [{'artist': {'id': m}}]}]}
                                        for m, them in ids.items() for i in them]})
        urls = [{'resource': on + i, 'relations': [{'ended': i in ended, 'artist': {'id': m}}]}
                for m, them in ids.items() for i in them if on + i in params['resource']]
        return reply(404, {'error': 'Not Found'}) if not urls else reply(200, urls[0] if len(urls) == 1 else {'urls': urls})
    return answer


def run(url, *alone, limit=None):
    session = fx.fresh()
    with FakeHTTP(links=True) as http:
        http.on('musicbrainz.org/ws/2/artist/', *alone).on('musicbrainz.org/ws/2/url', url)
        report = look_up(session, session.query(Artist).filter(Artist.name.like('__test_spotifyids_%')).all(),
                         MusicBrainzService(), ProviderGuard('musicbrainz', session), limit)
    return report, [p['query'].split(')')[0][len('targetid:('):].split(' OR ') if 'query' in p else path.split('/')[-1]
                    for _, path, p in http.calls if 'resource' not in p]


THIRD = '1RjqzLiwBuxo0ppHMRK3NK'
with mock.patch.object(spotify_ids, 'ALONE_PER_RUN', 1):
    report, asked = run(search({mbid(2): [ID]}), links())
check(asked[0] == [mbid(2), mbid(1), mbid(6), mbid(0)], f'followed first, then an upcoming concert; not who has no MBID, an ID, or was asked lately (got {asked[0]})')
check(asked[1:] == [mbid(1)], f'who has no link there is asked about alone (got {asked[1:]})')
check((report.found, report.without, report.waiting, report.failed) == (1, 1, 2, 0), f'the rest waits for the next run (got {report})')
now = rows()
check((now['followed'].spotifyId, now['followed'].spotifyIdSource, now['followed'].spotifyCheckedAt) == (ID, 'musicbrainz', None), 'the ID is stored')
check(now['upcoming'].spotifyId is None and now['upcoming'].spotifyCheckedAt >= NOW, 'and so is that there is none')
check(now['plain'].spotifyCheckedAt is None, 'the search alone does not say "none"')

found = search({mbid(0): [ID], mbid(6): [ID]})
for what, url in (('the search', reply(500)), ('each of them', search({})),
                  ('whether a link is good', lambda p: found(p) if 'query' in p else reply(500))):
    report, asked = run(url, reply(500))
    now = rows()
    check(report.failed == 2 and now['plain'].spotifyCheckedAt is None and now['asked-long-ago'].spotifyCheckedAt == NOW - 40 * 86400,
          f'no answer to {what}: nothing is stored (got {report})')
report, asked = run(search({mbid(6): [OTHER, THIRD], mbid(0): [ID], mbid(3): ['0' * 22]}, ended=(OTHER, ID)), links(on + ID, ended=(on + ID,)))
now = rows()
check(now['asked-long-ago'].spotifyId == THIRD, f'of two, the one that is still good (got {now["asked-long-ago"].spotifyId})')
check(asked[1:] == [mbid(0)] and now['plain'].spotifyId is None and now['plain'].spotifyCheckedAt >= NOW, f'one that has ended is none (got {asked[1:]}, {now["plain"].spotifyId})')
check(now['has-one'].spotifyId == OTHER, 'an ID stays')
check(run(search({}))[1] == [], 'then there is nothing to ask')
artists['plain'].spotifyCheckedAt = None
fx.session.commit()
report, asked = run(search({mbid(0): [ID]}))
check(rows()['plain'].spotifyId == ID and len(asked) == 1, 'one link comes alone, without a list')

print('and the other way: the MBID for an ID the user chose')
chosen = {name: fx.artist('__test_spotifyids_' + name, spotifyId=str(n) * 22, spotifyIdSource='user') for n, name in enumerate(['linked', 'byname', 'other'], 4)}
fx.session.commit()


def by_name(params):
    name = params['query'][len('artist:"'):-1]
    return reply(200, {'artists': [{'id': mbid(20 if name.endswith('byname') else 21), 'name': name, 'score': 100}]})


session = fx.fresh()
picked = session.query(Artist).filter(Artist.spotifyIdSource == 'user').all()
with FakeHTTP(links=True) as http:
    http.on('musicbrainz.org/ws/2/artist', by_name)
    http.on('musicbrainz.org/ws/2/url', reply(500))
    report = MbidRepairReport()
    ArtistMetadataService().lookup_mbids_on_musicbrainz(picked, ProviderGuard('musicbrainz', session), report, session)
    names = [path for _, path, _ in http.calls if path.endswith('/artist')]
check((names, len(report.failed_ids), [rows()[n].mbidCheckedAt for n in chosen]) == ([], 3, [None] * 3), f'no answer about the links: nothing is guessed by name, a later run asks again (got {names}, {report})')
fx.session.query(ProviderCooldown).delete()
fx.session.commit()

session = fx.fresh()
with FakeHTTP(links=True) as http:
    http.on('musicbrainz.org/ws/2/artist', by_name)
    http.on('musicbrainz.org/ws/2/artist/' + mbid(20), links())
    http.on('musicbrainz.org/ws/2/artist/' + mbid(21), links(on + THIRD))
    http.on('musicbrainz.org/ws/2/url', search({mbid(22): ['4' * 22]}))
    report = MbidRepairReport()
    ArtistMetadataService().lookup_mbids_on_musicbrainz(
        session.query(Artist).filter(Artist.spotifyIdSource == 'user').all(), ProviderGuard('musicbrainz', session), report, session)
now = rows()
check(now['linked'].mbid == mbid(22), f'by the link MusicBrainz has, not by the name (got {now["linked"].mbid})')
check(now['byname'].mbid == mbid(20), f'by the name, if nobody is linked to the ID (got {now["byname"].mbid})')
check(now['other'].mbid is None and now['other'].mbidCheckedAt, f'but not one who is somebody else on Spotify (got {now["other"].mbid})')
check(report.repaired == 2 and report.failed == 0, f'(got {report})')
a = session.query(Artist).filter(Artist.id == now['other'].id).one()
stored = set_artist_mbid(session, a, mbid(21), SOURCE_LASTFM)
session.commit()
check(not stored and rows()['other'].mbid is None, f'nor the one Last.fm has under that name (got {rows()["other"].mbid})')

print('an MBID that was a stranger\'s does not come back (#78)')
rejected = fx.artist('__test_spotifyids_Nick', mbidSource='rejected')
fx.session.commit()
session = fx.fresh()
a = session.query(Artist).filter(Artist.id == rejected.id).one()
stored = set_artist_mbid(session, a, mbid(40), SOURCE_LASTFM)
session.commit()
check(not stored and rows()['Nick'].mbid is None, f'Last.fm gives the same one again: refused (got {rows()["Nick"].mbid})')
others = [{'id': mbid(40), 'name': 'Somebody', 'aliases': [{'name': a.name}], 'score': 100}]
for namesake, want, msg in (([], (None, 'rejected'), 'an alias of somebody else is not enough'),
                            ([{'id': mbid(41), 'name': a.name, 'score': 95}], (mbid(41), 'musicbrainz'), 'an artist of this very name on MusicBrainz is')):
    with FakeHTTP() as http:
        http.on('musicbrainz.org/ws/2/artist', reply(200, {'artists': others + namesake}))
        ArtistMetadataService().lookup_mbids_on_musicbrainz([a], ProviderGuard('musicbrainz', session), MbidRepairReport(), session)
    now = rows()['Nick']
    check((now.mbid, now.mbidSource) == want, f'{msg} (got {now.mbid}, {now.mbidSource})')

sys.exit(1 if failures else 0)
