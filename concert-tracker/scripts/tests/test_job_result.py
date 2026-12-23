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
import re
import sys
from unittest import mock

import testenv

from fake_http import FakeHTTP, reply  # noqa: E402
from utils import setup_logging  # noqa: E402

setup_logging(verbose=False)

from sqlalchemy import and_  # noqa: E402
from sqlalchemy.exc import OperationalError  # noqa: E402

import backfill_city_coords  # noqa: E402
import data_sanity_report  # noqa: E402
import fetch_metadata  # noqa: E402
from database.models import CityMapping  # noqa: E402
from services import metadata_service  # noqa: E402
from utils.job_lock import release_lock, take_lock  # noqa: E402
from utils.job_result import NO_PROGRESS, JobProgress, run_job  # noqa: E402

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


def progress(main):
    """→ what it said of how far it is, as (step, n, steps, done, of, found)"""
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        main()
    lines = [json.loads(line.removeprefix('JOB_PROGRESS ')) for line in out.getvalue().splitlines() if line.startswith('JOB_PROGRESS ')]
    return [tuple(line[k] for k in ('step', 'n', 'steps', 'done', 'of', 'found')) for line in lines]


def cannot_save(*args, **kwargs):
    raise OperationalError('UPDATE x SET y = :y', {'y': 1}, Exception('the database is gone'))


print('JobProgress')


