#!/usr/bin/env python3
"""
Scenario B: followed artists only, no Last.fm configured.

A user who added artists by hand: they filter the scan, every playcount is 0,
and the concerts found are written and linked to the user without an error.

Needs a test database (tools/test-db.sh).

    ~/lastfm-parser/venv/bin/python concert-tracker/scripts/tests/test_scenario_b_userartist_only.py
"""
import sys

import testenv

from database.models import Concert, UserConcert
from database.writer import ConcertDatabaseWriter
from parsers import ConcertParser
from services import ArtistSourceManager

failures = []


def check(cond, msg):
    print(f"  {'✅' if cond else '❌'} {msg}")
    if not cond:
        failures.append(msg)


P = '__test_scenb_'
FOLLOWED = {P + 'Iron': 'ca891d65-d9b0-4258-89f7-e6ba29d83767',
            P + 'Judas': '7527f6c2-d762-4b88-b5e2-9244f1e34c46',
            P + 'Sabbath': '5182c1d9-c7d2-4dad-afa0-ccfeada921a8'}
CITY, COUNTRY = P + 'City', 'United Kingdom'


def concert(name, performers):
    return {'event_name': P + name, 'event_url': f'https://test.example/{P}{name}',
            'date_start': '2027-06-01', 'date_end': '2027-06-01', 'venue': 'Test Arena',
            'city': CITY, 'country': COUNTRY, 'postal_code': None, 'performers': performers, 'ticket_links': []}


fx = testenv.Fixtures('scenb')
fx.city(CITY, COUNTRY)
user = fx.user()
for name, mbid in FOLLOWED.items():
    fx.follow(user, fx.artist(name, mbid=mbid))

print('sources')
manager = ArtistSourceManager(session=fx.session, user_id=user.id, lastfm_service=None, lastfm_user=None,
                              min_playcount=40)
check(manager.has_any_source() and manager.has_user_artist(), 'followed artists are a source')
check(not manager.has_lastfm(), 'Last.fm is not')
artists, recent, playcounts, playcounts_12month, mbids = manager.fetch_filtering_artists()
check(artists == set(FOLLOWED), f'all three followed artists, and only they (got {sorted(artists)})')
check(not any(playcounts.values()) and not any(playcounts_12month.values()), 'no playcounts without Last.fm')
check(recent == set(), 'no recent artists without Last.fm')
check(mbids == FOLLOWED, 'their MBIDs')

print('scan')
kept, total, matched = ConcertParser(artists).filter_concerts([
    concert('iron tour', [P + 'Iron', P + 'Unknown support']),
    concert('random festival', [P + 'Nobody']),
    concert('judas tour', [P + 'Judas']),
])
check((total, matched) == (3, 2), f'the concert without a followed artist is filtered out ({matched} of {total} kept)')
with ConcertDatabaseWriter(user_id=user.id, debug=True) as writer:
    writer.write_concerts(concerts=kept, artist_playcounts=playcounts, artist_playcounts_12month=playcounts_12month,
                          recent_artists=recent, artist_mbids=mbids)
    stats = dict(writer.stats)
check(stats['concerts_created'] == 2, f"2 concerts created (got {stats['concerts_created']})")
check(stats['user_concerts_created'] == 2, f"2 UserConcert links (got {stats['user_concerts_created']})")
check(stats['artist_concert_links_created'] == 2,
      f"only the followed artists linked (got {stats['artist_concert_links_created']})")
check(stats['errors'] == 0, f"no errors (got {stats['errors']})")
rows = (fx.fresh().query(Concert.eventName).join(UserConcert, UserConcert.concertId == Concert.id)
        .filter(UserConcert.userId == user.id).all())
check(sorted(n for (n,) in rows) == [P + 'iron tour', P + 'judas tour'], 'both in the database, linked to the user')

print(f"\n{'FAILED: ' + str(len(failures)) if failures else 'All checks passed'}")
sys.exit(1 if failures else 0)
