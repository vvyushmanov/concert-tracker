"""
MusicBrainz service for fetching artist data
"""

import re
import time
import unicodedata
from typing import Callable, List, Dict
from utils import get_logger
from utils.user_agent import HEADERS
from services.http_client import HTTPClient
from utils.validation import is_musicbrainz_id
from services.provider_result import (
    LookupResult, call_with_retries, found, not_found, retryable,
)

logger = get_logger(__name__)

class MusicBrainzService:
    """Client for MusicBrainz API interactions"""

    BASE_URL = "https://musicbrainz.org/ws/2/"
    RATE_LIMIT_DELAY = 1.1  # MusicBrainz requires 1 request/second minimum
    MAX_RETRIES = 3  # Number of retry attempts
    # At times it turns two of three requests away. Eight tries then lose about one
    # lookup in 25, three lose one in three.
    BUSY_RETRIES = 8
    RETRY_BACKOFF = 2.0  # Exponential backoff multiplier

    def __init__(self, timeout: int = 10):
        """Initialize MusicBrainz service

        Args:
            timeout: Request timeout in seconds
        """
        self.timeout = timeout
        self.last_request_time = 0
        self.request_count = 0
        self.http_client = HTTPClient(timeout=timeout)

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

    def _lookup(self, path: str, params: Dict, label: str,
                read: Callable[[Dict], LookupResult]) -> LookupResult:
        """One rate-limited, retried GET; ``read`` turns the JSON object into a
        result and raises ValueError/TypeError/AttributeError/KeyError on a
        malformed one (RETRYABLE: nothing may be stored)."""
        def attempt() -> LookupResult:
            self._rate_limit_wait()
            response = self.http_client.get(self.BASE_URL + path, max_retries=1,
                                            headers=HEADERS,
                                            params={**params, "fmt": "json"})
            if response is None:
                if _is_not_found_body(self.http_client.last_error_response):
                    return not_found("MusicBrainz has no such entity (404)")
                return self.http_client.last_failure or retryable('no response')
            try:
                data = response.json()
                if not isinstance(data, dict):
                    raise ValueError('not a JSON object')
                return read(data)
            except (ValueError, TypeError, AttributeError, KeyError) as e:
                return retryable(f'malformed reply: {e}', status=response.status_code)

        def on_retry(result, nxt, total, wait):
            logger.warning(f"MusicBrainz {label}: {result.detail} - retrying in {wait:.0f}s ({nxt}/{total})")

        return call_with_retries(attempt, attempts=self.MAX_RETRIES, backoff=self.RETRY_BACKOFF,
                                 on_retry=on_retry, busy_attempts=self.BUSY_RETRIES)

    def lookup_artist(self, artist_name: str, by_alias: bool = True) -> LookupResult:
        """Look an artist up by name.

        FOUND (value = the MusicBrainz artist dict) only for a candidate whose
        name or one of its aliases equals ``artist_name`` once case, diacritics,
        spacing and typographic punctuation are ignored, with a score of at
        least MIN_SCORE; the highest-scored such candidate wins, one with the
        name itself before one with the alias. Without ``by_alias`` only the
        name itself counts. NOT_FOUND when MusicBrainz answered
        and nothing qualifies (its top-scored unrelated artist is not taken).
        RETRYABLE/CONFIG_ERROR when it did not answer: nothing may be stored.
        """
        result = self.search_artists(artist_name)
        if not result.found:
            return result
        best, why = pick_match(artist_name, result.value, self.MIN_SCORE, by_alias)
        return found(best) if best is not None else not_found(why)

    def search_artists(self, artist_name: str) -> LookupResult:
        """MusicBrainz's search hits for a name, unfiltered. FOUND: value = a list
        of artist dicts (may be empty)."""
        return self._lookup("artist", {"query": f'artist:"{artist_name}"'}, f"'{artist_name}'",
                            _read_artists)

    MBIDS_PER_REQUEST = 50

    def artists_by_mbid(self, mbids: List[str]) -> LookupResult:
        """Up to MBIDS_PER_REQUEST artists in one request. FOUND: value = {MBID:
        artist dict}. An MBID that is not in it was merged into another artist or
        deleted: ``get_artist`` tells which."""
        if len(mbids) > self.MBIDS_PER_REQUEST:
            raise ValueError(f'{len(mbids)} MBIDs in one request')
        result = self._lookup("artist", {"query": f"arid:({' OR '.join(mbids)})", "limit": 100},
                              f"{len(mbids)} artists by MBID", _read_artists)
        return found({a['id']: a for a in result.value}) if result.found else result

    def get_artist(self, mbid: str) -> LookupResult:
        """One artist by MBID. An MBID that was merged into another artist gives
        that artist: its ``id`` then differs. NOT_FOUND: MusicBrainz has no such MBID."""
        return self._lookup(f"artist/{mbid}", {"inc": "aliases"}, mbid,
                            lambda data: found(validate_candidate({**data, 'score': 100})))

    def spotify_ids(self, mbids: List[str]) -> LookupResult:
        """The IDs on Spotify of up to MBIDS_PER_REQUEST artists in two requests. FOUND:
        value = {MBID: ID}. An artist that is not in it may have a link all the same, that
        the search doesn't know yet: ``lookup_spotify_id`` tells."""
        if len(mbids) > self.MBIDS_PER_REQUEST:
            raise ValueError(f'{len(mbids)} MBIDs in one request')

        def read(data: Dict) -> LookupResult:
            if not isinstance(data.get('urls'), list):
                raise ValueError("no 'urls' list")
            links = [_SPOTIFY_ARTIST.match(url['resource']) for url in data['urls']]
            return found(list(dict.fromkeys(link.group(1) for link in links if link)))
        ids = self._lookup("url", {"query": f"targetid:({' OR '.join(mbids)}) AND url:*open.spotify.com*", "limit": 100},
                           f"links of {len(mbids)} artists", read)
        if not ids.found:
            return ids
        # The search doesn't say that a link has ended
        artists = self.artists_on_spotify(ids.value)
        if not artists.found:
            return artists
        good: Dict[str, str] = {}
        for spotify_id in ids.value:
            for mbid in artists.value.get(spotify_id, []):
                if mbid in mbids:
                    good.setdefault(mbid, spotify_id)
        return found(good)

    def artists_on_spotify(self, spotify_ids: List[str]) -> LookupResult:
        """Whose they are, up to 100 in one request. FOUND: value = {ID: [MBID, ...]}, only
        links that are still good. One MusicBrainz doesn't have is not in it."""
        if not spotify_ids:
            return found({})

        def read(data: Dict) -> LookupResult:
            urls = data.get('urls', [data] if 'resource' in data else None)  # one link comes alone
            if not isinstance(urls, list):
                raise ValueError("no 'urls' list")
            artists: Dict[str, List[str]] = {}
            for url in urls:
                link = _SPOTIFY_ARTIST.match(url['resource'])
                owners = [r['artist']['id'] for r in url['relations'] if r.get('artist') and not r.get('ended')]
                if link and owners:
                    artists[link.group(1)] = owners
            return found(artists)
        result = self._lookup("url", {"resource": [f"https://open.spotify.com/artist/{i}" for i in spotify_ids[:100]],
                                      "inc": "artist-rels"}, f"{len(spotify_ids)} links", read)
        return found({}) if result.not_found else result

    def lookup_spotify_id(self, mbid: str) -> LookupResult:
        """FOUND: value = the artist's ID on Spotify, from their links. NOT_FOUND: no
        such link, or MusicBrainz has no artist with this MBID."""
        return self._lookup(f"artist/{mbid}", {"inc": "url-rels"}, f"links of {mbid}", read_spotify_id)

    COVER_PAGE = 100       # releases per page, MusicBrainz's maximum
    COVER_MAX_PAGES = 5    # pages to choose from; past that, the best so far will do
    COVER_CANDIDATES = 3   # releases to try, should the archive lack the best one's cover

    def lookup_cover_releases(self, mbid: str) -> LookupResult:
        """The artist's releases with a front cover in the Cover Art Archive.

        FOUND: value = up to COVER_CANDIDATES release MBIDs, best first (see
        ``cover_rank``). NOT_FOUND: no release of theirs has a front cover, or
        MusicBrainz has no artist with this MBID. One request per 100 releases:
        MusicBrainz says for each whether the archive has its front cover.
        """
        def read(data: Dict) -> LookupResult:
            releases, count = data.get("releases"), data.get("release-count")
            if not isinstance(releases, list) or isinstance(count, bool) or not isinstance(count, int):
                raise ValueError("no 'releases' list with a count")
            with_cover = [r for r in map(validate_release, releases) if r['cover-art-archive']['front']]
            return found((with_cover, len(releases), count))

        covers: List[Dict] = []
        offset = pages = 0
        while True:
            # A space, not "+": requests encodes it as the "+" MusicBrainz wants.
            page = self._lookup("release", {"artist": mbid, "inc": "release-groups artist-credits",
                                            "limit": self.COVER_PAGE, "offset": offset},
                                f"releases of {mbid}", read)
            if not page.found:
                return page
            with_cover, size, count = page.value
            covers += with_cover
            offset += size
            pages += 1
            if offset >= count or (covers and pages >= self.COVER_MAX_PAGES):
                if not covers:
                    return not_found(f'{count} release(s), none with a front cover')
                best = sorted(covers, key=cover_rank, reverse=True)[:self.COVER_CANDIDATES]
                return found([r['id'] for r in best])
            if size == 0:
                return retryable(f'an empty page at {offset} of {count} releases')


