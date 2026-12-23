#!/usr/bin/env python3
"""
Data sanity report: concert records that look wrong (#30). Reads only.

The ingest worker runs it once a crawl is over; run it by hand the same way:

    python data_sanity_report.py               # warnings, one line per bad record
    python data_sanity_report.py --examples 0  # counts only

It looks for:
  - countries whose code isn't ISO 3166-1 alpha-2;
  - likely duplicates: same day, same city or same venue, and the same headliner or
    one lineup inside the other. Two known venues in one city count only as a move
    (database/same_show.py): an artist may play twice a day. merge_duplicates.py
    merges those in one city;
  - concerts the map can't show: their city has no coordinates;
  - concerts without any linked artist;
  - dates over before the concert was stored, or more than two years ahead;
  - ticket links that aren't web addresses.

Concerts that are over are left out: nobody sees them any more and nobody would
fix them. Only "over before it was stored" looks at them, and only at those stored
in the last week, so a finding goes away by itself. A listing without a
lineup is never stored (#81), so it isn't a finding either. Nor is a concert that
vanished from the source: the app marks it (#92), and the first line counts them.

Exit codes: 0 nothing found, 5 (EXIT_FINDINGS) something is, 1 the report itself failed.
"""
import argparse
import itertools
import json
import os
import sys
import time
from collections import defaultdict
from dataclasses import dataclass
from functools import cached_property
from urllib.parse import urljoin, urlsplit

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from sqlalchemy import and_, select

from database.config import get_engine
from database.models import Artist, ArtistConcert, CityMapping, Concert, ConcertSource, Country
from database.normalizers.country import lookup_country_by_code
from database.same_show import Show, fold, no_venue, part_of, same_place
from database.writer import source_id_from_url
from utils import get_logger, setup_logging
from utils.job_result import describe, job_result, run_job

logger = get_logger(__name__)

EXIT_FINDINGS = 5

DAY = 86400
FAR_AHEAD = 2 * 365 * DAY
NEWLY_STORED = 7 * DAY
# A city the coordinate backfill hasn't looked up yet isn't a finding for this
# long: that job runs after the crawl too, and waits out a failing geocoder.
BACKFILL_GRACE = DAY


@dataclass
class Row:
    """One concert, with what the checks need of its city, country and headliner."""
    id: int
    name: str
    url: str
    start: int
    end: int
    venue: str
    created: int
    ticket_links: str
    performers: str
    delisted: bool
    city: str
    city_id: int
    has_coords: bool
    coords_checked: bool
    city_created: int
    country_id: int
    headliner_id: int | None
    headliner: str | None
    listings: list
    listed_at: int | None

    @cached_property
    def show(self):
        return Show.of(self.start, self.end, self.city_id, self.venue, self.performers, source_id_from_url(self.url), self.listings, self.listed_at)

    def __str__(self):
        day = time.strftime('%Y-%m-%d', time.gmtime(self.start))
        return f'#{self.id} {day} "{self.name}" at {self.venue or "?"}, {self.city} ({self.url})'


def load_concerts(db):
    listings, listed_at = defaultdict(list), {}
    for concert_id, source_id, at in db.execute(
            select(ConcertSource.concertId, ConcertSource.sourceId, ConcertSource.listedAt)):
        listings[concert_id].append(source_id)
        listed_at[concert_id] = max(at or 0, listed_at.get(concert_id, 0))
    rows = db.execute(
        select(Concert.id, Concert.eventName, Concert.eventUrl, Concert.dateStart, Concert.dateEnd, Concert.venue,
               Concert.createdAt, Concert.ticketLinks, Concert.performers, Concert.delistedAt.is_not(None),
               CityMapping.originalCity, CityMapping.cityNormalizedId,
               and_(CityMapping.latitude.is_not(None), CityMapping.longitude.is_not(None)),
               CityMapping.coordsCheckedAt.is_not(None), CityMapping.createdAt, Concert.countryId,
               Artist.id, Artist.name)
        .join(CityMapping, CityMapping.id == Concert.cityMappingId)
        .outerjoin(ArtistConcert, and_(ArtistConcert.concertId == Concert.id, ArtistConcert.isPrimary.is_(True)))
        .outerjoin(Artist, Artist.id == ArtistConcert.artistId)
        .order_by(Concert.dateStart, Concert.id))
    return list({r[0]: Row(*r, listings[r[0]], listed_at.get(r[0])) for r in rows}.values())  # one row per concert, even with two headliners


# -- the checks: each returns one line per finding --------------------------------

def bad_country_codes(db):
    return [f'{name}: "{code}"' for name, code in db.execute(select(Country.name, Country.code).order_by(Country.name))
            if len(code) != 2 or code != code.lower() or lookup_country_by_code(code) is None]


def look_alike(a, b):
    """Two concerts of one day, in one city or at one venue: are they one show?"""
    if a.headliner_id is not None and a.headliner_id == b.headliner_id:
        return same_place(a.show, b.show)
    return a.end == b.end and (part_of(a.show, b.show) or part_of(b.show, a.show))


