#!/usr/bin/env python3
"""
Backfill coordinates for city mappings stored offline by the async ingest.

The async per-page ingest (ingest_json.py, geocode=False) writes CityMapping rows
WITHOUT coordinates — fast, and crucially never rate-limited, because each page is
its own short-lived process and live geocoding there would reset the 1 req/s clock
and hammer Nominatim into 429s. This script fills those coordinates in a SINGLE,
properly-paced process: since it's the ONLY place that geocodes, Nominatim's
1 req/s policy is honored globally and the rate limit is never hit.

Properties:
  • Idempotent + resumable — only touches rows with NULL latitude, commits each as
    it goes, and can be re-run to pick up cities that didn't resolve last time.
  • Non-fatal — a city that can't be geocoded keeps null coordinates and is retried
    next pass (the map just can't pin it yet); one bad city never blocks the rest.
  • Self-exclusive — a lock (utils/job_lock.py) prevents two passes geocoding at
    once, so the worker can safely spawn it after every drain.
  • Coordinates only — no Overpass clustering here (that's the flakiest, most
    rate-limited call); this pass is pure Nominatim to keep it fast and polite.

Usage:
    python backfill_city_coords.py                      # up to --limit cities
    python backfill_city_coords.py --limit 500 --debug
    python backfill_city_coords.py --db-path /tmp/scratch.db
"""

import argparse
import os
import sys
import tempfile
import time
from typing import Optional

# Resolve sibling packages (database/, utils/) regardless of cwd.
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from dotenv import load_dotenv
from sqlalchemy import and_, or_, update
from sqlalchemy.orm import sessionmaker

from database.config import get_engine
from database.models import CityMapping, CityNormalized, Country
from database.normalizers.city import CityNormalizer
from services.provider_guard import ProviderGuard
from utils import get_logger, setup_logging
from utils.job_lock import release_lock, take_lock
from utils.job_result import describe, job_result, run_job

logger = get_logger(__name__)
load_dotenv()

LOCK_PATH = os.path.join(tempfile.gettempdir(), 'concert-tracker-coord-backfill.lock')
EXIT_FAILED = 1        # the pass failed, or some of its writes did (a later pass looks those cities up again)
EXIT_PARTIAL = 2       # Nominatim failed for some cities (not stamped; a later pass retries them)
EXIT_BUSY = 3          # another pass holds the lock (nothing done)
EXIT_MORE_REMAIN = 10  # "I hit --limit; run me again to drain the rest"

# How long to wait before re-geocoding a city Nominatim returned NO match for.
# Without this, every backfill pass re-queries the same unresolvable cities forever
# (mirror of fetch_metadata's MBID/image recheck throttles). Only CLEAN "no match"
# misses are stamped — rate-limited misses stay immediately retryable.
COORDS_RECHECK_SECONDS = 30 * 24 * 60 * 60  # 30 days


def pending_coords_filter(now: int):
    """SQLAlchemy filter for city mappings still worth geocoding: missing latitude
    and not already checked-with-no-result within the recheck window."""
    cutoff = now - COORDS_RECHECK_SECONDS
    return and_(
        CityMapping.latitude.is_(None),
        or_(CityMapping.coordsCheckedAt.is_(None), CityMapping.coordsCheckedAt < cutoff),
    )


