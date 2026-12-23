"""
Last.fm API service for fetching artist data and playcounts.

Every call returns an explicit outcome: a Last.fm error, a timeout or a partial
download is never handed on as "the user has no plays" (#63).
"""

import time
from dataclasses import dataclass, field
from typing import Dict, List, Optional, Tuple

import requests

from services.provider_result import (
    LookupResult, Outcome, call_with_retries, classify_exception, config_error,
    found, not_found, parse_retry_after, result_from_response, retryable,
)
from utils import get_logger
from utils.user_agent import HEADERS
from utils.validation import is_musicbrainz_id

logger = get_logger(__name__)

# Last.fm API error codes (https://www.last.fm/api/errorcodes). They come in a
# JSON body {"error": n, "message": ...}, also on HTTP 200.
_RETRYABLE_CODES = {8, 11, 16, 29}           # operation failed, offline, temporary, rate limit
# Bad method/format/key/session/signature; 33: the key's owner needs a Pro
# subscription for this method (#77). Any other code sent with HTTP 401/403 is
# a refusal too: retrying it can't help.
_CONFIG_CODES = {2, 3, 4, 5, 9, 10, 13, 14, 15, 26, 27, 33}
LASTFM_INVALID_PARAMETERS = 6                # user/artist not found, among others


@dataclass
class LastfmLibrary:
    """A user's top artists for both periods, and whether they are complete.

    status: 'ok' (both periods fully fetched), 'partial' (some pages failed),
    'failed' (nothing usable). Only an 'ok' library may be written as
    playcounts: an artist absent from it has 0 plays in that period (or, for
    the overall period fetched with a threshold, fewer than ``overall_min``).
    """
    status: str
    overall: Dict[str, Dict] = field(default_factory=dict)
    month12: Dict[str, Dict] = field(default_factory=dict)
    detail: str = ''
    outcome: Optional[Outcome] = None  # of the failure, when not ok
    overall_min: Optional[int] = None  # overall fetched only down to this playcount
    asked_at: Optional[int] = None  # Unix ts before the first request: later plays aren't in it

    @property
    def ok(self) -> bool:
        return self.status == 'ok'

    @property
    def complete(self) -> bool:
        """ok and fetched to the end in both periods: absence means 0 plays."""
        return self.ok and self.overall_min is None


