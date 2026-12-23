#!/usr/bin/env python3
"""
Last.fm's replies → outcome (#63, #64). The other providers: tests/metadata-providers.test.ts.
No network, no database.

Every external lookup must tell "the provider answered: nothing there"
(NOT_FOUND, the only result that may be cached) from "the provider did not
answer properly" (RETRYABLE / CONFIG_ERROR: nothing may be stored). HTTP is
canned (tests/fake_http.py): 5xx, timeouts, empty and malformed replies,
Last.fm's error envelope, broken paging.

    ~/lastfm-parser/venv/bin/python concert-tracker/scripts/tests/test_provider_outcomes.py
"""
import sys

import testenv  # noqa: F401  (first: no real database, no network)

from fake_http import FakeHTTP, reply, timeout  # noqa: E402
from utils import setup_logging  # noqa: E402

setup_logging(verbose=False)

from services.lastfm_service import LastFMService  # noqa: E402
from services.provider_result import (  # noqa: E402
    MAX_INLINE_WAIT, Outcome, call_with_retries, parse_retry_after, retryable)

failures = []


def check(cond, msg):
    print(f"  {'✅' if cond else '❌'} {msg}")
    if not cond:
        failures.append(msg)


MBID_A = '39a31de6-763d-48b6-a45c-f7cfad58ffd8'


# -- Last.fm -------------------------------------------------------------------

def lf_page(artists, page, total_pages, total=None, per_page=None):
    """One user.gettopartists page. By default every page is full (perPage =
    this page's size) and total matches: a consistent library."""
    n = len(artists) if isinstance(artists, list) else 1
    per_page = per_page or max(n, 1)
    if total is None:
        total = n if total_pages <= 1 else per_page * total_pages
    return reply(200, {'topartists': {'artist': artists, '@attr': {
        'page': str(page), 'totalPages': str(total_pages), 'total': str(total), 'perPage': str(per_page)}}})


def lf_artist(name, playcount, mbid=''):
    return {'name': name, 'playcount': str(playcount), 'mbid': mbid}


def lf_library(pages_overall, pages_12m=None):
    """A Last.fm stub answering user.gettopartists by period and page."""
    pages_12m = pages_12m or {1: lf_page([], 1, 0, total=0)}

    def answer(params):
        pages = pages_12m if params.get('period') == '12month' else pages_overall
        spec = pages.get(int(params['page']))
        return spec(params) if callable(spec) else spec
    return answer


def lastfm(answer, min_playcount=None):
    with FakeHTTP() as http:
        http.on('audioscrobbler.com', answer)
        lib = LastFMService('key').fetch_all_user_artists('someone', min_playcount=min_playcount)
    return lib, http


print('Last.fm')
p1 = lf_page([lf_artist('A', 900, MBID_A), lf_artist('B', 500)], 1, 2, total=3, per_page=2)
p2 = lf_page([lf_artist('C', 100)], 2, 2, total=3, per_page=2)
m12 = {1: lf_page([lf_artist('A', 30), lf_artist('B', 12)], 1, 1)}
lib, http = lastfm(lf_library({1: p1, 2: p2}, m12))
check(lib.status == 'ok' and lib.complete, f'two pages + 12 months → ok, complete ({lib.status})')
check(set(k for k, v in lib.overall.items() if k == v['name'].lower()) == {'a', 'b', 'c'}, 'every page read')
check(lib.overall[MBID_A]['playcount'] == 900, 'indexed by MBID too')
check(lib.month12['b']['playcount'] == 12, '12-month playcounts read')

