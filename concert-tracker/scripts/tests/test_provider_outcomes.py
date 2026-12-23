#!/usr/bin/env python3
"""
Provider replies → outcome (#63, #64). No network, no database.

Every external lookup must tell "the provider answered: nothing there"
(NOT_FOUND, the only result that may be cached) from "the provider did not
answer properly" (RETRYABLE / CONFIG_ERROR: nothing may be stored). HTTP is
canned (tests/fake_http.py): 5xx, 429 with Retry-After, timeouts, connection
errors, empty and malformed replies, Last.fm's error envelope, broken paging.

    ~/lastfm-parser/venv/bin/python concert-tracker/scripts/tests/test_provider_outcomes.py
"""
import os
import sys
import tempfile
import time
from unittest import mock

import testenv  # noqa: F401  (first: no real database, no network)

from fake_http import FakeHTTP, conn_error, reply, timeout  # noqa: E402
from utils import setup_logging  # noqa: E402

setup_logging(verbose=False)

from database.normalizers.city import CityNormalizer  # noqa: E402
from services.fanart_service import FanartService  # noqa: E402
from services.lastfm_service import LastFMService  # noqa: E402
from services.musicbrainz_service import MusicBrainzService  # noqa: E402
from services.provider_guard import BUSY_TRIP_AFTER, ProviderGuard  # noqa: E402
from services.provider_result import (  # noqa: E402
    MAX_INLINE_WAIT, Outcome, call_with_retries, parse_retry_after, retryable)
from utils.shared_clock import wait_turn  # noqa: E402

failures = []


def check(cond, msg):
    print(f"  {'✅' if cond else '❌'} {msg}")
    if not cond:
        failures.append(msg)


def outcome_is(result, outcome, msg):
    check(result.outcome is outcome, f"{msg} → {outcome.value} (got {result.outcome.value}: {result.detail})")


MBID_A = '39a31de6-763d-48b6-a45c-f7cfad58ffd8'
MBID_B = '11111111-2222-3333-4444-555555555555'


# -- MusicBrainz ---------------------------------------------------------------

def mb_artist(name, score=100, mbid=MBID_A, aliases=None):
    a = {'id': mbid, 'name': name, 'score': score}
    if aliases is not None:
        a['aliases'] = [{'name': n} for n in aliases]
    return a


def mb(*replies, name='Sabaton'):
    with FakeHTTP() as http:
        http.on('musicbrainz.org', *replies)
        result = MusicBrainzService().lookup_artist(name)
    return result, http


print('MusicBrainz')
r, _ = mb(reply(200, {'artists': [mb_artist('Sabaton')]}))
outcome_is(r, Outcome.FOUND, 'exact name, score 100')
check(r.found and r.value['id'] == MBID_A, 'the MBID is the candidate\'s')
r, _ = mb(reply(200, {'artists': [mb_artist('Sabaton', score='100')]}))
outcome_is(r, Outcome.FOUND, 'score sent as a string')
r, _ = mb(reply(200, {'artists': [mb_artist('Motley Crue')]}), name='Mötley  Crüe')
outcome_is(r, Outcome.FOUND, 'diacritics and spacing ignored')
for alias_score in (100, 95):
    r, _ = mb(reply(200, {'artists': [mb_artist('James Vader', aliases=['Vader']),
                                      mb_artist('Vader', score=alias_score, mbid=MBID_B)]}), name='Vader')
    check(r.found and r.value['id'] == MBID_B, f'the name itself (score {alias_score}) before an alias (score 100)')
for theirs, ours in (('Maple’s Pet Dinosaur', "Maple's Pet Dinosaur"), ('Jay‐Z', 'Jay-Z'), ('“Weird” Band', '"Weird" Band')):
    r, _ = mb(reply(200, {'artists': [mb_artist(theirs)]}), name=ours)
    outcome_is(r, Outcome.FOUND, f'typographic punctuation: {theirs} is {ours}')
