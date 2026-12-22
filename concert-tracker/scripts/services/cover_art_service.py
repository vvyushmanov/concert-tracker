"""
Cover Art Archive: the front cover of a MusicBrainz release.

The archive (MusicBrainz + Internet Archive) keeps each release's covers in the
archive.org item ``mbid-<release MBID>``. This asks archive.org directly and
gives the file's own address, not coverartarchive.org's: that one only
redirects here, and took 5-13 s to do so when measured (#69), longer than the
7 s Next's image optimizer waits.

No key. The covers belong to their copyright holders; the archive offers them
"at your own risk", so they are linked, never copied into this project.
"""

import time

import requests

from services.provider_result import (
    LookupResult, call_with_retries, classify_exception, found, not_found,
    result_from_response, retryable,
)
from utils import get_logger

logger = get_logger(__name__)


class CoverArtService:
    BASE_URL = 'https://archive.org'
    USER_AGENT = 'ConcertTracker/1.0'
    RATE_LIMIT_DELAY = 1.0  # seconds between requests; archive.org publishes no number
    MAX_RETRIES = 3
    RETRY_BACKOFF = 2.0

    def __init__(self, timeout: int = 15):
        self.timeout = timeout
        self._last_request = 0.0

    def _get(self, path: str) -> requests.Response:
        wait = self._last_request + self.RATE_LIMIT_DELAY - time.time()
        if wait > 0:
            time.sleep(wait)
        self._last_request = time.time()
        return requests.get(self.BASE_URL + path, timeout=self.timeout,
                            headers={'User-Agent': self.USER_AGENT})

    def lookup_front(self, release_id: str) -> LookupResult:
        """The front cover of a release, 500 px wide.

        FOUND: value = (image_url, 'frontcover'). NOT_FOUND: the item has no
        front image, or archive.org confirms that it has no such item or index
        (or has taken it down). Anything else is a failure: nothing may be stored.
        """
        item = f'mbid-{release_id}'

        def attempt() -> LookupResult:
            try:
                response = self._get(f'/download/{item}/index.json')
                if response.status_code in (403, 404):
                    return self._why_refused(item, response.status_code)
            except requests.RequestException as e:
                return classify_exception(e)
            bad = result_from_response(response)
            if bad is not None:
                return bad
            try:
                front = _front_image(response.json())
            except (ValueError, TypeError, AttributeError) as e:
                return retryable(f'malformed reply: {e}', status=response.status_code)
            if front is None:
                return not_found(f'{item} has no front cover')
            return found((f'{self.BASE_URL}/download/{item}/{item}-{front}_thumb500.jpg', 'frontcover'))

        def on_retry(result, nxt, total, wait):
            logger.warning(f"Cover Art Archive {release_id}: {result.detail} - "
                           f"retrying in {wait:.0f}s ({nxt}/{total})")

        return call_with_retries(attempt, attempts=self.MAX_RETRIES,
                                 backoff=self.RETRY_BACKOFF, on_retry=on_retry)

    def _why_refused(self, item: str, status: int) -> LookupResult:
        """A download URL that answered 403 or 404, explained by the item's metadata:
        {} for an item that doesn't exist, is_dark for one taken down, else its
        file list. The error page alone could be a wrong URL or a proxy, and
        a 403 is about this item, not about us: there is no key to refuse."""
        response = self._get(f'/metadata/{item}')
        failed = result_from_response(response)
        if failed is not None:
            return retryable(f'HTTP {status}, and its metadata: {failed.detail}',
                             status=response.status_code, retry_after=failed.retry_after)
        try:
            data = response.json()
            if data == {} or data.get('is_dark') is True:
                return not_found(f'no item {item}')
            if 'index.json' not in [f['name'] for f in data['files']]:
                return not_found(f'{item} has no index')
        except (ValueError, TypeError, AttributeError, KeyError) as e:
            return retryable(f'HTTP {status}, and malformed metadata: {e}', status=response.status_code)
        return retryable(f'HTTP {status} for an item that exists', status=status)


def _front_image(index):
    """The id of the front image in an item's index.json, None if it has none
    (or no 500 px version of it yet); ValueError on a malformed index."""
    if not isinstance(index, dict) or not isinstance(index.get('images'), list):
        raise ValueError("no 'images' list")
    for image in index['images']:
        if not isinstance(image, dict) or not isinstance(image.get('front'), bool):
            raise ValueError('image without a front flag')
        if image['front'] and '500' in (image.get('thumbnails') or {}):
            image_id = str(image.get('id') or '')
            if not image_id.isdigit():
                raise ValueError(f'image id {image_id!r}')
            return image_id
    return None
