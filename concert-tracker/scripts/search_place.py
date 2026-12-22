#!/usr/bin/env python3
"""
Find the places a name may mean: for the home city in the settings (#38).

Goes through the same Nominatim client, request clock and cooldown as the other
geocoding jobs, so a search never adds to a block that is already on.

Usage:
    python search_place.py --query "Lisbon"

Prints one line for the web app: PLACES_RESULT {"outcome": ..., "places": [...]}
    found      places = [{"name": "Lisbon, Portugal", "lat": 38.71, "lon": -9.14}, ...]
    not_found  Nominatim knows no such place
    paused     Nominatim is in cooldown; "until" = unix seconds
    failed     no answer this time
Exit code: 0 when Nominatim answered, 2 (EXIT_PARTIAL) for paused and failed.
"""

import argparse
import json
import os
import sys

# Resolve sibling packages (database/, utils/) regardless of cwd.
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from dotenv import load_dotenv
from sqlalchemy.orm import sessionmaker

from database.config import get_engine
from database.normalizers.city import CityNormalizer
from services.provider_guard import ProviderGuard
from utils import get_logger, setup_logging

logger = get_logger(__name__)
load_dotenv()

EXIT_PARTIAL = 2


def search(session, query: str) -> dict:
    guard = ProviderGuard('nominatim', session, label='Nominatim')
    if guard.blocked(wait=False):
        return {'outcome': 'paused', 'places': [], 'until': guard.until}
    result = CityNormalizer(session).search_places(query)
    guard.record(result, wait=False)  # someone is waiting for this one answer
    if result.found:
        return {'outcome': 'found', 'places': result.value}
    if result.not_found:
        return {'outcome': 'not_found', 'places': []}
    logger.warning(f"Place search failed: {result.detail}")
    if guard.until is not None:
        return {'outcome': 'paused', 'places': [], 'until': guard.until}
    return {'outcome': 'failed', 'places': []}


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Find the places a name may mean.")
    parser.add_argument('--query', required=True, help="What the user typed, e.g. 'Lisbon'.")
    parser.add_argument('--db-path', default=None, help="SQLite DB path. Omit to use DATABASE_URL.")
    args = parser.parse_args(argv)
    setup_logging(verbose=False)

    session = sessionmaker(bind=get_engine(args.db_path))()
    try:
        answer = search(session, args.query.strip())
    finally:
        session.close()
    print(f'PLACES_RESULT {json.dumps(answer)}', flush=True)
    return 0 if answer['outcome'] in ('found', 'not_found') else EXIT_PARTIAL


if __name__ == '__main__':
    sys.exit(main())
