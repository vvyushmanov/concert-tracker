"""
A city as the source spells it → CityMapping → CityNormalized, one per city and country.

A new city is stored without coordinates: the web app looks them up once the crawl is over
(lib/cityCoords.ts), so that no page waits for a geocoder.

The caller owns the transaction: nothing here commits or rolls back.
"""

from typing import Optional

from sqlalchemy.orm import Session

from database.models import CityMapping, CityNormalized
from database.normalizers.city_text import normalize_city_text
from database.normalizers.country import find_country, get_or_create_country


class CityNormalizer:
    """Finds the mapping of a city, or stores a new one."""

    def __init__(self, db_session: Session, verbose: bool = False):
        self.db = db_session
        self.verbose = verbose

    def get_or_create_mapping(self, city: str, country: str) -> Optional[CityMapping]:
        """The mapping of a city as the source spells it, stored if it is new.

        Returns None without a city or country; raises UnknownCountryError.
        """
        if not city or not country:
            return None
        return self._find_mapping(city, country) or self._store_mapping(city, country)

    def _find_mapping(self, city: str, country: str) -> Optional[CityMapping]:
        """The stored mapping of exactly this spelling (diacritics count), or None."""
        country_obj = find_country(self.db, country)
        if not country_obj:
            return None
        return self.db.query(CityMapping).filter(
            CityMapping.originalCity == city,
            CityMapping.countryId == country_obj.id
        ).first()

    def _store_mapping(self, city: str, country: str) -> CityMapping:
        """Add the mapping of a city that has none, with its country and normalized city."""
        country_id = get_or_create_country(self.db, country, verbose=self.verbose).id
        mapping = CityMapping(
            originalCity=city,
            countryId=country_id,
            cityNormalizedId=self._get_or_create_city_normalized(normalize_city_text(city), country_id).id,
            source='text_normalized',
        )
        self.db.add(mapping)
        self.db.flush()
        return mapping

    def _get_or_create_city_normalized(self, normalized_city: str, country_id: int) -> CityNormalized:
        """The CityNormalized row of a name, added if it is new. A concurrent insert of
        the same one is the caller's to retry (database/transaction.py)."""
        city_normalized = self.db.query(CityNormalized).filter(
            CityNormalized.normalizedCity == normalized_city,
            CityNormalized.countryId == country_id
        ).first()
        if city_normalized is None:
            city_normalized = CityNormalized(normalizedCity=normalized_city, countryId=country_id)
            self.db.add(city_normalized)
            self.db.flush()
        return city_normalized