r, _ = mb(reply(200, {'artists': [mb_artist('Maples Pet Dinosaur')]}), name="Maple's Pet Dinosaur")
outcome_is(r, Outcome.NOT_FOUND, 'an apostrophe that is not there is another name')
r, _ = mb(reply(200, {'artists': [mb_artist('Vader (PL)', aliases=['Vader'])]}), name='Vader')
outcome_is(r, Outcome.FOUND, 'matched on an alias')
r, _ = mb(reply(200, {'artists': []}))
outcome_is(r, Outcome.NOT_FOUND, 'empty result')
r, _ = mb(reply(200, {'artists': [mb_artist('Sabaton Tribute', score=100)]}))
outcome_is(r, Outcome.NOT_FOUND, 'top hit with another name (fuzzy) is not taken')
r, _ = mb(reply(200, {'artists': [mb_artist('Sabaton', score=70)]}))
outcome_is(r, Outcome.NOT_FOUND, 'same name below the score threshold')
r, _ = mb(reply(200, {'artists': [mb_artist('Sabaton'), mb_artist('Sabaton', mbid=MBID_B)]}))
outcome_is(r, Outcome.NOT_FOUND, 'two artists of that name at the top score (ambiguous)')
r, _ = mb(reply(200, {'artists': [mb_artist('Sabaton'), mb_artist('Sabaton', score=95, mbid=MBID_B)]}))
check(r.found and r.value['id'] == MBID_A, 'same name, different scores: the higher wins')

r, http = mb(reply(503, text='<html>Service Unavailable</html>'))
outcome_is(r, Outcome.RETRYABLE, '503 every time')
check(http.count('musicbrainz.org') == 3, f'503 retried 3 times in all (got {http.count("musicbrainz.org")})')
r, http = mb(reply(503), reply(200, {'artists': [mb_artist('Sabaton')]}))
outcome_is(r, Outcome.FOUND, '503 then a good reply')
r, http = mb(reply(429, headers={'Retry-After': '120'}))
outcome_is(r, Outcome.RETRYABLE, '429 with a long Retry-After')
check(r.retry_after == 120, f'Retry-After kept (got {r.retry_after})')
check(http.count('musicbrainz.org') == 1, 'a Retry-After longer than we wait inline is not retried in place')
r, http = mb(reply(429, headers={'Retry-After': '5'}), reply(200, {'artists': [mb_artist('Sabaton')]}))
outcome_is(r, Outcome.FOUND, '429 with a short Retry-After, then ok')
check(any(s >= 5 for s in http.sleeps), f'waited the Retry-After (sleeps {http.sleeps})')
r, _ = mb(timeout())
outcome_is(r, Outcome.RETRYABLE, 'timeout')
r, _ = mb(conn_error())
outcome_is(r, Outcome.RETRYABLE, 'connection error')
r, _ = mb(reply(200, text='<html>maintenance</html>'))
outcome_is(r, Outcome.RETRYABLE, '200 with HTML (malformed JSON)')
r, _ = mb(reply(200, []))
outcome_is(r, Outcome.RETRYABLE, '200 [] (not an object)')
r, _ = mb(reply(200, {'count': 0}))
outcome_is(r, Outcome.RETRYABLE, "200 without an 'artists' list")
r, _ = mb(reply(200, {'artists': [{'name': 'Sabaton', 'score': 100}]}))
outcome_is(r, Outcome.RETRYABLE, 'candidate without an id')
r, _ = mb(reply(200, {'artists': [mb_artist('Sabaton', score=None)]}))
outcome_is(r, Outcome.RETRYABLE, 'candidate without a score')
r, _ = mb(reply(200, {'artists': [dict(mb_artist('Other Band'), aliases=[{'name': 42}])]}))
outcome_is(r, Outcome.RETRYABLE, 'an alias without a text name (no crash)')


# -- fanart.tv -----------------------------------------------------------------

def fanart(*replies):
    with FakeHTTP() as http:
        http.on('fanart.tv', *replies)
        result = FanartService('key').lookup_image(MBID_A)
    return result, http


print('fanart.tv')
thumbs = {'artistthumb': [{'url': 'https://a/1.jpg', 'likes': '1'}, {'url': 'https://a/2.jpg', 'likes': '7'}]}
r, _ = fanart(reply(200, thumbs))
check(r.found and r.value == ('https://a/2.jpg', 'artistthumb'), f'the most-liked artistthumb (got {r.value})')
r, _ = fanart(reply(200, {'albums': {'x': {'albumcover': [{'url': 'https://c/1.jpg', 'id': '3'}]},
                                     'y': {'albumcover': [{'url': 'https://c/2.jpg', 'id': '9'}]}}}))
