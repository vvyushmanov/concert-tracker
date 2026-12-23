#!/usr/bin/env python3
"""
What a job tells the web app about its run (#65, utils/job_result.py): one JOB_RESULT line on
stdout, whichever way it ends. lib/jobRuns.ts stores it. No network.

Needs a test database (tools/test-db.sh).

    ~/lastfm-parser/venv/bin/python concert-tracker/scripts/tests/test_job_result.py
"""
import contextlib
import io
import json
import sys
from unittest import mock

import testenv

from fake_http import FakeHTTP, lastfm_library, reply  # noqa: E402
from utils import setup_logging  # noqa: E402

setup_logging(verbose=False)

from sqlalchemy.exc import OperationalError  # noqa: E402

import refresh_playcounts  # noqa: E402
from database.models import UserSetting  # noqa: E402
from utils.job_result import run_job  # noqa: E402

fx = testenv.Fixtures('jobresult')
P = fx.prefix
failures = []


def check(cond, msg):
    print(f"  {'✅' if cond else '❌'} {msg}")
    if not cond:
        failures.append(msg)


def results(stdout):
    return [json.loads(line.removeprefix('JOB_RESULT ')) for line in stdout.splitlines() if line.startswith('JOB_RESULT ')]


def said(main):
    """Run main() as the script does → (exit code, what it said). Said twice or not at all: None."""
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        code = run_job(main)
    found = results(out.getvalue())
    return code, found[0] if len(found) == 1 else None


def cannot_save(*args, **kwargs):
    raise OperationalError('UPDATE x SET y = :y', {'y': 1}, Exception('the database is gone'))


print('refresh_playcounts.py')


def listener(label, *settings):
    user = fx.user(label)
    fx.session.add_all([UserSetting(userId=user.id, key=key, value='x', valueType='string') for key in settings])
    return user


user = listener('listener', 'LASTFM_USER', 'LASTFM_API_KEY')
for n in ('Known', 'Unknown'):
    fx.follow(user, fx.artist(P + n))
uid, newcomer, without = user.id, listener('newcomer', 'LASTFM_USER', 'LASTFM_API_KEY').id, listener('without').id
fx.session.commit()


def refresh(*replies, user_id=uid):
    with FakeHTTP() as http:
        if replies:
            http.on('audioscrobbler.com', *replies)
        return said(lambda: refresh_playcounts.main(['--user-id', str(user_id), '--no-color-log']))


library = lastfm_library([{'name': P + 'Known', 'playcount': '7', 'mbid': ''}], [])
code, r = refresh(reply(500))
check(code == 2 and r and r['error'].startswith('Last.fm failed (') and '500' in r['error'],
      f'Last.fm is down: what failed and how ({code}, {r})')
with mock.patch.object(refresh_playcounts, 'write_playcounts', cannot_save):
    code, r = refresh(library)
check(code == 1 and r and 'the database is gone' in r['error'], f'an answer that can not be saved ({code}, {r})')
code, r = refresh(library)
check(code == 0 and r == {'summary': '2 play count(s) updated', 'error': None}, f'a good run ({code}, {r})')
for who, user_id in (('follows nobody', newcomer), ('has no Last.fm', without)):
    code, r = refresh(user_id=user_id)
    check(code == 0 and r and r['summary'] and r['error'] is None, f'a user who {who}: nobody is asked ({code}, {r})')
code, r = refresh(user_id=999999999)
check(code == 1 and r and r['error'], f'a user who is not there ({code}, {r})')

print('An exception nobody expected')
code, r = said(lambda: cannot_save())
check(code == 1 and r and r['error'] == 'OperationalError: (builtins.Exception) the database is gone', f'is reported in one line ({code}, {r})')


def leaks():
    raise RuntimeError('no route to mysql://root:hunter2@db:3306/x')


code, r = said(leaks)
check(code == 1 and r and r['error'] == 'RuntimeError: no route to mysql://***@db:3306/x', f'without the password ({code}, {r})')

print('As a process of its own')
script = 'refresh_playcounts.py'
for args, want in ((['--user-id', '999999999'], 1), (['--no-such-option'], 2)):
    done = testenv.run_script(script, *args)
    found = results(done.stdout)
    if want == 2:
        check(done.returncode == 2 and found == [], f'{script}, called wrongly: exit 2 and not a word, so the web app counts it as failed')
    else:
        check(len(found) == 1 and done.returncode == want,
              f'{script} says it on stdout (exit {done.returncode}, {found})')

print()
if failures:
    print(f'❌ {len(failures)} check(s) failed')
    sys.exit(1)
print('✅ every run says what it did')
