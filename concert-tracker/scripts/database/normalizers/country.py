#!/usr/bin/env python3
"""
Helper functions for Country table operations
Used during migration and by parser to handle country lookups and creation
Country names resolve to ISO 3166-1 codes from bundled data (iso3166.json):
no network, and never a made-up code.
"""

import json
import os
import unicodedata
from datetime import datetime, timezone
from typing import Optional, Tuple
from database.models import Country
from utils import get_logger
from sqlalchemy.orm import Session

logger = get_logger(__name__)

# Extra aliases / preferred names on top of the bundled ISO data
COUNTRY_NAME_TO_CODE = {
    'Turkey': 'tr',
    'France': 'fr',
    'Germany': 'de',
    'United States': 'us',
    'United Kingdom': 'gb',
    'Spain': 'es',
    'Italy': 'it',
    'Netherlands': 'nl',
    'Belgium': 'be',
    'Switzerland': 'ch',
    'Austria': 'at',
    'Poland': 'pl',
    'Czech Republic': 'cz',
    'Sweden': 'se',
    'Norway': 'no',
    'Denmark': 'dk',
    'Finland': 'fi',
    'Portugal': 'pt',
    'Greece': 'gr',
    'Hungary': 'hu',
    'Romania': 'ro',
    'Bulgaria': 'bg',
    'Croatia': 'hr',
    'Serbia': 'rs',
    'Slovenia': 'si',
    'Slovakia': 'sk',
    'Ireland': 'ie',
    'Luxembourg': 'lu',
    'Canada': 'ca',
    'Mexico': 'mx',
    'Brazil': 'br',
    'Argentina': 'ar',
    'Chile': 'cl',
    'Australia': 'au',
    'New Zealand': 'nz',
    'Japan': 'jp',
    'South Korea': 'kr',
    'China': 'cn',
    'India': 'in',
    'Russia': 'ru',
    'Ukraine': 'ua',
    'Israel': 'il',
    'South Africa': 'za',
    'Brunei': 'bn',
    'DR Congo': 'cd',
    'Micronesia': 'fm',
    'Palestine': 'ps',
    'Vatican City': 'va',
    'British Virgin Islands': 'vg',
    'U.S. Virgin Islands': 'vi',
    'Kosovo': 'xk',  # not in ISO 3166-1; the source and the crawler know it by this code
}


class UnknownCountryError(ValueError):
    """The name matches no ISO 3166-1 country or alias."""

    def __init__(self, name: str):
        super().__init__(f"unknown country '{name}'")
        self.country_name = name


def _fold(text: str) -> str:
    """Case- and accent-insensitive key: 'Türkiye' -> 'turkiye'."""
    decomposed = unicodedata.normalize('NFKD', text.strip())
    stripped = ''.join(c for c in decomposed if not unicodedata.combining(c))
    return ' '.join(stripped.casefold().split())


_INDEX = None  # (folded text -> code, code -> canonical name)


def _load_index():
    global _INDEX
    if _INDEX is not None:
        return _INDEX
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'iso3166.json')
    with open(path, encoding='utf-8') as f:
        rows = json.load(f)
    by_text, names = {}, {}
    for r in rows:
        code = r['alpha_2']
        names[code] = r.get('common_name') or r['name']
        for key in ('name', 'official_name', 'common_name', 'alpha_2', 'alpha_3'):
            if r.get(key):
                by_text.setdefault(_fold(r[key]), code)
    for alias, code in COUNTRY_NAME_TO_CODE.items():
        by_text[_fold(alias)] = code
        names[code] = alias  # keep the names already in use ("Turkey", "Czech Republic")
        by_text.setdefault(code, code)
    _INDEX = (by_text, names)
    return _INDEX


def lookup_country_by_name(country_name: str) -> Optional[Tuple[str, str]]:
    """Resolve a name, official name, alpha-2 or alpha-3 to (canonical name, code); None if unknown."""
    if not country_name or not country_name.strip():
        return None
    by_text, names = _load_index()
    code = by_text.get(_fold(country_name))
    return (names[code], code) if code else None


def lookup_country_by_code(country_code: str) -> Optional[Tuple[str, str]]:
    """Resolve an alpha-2 or alpha-3 code to (canonical name, code); None if unknown."""
    if not country_code or len(country_code.strip()) not in (2, 3):
        return None
    return lookup_country_by_name(country_code)


def resolve_country_info(country_name: str) -> Tuple[str, str]:
    """Resolve a country name to (canonical name, ISO alpha-2 code).

    Raises UnknownCountryError when nothing matches.
    """
    result = lookup_country_by_name(country_name)
    if not result:
        raise UnknownCountryError(country_name)
    return result


def find_country(session: Session, country_name: str) -> Optional[Country]:
    """
    The stored Country of a name, alias or ISO code; None if it isn't stored yet.

    Order: existing row by exact name -> ISO resolution -> existing row with the
    resolved code (same country under another spelling).

    Returns None for an empty name too; raises UnknownCountryError for an unknown one.
    """
    if not country_name:
        return None

    country = session.query(Country).filter_by(name=country_name).first()
    if country:
        return country

    _, country_code = resolve_country_info(country_name)
    country = session.query(Country).filter_by(code=country_code).first()
    if country:
        logger.debug(f"'{country_name}' is {country.name} ({country.code})")
    return country


def get_or_create_country(session: Session, country_name: str, verbose: bool = False) -> Country:
    """
    find_country(), or a new row from the bundled ISO data (flushed; the caller commits).

    Returns None for an empty name; raises UnknownCountryError for an unknown one.
    """
    country = find_country(session, country_name)
    if country or not country_name:
        return country

    resolved_name, country_code = resolve_country_info(country_name)
    now = int(datetime.now(timezone.utc).timestamp())
    country = Country(name=resolved_name, code=country_code, createdAt=now, updatedAt=now)
    session.add(country)
    session.flush()
    logger.info(f"New country {country.id}: {country.name} ({country.code})")
    return country
