#!/usr/bin/env python3
"""
Helper script to add/update countries via API
Used by /api/settings/countries endpoint
"""

import sys
import json
from datetime import datetime, timezone
from sqlalchemy.orm import sessionmaker
from database.config import get_engine
from database.models import Country
from database.normalizers.country import UnknownCountryError, get_or_create_country, lookup_country_by_code
from utils import get_logger, setup_logging

logger = get_logger(__name__)
setup_logging()

def add_or_update_country(input_value: str, active: bool = True, create_only: bool = False) -> dict:
    """
    Add or update a country by name or code

    Args:
        input_value: Country name or code
        active: Global active status (default: True)
        create_only: Apply `active` only to a country this call creates; an
            existing one is returned unchanged. A user adding a country to their
            own list must not switch it off (or on) for everyone.

    Returns:
        Dict with success status and country info
    """
    session = None
    try:
        engine = get_engine()
        Session = sessionmaker(bind=engine)
        session = Session()
        known_ids = {cid for (cid,) in session.query(Country.id).all()}

        def set_active(country) -> None:
            if create_only and country.id in known_ids:
                return
            country.active = active
            country.updatedAt = int(datetime.now(timezone.utc).timestamp())

        # Determine if input is a country code (2 chars) or country name
        input_clean = input_value.strip()

        if len(input_clean) <= 2 and input_clean.isalpha():
            # Looks like a country code
            country_code = input_clean.lower()

            # Try to find existing country by code
            existing_country = session.query(Country).filter_by(code=country_code).first()

            if existing_country:
                # Country already exists - update active status
                set_active(existing_country)
                session.commit()

                return {
                    'success': True,
                    'country': {
                        'id': existing_country.id,
                        'name': existing_country.name,
                        'code': existing_country.code,
                        'active': existing_country.active
                    },
                    'message': f'Country {existing_country.name} ({existing_country.code}) already exists'
                }
            else:
                # Try to resolve country name from code using API
                api_result = lookup_country_by_code(country_code)
                if api_result:
                    country_name, resolved_code = api_result
                    # Create new country
                    country = get_or_create_country(session, country_name, verbose=False)
                    set_active(country)
                    session.commit()

                    return {
                        'success': True,
                        'country': {
                            'id': country.id,
                            'name': country.name,
                            'code': country.code,
                            'active': country.active
                        },
                        'message': f'Added {country.name} ({country.code})'
                    }
                else:
                    return {
                        'success': False,
                        'error': f'Could not resolve country code: {country_code}'
                    }
        else:
            # Treat as country name
            country_name = input_clean

            # Try to find existing country by name
            existing_country = session.query(Country).filter_by(name=country_name).first()

            if existing_country:
                # Country already exists - update active status
                set_active(existing_country)
                session.commit()

                return {
                    'success': True,
                    'country': {
                        'id': existing_country.id,
                        'name': existing_country.name,
                        'code': existing_country.code,
                        'active': existing_country.active
                    },
                    'message': f'Country {existing_country.name} ({existing_country.code}) already exists'
                }
            else:
                # Create new country using country_helper
                country = get_or_create_country(session, country_name, verbose=False)
                set_active(country)
                session.commit()

                return {
                    'success': True,
                    'country': {
                        'id': country.id,
                        'name': country.name,
                        'code': country.code,
                        'active': country.active
                    },
                    'message': f'Added {country.name} ({country.code})'
                }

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
    # <input> [active] [--create-only]. The input comes from a user, so it is
    # never read as a flag; the flag counts anywhere after it.
    input_and_rest = sys.argv[1:]
    rest = input_and_rest[1:]
    create_only = '--create-only' in rest
    args = input_and_rest[:1] + [a for a in rest if a != '--create-only']
    if not args or len(args) > 2:
        # Output clean JSON for API consumption (no logger formatting)
        print(json.dumps({
            'success': False,
            'error': 'Usage: python add_country.py <country_name_or_code> [active] [--create-only]'
        }))
        sys.exit(1)

    input_value = args[0]

    # Parse active parameter (default: True)
    active = True
    if len(args) >= 2:
        active_str = args[1].lower()
        active = active_str in ('true', '1', 'yes', 'on')

    result = add_or_update_country(input_value, active, create_only)
    # Output clean JSON for API consumption (no logger formatting)
    print(json.dumps(result))

    sys.exit(0 if result['success'] else 1)

if __name__ == '__main__':
    main()
