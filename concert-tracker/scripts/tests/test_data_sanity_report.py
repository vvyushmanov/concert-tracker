#!/usr/bin/env python3
"""
The data sanity report (#30): what it calls wrong, what it lets pass, and how it
tells: a warning per finding and exit code 5, or exit 0.

Needs a test database (tools/test-db.sh).

    ~/lastfm-parser/venv/bin/python concert-tracker/scripts/tests/test_data_sanity_report.py
"""
import contextlib
import io
import json
import sys
import time

import testenv

import data_sanity_report as report
from database.models import ArtistConcert, CityMapping, Concert, Country

failures = []


def check(cond, msg):
    print(f"  {'✅' if cond else '❌'} {msg}")
    if not cond:
        failures.append(msg)


P = '__test_sanity_'
DAY = 86400
NOW = int(time.time())
TODAY = NOW // DAY * DAY
SOON = TODAY + 30 * DAY

CODES, DUPLICATES, NO_COORDS, NO_ARTIST, OVER, FAR, LINKS = (
    'country codes that are not ISO 3166-1 alpha-2',
    'likely duplicates (same day, same city or venue, same headliner or one lineup inside the other)',
    'cities without coordinates',
    'concerts without an artist',
    'concerts over before they were stored',
    'concerts more than two years ahead',
    'concerts with a broken ticket link')

fx = testenv.Fixtures('sanity')
db = fx.session
known = fx.city(P + 'Known')
other = fx.city(P + 'Other')
band, support, guest = fx.artist(P + 'Band'), fx.artist(P + 'Support'), fx.artist(P + 'Guest')
made = 0


def add(city=known, artist=band, start=SOON, end=None, created=NOW, links='[]', venue=None, lineup=()):
    """A stored concert; by default nothing about it is wrong, each at a venue of its own."""
    global made
    made += 1
    c = Concert(eventName=f'{P}{made}', eventUrl=f'https://en.concerts-metal.com/concert_-_{P}{made}-{made}.html',
                dateStart=start, dateEnd=end or start, venue=venue if venue is not None else f'Venue {made}',
                cityMappingId=city.id, countryId=city.countryId, performers=json.dumps(list(lineup)), ticketLinks=links,
                createdAt=created, updatedAt=created)
    db.add(c)
    db.flush()
    if artist:
        db.add(ArtistConcert(artistId=artist.id, concertId=c.id, isPrimary=True, createdAt=NOW, updatedAt=NOW))
    db.commit()
    return c


def problems():
    fx.fresh()
    with fx.engine.connect() as conn:
        found = report.find_problems(conn, NOW)
    check(list(found) == [CODES, DUPLICATES, NO_COORDS, NO_ARTIST, OVER, FAR, LINKS], 'every check reports')
    return {name: lines for name, lines in found.items() if lines}


def finds(kind, *concerts, msg):
    """The report lists exactly these concerts under this check, and nothing under the others."""
    found = problems()
    lines = found.get(kind, [])
    check(list(found) == [kind] and len(lines) == len(concerts)
          and all(f'#{c.id} ' in line for c, line in zip(concerts, lines)), f'{msg}: {found}')
    for c in concerts:
        db.query(ArtistConcert).filter_by(concertId=c.id).delete()
        db.delete(c)
    db.commit()


def run(*argv):
    log = io.StringIO()
    with contextlib.redirect_stderr(log):
        code = report.main(list(argv))
    return code, log.getvalue()


print('ordinary records')
add(links=json.dumps([{'vendor': 'Fnac', 'url': 'lkt_82107.html', 'price': '59.1 EUR'},
                      'https://tickets.example/?a=1&b=2', 'https://tickets.example/?ids[]=1&to=[[x]]',
                      'https://tickets.example/my tickets']))
add(artist=support)                                   # the same day and city, another headliner
add(start=SOON + DAY)                                 # the same band the next day
add(start=TODAY, artist=support)                      # today
add(start=TODAY - DAY, created=NOW, artist=support)   # last night's show, still listed by the source
add(start=SOON - 5 * DAY, end=SOON - 3 * DAY)         # a festival
add(start=TODAY - 40 * DAY, created=NOW - 8 * DAY)    # stored late, but over a week ago: reported long since
gone = [add(start=SOON + 2 * DAY), add(start=TODAY - 40 * DAY, created=NOW - 60 * DAY)]
for c in gone:                                        # vanished from the source, the second one is over
    c.delistedAt = NOW - 50 * DAY
db.commit()
check(problems() == {}, 'nothing is wrong with them')
code, log = run()
check(code == 0 and 'WARNING' not in log and 'Nothing looks wrong' in log, f'exit 0, no warning (exit {code})')
check('6 of them not over yet, 1 of those no longer listed by the source' in log, f'counts what vanished: {log.splitlines()[:1]}')

print('each kind of bad record')
finds(FAR, add(start=TODAY + 800 * DAY), msg='more than two years ahead')
finds(OVER, add(start=TODAY - 40 * DAY, end=TODAY - 40 * DAY), msg='stored 40 days after it was over')
finds(NO_ARTIST, add(artist=None), msg='no linked artist')
for links in ('oops', '{"url": "x"}', '[{"vendor": "Fnac"}]', '[{"url": {"href": "x"}}]', '["[object Object]"]',
              '["javascript:void(0)"]', '["http://"]', '["https://"]', '["https:///tickets/1"]', '["https://nowhere"]',
              '["https://no where.example/x"]', '["see our site"]', '["http://[x"]'):
    finds(LINKS, add(links=links, start=SOON + 5 * DAY), msg=f'ticket links {links}')