def _is_not_found_body(response) -> bool:
    """MusicBrainz's own "no such entity": a 404 with its JSON error. A bare 404
    page (a proxy, a wrong URL) is not an answer."""
    if response is None or response.status_code != 404:
        return False
    try:
        data = response.json()
    except ValueError:
        return False
    return isinstance(data, dict) and data.get('error') == 'Not Found'


_SPOTIFY_ARTIST = re.compile(r'https?://open\.spotify\.com/(?:intl-[a-z]+/)?artist/([0-9A-Za-z]{22})(?![0-9A-Za-z])')


def read_spotify_id(data: Dict) -> LookupResult:
    """The first link to an artist on Spotify that is still good."""
    relations = data.get('relations')
    if not isinstance(relations, list):
        raise ValueError("no 'relations' list")
    for relation in relations:
        link = _SPOTIFY_ARTIST.match((relation.get('url') or {}).get('resource') or '')
        if link and not relation.get('ended'):
            return found(link.group(1))
    return not_found(f'{len(relations)} link(s), none to an artist on Spotify')


def validate_release(r) -> Dict:
    """A release with a valid id and a front-cover flag, or ValueError."""
    if not isinstance(r, dict) or not is_musicbrainz_id(r.get('id') or ''):
        raise ValueError('release without a valid id')
    archive = r.get('cover-art-archive')
    if not isinstance(archive, dict) or not isinstance(archive.get('front'), bool):
        raise ValueError(f"release {r['id']} without a front-cover flag")
    return r


