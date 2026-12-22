"""
Fanart.tv API service for fetching artist images
"""

import requests
from typing import Optional, Tuple
from utils import get_logger
from utils.user_agent import HEADERS
from services.provider_result import (
    LookupResult, call_with_retries, classify_exception, found, not_found,
    result_from_response, retryable,
)

logger = get_logger(__name__)


class FanartService:
    """Client for fanart.tv API interactions"""

    BASE_URL = "https://webservice.fanart.tv/v3/music"
    MAX_RETRIES = 3  # Number of retry attempts
    RETRY_BACKOFF = 2.0  # Exponential backoff multiplier

    def __init__(self, api_key: str, timeout: int = 10):
        """Initialize Fanart service

        Args:
            api_key: fanart.tv API key
            timeout: Request timeout in seconds
        """
        self.api_key = api_key
        self.timeout = timeout
    
    def lookup_image(self, mbid: str) -> LookupResult:
        """Find an image for an MBID.

        FOUND: value = (image_url, image_type), by priority artistthumb >
        artistbackground > hdmusiclogo > newest albumcover. NOT_FOUND: fanart.tv
        answered that it has no images (v3: 200 {} or an entry without image
        lists; its JSON "Not found" 404). RETRYABLE: 429, 5xx, timeout,
        connection error, a malformed or error body, a bare 404. CONFIG_ERROR:
        401/403 (key) or another 4xx. Only NOT_FOUND may be cached as "no image".
        """
        url = f"{self.BASE_URL}/{mbid}"
        params = {'api_key': self.api_key}

        def attempt() -> LookupResult:
            try:
                response = requests.get(url, params=params, timeout=self.timeout, headers=HEADERS)
            except requests.RequestException as e:
                return classify_exception(e)
            try:
                data = response.json()
            except ValueError:
                data = None
            if response.status_code == 404:
                # fanart.tv's own "no such entry" (JSON); a bare 404 page is a
                # proxy or URL problem, not an answer about this MBID.
                if isinstance(data, dict) and 'not found' in str(data.get('error message', '')).lower():
                    return not_found('no entry (404)')
                return retryable('HTTP 404 without fanart.tv\'s not-found body', status=404)
            bad = result_from_response(response)
            if bad is not None:
                return bad
            try:
                if not isinstance(data, dict):
                    raise ValueError('not a JSON object')
                if data.get('status') == 'error' or 'error message' in data or 'error' in data:
                    raise ValueError(f"error body: {str(data)[:120]}")
                if data and not (_ENTRY_KEYS & data.keys()):
                    # Not {} and nothing fanart.tv puts in an artist entry: some
                    # other body (a maintenance notice), not an answer.
                    raise ValueError(f"unrecognised body: {str(data)[:120]}")
                image = pick_image(data)
            except (ValueError, TypeError, AttributeError) as e:
                return retryable(f'malformed reply: {e}', status=response.status_code)
            # v3 answers an unknown MBID with 200 {} and a known one without
            # images with no image lists: both are a real "no image".
            return found(image) if image else not_found('no images')

        def on_retry(result, nxt, total, wait):
            logger.warning(f"fanart.tv {mbid}: {result.detail} - retrying in {wait:.0f}s ({nxt}/{total})")

        return call_with_retries(attempt, attempts=self.MAX_RETRIES,
                                 backoff=self.RETRY_BACKOFF, on_retry=on_retry)


# Keys of a fanart.tv v3 music entry (name, its MBID, image lists).
_ENTRY_KEYS = {'name', 'mbid_id', 'albums', 'artistthumb', 'artistbackground', 'hdmusiclogo',
               'musiclogo', 'musicbanner', 'cdart', 'albumcover'}


def _top(items, key):
    """The item with the highest ``key``; ValueError on a malformed list."""
    if items is None:
        return None
    if not isinstance(items, list):
        raise ValueError('image list is not a list')
    for i in items:
        if not isinstance(i, dict) or not isinstance(i.get('url'), str) or not i['url'].startswith('http'):
            raise ValueError('image entry without a url')
    return max(items, key=lambda x: int(x.get(key, 0) or 0)) if items else None


def pick_image(data: dict) -> Optional[Tuple[str, str]]:
    """(url, type) of the best image in a fanart.tv music reply, or None."""
    for kind in ('artistthumb', 'artistbackground', 'hdmusiclogo'):
        best = _top(data.get(kind), 'likes')
        if best:
            return best['url'], kind
    covers = []
    albums = data.get('albums') or {}
    if not isinstance(albums, dict):
        raise ValueError('albums is not an object')
    for album in albums.values():
        if not isinstance(album, dict):
            raise ValueError('album is not an object')
        album_covers = album.get('albumcover') or []
        if not isinstance(album_covers, list):
            raise ValueError('albumcover is not a list')
        covers.extend(album_covers)
    best = _top(covers, 'id')  # newest album (highest id)
    return (best['url'], 'albumcover') if best else None
