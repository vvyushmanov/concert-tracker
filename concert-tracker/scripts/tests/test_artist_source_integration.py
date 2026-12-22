#!/usr/bin/env python3
"""
ArtistSourceManager with ConcertParser: how a scan picks its concerts, as in
parse_concerts.py. From followed artists, from Last.fm, from both; and an empty
filter, which matches nothing (--no-filter uses the unfiltered list instead).

Needs a test database (tools/test-db.sh); Last.fm is canned (fake_http.py).

    ~/lastfm-parser/venv/bin/python concert-tracker/scripts/tests/test_artist_source_integration.py
"""
import sys

import testenv
from fake_http import FakeHTTP, lastfm_library

from parsers import ConcertParser
from services import ArtistSourceManager, LastFMService

failures = []


def check(cond, msg):
    print(f"  {'✅' if cond else '❌'} {msg}")
    if not cond:
        failures.append(msg)


P = '__test_asi_'
FOLLOWED, PLAYED, UNKNOWN = P + 'Followed', P + 'Played', P + 'Unknown'


def concerts():
    return [{'event_name': f'{name} live', 'event_url': f'https://test.example/{name}',
             'date_start': '2027-06-01', 'date_end': '2027-06-01', 'venue': 'Test Venue',
             'city': 'Istanbul', 'country': 'Turkey', 'performers': [name], 'ticket_links': []}
            for name in (FOLLOWED, UNKNOWN, PLAYED)]


fx = testenv.Fixtures('asi')
follower, stranger = fx.user('follower'), fx.user('stranger')
fx.follow(follower, fx.artist(FOLLOWED))


def scan(user, lastfm):
    """(matched_artists of each concert kept, total, matched) for a scan of this user."""
    manager = ArtistSourceManager(session=fx.session, user_id=user.id,
                                  lastfm_service=LastFMService('key') if lastfm else None,
                                  lastfm_user='someone' if lastfm else None, min_playcount=40)
    with FakeHTTP() as http:
        http.on('audioscrobbler.com', lastfm_library([{'name': PLAYED, 'playcount': '900', 'mbid': ''}], []))
        artists = manager.fetch_filtering_artists()[0]
    kept, total, matched = ConcertParser(artists).filter_concerts(concerts())
    check(matched == len(kept) and total == 3, f'counts agree with the list ({matched} of {total})')
    return [c['matched_artists'] for c in kept]


for label, user, lastfm, expected in (
        ('followed artists only', follower, False, [[FOLLOWED]]),
        ('Last.fm only', stranger, True, [[PLAYED]]),
        ('both', follower, True, [[FOLLOWED], [PLAYED]])):
    print(label)
    got = scan(user, lastfm)
    check(got == expected, f'kept: {got}')

print('empty filter')
kept, total, matched = ConcertParser(set()).filter_concerts(concerts())
check((kept, total, matched) == ([], 3, 0), 'matches nothing')

print(f"\n{'FAILED: ' + str(len(failures)) if failures else 'All checks passed'}")
sys.exit(1 if failures else 0)
