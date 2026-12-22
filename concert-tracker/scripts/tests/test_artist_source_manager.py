#!/usr/bin/env python3
"""
ArtistSourceManager: which artists filter a scan, and their playcounts.

  - followed artists only (no Last.fm), Last.fm only, both (a union), neither;
  - 12-month playcounts and "recent" come from Last.fm's 12-month list;
  - an artist with a hyphen in the name is an artist, and an MBID key isn't one.

Needs a test database (tools/test-db.sh); Last.fm is canned (fake_http.py).

    ~/lastfm-parser/venv/bin/python concert-tracker/scripts/tests/test_artist_source_manager.py
"""
import sys

import testenv
from fake_http import FakeHTTP, lastfm_library

from services import ArtistSourceManager, LastFMService

failures = []


def check(cond, msg):
    print(f"  {'✅' if cond else '❌'} {msg}")
    if not cond:
        failures.append(msg)


P = '__test_asm_'
SABATON = '39a31de6-763d-48b6-a45c-f7cfad58ffd8'
FOLLOWED, BOTH, PLAYED, HYPHEN, RARE = P + 'Followed', P + 'Both', P + 'Played', P + 'A-ha-ha', P + 'Rare'

LIBRARY = lastfm_library(
    overall=[{'name': PLAYED, 'playcount': '900', 'mbid': SABATON},
             {'name': BOTH, 'playcount': '700', 'mbid': ''},
             {'name': HYPHEN, 'playcount': '60', 'mbid': ''},
             {'name': RARE, 'playcount': '39', 'mbid': ''}],
    month12=[{'name': PLAYED, 'playcount': '120', 'mbid': SABATON},
             {'name': HYPHEN, 'playcount': '7', 'mbid': ''},
             {'name': RARE, 'playcount': '3', 'mbid': ''}])

fx = testenv.Fixtures('asm')
follower, stranger = fx.user('follower'), fx.user('stranger')
fx.follow(follower, fx.artist(FOLLOWED, mbid='5182c1d9-c7d2-4dad-afa0-ccfeada921a8'))
fx.follow(follower, fx.artist(BOTH), playcount=10, playcount12month=2)


def manager(user, lastfm=False, min_playcount=40):
    return ArtistSourceManager(session=fx.session, user_id=user.id,
                               lastfm_service=LastFMService('key') if lastfm else None,
                               lastfm_user='someone' if lastfm else None, min_playcount=min_playcount)


def fetch(m):
    with FakeHTTP() as http:
        http.on('audioscrobbler.com', LIBRARY)
        return m.fetch_filtering_artists()


print('followed artists only')
m = manager(follower)
check(m.has_user_artist() and not m.has_lastfm() and m.has_any_source(), 'the one source is seen')
check(m.get_source_summary() == 'UserArtist (2 artists)', f'summary: {m.get_source_summary()}')
artists, recent, plays, plays12, mbids = fetch(m)
check(artists == {FOLLOWED, BOTH}, f'exactly the followed artists (got {sorted(artists)})')
check(plays == {BOTH: 10} and plays12 == {BOTH: 2}, 'stored playcounts, none for an artist without plays')
check(recent == set(), 'recent comes from Last.fm only')
check(mbids == {FOLLOWED: '5182c1d9-c7d2-4dad-afa0-ccfeada921a8'}, 'stored MBIDs')

print('Last.fm only')
m = manager(stranger, lastfm=True)
check(m.has_lastfm() and not m.has_user_artist() and m.has_any_source(), 'the one source is seen')
check(m.get_source_summary() == 'Last.fm (min playcount: 40)', f'summary: {m.get_source_summary()}')
artists, recent, plays, plays12, mbids = fetch(m)
check(artists == {PLAYED, BOTH, HYPHEN},
      f'artists over the threshold: a hyphenated name kept, no MBID among them (got {sorted(artists)})')
check(plays == {PLAYED: 900, BOTH: 700, HYPHEN: 60}, f'playcounts (got {plays})')
check(plays12 == {PLAYED: 120, HYPHEN: 7}, f'12-month playcounts (got {plays12})')
check(recent == {PLAYED, HYPHEN}, f'recent = played in the last 12 months (got {sorted(recent)})')
check(mbids == {PLAYED: SABATON}, f'MBIDs (got {mbids})')
artists = fetch(manager(stranger, lastfm=True, min_playcount=1))[0]
check(RARE in artists, 'a lower threshold lets the rare one in')

print('both')
m = manager(follower, lastfm=True)
check(m.get_source_summary() == 'UserArtist (2 artists) + Last.fm (min playcount: 40)',
      f'summary: {m.get_source_summary()}')
artists, recent, plays, plays12, mbids = fetch(m)
check(artists == {FOLLOWED, BOTH, PLAYED, HYPHEN}, f'the union (got {sorted(artists)})')
check(plays[BOTH] == 700, "Last.fm's playcount wins over the stored one")

print('neither')
m = manager(stranger)
check(not m.has_any_source(), 'no source')
check(m.get_source_summary() == 'No artist sources available', f'summary: {m.get_source_summary()}')
check(fetch(m) == (set(), set(), {}, {}, {}), 'nothing to filter by')

print(f"\n{'FAILED: ' + str(len(failures)) if failures else 'All checks passed'}")
sys.exit(1 if failures else 0)
