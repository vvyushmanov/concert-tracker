#!/usr/bin/env python3
"""
Every client of an outside API sends the one generic User-Agent (#91). No network, no database.

    ~/lastfm-parser/venv/bin/python concert-tracker/scripts/tests/test_user_agent.py
"""
import sys

import testenv  # noqa: F401  (first: blocks the network)
from fake_http import FakeHTTP, reply

from database.normalizers.city import CityNormalizer
from services.cover_art_service import CoverArtService
from services.fanart_service import FanartService
from services.lastfm_service import LastFMService
from services.musicbrainz_service import MusicBrainzService
from services.proxy import ProxyManager
from utils.user_agent import USER_AGENT

MBID = '11111111-1111-4111-8111-111111111111'
CLIENTS = {
    'nominatim.openstreetmap.org': lambda: CityNormalizer(None).geocode_result('Berlin', 'Germany'),
    'overpass-api.de': lambda: CityNormalizer(None)._find_largest_nearby_city_overpass(52.5, 13.4, 'Germany'),
    'ws.audioscrobbler.com': lambda: LastFMService('key').fetch_all_user_artists('someone'),
    'musicbrainz.org': lambda: MusicBrainzService().lookup_artist('Sabaton'),
    'webservice.fanart.tv': lambda: FanartService('key').lookup_image(MBID),
    'archive.org': lambda: CoverArtService().lookup_front(MBID),
    'proxy.webshare.io': lambda: ProxyManager(webshare_url='https://proxy.webshare.io/list', validate_on_load=False),
    # The check of each proxy
    'httpbin.org': lambda: ProxyManager(webshare_url='https://proxy.webshare.io/list', validate_on_load=True),
}

failures = 0


def check(cond, msg):
    global failures
    failures += not cond
    print(('  ✅ ' if cond else '  ❌ ') + msg)


check(USER_AGENT == 'ConcertTracker/1.0', f'it names the application only (got {USER_AGENT!r})')
for host, call in CLIENTS.items():
    with FakeHTTP() as http:
        http.on('', reply(400))
        http.on('proxy.webshare.io', reply(200, text='127.0.0.1:1:user:pass'))
        call()
    sent = {agent for (where, _, _), agent in zip(http.calls, http.user_agents) if where == host}
    check(sent == {USER_AGENT}, f'{host} (got {sent or "no request"})')

print('\n❌ FAIL' if failures else '\n✅ PASS')
sys.exit(1 if failures else 0)