check(r.found and r.value == ('https://c/2.jpg', 'albumcover'), 'no artist image: the newest album cover')
r, _ = fanart(reply(200, {}))
outcome_is(r, Outcome.NOT_FOUND, 'v3 200 {} for an unknown MBID')
r, _ = fanart(reply(200, {'name': 'Sabaton', 'mbid_id': MBID_A}))
outcome_is(r, Outcome.NOT_FOUND, 'an entry without image lists')
r, _ = fanart(reply(404, {'status': 'error', 'error message': 'Not found'}))
outcome_is(r, Outcome.NOT_FOUND, "404 with fanart.tv's not-found body")
r, _ = fanart(reply(404, text='<html>404</html>'))
outcome_is(r, Outcome.RETRYABLE, 'a bare 404 page (proxy, wrong URL)')
r, _ = fanart(reply(200, {'status': 'error', 'error message': 'Something broke'}))
outcome_is(r, Outcome.RETRYABLE, '200 with an error body')
r, http = fanart(reply(401, {'status': 'error', 'error message': 'Invalid API key'}))
outcome_is(r, Outcome.CONFIG_ERROR, '401 (bad key)')
check(http.count('fanart.tv') == 1, 'a refused key is not retried')
r, _ = fanart(reply(429))
outcome_is(r, Outcome.RETRYABLE, '429')
r, _ = fanart(reply(500))
outcome_is(r, Outcome.RETRYABLE, '500')
r, _ = fanart(timeout())
outcome_is(r, Outcome.RETRYABLE, 'timeout')
r, _ = fanart(reply(200, text='not json'))
outcome_is(r, Outcome.RETRYABLE, 'malformed JSON')
r, _ = fanart(reply(200, {'artistthumb': 'https://a/1.jpg'}))
outcome_is(r, Outcome.RETRYABLE, 'artistthumb is not a list')
r, _ = fanart(reply(200, {'artistthumb': [{'likes': '3'}]}))
outcome_is(r, Outcome.RETRYABLE, 'image entry without a url')
r, _ = fanart(reply(200, {'message': 'temporarily unavailable'}))
outcome_is(r, Outcome.RETRYABLE, 'an object that is not a fanart.tv entry (not cached as "no image")')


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


# -- Nominatim -----------------------------------------------------------------

def nominatim(*replies):
    with FakeHTTP() as http:
        http.on('nominatim.openstreetmap.org', *replies)
        result = CityNormalizer(None).geocode_result('tbilisi', 'Georgia')
    return result, http


print('Nominatim')
place = {'lat': '41.69', 'lon': '44.80', 'address': None, 'extratags': {'population': '1100000'}, 'importance': 0.7}
r, _ = nominatim(reply(200, [place]))
check(r.found and r.value['lat'] == 41.69 and r.value['population'] == 1100000, 'a place → found, coordinates parsed')
r, _ = nominatim(reply(200, []))
outcome_is(r, Outcome.NOT_FOUND, 'no match ([])')
r, _ = nominatim(reply(503))
outcome_is(r, Outcome.RETRYABLE, '503')
r, _ = nominatim(reply(429, headers={'Retry-After': '3600'}))
outcome_is(r, Outcome.RETRYABLE, '429')
r, _ = nominatim(timeout())
outcome_is(r, Outcome.RETRYABLE, 'timeout')
r, _ = nominatim(reply(200, text='<html>'))
outcome_is(r, Outcome.RETRYABLE, 'malformed JSON')
r, _ = nominatim(reply(200, {'error': 'Too many requests'}))
outcome_is(r, Outcome.RETRYABLE, 'an object instead of a list')
r, _ = nominatim(reply(200, [{'display_name': 'x'}]))
outcome_is(r, Outcome.RETRYABLE, 'a place without coordinates')
r, _ = nominatim(reply(200, [dict(place, lat='991')]))
outcome_is(r, Outcome.RETRYABLE, 'coordinates out of range')


def places(*replies, query='Paris', limit=5):
    with FakeHTTP() as http:
        http.on('nominatim.openstreetmap.org', *replies)
        result = CityNormalizer(None).search_places(query, limit)
    return result, http


