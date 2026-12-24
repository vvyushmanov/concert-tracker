#!/usr/bin/env python3
"""
Cities, from a crawled concert to CityMapping and CityNormalized: two spellings of one city that
differ only in diacritics keep a mapping each and share one CityNormalized. Nobody asks a
geocoder: the coordinates come later (lib/cityCoords.ts).

Needs a test database (tools/test-db.sh).

    ~/lastfm-parser/venv/bin/python concert-tracker/scripts/tests/test_city_e2e.py
"""
import sys

import testenv

from database.models import CityMapping, CityNormalized, Concert
from database.normalizers.city_text import normalize_city_text
from database.writer import ConcertDatabaseWriter

failures = []


def check(cond, msg):
    print(f"  {'✅' if cond else '❌'} {msg}")
    if not cond:
        failures.append(msg)


print('the normalized name')
for city, want in {'Düsseldorf': 'Dusseldorf', 'İSTANBUL': 'Istanbul', 'St. Pölten': 'Saint Polten', 'Ste Foy': 'Sainte Foy', 'Lyon (Décines-Charpieu)': 'Lyon',
                   '  New   York ': 'New York', "'s-Hertogenbosch": "'S-Hertogenbosch", '(Nowhere)': '(Nowhere)', 'Αθήνα': 'Athena',
                   'Frankfurt (Oder)': 'Frankfurt (Oder)', 'Frankfurt': 'Frankfurt', 'Naumburg (Saale)': 'Naumburg'}.items():
    check(normalize_city_text(city) == want, f'{city!r} → {want!r} (got {normalize_city_text(city)!r})')

P = '__test_city_'
SPELLINGS = ('Testmunde', 'Testmünde')
fx = testenv.Fixtures('city')
fx.country('Germany')
with ConcertDatabaseWriter() as writer:  # a request to anybody fails the test
    writer.write_concerts([
        {'event_name': f'{P}{n}', 'event_url': f'https://test.example/{P}{n}', 'date_start': '2027-06-15', 'venue': 'Test Venue',
         'city': city, 'country': 'Germany', 'performers': [f'{P}Band {n}']} for n, city in enumerate(SPELLINGS)])

print('one city in two spellings')
session = fx.fresh()
mappings = [session.get(CityMapping, session.query(Concert).filter_by(eventUrl=f'https://test.example/{P}{n}').one().cityMappingId) for n in range(2)]
check(tuple(m.originalCity for m in mappings) == SPELLINGS and mappings[0].id != mappings[1].id, 'a mapping for each, as it is spelled')
shared = session.query(CityNormalized).filter_by(normalizedCity='Testmunde', countryId=mappings[0].countryId).all()
check([n.id for n in shared] * 2 == [m.cityNormalizedId for m in mappings], 'both linked to the one CityNormalized')
check(all((m.latitude, m.longitude, m.coordsCheckedAt, m.source) == (None, None, None, 'text_normalized') for m in mappings), 'to be looked up later')

print(f"\n{'FAILED: ' + str(len(failures)) if failures else 'All checks passed'}")
sys.exit(1 if failures else 0)