lib, _ = lastfm(lf_library({1: p1, 2: reply(503)}, m12))
check(lib.status == 'partial' and not lib.ok, f'page 2 fails → partial, not ok ({lib.status})')
check(lib.outcome is Outcome.RETRYABLE, 'a 503 is retryable')
lib, http = lastfm(lf_library({1: reply(500)}))
check(lib.status == 'failed', f'page 1 fails → failed ({lib.status})')
check(not any(p.get('period') == '12month' for _, _, p in http.calls), 'no 12-month request after overall failed')
lib, _ = lastfm(lf_library({1: p1, 2: p2}, {1: reply(500)}))
check(lib.status == 'partial' and not lib.ok, '12-month fails → partial')
lib, _ = lastfm(lambda p: reply(200, {'error': 29, 'message': 'Rate Limit Exceeded'}))
check(lib.status == 'failed' and lib.outcome is Outcome.RETRYABLE, 'envelope error 29 on HTTP 200 → failed, retryable')
lib, _ = lastfm(lambda p: reply(200, {'error': 8, 'message': 'Operation failed'}))
check(lib.status == 'failed' and lib.outcome is Outcome.RETRYABLE, 'envelope error 8 → retryable')
lib, http = lastfm(lambda p: reply(400, {'error': 6, 'message': 'User not found'}))
check(lib.status == 'failed' and lib.outcome is Outcome.CONFIG_ERROR, 'error 6 (no such user) → config error')
check(http.count('audioscrobbler.com') == 1, 'a config error is not retried')
lib, _ = lastfm(lambda p: reply(403, {'error': 10, 'message': 'Invalid API key'}))
check(lib.outcome is Outcome.CONFIG_ERROR, 'error 10 (bad key) → config error')
lib, http = lastfm(lambda p: reply(403, {'error': 33, 'message': 'Pro Required'}))
check(lib.outcome is Outcome.CONFIG_ERROR, 'error 33 (Pro required, #77) → config error')
check(http.count('audioscrobbler.com') == 1, 'error 33 is not retried')
lib, _ = lastfm(lambda p: reply(403, {'error': 99, 'message': 'Something new'}))
check(lib.outcome is Outcome.CONFIG_ERROR, 'an unknown code with HTTP 403 → config error')
lib, _ = lastfm(lambda p: reply(403, {'error': 29, 'message': 'Rate Limit Exceeded'}))
check(lib.outcome is Outcome.RETRYABLE, 'rate limit (29) stays retryable even with HTTP 403')
lib, _ = lastfm(lambda p: timeout())
check(lib.status == 'failed' and lib.outcome is Outcome.RETRYABLE, 'timeout → failed')
lib, _ = lastfm(lambda p: reply(200, text='<html>'))
check(lib.status == 'failed', 'malformed JSON → failed')
lib, _ = lastfm(lambda p: reply(200, {'topartists': {'artist': []}}))
check(lib.status == 'failed', 'no paging data → failed')
lib, _ = lastfm(lf_library({1: lf_page([], 1, 0, total=0)}))
check(lib.status == 'ok' and not lib.overall, 'a genuinely empty library (total=0) → ok, empty')
lib, _ = lastfm(lf_library({1: lf_page([], 1, 1, total=40)}))
check(lib.status == 'failed', 'an empty first page that claims artists → failed, not "empty library"')
lib, _ = lastfm(lf_library({1: lf_page([lf_artist('A', 9)], 1, 3), 2: lf_page([], 2, 3)}))
check(lib.status == 'partial', 'an empty page 2 of 3 → partial, not the end')
lib, _ = lastfm(lf_library({1: p1, 2: lf_page([lf_artist('C', 100)], 1, 2, total=3, per_page=2)}))
check(lib.status == 'partial', 'asked for page 2, got page 1 → partial')
lib, _ = lastfm(lf_library({1: p1, 2: lf_page([lf_artist('C', 100)], 2, 5, total=3, per_page=2)}))
check(lib.status == 'partial', 'totalPages changed between pages → partial')
lib, _ = lastfm(lf_library({1: p1, 2: lf_page([], 2, 2, total=3, per_page=2)}))
check(lib.status == 'partial', 'an empty last page when total says 1 more → partial')
lib, _ = lastfm(lf_library({1: lf_page([lf_artist('A', 9)], 1, 2, total=4, per_page=2),
                            2: lf_page([lf_artist('C', 1), lf_artist('D', 1)], 2, 2, total=4, per_page=2)}))
