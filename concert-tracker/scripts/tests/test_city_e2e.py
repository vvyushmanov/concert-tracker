#!/usr/bin/env python3
"""
Cities, from a scraped concert to CityMapping and CityNormalized.

  - a new city is geocoded and stored with float coordinates, linked to its own
    CityNormalized;
  - two spellings of one city that differ only in diacritics keep a mapping each
    and share one CityNormalized, whether the writer geocodes (a scan) or not
    (the ingest).

Needs a test database (tools/test-db.sh); the geocoder is canned (fake_http.py).

    ~/lastfm-parser/venv/bin/python concert-tracker/scripts/tests/test_city_e2e.py
"""
import sys

import testenv
from fake_http import FakeHTTP, reply

from database.models import CityMapping, CityNormalized, Concert
from database.writer import ConcertDatabaseWriter

failures = []


def check(cond, msg):
    print(f"  {'✅' if cond else '❌'} {msg}")
    if not cond:
        failures.append(msg)


P = '__test_city_'
# What Nominatim is asked (the text-normalized name) and answers.
PLACES = {'Testport': ('45.5202', '-122.6742'), 'Testattle': ('47.6038', '-122.3301'),
          'Testmunde': ('51.2254', '6.7763')}

fx = testenv.Fixtures('city')
user = fx.user()


def nominatim(params):
    lat, lon = PLACES[params['q'].split(',')[0]]
    return reply(200, [{'lat': lat, 'lon': lon, 'address': {}, 'extratags': {'population': '600000'}}])


urls = {}  # (city, country) -> the URL of its concert


def write(cities, country, geocode):
    """One concert per city, each from its own writer; returns the canned HTTP."""
    fx.country(country)
    with FakeHTTP() as http:
        http.on('nominatim.openstreetmap.org', nominatim)
        for city in cities:
            n = len(urls)  # not the city's name: URLs and artists compare without diacritics
            urls[city, country] = f'https://test.example/{P}{n}'
            band = f'{P}Band {n}'
            with ConcertDatabaseWriter(user_id=user.id, debug=True, geocode=geocode) as writer:
                writer.write_concerts(
                    [{'event_name': f'{P}{n}', 'event_url': urls[city, country], 'date_start': '2027-06-15',
                      'date_end': '2027-06-15', 'venue': 'Test Venue', 'city': city, 'country': country,
                      'postal_code': '97209', 'performers': [band], 'matched_artists': [band]}],
                    artist_playcounts={band: 100}, artist_playcounts_12month={band: 50}, recent_artists={band},
                    artist_mbids={})
    fx.fresh()
    return http


def mapping_of(city, country):
    """The mapping the city's concert points at, checked against the city's own row."""
    concert = fx.session.query(Concert).filter_by(eventUrl=urls[city, country]).one_or_none()
    check(concert is not None and concert.cityMappingId is not None, f'{city}: concert stored with a city mapping')
    mapping = concert and fx.session.get(CityMapping, concert.cityMappingId)
    check(mapping is not None and mapping.originalCity == city, f'{city}: the mapping keeps the spelling')
    return mapping


print('two new cities, geocoded')
http = write(['Testport', 'Testattle'], 'United States', geocode=True)
check(http.count('nominatim') == 2, f'each geocoded once (got {http.count("nominatim")} requests)')
for city in ('Testport', 'Testattle'):
    m = mapping_of(city, 'United States')
    lat, lon = (float(x) for x in PLACES[city])
    check(isinstance(m.latitude, float) and isinstance(m.longitude, float)
          and (m.latitude, m.longitude) == (lat, lon) and m.source == 'geocoded',
          f'{city}: float coordinates (got {m.latitude!r}, {m.longitude!r}, {m.source})')
    own = fx.session.query(CityNormalized).filter_by(normalizedCity=city, countryId=m.countryId).all()
    check([n.id for n in own] == [m.cityNormalizedId], f'{city}: linked to its own CityNormalized')

SPELLINGS = ('Testmunde', 'Testmünde')
for geocode, country in ((True, 'Germany'), (False, 'Austria')):
    print(f'one city in two spellings, geocoding {"on" if geocode else "off"}')
    http = write(SPELLINGS, country, geocode)
    check(http.count('nominatim') == (2 if geocode else 0), f'{http.count("nominatim")} geocoder requests')
    first, second = (mapping_of(c, country) for c in SPELLINGS)
    check(first.id != second.id, 'a mapping for each spelling')
    shared = fx.session.query(CityNormalized).filter_by(normalizedCity='Testmunde', countryId=first.countryId).all()
    check([n.id for n in shared] == [first.cityNormalizedId] and first.cityNormalizedId == second.cityNormalizedId,
          'both linked to the one CityNormalized')

print(f"\n{'FAILED: ' + str(len(failures)) if failures else 'All checks passed'}")
sys.exit(1 if failures else 0)