print('Nominatim place search (#38)')
paris = {'lat': '48.8588897', 'lon': '2.3200410', 'name': 'Paris',
         'address': {'state': 'Ile-de-France', 'country': 'France'}}
paris_node = dict(paris, lat='48.8534951', lon='2.3483915')
texas = {'lat': '33.6617962', 'lon': '-95.555513', 'name': 'Paris',
         'address': {'state': 'Texas', 'country': 'United States'}}
r, http = places(reply(200, [paris, paris_node, texas]))
check(r.found and [p['name'] for p in r.value] == ['Paris, Ile-de-France, France', 'Paris, Texas, United States'],
      f'places to choose from, the doubled one once (got {r.value})')
check(r.value[0]['lat'] == 48.85889 and r.value[0]['lon'] == 2.32004, 'coordinates are numbers')
check(http.calls[0][2]['q'] == 'Paris' and http.calls[0][2]['accept-language'] == 'en', 'asked in English')
r, _ = places(reply(200, [{'lat': '38.71', 'lon': '-9.14', 'name': 'Lisbon', 'address': {'state': 'Lisbon', 'country': 'Portugal'}}]))
check(r.value == [{'name': 'Lisbon, Portugal', 'lat': 38.71, 'lon': -9.14}], 'a state named like the city is left out')
lisbon = {'lat': '38.7078', 'lon': '-9.1366', 'name': 'Lisbon', 'address': {'country': 'Portugal'}}
r, _ = places(reply(200, [lisbon, dict(lisbon, lat='39.0', lon='-9.0')]))
check(len(r.value) == 1, 'a city and its wider area under one name: once')
state = {'lat': '43.16', 'lon': '-75.84', 'name': 'New York', 'addresstype': 'state',
         'address': {'state': 'New York', 'country': 'United States'}}
city = dict(state, lat='40.71', lon='-74.01', addresstype='city')
r, _ = places(reply(200, [state, city]))
check([p['lat'] for p in r.value] == [40.71], f'a state named like its city is not offered (got {r.value})')
r, _ = places(reply(200, [state]))
check([p['name'] for p in r.value] == ['New York, United States'], f'the only place by that name is offered (Tokyo is a province) (got {r.value})')
quebec = {'lat': '52.5', 'lon': '-72.2', 'name': 'Quebec', 'addresstype': 'state', 'address': {'state': 'Quebec', 'country': 'Canada'}}
quebec_city = {'lat': '46.8', 'lon': '-71.2', 'name': 'Quebec City', 'addresstype': 'city', 'address': {'state': 'Quebec', 'country': 'Canada'}}
r, _ = places(reply(200, [quebec, quebec_city]))
check([p['name'] for p in r.value] == ['Quebec City, Quebec, Canada'], f'nor a province whose city has a longer name (got {r.value})')
elsewhere = dict(city, address={'state': 'Lincolnshire', 'country': 'United Kingdom'}, lat='53.08', lon='-0.14')
r, _ = places(reply(200, [state, elsewhere]))
check(len(r.value) == 2, f'a namesake in another country does not hide it (got {r.value})')
twin = {'lat': '40.0', 'lon': '-75.0', 'name': 'Newtown', 'addresstype': 'town',
        'address': {'county': 'Bucks County', 'state': 'Pennsylvania', 'country': 'United States'}}
other = dict(twin, lat='41.9', lon='-78.0', address=dict(twin['address'], county='Potter County'))
r, _ = places(reply(200, [twin, other]))
check([p['name'] for p in r.value] == ['Newtown, Bucks County, Pennsylvania, United States',
                                       'Newtown, Potter County, Pennsylvania, United States']
      and 'county' not in r.value[0], f'two of a name in one state: the county too (got {r.value})')
near = dict(other, lat='40.1', lon='-75.1')
r, _ = places(reply(200, [twin, near]))
check(len(r.value) == 2, f'neighbours of one name in two counties are both offered (got {r.value})')
r, _ = places(reply(200, [twin, dict(near, address=twin['address'])]))
check(len(r.value) == 1, f'the same place twice is offered once (got {r.value})')
r, _ = places(reply(200, [paris, texas]), limit=1)
check(len(r.value) == 1, 'at most `limit` places')
r, _ = places(reply(200, []))
outcome_is(r, Outcome.NOT_FOUND, 'nothing by that name')
r, http = places(reply(503), reply(200, [paris]))
outcome_is(r, Outcome.RETRYABLE, '503: one attempt, someone is waiting')
check(http.count('nominatim') == 1, f'no retry (calls {http.count("nominatim")})')
r, _ = places(reply(200, [{'lat': '1', 'lon': '2'}]))
outcome_is(r, Outcome.RETRYABLE, 'a place without a name')