def loop(p):
    p.start('b', 5)
    for n in range(5):
        p.at(n, found=n // 2)


with mock.patch('utils.job_result.time') as time:
    time.monotonic.side_effect = iter(range(0, 100, 2))  # each look at the clock is 2 s later
    check(progress(lambda: loop(JobProgress(['a', 'b']))) == [('b', 2, 2, 0, 5, 0), ('b', 2, 2, 2, 5, 1)], 'a step says so when it begins, then every 5 s')
check(progress(lambda: loop(NO_PROGRESS)) == [], 'nobody waits: nothing is said')

print('fetch_metadata.py')
user = fx.user('metadata')
for n in ('Known', 'Unknown'):
    fx.follow(user, fx.artist(P + n))
uid = user.id
newcomer = fx.user('newcomer').id
fx.session.commit()


def metadata(*replies, user_id=uid):
    def musicbrainz(params):
        name = re.match(r'artist:"(.*)"', params['query']).group(1).removeprefix(P)
        return reply(200, {'artists': [{'id': 'dddddddd-0000-4000-8000-000000000001', 'name': P + name, 'score': 100}] if name == 'Known' else []})

    with FakeHTTP() as http:
        http.on('musicbrainz.org', *(replies or [musicbrainz]))
        http.on('musicbrainz.org/ws/2/release', reply(200, {'releases': [], 'release-count': 0}))
        return said(lambda: fetch_metadata.main(['--user-id', str(user_id), '--no-color-log']))


code, r = metadata(reply(500))
check(code == 2 and r and r['error'].startswith('MusicBrainz: ') and 'call(s) failed' in r['error'] and '500' in r['error'],
      f'a provider that is down: what failed and how ({code}, {r})')
with mock.patch.object(metadata_service, 'stamp_no_mbid', cannot_save):
    code, r = metadata()
check(code == 1 and r and r['summary'].startswith('1 MBID(s) found') and '1 artist update(s) failed' in r['error'],
      f'an answer that can not be saved ({code}, {r})')
code, r = metadata()
check(code == 0 and r == {'summary': '0 MBID(s) found, 1 artist(s) not on MusicBrainz, 0 image(s) found, 0 without one', 'error': None},
      f'a good run ({code}, {r})')
lock = take_lock(fetch_metadata.LOCK_PATH)
code, r = metadata()
check(code == 3 and r and 'another run' in r['error'], f'another run is on it ({code}, {r})')
release_lock(lock)
code, r = metadata(user_id=newcomer)
check(code == 0 and r and r['error'] is None, f'a user who follows nobody ({code}, {r})')
code, r = metadata(user_id=999999999)
check(code == 1 and r and r['error'], f'a user who is not there ({code}, {r})')

print('backfill_city_coords.py')
mids = [fx.city(P + n, latitude=None, longitude=None).id for n in ('known', 'unknown', 'third')]
fx.session.commit()
pending = backfill_city_coords.pending_coords_filter


def coordinates(*args, status=200):
    def nominatim(params):
        known = params['q'].startswith(P + 'known')
        return reply(status, [{'lat': '52.5', 'lon': '13.4', 'address': {'city': 'x'}}] if known else [])

    with FakeHTTP() as http, mock.patch.object(backfill_city_coords, 'pending_coords_filter',
                                               lambda now: and_(pending(now), CityMapping.id.in_(mids))):
        http.on('nominatim.openstreetmap.org', nominatim)
        return said(lambda: backfill_city_coords.main(list(args)))


code, r = coordinates(status=500)
check(code == 2 and r and r['summary'] == '0 of 3 cities got coordinates' and r['error'].startswith('Nominatim: 3 call(s) failed (in cooldown until ')
      and '3 failure(s) in a row, last: HTTP 500' in r['error'],
      f'a provider that is down ({code}, {r})')
code, r = coordinates()
check(code == 2 and r and '3 lookup(s) skipped (in cooldown until ' in r['error'] and 'last: HTTP 500' in r['error'], f'and the run after it ({code}, {r})')
fx.session.execute(testenv.text('DELETE FROM ProviderCooldown'))
fx.session.commit()
code, r = coordinates('--limit', '1')
check(code == 10 and r == {'summary': '1 of 1 cities got coordinates; 2 more are next', 'error': None}, f'more are left ({code}, {r})')
with mock.patch.object(backfill_city_coords, 'update', cannot_save):
    code, r = coordinates()
check(code == 1 and r and '2 answer(s) could not be saved' in r['error'], f'answers that can not be saved ({code}, {r})')
code, r = coordinates()
check(code == 0 and r == {'summary': '0 of 2 cities got coordinates', 'error': None}, f'cities nobody knows ({code}, {r})')
code, r = coordinates()
check(code == 0 and r and r['error'] is None, f'nothing to do ({code}, {r})')
with mock.patch.object(backfill_city_coords, 'sessionmaker', cannot_save):
    code, r = coordinates()
check(code == 1 and r and r['error'] == 'OperationalError: (builtins.Exception) the database is gone', f'no database ({code}, {r})')
lock = take_lock(backfill_city_coords.LOCK_PATH)
code, r = coordinates()
check(code == 3 and r and 'another run' in r['error'], f'another run is on it ({code}, {r})')
release_lock(lock)

print('data_sanity_report.py')
problems = {'likely duplicates (same day, same city)': ['a', 'b'], 'concerts without an artist': [], 'cities without coordinates': ['c']}
with mock.patch.object(data_sanity_report, 'find_problems', lambda *_: problems):
    code, r = said(lambda: data_sanity_report.main([]))
check(code == 5 and r == {'summary': '2 likely duplicates, 1 cities without coordinates', 'error': None}, f'what it found ({code}, {r})')
with mock.patch.object(data_sanity_report, 'find_problems', cannot_save):
    code, r = said(lambda: data_sanity_report.main([]))
check(code == 1 and r and 'the database is gone' in r['error'] and 'UPDATE' not in r['error'], f'one that fails ({code}, {r})')

print('An exception nobody expected')
code, r = said(lambda: cannot_save())
check(code == 1 and r and r['error'] == 'OperationalError: (builtins.Exception) the database is gone', f'is reported in one line ({code}, {r})')


def leaks():
    raise RuntimeError('no route to mysql://root:hunter2@db:3306/x')


code, r = said(leaks)
check(code == 1 and r and r['error'] == 'RuntimeError: no route to mysql://***@db:3306/x', f'without the password ({code}, {r})')

print('As a process of its own')
for script, args, want in (('fetch_metadata.py', ['--user-id', '999999999'], 1), ('data_sanity_report.py', [], None), ('fetch_metadata.py', ['--no-such-option'], 2)):
    done = testenv.run_script(script, *args)
    found = results(done.stdout)
    if want == 2:
        check(done.returncode == 2 and found == [], f'{script}, called wrongly: exit 2 and not a word, so the web app counts it as failed')
    else:
        check(len(found) == 1 and done.returncode == (want if want is not None else 5 if found[0]['summary'] != 'nothing looks wrong' else 0),
              f'{script} says it on stdout (exit {done.returncode}, {found})')

print()
if failures:
    print(f'❌ {len(failures)} check(s) failed')
    sys.exit(1)
print('✅ every run says what it did')