def cover_rank(release: Dict) -> tuple:
    """How well a release's cover stands for the artist, higher is better: their own
    release before a split with another band, an official one before a bootleg,
    a studio album before an EP, a single, a live album or a compilation; then
    the newest."""
    group = release.get('release-group') or {}
    kind = {'Album': 3, 'EP': 2, 'Single': 1}.get(group.get('primary-type'), 0)
    return (len(release.get('artist-credit') or []) == 1,
            release.get('status') in (None, 'Official'),
            0 if group.get('secondary-types') else kind,
            str(release.get('date') or ''), release['id'])


def _read_artists(data: Dict) -> LookupResult:
    if not isinstance(data.get("artists"), list):
        raise ValueError("no 'artists' list")
    return found([validate_candidate(a) for a in data["artists"]])


# MusicBrainz writes typographic punctuation (Maple’s, Jay‐Z), the listings plain.
_PLAIN_PUNCTUATION = str.maketrans({**dict.fromkeys('‘’‛′´`', "'"), **dict.fromkeys('“”„″', '"'),
                                    **dict.fromkeys('‐‑‒–—―−', '-')})


def normalize_name(name: str) -> str:
    """Case, diacritics, spacing and typographic punctuation folded:
    'Mötley  Crüe' -> 'motley crue', 'Maple’s' -> "maple's"."""
    decomposed = unicodedata.normalize('NFKD', (name or '').translate(_PLAIN_PUNCTUATION))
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


def artist_names(artist: Dict, by_alias: bool = True) -> List[str]:
    aliases = [al.get('name') or '' for al in artist.get('aliases') or []] if by_alias else []
    return [artist['name']] + aliases


def is_named(artist: Dict, name: str, by_alias: bool = True) -> bool:
    """True if the artist's name (or one of its aliases) is ``name``."""
    wanted = normalize_name(name)
    return bool(wanted) and any(normalize_name(n) == wanted for n in artist_names(artist, by_alias))


def pick_match(artist_name: str, candidates: List[Dict], min_score: int, by_alias: bool = True):
    """(candidate, '') for the one candidate named ``artist_name`` at the top score,
    else (None, why). An alias counts only when nobody has the name itself. Two
    such candidates at the same top score are ambiguous: no MBID beats a wrong one."""
    if not normalize_name(artist_name):
        return None, 'empty name'
    scored = [a for a in candidates if a['score'] >= min_score]
    ok = [a for a in scored if is_named(a, artist_name, by_alias=False)]
    if not ok and by_alias:
        ok = [a for a in scored if is_named(a, artist_name)]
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