print('shared request clock')
with tempfile.TemporaryDirectory() as tmp, mock.patch('tempfile.gettempdir', lambda: tmp), FakeHTTP() as http:
    wait_turn('test', 1.1)
    first = list(http.sleeps)
    wait_turn('test', 1.1)
    check(first == [] and len(http.sleeps) == 1 and 1.0 < http.sleeps[0] <= 1.1,
          f'the first call goes at once, the next waits its turn (got {http.sleeps})')
    wait_turn('other', 1.1)
    check(len(http.sleeps) == 1, 'another provider has its own clock')
    with open(os.path.join(tmp, 'concert-tracker-test.clock'), 'w') as f:
        f.write(str(time.time() + 9999))
    wait_turn('test', 1.1)
    check(http.sleeps[-1] == 1.1, 'a stamp from the future waits one interval, not hours')
    with open(os.path.join(tmp, 'concert-tracker-test.clock'), 'w') as f:
        f.write('junk')
    wait_turn('test', 1.1)
    check(len(http.sleeps) == 2, 'a damaged file starts over')


# -- the per-run breaker and retry helpers -------------------------------------

print('ProviderGuard (no database)')
g = ProviderGuard('test')
for _ in range(2):
    g.record(retryable('503', status=503))
check(not g.blocked(), 'two failures: still open')
g.record(retryable('503', status=503))
check(g.blocked() and g.had_problems, 'three in a row: blocked, a problem')
g = ProviderGuard('test')
g.record(retryable('503'))
g.record(retryable('503'))
from services.provider_result import found, config_error, not_found  # noqa: E402
g.record(not_found())
g.record(retryable('503'))
check(not g.blocked(), 'an answer in between resets the count')
with FakeHTTP() as http:
    g = ProviderGuard('test')
    g.record(retryable('429', status=429, retry_after=20), wait=False)
    check(http.sleeps == [], 'wait=False: no pause for a short Retry-After')
    left = (g.until or 0) - time.time()
    check(g.blocked(wait=False) and 15 < left <= 20, f'but the provider is left alone for that long (got {left:.0f}s)')
    check(not g.blocked() and len(http.sleeps) == 1 and 15 < http.sleeps[0] <= 20,
          f'a job with more lookups waits that pause out and goes on (got {http.sleeps})')
    http.sleeps.clear()
    g = ProviderGuard('test')
    g.record(retryable('429', status=429, retry_after=20))
    check(http.sleeps == [20], 'by default the next lookup waits for it')
g = ProviderGuard('test')
g.record(retryable('429', status=429, retry_after=MAX_INLINE_WAIT + 600))
check(g.blocked(), 'a long Retry-After blocks at once')
g = ProviderGuard('test')
g.record(config_error('HTTP 401', status=401))
check(g.blocked(), 'a refused key (401) stops the provider for the run')
g = ProviderGuard('test')
g.record(config_error('HTTP 400', status=400))
check(not g.blocked() and g.had_problems, 'another 4xx: this lookup failed, the rest go on')
g = ProviderGuard('test')
g.record(found('x'))
g.record(not_found())
check(not g.had_problems, 'answers only: no problem')

with FakeHTTP() as http:
    g = ProviderGuard('test')
    g.record(retryable('429', status=429, retry_after=20))
check(not g.blocked() and http.sleeps == [20], f'a short Retry-After is waited out before the next lookup ({http.sleeps})')

