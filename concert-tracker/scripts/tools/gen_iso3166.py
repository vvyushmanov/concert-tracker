#!/usr/bin/env python3
"""Regenerate database/normalizers/iso3166.json from the pycountry package.

pycountry is NOT a project dependency; run this from a throwaway venv:

    python3 -m venv /tmp/pc && /tmp/pc/bin/pip install pycountry
    /tmp/pc/bin/python concert-tracker/scripts/tools/gen_iso3166.py
"""
import json
import os

import pycountry

OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
                   'database', 'normalizers', 'iso3166.json')

rows = []
for c in sorted(pycountry.countries, key=lambda c: c.alpha_2):
    row = {'alpha_2': c.alpha_2.lower(), 'alpha_3': c.alpha_3.lower(), 'name': c.name}
    for k in ('official_name', 'common_name'):
        if getattr(c, k, None):
            row[k] = getattr(c, k)
    rows.append(row)

with open(OUT, 'w', encoding='utf-8') as f:
    json.dump(rows, f, ensure_ascii=False, indent=1)
    f.write('\n')
print(f'{len(rows)} countries -> {OUT}')
