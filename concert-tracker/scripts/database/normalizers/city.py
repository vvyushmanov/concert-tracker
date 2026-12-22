"""
City normalization module for concert tracker.

Handles text normalization, manual mappings, and geocoding.

This module coordinates:
- Text normalization (via CityTextNormalizer)
- Manual mapping lookups (database)
- Geocoding (via Nominatim API)
- Smart clustering (via Overpass API)
- Database persistence

The caller owns the transaction: nothing here commits or rolls back. A caller that
geocodes calls look_up() first, before the transaction that stores the city.
"""

import re
import time
from typing import Callable, List, Optional, Tuple, Dict, TYPE_CHECKING
from sqlalchemy.orm import Session
from database.models import CityMapping, CityNormalized
from database.normalizers.country import UnknownCountryError, find_country, get_or_create_country
from services.city_text_normalizer import CityTextNormalizer
from services.http_client import HTTPClient
from services.provider_result import (
    LookupResult, Outcome, call_with_retries, found, not_found, retryable,
)
from utils import get_logger
from utils.geo_distance import haversine_distance
from utils.shared_clock import wait_turn
from utils.user_agent import HEADERS

if TYPE_CHECKING:
    from services.proxy import ProxyManager

logger = get_logger(__name__)


def _place_metadata(result: Dict) -> Dict:
    """lat/lon and clustering hints of one Nominatim place; ValueError if malformed."""
    if not isinstance(result, dict) or 'lat' not in result or 'lon' not in result:
        raise ValueError('place without lat/lon')
    lat, lon = float(result['lat']), float(result['lon'])
    if not (-90 <= lat <= 90 and -180 <= lon <= 180):
        raise ValueError(f'coordinates out of range: {lat}, {lon}')
    # `.get(k) or {}`: Nominatim sometimes sends "address": null.
    address = result.get('address') or {}
    extratags = result.get('extratags') or {}
    try:
        population = int(extratags.get('population', '0'))
    except (ValueError, TypeError):
        population = 0
    try:
        importance = float(result.get('importance', 0) or 0)
    except (ValueError, TypeError):
        importance = 0.0
    return {
        'lat': lat,
        'lon': lon,
        'municipality': address.get('municipality') or address.get('city'),
        'population': population,
        'importance': importance,
    }


def _place_option(place: Dict) -> Dict:
    """A place to choose from: {name, lat, lon, county}; ValueError if malformed."""
    meta = _place_metadata(place)
    address = place.get('address') or {}
    name = place.get('name') or str(place.get('display_name') or '').split(',')[0].strip()
    if not name:
        raise ValueError('place without a name')
    # The state tells apart cities of the same name; skip it when it repeats the city.
    parts = [name]
    for part in (address.get('state'), address.get('country')):
        if part and part not in parts:
            parts.append(part)
    return {'name': ', '.join(parts), 'lat': round(meta['lat'], 5), 'lon': round(meta['lon'], 5),
            'county': address.get('county')}


# One Nominatim breaker per process and database: a guard per CityNormalizer would
# not see three failures in a row across several of them.
_INLINE_GUARDS: Dict[object, 'ProviderGuard'] = {}


def _inline_nominatim_guard(db: Optional[Session]) -> 'ProviderGuard':
    from services.provider_guard import ProviderGuard
    key = id(db.get_bind()) if db is not None else None
    if key not in _INLINE_GUARDS:
        _INLINE_GUARDS[key] = ProviderGuard('nominatim', db, label='Nominatim')
    return _INLINE_GUARDS[key]


