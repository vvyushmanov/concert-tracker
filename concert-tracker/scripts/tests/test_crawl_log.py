#!/usr/bin/env python3
"""
What a crawl does to the data can be read at LOG_LEVEL=INFO (#93): new and changed
concerts with what changed, a second listing that disagrees with the first, a failed
write with its traceback. An unchanged concert writes nothing at INFO.

Needs a test database (tools/test-db.sh).

    ~/lastfm-parser/venv/bin/python concert-tracker/scripts/tests/test_crawl_log.py
"""
import json
import logging
import sys

import testenv

from database.models import Concert
from database.writer import ConcertDatabaseWriter, describe_change
from services.musicbrainz_service import pick_match

P = '__test_log_'
HOST = 'https://en.concerts-metal.com'
BANDS = [f'{P}Band {n}' for n in range(3)]
CITY = f'{P}city'
failures = []


def check(cond, msg):
    print(f"  {'✅' if cond else '❌'} {msg}")
    if not cond:
        failures.append(msg)


class Lines(logging.Handler):
    """The log at one level, as (level, text with the traceback)."""

    def __init__(self):
        super().__init__()
        self.lines = []

    def emit(self, record):
        self.lines.append((record.levelname, self.format(record)))

    def take(self):
        out, self.lines = self.lines, []
        return out


def rec(n, number, **kw):
    return {
        'event_url': f'{HOST}/concert_-_{P}{n}-{number}.html', 'event_name': f'{P}{n}',
        'date_start': '2027-05-20', 'city': CITY, 'country': 'Germany', 'venue': 'Old Hall',
        'performers': [BANDS[0]], 'ticket_links': [], **kw,
    }


def main():
    print("describe_change")
    may, june = 1810771200, 1813449600  # 2027-05-20, 2027-06-20
    check(describe_change('dateStart', may, june) == 'dateStart 2027-05-20 → 2027-06-20', 'dates as days')
    check(describe_change('performers', '["A", "B"]', '["B", "C"]') == 'performers +C, -A', 'who was added and removed')
    check(describe_change('performers', '["A", "B"]', '["B", "A"]') == 'performers reordered', 'only the order')
    check(describe_change('performers', 'broken', '["A"]') == 'performers changed', 'a stored value that is not JSON')
    check(describe_change('imageUrl', None, 'https://x/y.jpg') == 'imageUrl added', 'no long URLs')
    check(describe_change('ticketLinks', '["a"]', '[]') == 'ticketLinks removed', 'an empty list is none')

    print("MusicBrainz: why there was no match")
    _, why = pick_match('Melinoe Band', [{'id': 'x', 'name': 'Melinoe', 'score': 97}], 90)
    check("closest: 'Melinoe' (score 97)" in why, f'names the near miss ({why})')
    check('closest' not in pick_match('Melinoe', [], 90)[1], 'nothing found, nothing named')

    log = logging.getLogger()
    handler = Lines()
    log.handlers, level = [handler], log.level
    log.setLevel(logging.INFO)
    testenv.Fixtures('log')
    writer = ConcertDatabaseWriter(geocode=False)
    s = writer.session
    handler.take()
    try:
        print("the writer at INFO")
        writer.write_concerts([rec(0, 9310001)])
        new = [t for _, t in handler.take() if t.startswith('New concert')]
        check(len(new) == 1 and f"'{P}0': 2027-05-20, Old Hall, {CITY}, Germany" in new[0], f'a new concert ({new})')

        writer.write_concerts([rec(0, 9310001)])
        check(not handler.take(), 'an unchanged concert: nothing')

        writer.write_concerts([rec(0, 9310001, venue='New Hall', date_start='2027-05-21',
                                   performers=[BANDS[0], BANDS[1]])])
        changed = [t for _, t in handler.take() if t.startswith('Updated concert')]
        check(len(changed) == 1 and "venue 'Old Hall' → 'New Hall'" in changed[0]
              and 'dateStart 2027-05-20 → 2027-05-21' in changed[0] and f'performers +{BANDS[1]}' in changed[0],
              f'a changed concert, with what changed ({changed})')
        check(writer.stats['concerts_updated'] == 1, 'counted once')

        # A second listing of the same show, then the same listing saying something else
        same = rec(0, 9310002, venue='New Hall', date_start='2027-05-21', performers=[BANDS[0], BANDS[1]])
        writer.write_concerts([same])
        handler.take()
        writer.write_concerts([same])
        check(not handler.take(), 'a second listing that agrees: nothing')
        writer.write_concerts([dict(same, date_start='2027-06-20')])
        second = handler.take()
        check(len(second) == 1 and second[0][0] == 'INFO' and 'Second listing cm:9310002' in second[0][1]
              and 'dateStart 2027-05-21 → 2027-06-20' in second[0][1], f'one that disagrees ({second})')
        s.expire_all()
        kept = s.query(Concert).filter_by(eventName=f'{P}0').one()
        check(kept.dateStart == may + 86400 and json.loads(kept.performers) == BANDS[:2], 'and the concert is kept as it was')

        writer.write_concerts([dict(same, venue='NEW HALL ', city=CITY.upper())])
        check(not handler.take(), 'another spelling of the venue and the city is no disagreement')

        print("a write that fails late is not reported as done")
        before = dict(writer.stats)
        writer.write_concerts([rec(0, 9310001, venue='New Hall', date_start='2027-05-21',
                                   performers=[BANDS[0], BANDS[1]], postal_code='9' * 50)])
        writer.write_concerts([rec(1, 9310005, performers=[BANDS[0], P + 'x' * 400])])
        lines = handler.take()
        check(not [t for _, t in lines if t.startswith(('Updated', 'New'))]
              and len([1 for lvl, _ in lines if lvl == 'ERROR']) == 2, f'only the two errors ({[t[:60] for _, t in lines]})')
        check(all(writer.stats[k] == before[k] for k in ('concerts_created', 'concerts_updated')), 'and not counted')

        print("a failed write")
        writer.write_concerts([rec(1, 9310003, venue='x' * 5000)])
        errors = [t for lvl, t in handler.take() if lvl == 'ERROR']
        check(len(errors) == 1 and 'Traceback' in errors[0], 'the traceback comes with the error')
        writer.write_concerts([rec(2, 9310004, country='Narnia')])
        errors = [t for lvl, t in handler.take() if lvl == 'ERROR']
        check(len(errors) == 1 and 'Traceback' not in errors[0], 'none for a country nobody knows')
    finally:
        writer.close()
        log.setLevel(level)

    print(f"\n{'FAILED: ' + str(len(failures)) if failures else 'All checks passed'}")
    return 1 if failures else 0


if __name__ == '__main__':
    sys.exit(main())