print('a provider that is only busy (503 with a short Retry-After)')
BUSY = retryable('HTTP 503 (server error)', status=503, retry_after=1)
with FakeHTTP() as http:
    g = ProviderGuard('test')
    for _ in range(2):
        for _ in range(BUSY_TRIP_AFTER - 1):
            g.record(BUSY)
        check(not g.blocked(), f'{BUSY_TRIP_AFTER - 1} lookups in a row turned away: still asked')
        g.record(found('x'))  # starts the count again
    check(http.sleeps == [1] * 2 * (BUSY_TRIP_AFTER - 1), 'a second apart, as it asks')
    check(g.had_problems, 'the lookups it lost are a problem all the same')
    for _ in range(BUSY_TRIP_AFTER):
        g.record(BUSY)
    check(g.blocked() and (g.until or 0) - time.time() > 800, f'{BUSY_TRIP_AFTER} in a row: paused like an outage')
    g.until = int(time.time()) - 1
    check(not g.blocked(), 'the pause is over')
    g.record(BUSY)
    check(not g.blocked(), 'one more refusal does not start the next one')
    g = ProviderGuard('test')
    for failure in (BUSY, retryable('timeout'), BUSY, retryable('timeout'), BUSY, retryable('timeout')):
        g.record(failure)
    check(g.blocked(), 'three timeouts with refusals in between: paused')
    g = ProviderGuard('test')
    g.record(BUSY, wait=False)
    check(g.blocked(wait=False) and (g.until or 0) - time.time() <= 1, 'wait=False: left alone for the second it asks for')
for other, what in ((retryable('503', status=503), 'a 503 that does not say when to come back'),
                    (retryable('429', status=429, retry_after=1), 'a 429: we are too fast'),
                    (retryable('503', status=503, retry_after=MAX_INLINE_WAIT + 1), 'a 503 with a long Retry-After'),
                    (found('x'), 'an answer')):
    check(not other.busy, f'not "busy": {what}')

print('MusicBrainz sheds load')
refused = reply(503, {'error': 'The MusicBrainz web server is currently busy. Please try again later.'},
                headers={'Retry-After': '1', 'X-RateLimit-Zone': 'global'})
r, http = mb(*[refused] * 7, reply(200, {'artists': [mb_artist('Sabaton')]}))
outcome_is(r, Outcome.FOUND, 'refused seven times, answered the eighth')
check(max(http.sleeps) <= 4, f'asked again within 4 s each time (sleeps {http.sleeps})')
r, http = mb(refused)
outcome_is(r, Outcome.RETRYABLE, 'refused every time')
check(http.count('musicbrainz.org') == 8, f'gives up after 8 (got {http.count("musicbrainz.org")})')
r, http = mb(refused, refused, timeout(), refused, timeout(), reply(200, {'artists': [mb_artist('Sabaton')]}))
outcome_is(r, Outcome.FOUND, 'timeouts between the refusals')
r, http = mb(refused, refused, timeout())
check(r.failed and not r.busy and http.count('musicbrainz.org') == 5,
      f'three timeouts end it, whatever came before (got {http.count("musicbrainz.org")})')
r, http = mb(reply(503))
check(http.count('musicbrainz.org') == 3, f'a 503 without Retry-After: 3 tries as before (got {http.count("musicbrainz.org")})')

print('Nominatim inline (scan) path honours the breaker')
with FakeHTTP() as http:
    http.on('nominatim.openstreetmap.org', reply(503))
    # Several normalizers in one process, as several writers have.
    norms = [CityNormalizer(None) for _ in range(4)]
    got = [n._geocode_city(c, 'Georgia') for n, c in zip(norms, ('a', 'b', 'c', 'd'))]
check(got == [None] * 4 and norms[-1]._last_was_rate_limited, 'all fail, flagged as transient')
check(http.count('nominatim') == 9, f'one breaker for all normalizers: the 4th city is not asked (calls {http.count("nominatim")})')

print('retry helpers')
check(parse_retry_after('120') == 120, 'Retry-After in seconds')
check(parse_retry_after('Wed, 21 Oct 2015 07:28:00 GMT', now=1445412450) == 30, 'Retry-After as an HTTP date')
check(parse_retry_after('soon') is None, 'unparseable Retry-After ignored')
calls = []
with FakeHTTP() as http:
    res = call_with_retries(lambda: calls.append(1) or retryable('x'), attempts=3, backoff=2.0)
check(len(calls) == 3 and res.failed, 'call_with_retries gives up after its attempts')
check(http.sleeps == [1.0, 2.0], f'with backoff 1s, 2s (got {http.sleeps})')

print()
if failures:
    print(f'❌ {len(failures)} check(s) failed')
    sys.exit(1)
print('✅ all provider outcome checks passed')
