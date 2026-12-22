#!/usr/bin/env python3
"""
Build concert-tracker/lib/flights/airports.json from OurAirports (public domain).

    curl -fsSL -o /tmp/airports.csv https://davidmegginson.github.io/ourairports-data/airports.csv
    tools/airports.py /tmp/airports.csv

Keeps the airports one can buy a ticket to: large and medium ones with
scheduled flights and an IATA code. One line per airport, sorted by code, so a
new version shows as a small diff:

    [code, name, city, country code, latitude, longitude, 1 when large]
"""
import csv
import json
import re
import sys
from pathlib import Path

# Where the list names the village next to the runway and people say the town.
CITY = {
    'ACE': 'Lanzarote', 'ADB': 'Izmir', 'ATH': 'Athens', 'BGY': 'Bergamo', 'BNX': 'Banja Luka', 'BRU': 'Brussels',
    'BSL': 'Basel/Mulhouse', 'BVA': 'Paris-Beauvais', 'CFU': 'Corfu', 'CGN': 'Cologne', 'CHQ': 'Chania', 'COV': 'Adana/Mersin',
    'ECN': 'Nicosia', 'EDI': 'Edinburgh', 'EFL': 'Kefalonia', 'EVE': 'Harstad/Narvik', 'FKB': 'Karlsruhe/Baden-Baden',
    'FLR': 'Florence', 'FMO': 'Münster/Osnabrück', 'FRA': 'Frankfurt', 'FUE': 'Fuerteventura', 'GOA': 'Genoa', 'GRZ': 'Graz',
    'HHN': 'Frankfurt-Hahn', 'JTR': 'Santorini', 'KGS': 'Kos', 'KLU': 'Klagenfurt', 'KRK': 'Kraków', 'KSF': 'Kassel',
    'KUT': 'Kutaisi', 'LEJ': 'Leipzig/Halle', 'LIL': 'Lille', 'LIN': 'Milan', 'LJU': 'Ljubljana', 'LPA': 'Gran Canaria',
    'LTN': 'London', 'LYS': 'Lyon', 'MAH': 'Menorca', 'MLA': 'Malta', 'MRS': 'Marseille', 'MXP': 'Milan', 'NAP': 'Naples',
    'NCL': 'Newcastle', 'NOC': 'Knock', 'NYO': 'Stockholm-Skavsta', 'OSR': 'Ostrava', 'OST': 'Ostend', 'OTP': 'Bucharest',
    'OVD': 'Asturias', 'PAD': 'Paderborn', 'PRN': 'Pristina', 'RMU': 'Murcia', 'SAW': 'Istanbul', 'SKP': 'Skopje',
    'TIA': 'Tirana', 'TRF': 'Oslo-Torp', 'TRN': 'Turin', 'TRS': 'Trieste', 'TZL': 'Tuzla', 'VCE': 'Venice', 'VRN': 'Verona',
    'WMI': 'Warsaw-Modlin', 'ZAG': 'Zagreb',
}

OUT = Path(__file__).resolve().parent.parent / 'concert-tracker/lib/flights/airports.json'


def short_name(name: str) -> str:
    """'Brussels South Charleroi Airport' -> 'Brussels South Charleroi'"""
    return re.sub(r'\s+(International\s+)?Airport$', '', name.strip(), flags=re.IGNORECASE).strip()


def main() -> int:
    if len(sys.argv) != 2:
        print(__doc__, file=sys.stderr)
        return 1
    rows = {}
    with open(sys.argv[1], encoding='utf-8') as f:
        for r in csv.DictReader(f):
            code = r['iata_code'].strip()
            if (r['type'] in ('large_airport', 'medium_airport') and r['scheduled_service'] == 'yes'
                    and re.fullmatch(r'[A-Z]{3}', code)):
                # "Lautzenhausen (Frankfurt)" and "Paris (Roissy-en-France, Val-d'Oise)": the first part is enough.
                city = re.split(r'\s*[(/,]', r['municipality'].strip())[0]
                rows[code] = [code, short_name(r['name']), CITY.get(code, city), r['iso_country'],
                              round(float(r['latitude_deg']), 3), round(float(r['longitude_deg']), 3),
                              int(r['type'] == 'large_airport')]
    OUT.parent.mkdir(parents=True, exist_ok=True)
    lines = ',\n'.join(json.dumps(rows[c], ensure_ascii=False) for c in sorted(rows))
    OUT.write_text(f'[\n{lines}\n]\n', encoding='utf-8')
    print(f'{len(rows)} airports, {OUT.stat().st_size // 1024} KB: {OUT}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
