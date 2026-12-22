#!/usr/bin/env python3
"""
load_credentials(): per-user and global settings, and what it demands of them.

Needs a test database (tools/test-db.sh).

    ~/lastfm-parser/venv/bin/python concert-tracker/scripts/tests/test_credentials.py
"""
import sys

import testenv

from config import ConfigManager
from database.models import Setting, User, UserActiveCountry, UserSetting
from utils.credentials import UserCredentials, load_credentials
from utils.validation import ValidationStatus

failures = []


def check(cond, msg):
    print(f"  {'✅' if cond else '❌'} {msg}")
    if not cond:
        failures.append(msg)


fx = testenv.Fixtures('cred')


def set_global(key, value):
    row = fx.fresh().query(Setting).filter_by(key=key).first()
    if row is None:
        row = Setting(key=key, valueType='string', createdAt=1, updatedAt=1)
        fx.session.add(row)
    row.value = value
    fx.session.commit()
    ConfigManager().invalidate_cache()


print('UserCredentials')
fields = dict(user_id=1, username='testuser', min_playcount=40, country_codes=['us'], settings={})
c = UserCredentials(lastfm_api_key='k', lastfm_user='u', fanart_api_key='f', **fields)
check(c.has_lastfm() is True and c.has_fanart() is True, 'both services configured')
c = UserCredentials(lastfm_api_key=None, lastfm_user=None, fanart_api_key=None, **fields)
check(c.has_lastfm() is False and c.has_fanart() is False, 'neither')

print('a user with settings')
ConfigManager()  # fills an empty Setting table, before the test writes to it
set_global('LASTFM_API_KEY', 'global-key')
set_global('FANART_API_KEY', 'global-fanart')
full = fx.user('full')
fx.session.add_all([UserSetting(userId=full.id, key='LASTFM_USER', value='listener', valueType='string'),
                    UserSetting(userId=full.id, key='MIN_PLAYCOUNT', value='25', valueType='int'),
                    UserActiveCountry(userId=full.id, countryId=fx.country('Germany').id)])
fx.session.commit()
c, v = load_credentials(user_id=full.id, require_lastfm=True, require_countries=True)
check(v.status is ValidationStatus.VALID, f'valid ({v.message})')
check((c.user_id, c.username) == (full.id, '__test_cred_full'), 'the right user')
check(c.has_lastfm() and c.lastfm_user == 'listener' and c.lastfm_api_key == 'global-key',
      "their Last.fm name, with the global key as they have none")
check(c.fanart_api_key == 'global-fanart', 'fanart.tv key: global')
check(c.min_playcount == 25 and c.country_codes == ['de'], f'threshold and countries (got {c.min_playcount}, {c.country_codes})')
fx.session.add(UserSetting(userId=full.id, key='LASTFM_API_KEY', value='own-key', valueType='string'))
fx.session.commit()
check(load_credentials(user_id=full.id)[0].lastfm_api_key == 'own-key', 'their own key wins over the global one')

print('a user without settings')
bare = fx.user('bare')
c, v = load_credentials(user_id=bare.id)
check(v.status is ValidationStatus.VALID and c.user_id == bare.id, 'valid when nothing is required')
check(c.has_lastfm() is False, 'no Last.fm: the user name is never global')
c, v = load_credentials(user_id=bare.id, require_lastfm=True)
check(v.is_error() and 'Last.fm' in v.message, f'Last.fm required: an error ({v.message})')
c, v = load_credentials(user_id=bare.id, require_countries=True)
check(v.is_error() and 'countries' in v.message, f'countries required: an error ({v.message})')

print('no such user')
nobody = (fx.fresh().query(User.id).order_by(User.id.desc()).first()[0]) + 1000
c, v = load_credentials(user_id=nobody)
check(c is None and v.is_error() and 'not found' in v.message.lower(), f'an error ({v.message})')

print('global mode')
c, v = load_credentials()
check(v.status is ValidationStatus.VALID and c.user_id is None and c.lastfm_user is None, 'valid, no user')
check(c.lastfm_api_key == 'global-key' and c.fanart_api_key == 'global-fanart', 'global keys')

print(f"\n{'FAILED: ' + str(len(failures)) if failures else 'All checks passed'}")
sys.exit(1 if failures else 0)
