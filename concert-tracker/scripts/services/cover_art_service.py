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
        front image, or archive.org confirms that it has no such item (or has
        taken it down). Anything else is a failure: nothing may be stored.
        """
        item = f'mbid-{release_id}'

        def attempt() -> LookupResult:
            try:
                response = self._get(f'/download/{item}/index.json')
                if response.status_code in (403, 404) and self._item_is_gone(item):
                    return not_found(f'no item {item}')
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

    def _item_is_gone(self, item: str) -> bool:
        """archive.org's own answer about an item its download URL refused: its
        metadata is {} for an item that doesn't exist and says is_dark for one
        taken down. The error page alone could be a wrong URL or a proxy."""
        response = self._get(f'/metadata/{item}')
        if response.status_code != 200:
            return False
        try:
            data = response.json()
        except ValueError:
            return False
        return data == {} or (isinstance(data, dict) and data.get('is_dark') is True)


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
