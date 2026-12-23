"""
Canned HTTP for the provider tests: no network, no waiting.

    with FakeHTTP() as http:
        http.on('musicbrainz.org', reply(503), reply(200, {'artists': []}))
        result = MusicBrainzService().lookup_artist('X')
    http.calls   # [(host, path, params), ...]
    http.user_agents   # the User-Agent of each of them (None: the library's own)
    http.languages     # their Accept-Language

Every request in the process goes through requests.Session.request, which this
replaces; a request without a route fails the test, even if the code under test
swallows the error. Each route answers its
replies in order and repeats the last one. A reply may be an exception (raised,
like a timeout) or a function of the request params returning a reply.
time.sleep is replaced too: http.sleeps lists the waits that were asked for.

The metadata job also asks MusicBrainz for each artist's links (services/spotify_ids.py). Unless a
test is about those, FakeHTTP(links=True), the answer is "none", and they are not in http.calls.
"""
import json as jsonlib
from unittest import mock
from urllib.parse import urlsplit

import testenv

import requests
from requests.structures import CaseInsensitiveDict


def reply(status=200, json=None, text=None, headers=None):
    """A canned response: JSON body, or raw text (e.g. an HTML error page)."""
    if text is None:
        text = jsonlib.dumps(json) if json is not None else ''
    return {'status': status, 'text': text, 'headers': headers or {}}


def timeout():
    return requests.Timeout('read timed out')


def conn_error():
    return requests.ConnectionError('connection refused')


def lastfm_page(artists, page, total_pages, total=None, per_page=None):
    """One user.gettopartists page. By default every page is full (perPage =
    this page's size) and total matches: a consistent library."""
    n = len(artists) if isinstance(artists, list) else 1
    per_page = per_page or max(n, 1)
    if total is None:
        total = n if total_pages <= 1 else per_page * total_pages
    return reply(200, {'topartists': {'artist': artists, '@attr': {
        'page': str(page), 'totalPages': str(total_pages), 'total': str(total), 'perPage': str(per_page)}}})


def lastfm_library(overall, month12):
    """A reply for audioscrobbler.com: a user's top artists of all time and of the last 12
    months, each a list of {'name', 'playcount', 'mbid'}."""
    def answer(params):
        return lastfm_page(month12 if params.get('period') == '12month' else overall, int(params['page']), 1)
    return answer


class UnroutedRequest(AssertionError):
    pass


class FakeHTTP:
    def __init__(self, links=False):
        self.links = links
        self.routes = []   # [host substring, replies, index]
        self.calls = []
        self.user_agents = []
        self.languages = []
        self.sleeps = []
        self._patches = []

    def on(self, where, *replies):
        """Answer requests whose host+path contains ``where``; later routes win."""
        self.routes.insert(0, [where, list(replies), 0])
        return self

    def count(self, host):
        return sum(1 for h, _, _ in self.calls if host in h)

    # -- the fake transport --------------------------------------------------

    def _request(self, _session, method, url, params=None, **kwargs):
        parts = urlsplit(url)
        params = dict(params or {})
        if not self.links and (params.get('inc') == 'url-rels' or parts.path == '/ws/2/url'):
            return _response(method, url, reply(200, {'relations': [], 'urls': []}))
        self.calls.append((parts.netloc, parts.path, params))
        headers = kwargs.get('headers') or {}
        self.user_agents.append(headers.get('User-Agent'))
        self.languages.append(headers.get('Accept-Language'))
        where = parts.netloc + parts.path
        for route in self.routes:
            if route[0] in where:
                replies, i = route[1], route[2]
                spec = replies[min(i, len(replies) - 1)]
                route[2] = i + 1
                if callable(spec):
                    spec = spec(params)
                if isinstance(spec, BaseException):
                    raise spec
                return _response(method, url, spec)
        testenv.network_attempts.append(where)
        raise UnroutedRequest(f'unexpected request: {method} {url}')

    def __enter__(self):
        fake = self

        def request(session, method, url, *args, **kwargs):
            if args:  # Session.request(method, url, params, ...) positional
                kwargs.setdefault('params', args[0])
            return fake._request(session, method, url, **kwargs)

        self._patches = [
            mock.patch('requests.sessions.Session.request', request),
            mock.patch('time.sleep', lambda s: self.sleeps.append(s)),
        ]
        for p in self._patches:
            p.start()
        return self

    def __exit__(self, *exc):
        for p in reversed(self._patches):
            p.stop()
        return False


def _response(method, url, spec):
    r = requests.Response()
    r.status_code = spec['status']
    r._content = spec['text'].encode('utf-8')
    r.headers = CaseInsensitiveDict(spec['headers'])
    r.url = url
    r.reason = 'Fake'
    r.encoding = 'utf-8'
    r.request = requests.Request(method.upper(), url).prepare()
    return r
