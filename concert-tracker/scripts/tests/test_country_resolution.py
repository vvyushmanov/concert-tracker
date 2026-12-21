#!/usr/bin/env python3
"""
Country resolution from bundled ISO 3166-1 data (#32): offline, no 'xx' codes.

Real DB through get_engine() (DATABASE_URL). Creates only rows named __test_country_*
(or the real ones it resolves, removed afterwards if the test created them).

    ~/lastfm-parser/venv/bin/python concert-tracker/scripts/tests/test_country_resolution.py
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import requests  # noqa: E402
from sqlalchemy.orm import sessionmaker  # noqa: E402

from database.config import get_engine  # noqa: E402
from database.models import Country  # noqa: E402
from database.normalizers.country import UnknownCountryError, get_or_create_country  # noqa: E402

failures = []


def check(cond, msg):
    print(f"  {'✅' if cond else '❌'} {msg}")
    if not cond:
        failures.append(msg)


def no_network(*a, **k):
    raise AssertionError("network access attempted")


requests.get = no_network
requests.Session.request = no_network

session = sessionmaker(bind=get_engine())()
created_ids = []


def resolve(name):
    before = {c for (c,) in session.query(Country.id).all()}
    c = get_or_create_country(session, name)
    if c.id not in before:
        created_ids.append(c.id)
    session.commit()
    return c


try:
    # Codes already in the DB are left alone; the test only works with absent ones.
    # Real rows that exist are fine: resolution must return them.
    for name, code in [('Kazakhstan', 'kz'), ('Armenia', 'am')]:
        check(resolve(name).code == code, f"{name} -> {code}")

    check(resolve('türkiye').code == 'tr', "'türkiye' -> tr")
    check(resolve('TURKEY').code == 'tr', "'TURKEY' -> tr")
    check(resolve('KAZ').code == 'kz', "alpha-3 'KAZ' -> kz")
    check(resolve('kz').code == 'kz', "alpha-2 'kz' -> kz")
    check(resolve('Republic of Armenia').code == 'am', "official name -> am")

    # Same country under another spelling returns the existing row.
    cz = session.query(Country).filter_by(code='cz').first()
    if cz is None:
        cz = resolve('Czech Republic')
    again = resolve('Czechia')
    check(again.id == cz.id, "Czechia returns the existing cz row")
    check(session.query(Country).filter(Country.code.like('cz%')).count() == 1,
          "no cz_1-style duplicate code")

    # Unknown name: error, no row, no 'xx'.
    n_before = session.query(Country).count()
    try:
        resolve('__test_country_Atlantis')
        check(False, "unknown name raises UnknownCountryError")
    except UnknownCountryError as e:
        check(str(e) == "unknown country '__test_country_Atlantis'", f"message: {e}")
        check(isinstance(e, ValueError), "is a ValueError")
    session.rollback()
    check(session.query(Country).count() == n_before, "unknown name creates no row")
    check(session.query(Country).filter_by(code='xx').count() == 0, "no 'xx' row")
finally:
    session.rollback()
    if created_ids:
        session.query(Country).filter(Country.id.in_(created_ids)).delete(synchronize_session=False)
        session.commit()
    session.close()

print(f"\n{'FAILED: ' + str(len(failures)) if failures else 'ALL PASSED'}")
sys.exit(1 if failures else 0)