check(lib.status == 'failed', 'a short page before the last → failed (no artists kept from it)')
lib, _ = lastfm(lf_library({1: lf_page([lf_artist('A', 9)], 1, 1, total=2, per_page=50)}))
check(lib.status == 'failed', 'one page with fewer artists than total → failed')
lib, _ = lastfm(lf_library({1: p1, 2: lf_page([lf_artist('C', 100)], 2, 2, total=4, per_page=2)}))
check(lib.status == 'partial', 'total changed between pages → partial')
lib, _ = lastfm(lf_library({1: lf_page([], 1, 3, total=0, per_page=2)}))
check(lib.status == 'failed', 'total=0 with 3 pages (contradictory paging) → failed, not an empty library')
lib, _ = lastfm(lf_library({1: lf_page([{'name': 'A'}], 1, 1)}))
check(lib.status == 'failed', 'artist without a playcount → failed')
lib, _ = lastfm(lf_library({1: lf_page([lf_artist('', 4)], 1, 1)}))
check(lib.status == 'failed', 'artist without a name → failed')
lib, _ = lastfm(lf_library({1: lf_page(lf_artist('Solo', 50), 1, 1)}))
check(lib.ok and lib.overall['solo']['playcount'] == 50, 'a single artist sent as an object')
lib, http = lastfm(lf_library({1: lf_page([lf_artist('A', 900), lf_artist('B', 30)], 1, 4)}, m12), min_playcount=40)
check(lib.ok and not lib.complete, 'stopped at the threshold → ok but not complete')
check(sum(1 for _, _, p in http.calls if 'period' not in p) == 1, 'no pages below the threshold fetched')
lib, _ = lastfm(lf_library({1: lf_page([lf_artist('A', 9, mbid='not-a-uuid')], 1, 1)}))
check(lib.ok and lib.overall['a']['mbid'] is None, 'an invalid MBID from Last.fm is dropped')

print('Last.fm playcount lookup')
overall = {'a': {'name': 'A', 'playcount': 900, 'mbid': MBID_A}, MBID_A: {'name': 'A', 'playcount': 900, 'mbid': MBID_A}}
month12 = {'a': {'name': 'A', 'playcount': 30, 'mbid': None}}  # 12-month entry without the MBID
pc, pc12, mbid = LastFMService.lookup_artist_playcounts('A', MBID_A, overall, month12)
check((pc, pc12) == (900, 30), f'MBID match in one period, name match in the other (got {pc}, {pc12})')
pc, pc12, mbid = LastFMService.lookup_artist_playcounts('A', None, overall, month12)
check(mbid == MBID_A, 'no stored MBID: the one Last.fm reports')
check(LastFMService.lookup_artist_playcounts('Z', None, overall, month12)[:2] == (0, 0), 'absent → 0')


# -- the retry helpers --------------------------------------------------------

print('retry helpers')
check(parse_retry_after('120') == 120, 'Retry-After in seconds')
check(parse_retry_after('Wed, 21 Oct 2015 07:28:00 GMT', now=1445412450) == 30, 'Retry-After as an HTTP date')
check(parse_retry_after('soon') is None, 'unparseable Retry-After ignored')
calls = []
with FakeHTTP() as http:
    res = call_with_retries(lambda: calls.append(1) or retryable('x'), attempts=3, backoff=2.0)
check(len(calls) == 3 and res.failed, 'call_with_retries gives up after its attempts')
check(http.sleeps == [1.0, 2.0], f'with backoff 1s, 2s (got {http.sleeps})')
with FakeHTTP() as http:
    call_with_retries(lambda: retryable('429', status=429, retry_after=20), attempts=2)
check(http.sleeps == [20], f'or as long as it is told to wait (got {http.sleeps})')
calls.clear()
with FakeHTTP() as http:
    call_with_retries(lambda: calls.append(1) or retryable('429', status=429, retry_after=MAX_INLINE_WAIT + 600))
check(len(calls) == 1 and http.sleeps == [], 'a Retry-After longer than we wait inline is not retried in place')

print()
if failures:
    print(f'❌ {len(failures)} check(s) failed')
    sys.exit(1)
print('✅ all provider outcome checks passed')