def likely_duplicates(concerts):
    groups = defaultdict(list)
    for c in concerts:
        groups[c.start, 'city', c.city_id].append(c)
        if not no_venue(c.venue):
            groups[c.start, 'venue', c.country_id, fold(c.venue)].append(c)
    alike = defaultdict(dict)
    for g in groups.values():
        for a, b in itertools.combinations(g, 2):
            if look_alike(a, b):
                alike[a.id][b.id], alike[b.id][a.id] = b, a
    lines, listed = [], set()
    for c in concerts:
        if c.id in listed or c.id not in alike:
            continue
        show = {c.id: c}
        todo = [c]
        while todo:  # and what is like one of those
            more = {i: o for i, o in alike[todo.pop().id].items() if i not in show}
            show |= more
            todo += more.values()
        listed |= show.keys()
        lines.append(f'{c.headliner}: ' + ' | '.join(str(show[i]) for i in sorted(show)))
    return lines


def no_coordinates(concerts, now):
    by_city = defaultdict(list)
    for c in concerts:
        if not c.has_coords and (c.coords_checked or now - c.city_created > BACKFILL_GRACE):
            by_city[c.city, c.country_id, c.coords_checked].append(c)
    return [f'{city}: {"the geocoder does not know it" if checked else "never looked up"}, '
            f'{len(cs)} concert(s), e.g. {cs[0]}' for (city, _, checked), cs in by_city.items()]


def no_artist(db, concerts):
    linked = set(db.scalars(select(ArtistConcert.concertId).distinct()))
    return [str(c) for c in concerts if c.id not in linked]


def over_before_stored(concerts, now):
    # dateEnd is midnight UTC of the last day. The source still lists last night's
    # shows, so only more than a whole day late is wrong.
    return [f'{c}, stored {time.strftime("%Y-%m-%d", time.gmtime(c.created))}'
            for c in concerts if c.created >= c.end + 2 * DAY and c.created > now - NEWLY_STORED]


def far_ahead(concerts, now):
    return [str(c) for c in concerts if c.start > now + FAR_AHEAD]


def ticket_link_problem(raw, event_url):
    """What is wrong with a stored ticketLinks value, or None. Links may be relative to the event page."""
    try:
        links = json.loads(raw)
    except ValueError:
        return 'not JSON'
    if not isinstance(links, list):
        return 'not a list'
    for link in links:
        href = link.get('url') if isinstance(link, dict) else link
        if not isinstance(href, str) or not href.strip():
            return f'no URL in {json.dumps(link)[:80]}'
        href = href.strip()
        try:
            url = urlsplit(href)
            checked = url.hostname or ''  # a browser takes spaces and brackets after the host
            if not url.scheme:  # only then: urljoin would lend a missing host from the event page
                checked, url = href, urlsplit(urljoin(event_url, href))
        except ValueError:
            url = None
        if (url is None or url.scheme not in ('http', 'https') or '.' not in (url.hostname or '')
                or any(ch.isspace() or ch in '<>"[]{}' for ch in checked)):
            return f'{href[:80]!r}'
    return None


def bad_ticket_links(concerts):
    checked = ((c, ticket_link_problem(c.ticket_links, c.url)) for c in concerts)
    return [f'{problem}: {c}' for c, problem in checked if problem]


def find_problems(db, now):
    """{check: [one line per finding]}, every check present."""
    concerts = load_concerts(db)
    upcoming = [c for c in concerts if c.end + DAY > now]
    logger.info(f'Checking {len(concerts)} concerts, {len(upcoming)} of them not over yet, '
                f'{sum(c.delisted for c in upcoming)} of those no longer listed by the source')
    return {
        'country codes that are not ISO 3166-1 alpha-2': bad_country_codes(db),
        'likely duplicates (same day, same city or venue, same headliner or one lineup inside the other)': likely_duplicates(upcoming),
        'cities without coordinates': no_coordinates(upcoming, now),
        'concerts without an artist': no_artist(db, upcoming),
        'concerts over before they were stored': over_before_stored(concerts, now),
        'concerts more than two years ahead': far_ahead(upcoming, now),
        'concerts with a broken ticket link': bad_ticket_links(upcoming),
    }


def main(argv=None):
    parser = argparse.ArgumentParser(description='Report concert records that look wrong. Changes nothing.')
    parser.add_argument('--examples', type=int, default=20, help='findings to list per check (default 20)')
    parser.add_argument('--db-path', help='SQLite file instead of DATABASE_URL (scratch runs)')
    args = parser.parse_args(argv)
    setup_logging()

    try:
        with get_engine(args.db_path).connect() as db:
            problems = find_problems(db, int(time.time()))
    except Exception as e:
        logger.error(f'Data sanity report failed: {e}', exc_info=True)
        job_result(error=describe(e))
        return 1

    for check, findings in problems.items():
        if not findings:
            continue
        logger.warning(f'{len(findings)} {check}')
        for line in findings[:args.examples]:
            logger.warning(f'  {line}')
        if len(findings) > args.examples:
            logger.warning(f'  ... and {len(findings) - args.examples} more')
    if any(problems.values()):
        # Without what a check's name says in brackets: there is room for it in the log only
        job_result(', '.join(f"{len(findings)} {check.split(' (')[0]}" for check, findings in problems.items() if findings))
        return EXIT_FINDINGS
    logger.info('Nothing looks wrong')
    job_result('nothing looks wrong')
    return 0


if __name__ == '__main__':
    sys.exit(run_job(main))
