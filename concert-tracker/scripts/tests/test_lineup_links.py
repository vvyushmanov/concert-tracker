#!/usr/bin/env python3
"""
A concert's artist links follow its lineup (#57).

A full lineup (a crawl's record, every performer) decides who is linked and who the
headliner is. A filtered write knows only the artists somebody follows, and a repost or
a second listing doesn't own the concert: they remove nothing.

    ~/lastfm-parser/venv/bin/python concert-tracker/scripts/tests/test_lineup_links.py
"""
import sys
import time

import testenv

from database.models import ArtistConcert, Concert  # noqa: E402
from database.writer import ConcertDatabaseWriter  # noqa: E402

P = '__test_lineup_'
A, B, C, D = (P + x for x in ('Alpha', 'Bravo', 'Charlie', 'Delta'))
HOST = 'https://en.concerts-metal.com/concert_-_'
failures = []


def check(cond, msg):
    print(f"  {'✅' if cond else '❌'} {msg}")
    if not cond:
        failures.append(msg)


fx = testenv.Fixtures('lineup')
fx.city(P + 'City')
user = fx.user()
writer = ConcertDatabaseWriter(geocode=False)


def record(n, performers, **kw):
    # its own venue: the same lineup, day and place would be a repost of another one
    return {'event_url': f'{HOST}{P}{n}-{9_100_000 + n}.html', 'event_name': f'{P}{n}', 'date_start': '2027-05-20',
            'venue': f'Venue {n}', 'city': P + 'City', 'country': 'Germany', 'performers': performers, **kw}


def write(*records, by=writer):
    by.write_concerts(list(records))
    if by.rejected:
        sys.exit(f'❌ not written: {by.rejected}')


def links(n):
    """({linked artists}, [headliners]) of concert n."""
    rows = (fx.fresh().query(ArtistConcert).join(Concert)
            .filter(Concert.eventName == f'{P}{n}').all())
    return {r.artist.name for r in rows}, [r.artist.name for r in rows if r.isPrimary]


print('1. an act that leaves the lineup loses its link')
write(record(1, [A, B, C]))
check(links(1) == ({A, B, C}, [A]), 'A, B, C linked, A the headliner')
write(record(1, [A, B]))
check(links(1) == ({A, B}, [A]), f'A, B left (got {links(1)})')
check(writer.stats['artist_concert_links_removed'] == 1, 'and counted')
write(record(1, [A, B, C]))
check(links(1) == ({A, B, C}, [A]), 'C comes back')

print('2. the headliner is the first of the lineup')
write(record(2, [A, B, C]))
write(record(2, [B, C]))
check(links(2) == ({B, C}, [B]), f'the headliner left: the next one is it (got {links(2)})')
write(record(2, [C, B]))
check(links(2) == ({B, C}, [C]), f'the order changed: so does the headliner (got {links(2)})')
write(record(2, [D, C, B]))
check(links(2) == ({B, C, D}, [D]), f'a new act on top (got {links(2)})')

print('3. another spelling is the same artist')
write(record(3, [A, B]))
write(record(3, [A.upper(), B.replace('a', 'á')]))
check(links(3) == ({A, B}, [A]), f'both kept (got {links(3)})')

print('4. a filtered write removes nothing')
write(record(4, [A, B, C]))
mine = ConcertDatabaseWriter(user_id=user.id, geocode=False)
write(record(4, [A, C, D], matched_artists=[D]), by=mine)
check(links(4) == ({A, B, C, D}, [A]), f'B stays until the next crawl (got {links(4)})')
mine.close()
write(record(4, [A, C, D]))
check(links(4) == ({A, C, D}, [A]), f'which removes it (got {links(4)})')

print('5. a listing that does not own the concert removes nothing')
write(record(5, [A, B, C]))
repost = record(5, [A, B, C], event_url=f'{HOST}{P}again-9100099.html')
write(repost)
write({**repost, 'performers': [B]})
check(links(5) == ({A, B, C}, [A]), f'a second listing with another lineup (got {links(5)})')
writer.observed_at = int(time.time()) - 3600
write(record(5, [C]))
writer.observed_at = None
check(links(5) == ({A, B, C}, [A]), f'a replay of an older page (got {links(5)})')

writer.close()
print(f"\n{'FAILED: ' + str(len(failures)) if failures else 'ALL PASSED'}")
sys.exit(1 if failures else 0)
