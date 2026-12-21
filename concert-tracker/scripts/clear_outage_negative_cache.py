#!/usr/bin/env python3
"""
One-off: forget "not found" stamps that a provider outage may have written (#64).

Before #64 a failed lookup (MusicBrainz 503, a Fanart timeout, a broken
Nominatim reply) was stamped like a real "nothing found", so the row was not
asked again for 30 days. This clears those stamps so the next metadata run and
coordinate backfill ask again. A row that really has no match is stamped again
by that run; it costs one more lookup each.

Only stamps still inside their 30-day window matter (older ones have expired),
and only on rows that are still missing the thing that was looked up:

    mbid    Artist.mbidCheckedAt    where mbid IS NULL
    image   Artist.imageCheckedAt   where mbid is set and imageUrl IS NULL
    coords  CityMapping.coordsCheckedAt where latitude or longitude IS NULL

Dry run by default: prints how many rows each would clear. --apply clears them.
Run it by hand once, after the release with #64 is deployed and checked.

Usage:
    python clear_outage_negative_cache.py                    # counts only
    python clear_outage_negative_cache.py --apply
    python clear_outage_negative_cache.py --since 2026-12-18 --only mbid --apply

Exit codes: 0 done, 1 failed.
"""

import argparse
import sys
import time
from datetime import datetime, timezone

from dotenv import load_dotenv
from sqlalchemy import and_, or_
from sqlalchemy.orm import Session, sessionmaker

from database.config import get_engine
from database.models import Artist, CityMapping
from utils import get_logger, setup_logging

logger = get_logger(__name__)

WINDOW_SECONDS = 30 * 24 * 60 * 60  # the recheck window of all three stamps
KINDS = ('mbid', 'image', 'coords')


def _targets(since: int):
    """kind -> (model, stamp column, row filter)."""
    return {
        'mbid': (Artist, Artist.mbidCheckedAt, and_(
            Artist.mbidCheckedAt >= since,
            or_(Artist.mbid.is_(None), Artist.mbid == ''))),
        'image': (Artist, Artist.imageCheckedAt, and_(
            Artist.imageCheckedAt >= since,
            Artist.mbid.isnot(None), Artist.mbid != '',
            or_(Artist.imageUrl.is_(None), Artist.imageUrl == ''))),
        'coords': (CityMapping, CityMapping.coordsCheckedAt, and_(
            CityMapping.coordsCheckedAt >= since,
            or_(CityMapping.latitude.is_(None), CityMapping.longitude.is_(None)))),
    }


def clear_stamps(session: Session, since: int, kinds=KINDS, apply: bool = False) -> dict:
    """Count (and with apply, clear) the stamps of each kind. Returns kind -> rows."""
    counts = {}
    targets = _targets(since)
    for kind in kinds:
        model, column, where = targets[kind]
        query = session.query(model).filter(where)
        if apply:
            counts[kind] = query.update({column: None}, synchronize_session=False)
        else:
            counts[kind] = query.count()
    if apply:
        session.commit()
    return counts


def parse_since(value: str) -> int:
    day = datetime.strptime(value, '%Y-%m-%d').replace(tzinfo=timezone.utc)
    return int(day.timestamp())


def main(argv=None) -> int:
    load_dotenv()
    parser = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    parser.add_argument('--since', type=parse_since, default=None,
                        help='Clear stamps written on or after this UTC day (YYYY-MM-DD). '
                             'Default: 30 days ago, i.e. every stamp still in force.')
    parser.add_argument('--only', choices=KINDS, action='append',
                        help='Only this kind (repeatable). Default: all three.')
    parser.add_argument('--apply', action='store_true', help='Clear them (default: count only).')
    parser.add_argument('--db-path', default=None, help='SQLite path (tests); default DATABASE_URL.')
    parser.add_argument('--verbose', action='store_true')
    args = parser.parse_args(argv)
    setup_logging(verbose=args.verbose)

    since = args.since if args.since is not None else int(time.time()) - WINDOW_SECONDS
    kinds = tuple(args.only) if args.only else KINDS
    since_txt = time.strftime('%Y-%m-%d %H:%M UTC', time.gmtime(since))

    session = sessionmaker(bind=get_engine(args.db_path))()
    try:
        counts = clear_stamps(session, since, kinds, apply=args.apply)
    except Exception as e:
        session.rollback()
        logger.error(f'Clearing failed, nothing changed: {e}', exc_info=True)
        return 1
    finally:
        session.close()

    verb = 'Cleared' if args.apply else 'Would clear'
    for kind in kinds:
        logger.info(f'{verb} {counts[kind]} {kind} stamp(s) written since {since_txt}')
    if not args.apply:
        logger.info('Dry run: nothing changed. Re-run with --apply to clear them.')
    return 0


if __name__ == '__main__':
    sys.exit(main())