print('cities without coordinates')
lost = CityMapping(originalCity=P + 'Lost', countryId=known.countryId, cityNormalizedId=known.cityNormalizedId,
                   source='text_normalized', createdAt=NOW - 60, updatedAt=NOW)
db.add(lost)
db.commit()
c = add(city=lost, artist=support, start=SOON + 2 * DAY)
check(problems() == {}, 'a city stored just now waits for the backfill')
lost.createdAt = NOW - 2 * DAY
db.commit()
check('never looked up' in str(problems().get(NO_COORDS)), 'two days later it is a finding')
lost.coordsCheckedAt = NOW
db.commit()
lines = problems().get(NO_COORDS, [])
check(len(lines) == 1 and 'does not know it' in lines[0], 'the geocoder does not know it')
c.dateStart = c.dateEnd = TODAY - 3 * DAY
c.createdAt = TODAY - 9 * DAY
db.commit()
check(problems() == {}, 'no finding once its concerts are over')

print('likely duplicates')
FAR_DAY = SOON + 10 * DAY
a = add(start=FAR_DAY, venue='TBD')
b = add(start=FAR_DAY, venue='Studio 30')
found = problems()
check(list(found) == [DUPLICATES] and len(found[DUPLICATES]) == 1
      and f'#{a.id} ' in found[DUPLICATES][0] and f'#{b.id} ' in found[DUPLICATES][0],
      f'same day, city and headliner, one without a venue, once: {found}')
a.venue = 'Hall'
db.commit()
check(problems() == {}, 'two known venues, posted together: an artist may play twice a day')
numbered = b.eventUrl
b.eventUrl = f'https://en.concerts-metal.com/concert_-_{P}later-{made + 5000}.html'
db.commit()
check(len(problems().get(DUPLICATES, [])) == 1, 'the second one posted weeks later: it moved')
a.venue, b.eventUrl = 'TBD', numbered
b.cityMappingId = other.id
db.commit()
check(problems() == {}, 'another city: two concerts')
a.venue = 'STUDIO 30 '
db.commit()
check(len(problems().get(DUPLICATES, [])) == 1, 'another city but the same venue: one show again')
a.venue = b.venue = 'tba'
db.commit()
check(problems() == {}, 'an unknown venue is not a place two concerts share')
a.venue = b.venue = 'Studio 30'
a.dateStart = a.dateEnd = b.dateStart = b.dateEnd = TODAY - 3 * DAY
a.createdAt = b.createdAt = TODAY - 9 * DAY
db.commit()
check(problems() == {}, 'no finding once they are over')

print('likely duplicates under different headliners (#135)')
FEST_DAY = SOON + 20 * DAY
own = add(start=FEST_DAY, venue='Hall', artist=support, lineup=['Support'])
fest = add(start=FEST_DAY, venue='Hall', lineup=['Band', 'Other', 'Support'])
add(start=FEST_DAY, venue='Hall', artist=guest, lineup=['Guest', 'Other'])
lines = problems().get(DUPLICATES, [])
check(len(lines) == 1 and f'#{own.id} ' in lines[0] and f'#{fest.id} ' in lines[0] and lines[0].count(' | ') == 1,
      f'a band at its festival, once; not another evening with one of its bands: {lines}')
third = add(start=FEST_DAY, venue='TBD', artist=support, lineup=['Support'])
lines = problems().get(DUPLICATES, [])
check(len(lines) == 1 and lines[0].count(' | ') == 2, f'three listings of one show are one finding: {lines}')
db.query(ArtistConcert).filter_by(concertId=third.id).delete()
db.delete(third)
own.cityMappingId = other.id
db.commit()
check(len(problems().get(DUPLICATES, [])) == 1, 'the same venue in a city spelled in another way')
own.cityMappingId, own.dateEnd = known.id, FEST_DAY + DAY
db.commit()
check(problems() == {}, 'other days: no finding, as for the script that merges')
own.dateEnd, own.venue = FEST_DAY, 'Club'
db.commit()
check(problems() == {}, 'the band at another venue, posted together: it may play twice')
for c in (own, fest):
    c.dateStart = c.dateEnd = TODAY - 3 * DAY
    c.createdAt = TODAY - 9 * DAY
db.commit()

print('country codes')
for code in ('xx', 'cz_1', 'IS'):  # Iceland is "is"
    country = Country(name=P + 'land', code=code, createdAt=NOW, updatedAt=NOW)
    db.add(country)
    db.commit()
    lines = problems().get(CODES, [])
    check(len(lines) == 1 and f'"{code}"' in lines[0], f'"{code}" is not a code: {lines}')
    db.delete(country)
    db.commit()

print('the run')
bad = [add(start=TODAY + (800 + i) * DAY) for i in range(3)]
code, log = run('--examples', '2')
check(code == report.EXIT_FINDINGS == 5, f'exit 5 (got {code})')
warnings = [line for line in log.splitlines() if line.startswith('WARNING')]
check(len(warnings) == 4 and f'3 {FAR}' in warnings[0] and bad[0].eventUrl in warnings[1] and '1 more' in warnings[3],
      f'a warning for the check, one per example, one for the rest: {warnings}')
code, log = run('--db-path', '/nonexistent/dir/x.db')
check(code == 1 and 'ERROR' in log, f'a database it cannot read: exit 1, an error (got {code})')

print(f"\n{'FAILED: ' + str(len(failures)) if failures else 'All checks passed'}")
sys.exit(1 if failures else 0)
