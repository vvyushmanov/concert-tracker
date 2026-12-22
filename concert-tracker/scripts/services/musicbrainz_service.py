"""
MusicBrainz service for fetching artist data
"""

import time
import unicodedata
from typing import List, Dict, Optional, TYPE_CHECKING
from utils import get_logger
from services.http_client import HTTPClient
from utils.validation import is_musicbrainz_id
from services.provider_result import (
    LookupResult, call_with_retries, found, not_found, retryable,
)

if TYPE_CHECKING:
    from services.proxy import ProxyManager

logger = get_logger(__name__)

class MusicBrainzService:
    """Client for MusicBrainz API interactions"""

    BASE_URL = "https://musicbrainz.org/ws/2/"
    RATE_LIMIT_DELAY = 1.1  # MusicBrainz requires 1 request/second minimum
    MAX_RETRIES = 3  # Number of retry attempts
    RETRY_BACKOFF = 2.0  # Exponential backoff multiplier
    USER_AGENT = "ConcertTracker/1.0 (vyushmanov lastfm-parser; contact via github.com/vyushmanov)"

    def __init__(self, proxy_manager: Optional['ProxyManager'] = None, timeout: int = 10):
        """Initialize MusicBrainz service

        Args:
            proxy_manager: Optional ProxyManager for proxy rotation
            timeout: Request timeout in seconds
        """
        self.timeout = timeout
        self.last_request_time = 0
        self.request_count = 0

        # Initialize HTTP client (no FlareSolverr for MusicBrainz API)
        self.http_client = HTTPClient(
            timeout=timeout,
            proxy_manager=proxy_manager,
            use_flaresolverr=False  # Never use FlareSolverr for MusicBrainz API
        )

    def _rate_limit_wait(self):
        """Ensure we respect MusicBrainz rate limiting (1 request/second)"""
        current_time = time.time()
        time_since_last_request = current_time - self.last_request_time

        if time_since_last_request < self.RATE_LIMIT_DELAY:
            sleep_time = self.RATE_LIMIT_DELAY - time_since_last_request
            time.sleep(sleep_time)

        self.last_request_time = time.time()
        self.request_count += 1

    MIN_SCORE = 90  # MusicBrainz search score (0-100) a match must reach

    def lookup_artist(self, artist_name: str) -> LookupResult:
        """Look an artist up by name.

        FOUND (value = the MusicBrainz artist dict) only for a candidate whose
        name or one of its aliases equals ``artist_name`` once case, diacritics
        and spacing are ignored, with a score of at least MIN_SCORE; the
        highest-scored such candidate wins. NOT_FOUND when MusicBrainz answered
        and nothing qualifies (its top-scored unrelated artist is not taken).
        RETRYABLE/CONFIG_ERROR when it did not answer: nothing may be stored.
        """
        url = self.BASE_URL + "artist"
        params = {"query": f'artist:"{artist_name}"', "fmt": "json"}
        headers = {"User-Agent": self.USER_AGENT}

        def attempt() -> LookupResult:
            self._rate_limit_wait()
            response = self.http_client.get(url, max_retries=1, headers=headers, params=params)
            if response is None:
                return self.http_client.last_failure or retryable('no response')
            try:
                data = response.json()
                if not isinstance(data, dict) or not isinstance(data.get("artists"), list):
                    raise ValueError("no 'artists' list")
                candidates = [validate_candidate(a) for a in data["artists"]]
                best, why = pick_match(artist_name, candidates, self.MIN_SCORE)
            except (ValueError, TypeError, AttributeError) as e:
                return retryable(f'malformed reply: {e}', status=response.status_code)
            if best is None:
                return not_found(why)
            return found(best)

        def on_retry(result, nxt, total, wait):
            logger.warning(f"MusicBrainz '{artist_name}': {result.detail} - retrying in {wait:.0f}s ({nxt}/{total})")

        return call_with_retries(attempt, attempts=self.MAX_RETRIES,
                                 backoff=self.RETRY_BACKOFF, on_retry=on_retry)


def normalize_name(name: str) -> str:
    """Case, diacritics and spacing folded: 'Mötley  Crüe' -> 'motley crue'."""
    decomposed = unicodedata.normalize('NFKD', name or '')
    stripped = ''.join(c for c in decomposed if not unicodedata.combining(c))
    return ' '.join(stripped.casefold().split())


def validate_candidate(a) -> Dict:
    """A search result with a valid MBID, a name and a whole-number score, or ValueError."""
    if not isinstance(a, dict):
        raise ValueError('candidate is not an object')
    if not is_musicbrainz_id(a.get('id') or ''):
        raise ValueError(f"candidate without a valid id: {a.get('id')!r}")
    if not isinstance(a.get('name'), str):
        raise ValueError('candidate without a name')
    score = a.get('score')
    if isinstance(score, bool) or not isinstance(score, (int, str)):
        raise ValueError(f'candidate score {score!r}')
    a = dict(a, score=int(score))
    aliases = a.get('aliases') or []
    if not isinstance(aliases, list):
        raise ValueError('aliases is not a list')
    for al in aliases:
        if not isinstance(al, dict) or not isinstance(al.get('name', ''), str):
            raise ValueError(f'alias without a text name: {al!r}'[:120])
    return a


def pick_match(artist_name: str, candidates: List[Dict], min_score: int):
    """(candidate, '') for the one candidate named ``artist_name`` (or with it as an
    alias) at the top score, else (None, why). Two such candidates at the same
    top score are ambiguous: no MBID beats a wrong one."""
    wanted = normalize_name(artist_name)
    if not wanted:
        return None, 'empty name'
    ok = []
    for a in candidates:
        if a['score'] < min_score:
            continue
        names = [a['name']] + [al.get('name') or '' for al in a.get('aliases') or []]
        if any(normalize_name(n) == wanted for n in names):
            ok.append(a)
    if not ok:
        why = f'{len(candidates)} candidate(s), none named so with score >= {min_score}'
        if candidates:
            closest = max(candidates, key=lambda a: a['score'])
            why += f"; closest: {closest['name']!r} (score {closest['score']})"
        return None, why
    top = max(a['score'] for a in ok)
    best = [a for a in ok if a['score'] == top]
    if len({a['id'] for a in best}) > 1:
        return None, f'ambiguous: {len(best)} artists named so at score {top}'
    return best[0], ''
