#!/usr/bin/env python3
"""
The Last.fm client sends the one generic User-Agent (#91). The others: tests/metadata-providers.test.ts.
No network, no database.

    ~/lastfm-parser/venv/bin/python concert-tracker/scripts/tests/test_user_agent.py
"""
import sys

import testenv  # noqa: F401  (first: blocks the network)
from fake_http import FakeHTTP, reply

from services.lastfm_service import LastFMService
from utils.user_agent import USER_AGENT

CLIENTS = {
    'ws.audioscrobbler.com': lambda: LastFMService('key').fetch_all_user_artists('someone'),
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
        call()
    sent = {agent for (where, _, _), agent in zip(http.calls, http.user_agents) if where == host}
    check(sent == {USER_AGENT}, f'{host} (got {sent or "no request"})')

print('\n❌ FAIL' if failures else '\n✅ PASS')
sys.exit(1 if failures else 0)