def store(session, mapping_id: int, normalized_id: int, what: str, **values) -> Optional[bool]:
    """Write what came of one mapping's lookup. True if it was written, None if that failed.

    Only if it is still the city that was looked up, without coordinates: another job
    may have changed either meanwhile. A transaction of its own, with nothing read in
    it: MariaDB refuses an UPDATE of a row that changed after the first read (error 1020).
    """
    try:
        written = session.execute(
            update(CityMapping)
            .where(CityMapping.id == mapping_id, CityMapping.cityNormalizedId == normalized_id,
                   CityMapping.latitude.is_(None))
            .values(**values)
            .execution_options(synchronize_session=False)
        ).rowcount == 1
        session.commit()
    except Exception as e:
        session.rollback()
        logger.error(f"Could not save {what}; it is looked up again on the next pass: {e}")
        return None
    if not written:
        logger.info(f"Mapping {mapping_id} was changed by another job meanwhile: {what} not saved")
    return written


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Backfill coordinates for offline city mappings.")
    parser.add_argument('--limit', type=int, default=300,
                        help="Max cities to geocode this run (default 300; ~1.1s each).")
    parser.add_argument('--db-path', default=None,
                        help="SQLite DB path. Omit to use DATABASE_URL (MySQL).")
    parser.add_argument('--debug', action='store_true', help="Verbose logging.")
    args = parser.parse_args(argv)

    setup_logging(verbose=args.debug)

    lock_fd = take_lock(LOCK_PATH)
    if lock_fd is None:
        logger.info("Another coordinate backfill is already running — exiting.")
        job_result(error='not done: another run was at work')
        return EXIT_BUSY

    session = None
    try:
        engine = get_engine(args.db_path)
        Session = sessionmaker(bind=engine)
        session = Session()

        # Rows missing coordinates that we haven't already failed to resolve within
        # the recheck window. Oldest first → fair, deterministic progress.
        now = int(time.time())
        pending = (
            session.query(CityMapping.id, CityMapping.originalCity, CityMapping.cityNormalizedId,
                          CityNormalized.normalizedCity, Country.name)
            .outerjoin(CityNormalized, CityNormalized.id == CityMapping.cityNormalizedId)
            .outerjoin(Country, Country.id == CityNormalized.countryId)
            .filter(pending_coords_filter(now))
            .order_by(CityMapping.id.asc())
            .limit(args.limit)
            .all()
        )
        session.commit()  # no transaction stays open while Nominatim is asked: see store()

        if not pending:
            logger.info("No city mappings need coordinates — nothing to backfill.")
            job_result('every city had been looked up')
            return 0

        logger.info(f"Backfilling coordinates for up to {len(pending)} city mapping(s)...")

        # One normalizer instance → one rate-limit clock for the whole run (~1 req/s).
        normalizer = CityNormalizer(session, verbose=args.debug)

        filled = 0
        missed = 0
        examined = 0
        failed_writes = 0
        guard = ProviderGuard('nominatim', session, label='Nominatim')
        for mapping_id, original_city, normalized_id, normalized_city, country_name in pending:
            if guard.blocked():
                # Down, rate-limiting us, or in cooldown: stop, nothing stamped.
                # The rest resumes on a later pass once the cooldown is over.
                guard.skip(len(pending) - examined)
                break
            examined += 1
            if not normalized_city or not country_name:
                logger.warning(
                    f"Mapping id={mapping_id} ('{original_city}') has no normalized city/country — skipping"
                )
                missed += 1
                # Structurally un-geocodable (no city/country to query). Stamp so we
                # don't re-examine it every pass; the recheck window still lets it
                # retry later in case the normalized relation gets repaired.
                failed_writes += store(session, mapping_id, normalized_id, f"that mapping {mapping_id} was checked",
                                       coordsCheckedAt=int(time.time())) is None
                continue

            result = normalizer.geocode_result(normalized_city, country_name)
            guard.record(result)
            if result.found:
                metadata = result.value
                written = store(session, mapping_id, normalized_id, f"the coordinates of '{normalized_city}, {country_name}'",
                                latitude=metadata['lat'], longitude=metadata['lon'], source='geocoded',
                                updatedAt=int(time.time()))
                failed_writes += written is None
                if written:
                    filled += 1
                    logger.info(f"✓ {normalized_city}, {country_name} → ({metadata['lat']:.4f}, {metadata['lon']:.4f})")
                else:
                    missed += 1
            elif result.not_found:
                missed += 1
                # A real "no match": stamp so we don't re-geocode this city every
                # pass; retried only after COORDS_RECHECK_SECONDS.
                failed_writes += store(session, mapping_id, normalized_id, f"that mapping {mapping_id} was checked",
                                       coordsCheckedAt=int(time.time())) is None
            else:
                missed += 1  # failed lookup: not stamped, immediately retryable

        logger.info(
            f"Backfill done: {filled} filled, {missed} still missing (retried next pass), "
            f"of {examined} examined."
        )

        # A failed write or lookup (or a skipped one) is never "more remain": the
        # caller must not hot-loop against a database or a provider that is failing.
        guard.log_summary()
        did = f"{filled} of {len(pending)} cities got coordinates"
        if failed_writes:
            logger.error(f"{failed_writes} answer(s) could not be saved")
            job_result(did, '. '.join(filter(None, [f"{failed_writes} answer(s) could not be saved", guard.problem()])))
            return EXIT_FAILED
        if guard.had_problems:
            job_result(did, guard.problem())
            return EXIT_PARTIAL
        # Best-effort "fill ALL": if we stopped only because we hit --limit and rows
        # still need coordinates, signal the caller to run another pass so the
        # whole backlog drains over bounded, resumable chunks.
        if examined >= args.limit:
            remaining = session.query(CityMapping).filter(pending_coords_filter(now)).count()
            if remaining > 0:
                logger.info(f"{remaining} city mapping(s) still need coordinates — requesting another pass.")
                job_result(f"{did}; {remaining} more are next")
                return EXIT_MORE_REMAIN
        job_result(did)
        return 0
    except Exception as e:
        logger.error(f"Coordinate backfill failed: {e}", exc_info=True)
        job_result(error=describe(e))
        return EXIT_FAILED
    finally:
        if session is not None:
            try:
                session.close()
            except Exception:
                pass
        release_lock(lock_fd)


if __name__ == '__main__':
    sys.exit(run_job(main))
