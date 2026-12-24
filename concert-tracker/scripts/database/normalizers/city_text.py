"""
The normalized name of a city: what "Düsseldorf", "Dusseldorf" and "DÜSSELDORF" have in common.
"""

import re

from unidecode import unidecode

# Here the part in brackets says which of two cities it is, not which part of one (#273)
OWN_CITY = ('Frankfurt (Oder)', 'Halle (Westfalen)')
ABBREVIATIONS = {
    'St.': 'Saint',
    'St ': 'Saint ',
    'Ste.': 'Sainte',
    'Ste ': 'Sainte ',
}


def normalize_city_text(city: str) -> str:
    """Without diacritics, abbreviations and a part in brackets at the end, in title case:
    "Lyon (Décines-Charpieu)" → "Lyon", "St. Pölten" → "Saint Polten"."""
    for short, full in ABBREVIATIONS.items():
        city = city.replace(short, full)
    name = re.sub(r'\s+', ' ', unidecode(city)).strip()
    if name in OWN_CITY:
        return name
    before_brackets = re.match(r'^([^(]+?)\s*\([^)]+\)$', name)
    if before_brackets:
        name = before_brackets.group(1).strip()
    return name.title()
