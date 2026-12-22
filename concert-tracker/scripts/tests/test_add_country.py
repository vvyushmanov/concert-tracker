#!/usr/bin/env python3
"""
add_country.py, the way the web app calls it (#68): a user who adds a country to their
own list changes nothing for the others, and the country and its place on the list are
stored together or not at all. The admin's call sets the global flag.

Needs a test database (tools/test-db.sh).

    ~/lastfm-parser/venv/bin/python concert-tracker/scripts/tests/test_add_country.py
"""
import json
import sys

import testenv

from database.models import Country, UserActiveCountry

failures = []


def check(cond, msg):
    print(f"  {'✅' if cond else '❌'} {msg}")
    if not cond:
        failures.append(msg)


fx = testenv.Fixtures('addcountry')
user = fx.user()


def add(*args):
    """(its answer, exit code)"""
    done = testenv.run_script('add_country.py', *args)
    try:
        return json.loads(done.stdout.strip().splitlines()[-1]), done.returncode
    except (IndexError, ValueError):
        return {'success': None, 'error': done.stdout + done.stderr}, done.returncode


def country(code):
    return fx.fresh().query(Country).filter_by(code=code).one_or_none()


def listed(code):
    return fx.fresh().query(UserActiveCountry).filter_by(userId=user.id, countryId=country(code).id).count()


FOR_USER = ('false', '--create-only', '--user-id', str(user.id))  # app/api/settings/user-countries/route.ts

print('a user adds a new country')
answer, code = add('Iceland', *FOR_USER)
check(answer['success'] is True and code == 0, f'done ({answer})')
check(country('is') is not None and country('is').active is False, 'the country is there, globally off')
check(answer.get('country') == {'id': country('is').id, 'name': 'Iceland', 'code': 'is', 'active': False}
      if country('is') else False, 'and in the answer')
check(country('is') is not None and listed('is') == 1, "it is on the user's list")
answer, code = add('is', *FOR_USER)
check(answer['success'] is True and listed('is') == 1, 'a second time changes nothing')

print('a user adds one that is on for everyone')
fx.country('Norway').active = True
fx.session.commit()
answer, _ = add('Norway', *FOR_USER)
check(answer['success'] is True and country('no').active is True, f'it stays on for everyone ({answer})')
check(listed('no') == 1, "and is on the user's list")

print('the second step fails')
answer, code = add('Malta', 'false', '--create-only', '--user-id', '2000000')
check(answer['success'] is False and code == 1, 'a user who is gone: an error')
check(country('mt') is None, 'and no country nobody asked for')

print("the admin's call (app/api/settings/countries/route.ts)")
answer, _ = add('Norway', 'false')
check(answer['success'] is True and country('no').active is False, 'switches a country off')
answer, _ = add('no', 'true')
check(answer['success'] is True and country('no').active is True, 'and on')

print('input that makes no sense')
for args in ((), ('Narnia',), ('Norway', 'false', '--user-id', 'me'), ('Norway', 'false', '--nonsense')):
    answer, code = add(*args)
    check(answer['success'] is False and code == 1 and answer['error'], f'{args}: {str(answer["error"])[:60]}')
check(country('no').active is True, 'nothing changed by it')

print(f"\n{'❌ ' + str(len(failures)) + ' failure(s)' if failures else '✅ all passed'}")
sys.exit(1 if failures else 0)
