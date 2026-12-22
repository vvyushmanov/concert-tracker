#!/usr/bin/env python3
"""
Helper script to add/update countries via API
Used by /api/settings/countries endpoint
"""

import argparse
import json
import sys
from datetime import datetime, timezone
from typing import Optional
from sqlalchemy.orm import sessionmaker
from database.config import get_engine
from database.models import UserActiveCountry
from database.normalizers.country import UnknownCountryError, find_country, get_or_create_country
from database.transaction import run_in_transaction
from utils import get_logger, setup_logging

logger = get_logger(__name__)
setup_logging()

def add_or_update_country(input_value: str, active: bool = True, create_only: bool = False,
                          user_id: Optional[int] = None) -> dict:
    """
    Add or update a country by name or code

    Args:
        input_value: Country name or code
        active: Global active status (default: True)
        create_only: Apply `active` only to a country this call creates; an
            existing one is returned unchanged. A user adding a country to their
            own list must not switch it off (or on) for everyone.
        user_id: Also put the country on this user's list, in the same transaction:
            there is never a new country that nobody has because the second step failed.

    Returns:
        Dict with success status and country info
    """
    session = None
    try:
        session = sessionmaker(bind=get_engine())()

        def work() -> dict:
            country = find_country(session, input_value.strip())
            created = country is None
            if created:
                country = get_or_create_country(session, input_value.strip())
            if created or not create_only:
                country.active = active
                country.updatedAt = int(datetime.now(timezone.utc).timestamp())
            if user_id is not None and not session.query(UserActiveCountry).filter_by(
                    userId=user_id, countryId=country.id).first():
                session.add(UserActiveCountry(userId=user_id, countryId=country.id))
            return {
                'success': True,
                'country': {'id': country.id, 'name': country.name, 'code': country.code, 'active': country.active},
                'message': f'Added {country.name} ({country.code})' if created
                           else f'Country {country.name} ({country.code}) already exists'
            }

        return run_in_transaction(session, work)
    except UnknownCountryError as e:
        return {'success': False, 'error': str(e)}
    except Exception as e:
        return {
            'success': False,
            'error': f'Database error: {str(e)}'
        }
    finally:
        if session:
            session.close()

def main():
    """Main function for command line usage"""
    # <input> [active] [--create-only] [--user-id N]. The input comes from a user, so
    # it is never read as a flag; the flags count anywhere after it.
    usage = 'Usage: python add_country.py <country_name_or_code> [active] [--create-only] [--user-id N]'
    parser = argparse.ArgumentParser(add_help=False, exit_on_error=False)
    parser.add_argument('active', nargs='?', default='true')
    parser.add_argument('--create-only', action='store_true')
    parser.add_argument('--user-id', type=int)
    try:
        if len(sys.argv) < 2:
            raise ValueError('no country')
        args, unknown = parser.parse_known_args(sys.argv[2:])
        if unknown:
            raise ValueError(f'unknown arguments: {unknown}')
    except (argparse.ArgumentError, ValueError):
        # Output clean JSON for API consumption (no logger formatting)
        print(json.dumps({'success': False, 'error': usage}))
        sys.exit(1)

    result = add_or_update_country(sys.argv[1], args.active.lower() in ('true', '1', 'yes', 'on'),
                                   args.create_only or args.user_id is not None, args.user_id)
    # Output clean JSON for API consumption (no logger formatting)
    print(json.dumps(result))

    sys.exit(0 if result['success'] else 1)

if __name__ == '__main__':
    main()