class LastFMService:
    """Client for Last.fm API interactions"""

    BASE_URL = "https://ws.audioscrobbler.com/2.0/"
    PAGE_SIZE = 500
    MAX_PAGES = 100           # 50,000 artists per period; beyond that the library is partial
    PAGE_DELAY = 0.25         # Last.fm asks for at most ~5 requests a second
    MAX_RETRIES = 3

    def __init__(self, api_key: str, timeout: int = 30):
        self.api_key = api_key
        self.timeout = timeout

    # -- one request -----------------------------------------------------------

    def _request(self, params: Dict, not_found_codes=frozenset()) -> LookupResult:
        """GET one API method. FOUND carries the decoded JSON object."""
        query = dict(params, api_key=self.api_key, format='json')
        try:
            response = requests.get(self.BASE_URL, params=query, timeout=self.timeout,
                                    headers=HEADERS)
        except requests.RequestException as e:
            return classify_exception(e)

        try:
            data = response.json()
        except ValueError:
            data = None

        # The error envelope wins over the HTTP status: Last.fm sends it with 200
        # as well as with 4xx/5xx.
        if isinstance(data, dict) and 'error' in data:
            return self._envelope_result(data, response, not_found_codes)

        bad = result_from_response(response)
        if bad is not None:
            return bad
        if not isinstance(data, dict):
            return retryable('malformed reply: not a JSON object', status=response.status_code)
        return found(data)

    @staticmethod
    def _envelope_result(data: Dict, response, not_found_codes) -> LookupResult:
        try:
            code = int(data.get('error'))
        except (TypeError, ValueError):
            code = -1
        detail = f"Last.fm error {code}: {data.get('message', '')}".strip()
        if code in not_found_codes:
            return not_found(detail)
        if (code in _CONFIG_CODES or code == LASTFM_INVALID_PARAMETERS
                or (code not in _RETRYABLE_CODES and response.status_code in (401, 403))):
            return config_error(detail, status=response.status_code)
        return retryable(detail, status=response.status_code,
                         retry_after=parse_retry_after(response.headers.get('Retry-After')))

    def _request_with_retries(self, params: Dict, what: str,
                              not_found_codes=frozenset()) -> LookupResult:
        def on_retry(result, nxt, total, wait):
            logger.warning(f"Last.fm {what}: {result.detail} - retrying in {wait:.0f}s ({nxt}/{total})")
        return call_with_retries(lambda: self._request(params, not_found_codes),
                                 attempts=self.MAX_RETRIES, on_retry=on_retry)

    # -- a user's library ------------------------------------------------------

    def _fetch_period(self, user: str, period: Optional[str],
                      stop_below: Optional[int]) -> Tuple[Dict[str, Dict], Optional[LookupResult]]:
        """All pages of user.gettopartists for one period.

        Returns (artists, failure): failure is None only when the period was
        provably fetched to its end (or, with stop_below, down to that
        playcount). Every page must carry its paging data, be the page asked
        for, and hold well-formed artists; a page short of the end must not be
        empty. Anything else is a failure, never "no more artists".
        """
        label = period or 'overall'
        artists: Dict[str, Dict] = {}
        page = 1
        total_pages = total_artists = None
        while True:
            params = {'method': 'user.gettopartists', 'user': user,
                      'limit': self.PAGE_SIZE, 'page': page}
            if period:
                params['period'] = period
            res = self._request_with_retries(params, f'{label} page {page}')
            if res.failed:
                return artists, res
            try:
                items, got_page, pages, total, per_page = self._parse_page(res.value)
                if got_page != page:
                    raise ValueError(f'asked for page {page}, got page {got_page}')
                if total_pages is None:
                    total_pages, total_artists = pages, total
                elif (pages, total) != (total_pages, total_artists):
                    raise ValueError(f'paging changed from {total_pages} pages/{total_artists} artists '
                                     f'to {pages}/{total}')
                # Every page but the last is full, and the last holds the rest:
                # a short page means artists are missing, not that there are none.
                expected = per_page if page < total_pages else total - (total_pages - 1) * per_page
                if not 0 <= expected <= per_page or (total and expected == 0):
                    raise ValueError(f'paging data contradicts itself: {total} artists, '
                                     f'{total_pages} pages of {per_page}')
                if len(items) != expected:
                    raise ValueError(f'page {page} of {total_pages} has {len(items)} artists, '
                                     f'expected {expected} (total {total}, {per_page} a page)')
                lowest = self._add_artists(artists, items)
            except (TypeError, ValueError, AttributeError, KeyError) as e:
                return artists, retryable(f'malformed reply on {label} page {page}: {e}',
                                          status=res.status)

            if page >= total_pages:
                return artists, None
            if stop_below is not None and lowest is not None and lowest < stop_below:
                return artists, None
            if page >= self.MAX_PAGES:
                return artists, retryable(f'{label}: more than {self.MAX_PAGES} pages, stopped')
            page += 1
            time.sleep(self.PAGE_DELAY)

    @staticmethod
    def _parse_page(data: Dict) -> Tuple[List[Dict], int, int, int, int]:
        """(artists, page, totalPages, total, perPage) of a user.gettopartists
        reply; ValueError if malformed."""
        top = data.get('topartists')
        if not isinstance(top, dict):
            raise ValueError('no topartists object')
        attr = top.get('@attr')
        if not isinstance(attr, dict) or not all(k in attr for k in ('page', 'totalPages', 'total')):
            raise ValueError('no paging data')
        page, total_pages, total = int(attr['page']), int(attr['totalPages']), int(attr['total'])
        per_page = int(attr.get('perPage') or LastFMService.PAGE_SIZE)
        if per_page <= 0 or total < 0:
            raise ValueError(f'paging data perPage={per_page} total={total}')
        if 'artist' not in top:
            raise ValueError('no artist list')
        items = top['artist']
        if isinstance(items, dict):  # a single artist comes as an object
            items = [items]
        if not isinstance(items, list):
            raise ValueError('artist is not a list')
        if total == 0 and items:
            raise ValueError('artists on a page of an empty library')
        if not items and page == 1 and total != 0:
            raise ValueError('an empty first page without total=0')  # not proof of an empty library
        return items, page, max(total_pages, 1), total, per_page

    @staticmethod
    def _add_artists(into: Dict[str, Dict], items: List[Dict]) -> Optional[int]:
        """Index artists by lowercase name and by MBID; return the page's lowest playcount.

        An artist without a name or a whole-number playcount makes the page malformed.
        """
        lowest = None
        for artist in items:
            if not isinstance(artist, dict):
                raise ValueError('artist entry is not an object')
            name = artist.get('name')
            if not isinstance(name, str) or not name.strip():
                raise ValueError('artist without a name')
            name = name.strip()
            playcount = int(artist['playcount'])  # KeyError -> malformed, below
            if playcount < 0:
                raise ValueError(f'negative playcount for {name}')
            lowest = playcount if lowest is None else min(lowest, playcount)
            mbid = (artist.get('mbid') or '').strip()
            mbid = mbid if is_musicbrainz_id(mbid) else None
            data = {'name': name, 'mbid': mbid, 'playcount': playcount}
            # Pages are sorted by playcount: a repeat on a later page is not bigger.
            into.setdefault(name.lower(), data)
            if mbid:
                into.setdefault(mbid, data)
        return lowest

    def fetch_all_user_artists(self, user: str,
                               min_playcount: Optional[int] = None) -> LastfmLibrary:
        """The user's top artists, overall and for the last 12 months.

        Both periods are paged to the end; with min_playcount the overall period
        stops once a page drops below it (enough for a follow threshold, not for
        writing playcounts of artists below it). Keys: lowercase name and MBID.
        """
        logger.info("Fetching the user's artists from Last.fm...")
        asked_at = int(time.time())
        overall, fail_overall = self._fetch_period(user, None, min_playcount)
        if fail_overall is None:
            month12, fail_12 = self._fetch_period(user, '12month', None)
        else:
            # The library can't be complete now; don't spend another request on
            # a provider that just failed (error 29 is a per-IP rate limit).
            month12, fail_12 = {}, None

        failures = [(label, f) for label, f in (('overall', fail_overall), ('12-month', fail_12)) if f]
        if not failures:
            logger.info(f"Loaded {sum(1 for k, v in overall.items() if k == v['name'].lower())} overall "
                        f"and {sum(1 for k, v in month12.items() if k == v['name'].lower())} 12-month artists from Last.fm")
            return LastfmLibrary('ok', overall, month12, overall_min=min_playcount, asked_at=asked_at)

        detail = '; '.join(f'{label}: {f.detail}' for label, f in failures)
        outcome = (Outcome.CONFIG_ERROR if any(f.outcome is Outcome.CONFIG_ERROR for _, f in failures)
                   else Outcome.RETRYABLE)
        status = 'partial' if (overall or month12) else 'failed'
        logger.error(f"Last.fm library fetch {status}: {detail}")
        return LastfmLibrary(status, overall, month12, detail=detail, outcome=outcome,
                             overall_min=min_playcount, asked_at=asked_at)

    # -- one artist ------------------------------------------------------------

    @staticmethod
    def lookup_artist_playcounts(
        artist_name: str,
        artist_mbid: Optional[str],
        overall_dict: Dict[str, Dict],
        month12_dict: Dict[str, Dict]
    ) -> Tuple[int, int, Optional[str]]:
        """Playcounts of one artist from a fetched library.

        Each period is matched on its own: by MBID, then by name. (Matching the
        MBID in one period used to stop the name fallback in the other, giving a
        false zero.) An artist absent from a period gets 0 — only meaningful for
        a complete ('ok') library.

        Returns (overall_playcount, playcount_12month, mbid), mbid being the one
        given or the one Last.fm reports for the name.
        """
        name_key = artist_name.lower()

        def find(d: Dict[str, Dict]) -> Optional[Dict]:
            if artist_mbid and artist_mbid in d:
                return d[artist_mbid]
            return d.get(name_key)

        o, m = find(overall_dict), find(month12_dict)
        mbid = artist_mbid or (o or {}).get('mbid') or (m or {}).get('mbid')
        return (o or {}).get('playcount', 0), (m or {}).get('playcount', 0), mbid