class CityNormalizer:
    """
    Normalizes city names using hybrid approach.

    Strategy:
    1. Check manual mapping table (database)
    2. Apply text normalization (via CityTextNormalizer)
    3. Use geocoding for unknown cities (with caching)
    4. Smart clustering to nearby larger cities

    The normalizer coordinates between text normalization services,
    geocoding APIs, and database operations to provide consistent
    city name normalization.
    """

    # Configuration
    GEOCODING_ENABLED = True
    GEOCODING_PROVIDER = 'nominatim'
    RATE_LIMIT = 1.1  # requests per second
    TIMEOUT = 30  # seconds (increased from 10s - APIs can be slow during peak loads)
    CLUSTER_RADIUS_KM = 35  # cities within this radius are considered same metro area
    MIN_MAJOR_CITY_POPULATION = 400000  # cities above this population won't be clustered

    def __init__(self, db_session: Session, proxy_manager: Optional['ProxyManager'] = None, verbose: bool = False,
                 geocode: bool = True):
        """
        Initialize normalizer with database session and services.

        Args:
            db_session: SQLAlchemy session for database operations
            proxy_manager: Optional ProxyManager for proxy rotation
            verbose: Enable verbose logging for debugging
            geocode: When False, a new city never calls the external geocoding /
                clustering APIs — it stores a text-normalized mapping (no coords)
                only. Used by the async per-page ingest path so the write side
                makes ZERO rate-limited external calls (each per-page run is its own
                process, which would otherwise reset the 1 req/s clock and hammer
                Nominatim/Overpass). Coordinates are filled later by the dedicated
                single-process backfill (backfill_city_coords.py). Defaults True so
                the long-lived parse_concerts.py path is unchanged.
        """
        self.db = db_session
        self.geocode_enabled = geocode
        self.last_overpass_time = 0
        # Set by _geocode_city() when its LAST call failed due to rate limiting (429
        # / no response), distinct from a clean "no match". Lets a batch caller (the
        # coordinate backfill) detect a block and stop early instead of hammering.
        self._last_was_rate_limited = False
        self._nominatim_guard = None  # created on the first inline geocode
        self._looking_up = False  # inside look_up(): the transaction is ours to end
        self._geocode_cache = {}  # "city|country" -> (name, lat, lon), or None: the lookup failed
        self.verbose = verbose

        # Initialize text normalizer service
        self._text_normalizer = CityTextNormalizer()

        # Initialize HTTP client for API requests (no FlareSolverr for geocoding APIs)
        self.http_client = HTTPClient(
            timeout=self.TIMEOUT,
            proxy_manager=proxy_manager,
            use_flaresolverr=False  # Never use FlareSolverr for geocoding APIs
        )
        
    def look_up(self, city: str, country: str) -> None:
        """Ask the geocoder about a city that isn't stored yet; writes nothing.

        For before the transaction that calls get_or_create_mapping(): the answer is
        remembered, so no row stays locked while Nominatim and Overpass take their time.
        Its own reads end before each request too: a migration would wait for them (#130).
        """
        if not (self.geocode_enabled and city and country):
            return
        self._looking_up = True
        try:
            if self._find_mapping(city, country) is None:
                self._resolve(city, country)
        except UnknownCountryError:
            pass  # get_or_create_mapping() says so
        finally:
            self._looking_up = False

    def _before_request(self) -> None:
        if self._looking_up:
            self.db.commit()

    def preview(self, city: str, country: str) -> str:
        """The normalized name the city has, or would get; writes nothing."""
        mapping = self._find_mapping(city, country)
        return mapping.city_normalized.normalizedCity if mapping else self._resolve(city, country)[0]

    def get_or_create_mapping(self, city: str, country: str) -> Optional[CityMapping]:
        """The mapping of a city as the source spells it, stored if it is new.

        Order: the stored mapping (a manual one is one of them), the geocoder with
        clustering to a bigger city nearby, and last the text-normalized name without
        coordinates. The last one saves the concert of a town no geocoder finds, or that
        came in while the geocoder was down; backfill_city_coords.py adds what it can.

        Returns None without a city or country; raises UnknownCountryError.
        """
        if not city or not country:
            return None
        return self._find_mapping(city, country) or self._store_mapping(city, country, *self._resolve(city, country))

    def _resolve(self, city: str, country: str) -> Tuple[str, Optional[float], Optional[float], str]:
        """(normalized name, latitude, longitude, source) of a city without a mapping."""
        text = self._text_normalizer.normalize(city)
        if self.geocode_enabled:
            # Keyed by the ORIGINAL name: "Düsseldorf" and "Dusseldorf" are two cities here
            key = f"{city}|{country}"
            if key not in self._geocode_cache:
                self._geocode_cache[key] = self._geocode_and_cluster(country, text)
            place = self._geocode_cache[key]
            if place:
                logger.debug(f"Geocoding result: '{city}' -> '{place[0]}'")
                return (*place, 'geocoded')
        logger.debug(f"No coordinates for '{city}': the text-normalized name '{text}'")
        return text, None, None, 'text_normalized'

    def _find_mapping(self, city: str, country: str) -> Optional[CityMapping]:
        """The stored mapping of exactly this spelling (diacritics count), or None."""
        country_obj = find_country(self.db, country)
        if not country_obj:
            return None
        return self.db.query(CityMapping).filter(
            CityMapping.originalCity == city,
            CityMapping.countryId == country_obj.id
        ).first()

    # Text normalization delegated to CityTextNormalizer service
    # See services/city_text_normalizer.py
    
    def _geocode_and_cluster(self, country: str, normalized_text: str) -> Optional[Tuple[str, float, float]]:
        """Geocode city and check for nearby cities to cluster

        Args:
            country: Country name
            normalized_text: Text-normalized city name (for API requests)

        Returns:
            (city or cluster name, latitude, longitude), None if it wasn't geocoded
        """
        # Get coordinates and metadata for the city
        metadata = self._geocode_city(normalized_text, country)
        if not metadata:
            logger.debug(f"Could not geocode '{normalized_text}', skipping clustering")
            return None

        lat, lon = metadata['lat'], metadata['lon']
        municipality = metadata.get('municipality')
        current_population = metadata.get('population', 0)

        logger.debug(f"City coordinates: ({lat}, {lon})")
        if current_population > 0:
            logger.debug(f"City population: {current_population:,}")
        
        # Check if this is a major city (should not be clustered to distant cities)
        if current_population >= self.MIN_MAJOR_CITY_POPULATION:
            logger.debug(f"City is major (pop >= {self.MIN_MAJOR_CITY_POPULATION:,}), checking for exact match in DB")

            # For major cities, still check if there's an existing city at the SAME location
            # This handles alternative names (e.g., "Athina" vs "Athens")
            exact_match = self._find_exact_location_match(lat, lon, country)
            if exact_match:
                logger.debug(f"Found existing city at same location: '{exact_match}'")
                return exact_match, lat, lon

            # No exact match, use normalized text
            logger.debug(f"No existing city at this location, using: '{normalized_text}'")
            return normalized_text, lat, lon
        
        # SMART CLUSTERING FALLBACK CHAIN (Option C):
        # 1. Check if there's a nearby city in database (prioritize existing knowledge)
        cluster_center = self._find_cluster_center(lat, lon, country, metadata)
        if cluster_center:
            logger.debug(f"Found cluster center in database: '{cluster_center}'")
            return cluster_center, lat, lon

        # 2. Use Overpass API to find largest nearby city
        self._before_request()
        largest_nearby = self._find_largest_nearby_city_overpass(lat, lon, country)
        if largest_nearby:
            # Text-normalize the Overpass result
            nearby_normalized = self._text_normalizer.normalize(largest_nearby['name'])

            # If it's the same city (distance <= 1 km), use it directly
            # This prevents falling through to municipality fallback
            if largest_nearby['distance'] <= 1.0:
                logger.debug(f"Overpass confirmed same city: '{nearby_normalized}'")
                return nearby_normalized, largest_nearby['lat'], largest_nearby['lon']

            # Only cluster to a different city if distance > 1 km
            if nearby_normalized != normalized_text:
                logger.debug(f"Using Overpass result: '{normalized_text}' → '{nearby_normalized}'")
                return nearby_normalized, largest_nearby['lat'], largest_nearby['lon']

        # 3. Use municipality field as fallback if available and different from current city
        if municipality:
            # Text-normalize the municipality name
            municipality_normalized = self._text_normalizer.normalize(municipality)
            if municipality_normalized != normalized_text:
                logger.debug(f"Using municipality (no nearby cities found): '{normalized_text}' → '{municipality_normalized}'")
                return municipality_normalized, lat, lon

        # 4. No clustering needed - this is a standalone city
        logger.debug(f"No nearby city found within {self.CLUSTER_RADIUS_KM} km, '{normalized_text}' is standalone")
        return normalized_text, lat, lon
    
    def _geocode_city(self, city: str, country: str) -> Optional[Dict]:
        """Coordinates and metadata for a city, or None (see geocode_result()).

        Sets self._last_was_rate_limited when the call failed for a transient
        reason (429, 5xx, timeout, malformed reply), as opposed to a real "no match".
        """
        # The inline path (a scan making new city mappings) honours the shared
        # Nominatim cooldown like the backfill does; a skipped city keeps no
        # coordinates and the backfill fills it later.
        self._before_request()
        if self._nominatim_guard is None:
            self._nominatim_guard = _inline_nominatim_guard(self.db)
        if self._nominatim_guard.blocked():
            self._nominatim_guard.skip()
            self._last_was_rate_limited = True
            return None
        result = self.geocode_result(city, country)
        self._nominatim_guard.record(result)
        self._last_was_rate_limited = result.outcome is Outcome.RETRYABLE
        return result.value if result.found else None

    def _query_nominatim(self, label: str, params: Dict, parse: Callable[[List], LookupResult],
                         attempts: int = 3) -> LookupResult:
        """One Nominatim search, at its rate limit and with retries.

        parse() gets the list of places; a ValueError, TypeError, KeyError or
        AttributeError from it means a malformed reply (RETRYABLE).
        """
        url = 'https://nominatim.openstreetmap.org/search'

        def attempt() -> LookupResult:
            # Rate limiting (every attempt, retries included), shared with other
            # processes: a user may look up a place while the backfill runs.
            wait_turn('nominatim', self.RATE_LIMIT)
            logger.debug(f"Querying Nominatim: '{label}'")
            response = self.http_client.get(url, max_retries=1, headers=HEADERS, params=params)
            if response is None:
                return self.http_client.last_failure or retryable('no response')
            try:
                data = response.json()
                if not isinstance(data, list):
                    raise ValueError('not a list')
                return parse(data) if data else not_found('no match')
            except (ValueError, TypeError, KeyError, AttributeError) as e:
                return retryable(f'malformed reply: {e}', status=response.status_code)

        def on_retry(result, nxt, total, wait):
            logger.warning(f"Geocoding '{label}': {result.detail} - retrying in {wait:.0f}s ({nxt}/{total})")

        return call_with_retries(attempt, attempts=attempts, backoff=2.0, on_retry=on_retry)

    def geocode_result(self, city: str, country: str) -> LookupResult:
        """Look a city up on Nominatim.

        FOUND: value = dict with lat, lon, municipality, population, importance.
        NOT_FOUND: Nominatim answered with no match — the only result that may
        be stored as "no coordinates". RETRYABLE: 429, 5xx, timeout, connection
        error, or a reply that isn't a list of places with numeric lat/lon.
        """
        label = f'{city}, {country}'
        result = self._query_nominatim(
            label,
            {'q': label, 'format': 'json', 'limit': 1, 'addressdetails': 1, 'extratags': 1},
            lambda places: found(_place_metadata(places[0])),
        )
        if result.found:
            meta = result.value
            logger.debug(f"Found coordinates: {meta['lat']}, {meta['lon']}")
        elif result.not_found:
            logger.info(f"Nominatim has no match for '{label}' — no coordinates (will stay null)")
        else:
            logger.warning(f"Geocoding '{label}' failed: {result.detail} — coordinates stay null, retried later")
        return result

    def search_places(self, query: str, limit: int = 5) -> LookupResult:
        """Cities, towns and villages a person may mean by `query` (#38).

        FOUND: value = a list of {name, lat, lon}, the best match first, names in
        English ("Paris, Texas, United States"). One attempt only: someone is waiting
        for the answer, and they can press Search again.
        """
        def parse(places: List) -> LookupResult:
            options = [(_place_option(p), p.get('addresstype') in ('country', 'state', 'region', 'province'))
                       for p in places]
            # "settlement" goes from a state down to a suburb. New York is both a
            # state and a city, Quebec has Quebec City: only the city is offered.
            # A state stays when its country has no city among the matches: Tokyo
            # is a province only.
            with_city = {o['name'].split(', ')[-1] for o, area in options if not area}
            result: List[Dict] = []
            for item, area in options:
                if area and item['name'].split(', ')[-1] in with_city:
                    continue
                # Nominatim lists a city as a boundary and again as a point, or
                # with its wider area: equal names nearby are no choice to offer,
                # unless each is in a county of its own.
                if any(haversine_distance(item['lat'], item['lon'], r['lat'], r['lon'])
                       < (100 if r['name'] == item['name'] else 15)
                       and r['name'].split(',')[0] == item['name'].split(',')[0]
                       and not (item['county'] and r['county'] and item['county'] != r['county'])
                       for r in result):
                    continue
                result.append(item)
            # Two of a name in one state: the county tells them apart.
            names = [r['name'] for r in result]
            for r in result:
                county = r.pop('county')
                if county and names.count(r['name']) > 1:
                    city, _, rest = r['name'].partition(', ')
                    r['name'] = ', '.join(p for p in (city, county, rest) if p)
            return found(result[:limit])

        return self._query_nominatim(
            query,
            {'q': query, 'format': 'jsonv2', 'limit': limit * 2, 'addressdetails': 1,
             'featureType': 'settlement', 'accept-language': 'en'},
            parse, attempts=1,
        )

    def _find_exact_location_match(self, lat: float, lon: float, country: str, threshold_km: float = 1.0) -> Optional[str]:
        """Find if there's an existing city at the exact same location (within threshold)
        
        This handles alternative names for the same city (e.g., "Athina" vs "Athens")
        
        Args:
            lat: Latitude
            lon: Longitude
            country: Country name
            threshold_km: Maximum distance in km to consider "same location" (default 1 km)
            
        Returns:
            Name of existing city if found, None otherwise
        """
        # Get country object first
        country_obj = find_country(self.db, country)
        if not country_obj:
            return None
        
        # Find all cities in the same country that have coordinates
        existing_cities = self.db.query(CityMapping).filter(
            CityMapping.countryId == country_obj.id,
            CityMapping.latitude.isnot(None),
            CityMapping.longitude.isnot(None)
        ).all()

        logger.debug(f"Checking {len(existing_cities)} existing cities in {country}")

        # Find cities at the same location (within threshold)
        for existing in existing_cities:
            existing_coords = (existing.latitude, existing.longitude)
            distance = haversine_distance(
                lat, lon,
                existing_coords[0], existing_coords[1]
            )

            if distance <= threshold_km:
                normalized = existing.city_normalized.normalizedCity if existing.city_normalized else None
                logger.debug(f"Found existing city at same location: '{normalized}' ({distance:.3f} km away)")
                return normalized

        logger.debug(f"No existing city found within {threshold_km} km")
        return None
    
    def _find_cluster_center(self, lat: float, lon: float, country: str, current_metadata: Dict) -> Optional[str]:
        """Find if there's a larger/more important city nearby that should be the cluster center
        
        Args:
            lat: Latitude
            lon: Longitude
            country: Country name
            current_metadata: Metadata of current city (importance, population)
            
        Returns:
            Name of cluster center city if found, None otherwise
        """
        # Find all cities in the same country that have coordinates
        # Get country object first
        country_obj = find_country(self.db, country)
        if not country_obj:
            return None
        
        nearby_cities = self.db.query(CityMapping).filter(
            CityMapping.countryId == country_obj.id,
            CityMapping.latitude.isnot(None),
            CityMapping.longitude.isnot(None)
        ).all()

        logger.debug(f"Found {len(nearby_cities)} cities in {country} with coordinates")

        current_importance = current_metadata.get('importance', 0)
        current_population = current_metadata.get('population', 0)

        # Find nearby cities within cluster radius
        candidates = []
        for nearby in nearby_cities:
            nearby_coords = (nearby.latitude, nearby.longitude)
            distance = haversine_distance(
                lat, lon,
                nearby_coords[0], nearby_coords[1]
            )

            if distance <= self.CLUSTER_RADIUS_KM:
                # Get stored metadata for comparison (if available from extratags)
                # For now, we'll cluster to ANY nearby city that was seen first
                # In future, we could store importance/population in CityMapping
                normalized = nearby.city_normalized.normalizedCity if nearby.city_normalized else None
                if normalized:
                    candidates.append({
                        'name': normalized,
                        'distance': distance
                    })

                    logger.debug(f"Found nearby city: '{normalized}' at {distance:.2f} km")

        if candidates:
            # Cluster to the closest city
            # (In future: could prioritize by importance/population if stored in DB)
            closest = min(candidates, key=lambda x: x['distance'])
            logger.debug(f"Clustering to nearest city: '{closest['name']}' ({closest['distance']:.2f} km)")
            return closest['name']
        
        return None
    
    def _find_largest_nearby_city_overpass(self, lat: float, lon: float, country: str) -> Optional[Dict]:
        """Find the largest city within radius using Overpass API
        
        Args:
            lat: Latitude
            lon: Longitude
            country: Country name (for filtering)
            
        Returns:
            Dict with city name, population, lat, lon, or None
        """
        # Convert km to meters for Overpass API
        radius_m = self.CLUSTER_RADIUS_KM * 1000
        
        # Overpass QL query to find cities/towns within radius
        query = f"""
        [out:json][timeout:10];
        (
          node["place"~"city|town"]["name"](around:{radius_m},{lat},{lon});
          way["place"~"city|town"]["name"](around:{radius_m},{lat},{lon});
          relation["place"~"city|town"]["name"](around:{radius_m},{lat},{lon});
        );
        out tags center;
        """
        
        # Overpass clustering is a best-effort nicety (group a small town under its
        # nearest metro for the map). The public instance is frequently 429/504 and
        # rarely recovers within a few seconds, so retrying just hammers it and slows
        # the drain. One attempt: on failure we fall through to the municipality /
        # standalone fallback (which still stores a mapping — the concert is safe).
        max_retries = 1
        retry_delay = 2  # seconds

        for attempt in range(max_retries):
            # Rate limiting (apply to all attempts including retries)
            elapsed = time.time() - self.last_overpass_time
            if elapsed < self.RATE_LIMIT:
                logger.debug(f"Rate limiting: waiting {self.RATE_LIMIT - elapsed:.2f}s")
                time.sleep(self.RATE_LIMIT - elapsed)

            try:
                if attempt == 0:
                    logger.debug(f"Querying Overpass for cities within {self.CLUSTER_RADIUS_KM} km...")
                else:
                    logger.debug(f"Retry attempt {attempt + 1}/{max_retries}...")

                url = 'https://overpass-api.de/api/interpreter'

                # Use HTTPClient.post for POST requests (with proxy support and logging)
                response = self.http_client.post(
                    url,
                    max_retries=1,  # We handle retries in this method
                    headers=HEADERS,
                    data={'data': query}
                )
                self.last_overpass_time = time.time()

                if not response:
                    # HTTPClient returned None (failed after retries)
                    logger.debug(f"Request failed (HTTPClient returned None)")
                    if attempt < max_retries - 1:
                        wait_time = retry_delay * (2 ** attempt)
                        logger.debug(f"Retrying in {wait_time}s...")
                        time.sleep(wait_time)
                        continue
                    return None

                if response.status_code != 200:
                    logger.debug(f"API error: status {response.status_code}")

                    # Retry on server errors (5xx) or rate limiting (429)
                    if response.status_code >= 500 or response.status_code == 429:
                        if attempt < max_retries - 1:
                            wait_time = retry_delay * (2 ** attempt)  # Exponential backoff
                            logger.debug(f"Retrying in {wait_time}s...")
                            time.sleep(wait_time)
                            continue
                    return None

                data = response.json()
                elements = data.get('elements', [])

                if not elements:
                    logger.debug("No cities/towns found within radius")
                    return None
                
                # Extract cities with population data
                cities = []
                for elem in elements:
                    tags = elem.get('tags', {})
                    name = tags.get('name')
                    population = tags.get('population', '0')
                    place_type = tags.get('place')  # 'city' or 'town'
                    
                    if not name:
                        continue
                    
                    try:
                        pop = int(population.replace(',', '').replace(' ', ''))
                    except (ValueError, TypeError, AttributeError):
                        pop = 0
                    
                    # Get coordinates (handle different element types)
                    if elem.get('type') == 'node':
                        elem_lat = elem.get('lat')
                        elem_lon = elem.get('lon')
                    elif 'center' in elem:
                        elem_lat = elem['center'].get('lat')
                        elem_lon = elem['center'].get('lon')
                    else:
                        continue
                    
                    if elem_lat and elem_lon:
                        distance = haversine_distance(lat, lon, float(elem_lat), float(elem_lon))
                        
                        cities.append({
                            'name': name,
                            'population': pop,
                            'place_type': place_type,
                            'distance': distance,
                            'lat': float(elem_lat),
                            'lon': float(elem_lon)
                        })
                
                if not cities:
                    logger.debug("No valid cities found")
                    return None

                # Sort by: 1) place_type (city > town), 2) population (desc), 3) distance (asc)
                cities.sort(key=lambda x: (
                    0 if x['place_type'] == 'city' else 1,  # Cities first
                    -x['population'],  # Larger population first
                    x['distance']  # Closer first
                ))

                largest = cities[0]

                logger.debug(f"Found {len(cities)} cities/towns within {self.CLUSTER_RADIUS_KM} km")
                logger.debug(f"Largest: {largest['name']} (pop: {largest['population']:,}, type: {largest['place_type']}, {largest['distance']:.2f} km)")
                if len(cities) > 1:
                    logger.debug(f"Runner-up: {cities[1]['name']} (pop: {cities[1]['population']:,}, {cities[1]['distance']:.2f} km)")

                return largest

            except Exception as e:
                logger.debug(f"Error on attempt {attempt + 1}: {e}")

                # Retry on exceptions
                if attempt < max_retries - 1:
                    wait_time = retry_delay * (2 ** attempt)
                    logger.debug(f"Retrying in {wait_time}s...")
                    time.sleep(wait_time)
                    continue

                return None

        return None  # All retries failed

    # Haversine distance calculation delegated to utils.geo_distance
    # See utils/geo_distance.py
    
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

    def _store_mapping(self, original_city: str, country: str, normalized_city: str,
                       latitude: Optional[float], longitude: Optional[float], source: str) -> CityMapping:
        """Add the mapping of a city that has none, with its country and normalized city.

        source: 'manual', 'geocoded' or 'text_normalized'
        """
        country_id = get_or_create_country(self.db, country, verbose=self.verbose).id
        mapping = CityMapping(
            originalCity=original_city,
            countryId=country_id,
            cityNormalizedId=self._get_or_create_city_normalized(normalized_city, country_id).id,
            latitude=latitude,
            longitude=longitude,
            source=source
        )
        self.db.add(mapping)
        self.db.flush()
        return mapping

    def add_manual_mapping(self, original_city: str, country: str, normalized_city: str,
                          latitude: Optional[float] = None, longitude: Optional[float] = None):
        """Add a manual city mapping; a city that has a mapping keeps it

        Args:
            original_city: Original city name
            country: Country name
            normalized_city: Normalized city name
            latitude: Latitude (optional)
            longitude: Longitude (optional)
        """
        if self._find_mapping(original_city, country) is None:
            self._store_mapping(original_city, country, normalized_city, latitude, longitude, 'manual')
