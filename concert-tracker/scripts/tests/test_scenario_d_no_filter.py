#!/usr/bin/env python3
"""
Scenario D: --no-filter. Every concert is stored with its whole lineup, whatever
the user follows, and with no artist source at all.

In this mode the parser sets no matched_artists, so the writer links every
performer.

Needs a test database (tools/test-db.sh).

    ~/lastfm-parser/venv/bin/python concert-tracker/scripts/tests/test_scenario_d_no_filter.py
"""
import sys

import testenv

from database.models import Artist, ArtistConcert, Concert, UserConcert
from database.writer import ConcertDatabaseWriter

failures = []


def check(cond, msg):
    print(f"  {'✅' if cond else '❌'} {msg}")
    if not cond:
        failures.append(msg)


P = '__test_scend_'
CITY, COUNTRY = P + 'City', 'United Kingdom'
LINEUPS = {
    'arena tour': ['Headliner'],
    'local night': ['Local A', 'Local B'],
    'indie festival': ['X', 'Y', 'Z'],
    'jazz night': ['Quartet'],
}


def concert(name, performers, **kw):
    return {'event_name': P + name, 'event_url': f'https://test.example/{P}{name}',
            'date_start': '2027-06-01', 'date_end': '2027-06-01', 'venue': 'Test Venue',
            'city': CITY, 'country': COUNTRY, 'postal_code': None,
            'performers': [P + a for a in performers], 'ticket_links': [], **kw}


def write(user, concerts):
    with ConcertDatabaseWriter(user_id=user.id) as writer:
        writer.write_concerts(concerts=concerts, artist_playcounts={}, artist_playcounts_12month={},
                              recent_artists=set(), artist_mbids={})
        return dict(writer.stats)


fx = testenv.Fixtures('scend')
fx.city(CITY, COUNTRY)

print('all concerts')
user = fx.user()
concerts = [concert(name, lineup) for name, lineup in LINEUPS.items()]
concerts[2].update(date_end='2027-06-03', ticket_links=['https://tickets.example/indie'])
stats = write(user, concerts)
check(stats['concerts_created'] == 4, f"4 concerts created (got {stats['concerts_created']})")
check(stats['user_concerts_created'] == 4, f"4 UserConcert links (got {stats['user_concerts_created']})")
check(stats['artist_concert_links_created'] == 7, f"all 7 performers linked (got {stats['artist_concert_links_created']})")
check(stats['errors'] == 0, f"no errors (got {stats['errors']})")
rows = (fx.fresh().query(Concert.eventName, Artist.name)
        .join(ArtistConcert, ArtistConcert.concertId == Concert.id).join(Artist, Artist.id == ArtistConcert.artistId)
        .join(UserConcert, UserConcert.concertId == Concert.id).filter(UserConcert.userId == user.id).all())
check(sorted(rows) == sorted((P + n, P + a) for n, lineup in LINEUPS.items() for a in lineup),
      'each concert has its whole lineup in the database')

print('one concert, a user with no source at all')
other = fx.user('empty')
stats = write(other, [concert('lone', ['Random'])])
check(stats['errors'] == 0 and stats['concerts_created'] == 1 and stats['user_concerts_created'] == 1,
      f'written and linked without playcounts or MBIDs (got {stats})')

print(f"\n{'FAILED: ' + str(len(failures)) if failures else 'All checks passed'}")
sys.exit(1 if failures else 0)
