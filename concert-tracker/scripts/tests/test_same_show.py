#!/usr/bin/env python3
"""
Which listings are one show (database/same_show.py). The web app has the same rules in
lib/sameShow.ts, and tests/same-show.test.ts runs the same cases.

    ~/lastfm-parser/venv/bin/python concert-tracker/scripts/tests/test_same_show.py
"""
import json
import sys
from pathlib import Path

import testenv  # noqa: F401  first: refuses a real database, blocks the network

from unidecode import unidecode

from database.same_show import Show, find_show, fold, knows_better, lineup_of, no_venue, part_of, same_place, same_show
from database.writer import source_id_from_url

ROOT = Path(__file__).resolve().parents[2]
CASES = json.loads((ROOT / 'tests' / 'same-show-cases.json').read_text(encoding='utf-8'))
failures = []


def check(got, want, msg):
    if got != want:
        failures.append(msg)
        print(f'  ❌ {msg}\n     got  {got!r}\n     want {want!r}')


def show(s):
    return Show.of(s['start'], s['end'], s['city'], s['venue'], json.dumps(s['performers']),
                   f"cm:{s['number']}" if 'number' in s else None, [f'cm:{n}' for n in s.get('listings', [])], s.get('listed'))


for text, want in CASES['folds']:
    check(fold(text), want, f'fold {text!r}')
for venue, none in CASES['venues']:
    check(no_venue(venue), none, f'no venue {venue!r}')
for url, source_id in CASES['sourceIds']:
    check(source_id_from_url(url), source_id, f'source id of {url!r}')
for performers, want in CASES['lineups']:
    check(list(lineup_of(performers)), want, f'lineup of {performers!r}')
for c in CASES['cases']:
    a, b = show(c['a']), show(c['b'])
    check([same_show(a, b), same_show(b, a)], [c['same']] * 2, f"{c['name']}: same show")
    check([knows_better(a, b), knows_better(b, a)], c['better'], f"{c['name']}: knows better")
    if 'place' in c:
        check([same_place(a, b), same_place(b, a)], [c['place']] * 2, f"{c['name']}: same place")
    if 'part' in c:
        check([part_of(a, b), part_of(b, a)], c['part'], f"{c['name']}: part of")
for c in CASES['find']:
    check(find_show(show(c['listing']), [show(s) for s in c['stored']]), c['index'], f"{c['name']}: find show")
# The table lib/sameShow.ts folds names with is what unidecode writes
table = json.loads((ROOT / 'lib' / 'translit.json').read_text(encoding='utf-8'))
check({k: v for k, v in table.items() if unidecode(k) != v}, {}, 'lib/translit.json is unidecode')

print('❌ %d check(s) failed' % len(failures) if failures else f"✅ all {len(CASES['cases']) + len(CASES['find'])} shared cases")
sys.exit(1 if failures else 0)
