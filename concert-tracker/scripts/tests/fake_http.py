"""
Canned HTTP for the provider tests: no network, no waiting.

    with FakeHTTP() as http:
        http.on('musicbrainz.org', reply(503), reply(200, {'artists': []}))
        result = MusicBrainzService().lookup_artist('X')
    http.calls   # [(host, path, params), ...]

Every request in the process goes through requests.Session.request, which this
replaces; a request without a route fails the test loudly. Each route answers its
replies in order and repeats the last one. A reply may be an exception (raised,
like a timeout) or a function of the request params returning a reply.
time.sleep is replaced too: http.sleeps lists the waits that were asked for.
"""
import json as jsonlib
from unittest import mock
from urllib.parse import urlsplit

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


class UnroutedRequest(AssertionError):
    pass


class FakeHTTP:
    def __init__(self):
        self.routes = []   # [host substring, replies, index]
        self.calls = []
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
        self.calls.append((parts.netloc, parts.path, params))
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
