"""
Spotify's photos of artists (#181), by the exact ID (Artist.spotifyId), 50 at once.

With the app's own key (SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET, docs/SPOTIFY.md): these
requests are for no user, and need none to be connected. What is asked for a user is in the
web app (lib/spotify/).
"""

import time
from typing import Callable, Dict, List, Optional

import requests

from services.provider_result import (
    LookupResult, call_with_retries, classify_exception, config_error, found,
    result_from_response, retryable,
)
from utils import get_logger
from utils.user_agent import HEADERS

logger = get_logger(__name__)


class SpotifyService:
    ACCOUNTS_URL = 'https://accounts.spotify.com/api/token'
    ARTISTS_URL = 'https://api.spotify.com/v1/artists'
    IDS_PER_REQUEST = 50
    RATE_LIMIT_DELAY = 0.5  # seconds between requests; Spotify publishes no number, and the web app asks with the same key

    def __init__(self, client_id: str, client_secret: str, timeout: int = 15):
        self._key = (client_id, client_secret)
        self.timeout = timeout
        self._token: Optional[str] = None
        self._token_until = 0.0
        self._last_request = 0.0

    def photos(self, spotify_ids: List[str]) -> LookupResult:
        """FOUND: value = {ID: image_url}. An artist without a photo, or one Spotify doesn't
        have any more, is not in it."""
        if len(spotify_ids) > self.IDS_PER_REQUEST:
            raise ValueError(f'{len(spotify_ids)} artists in one request')

        def read(data: dict) -> LookupResult:
            photos: Dict[str, str] = {}
            # In the order asked: one that was merged comes back with another ID
            for spotify_id, artist in zip(spotify_ids, data['artists'], strict=True):
                images = artist['images'] if artist else []  # "widest first"
                if images:
                    if not images[0]['url'].startswith('https://'):
                        raise ValueError('an image without an address')
                    photos[spotify_id] = images[0]['url']
            return found(photos)

        def attempt() -> LookupResult:
            token = self._access()
            if not token.found:
                return token
            return self._request(lambda: requests.get(
                self.ARTISTS_URL, params={'ids': ','.join(spotify_ids)}, timeout=self.timeout,
                headers={**HEADERS, 'Authorization': f'Bearer {token.value}'}), read)

        def on_retry(result, nxt, total, wait):
            logger.warning(f"Spotify: {result.detail} - retrying in {wait:.0f}s ({nxt}/{total})")

        return call_with_retries(attempt, on_retry=on_retry)

    def _access(self) -> LookupResult:
        """The app's access token. It lasts an hour."""
        if self._token is not None and time.time() < self._token_until:
            return found(self._token)

        def read(data: dict) -> LookupResult:
            self._token = data['access_token']
            self._token_until = time.time() + int(data['expires_in']) - 60
            return found(self._token)
        result = self._request(lambda: requests.post(
            self.ACCOUNTS_URL, data={'grant_type': 'client_credentials'}, auth=self._key,
            timeout=self.timeout, headers=HEADERS), read)
        if result.status == 400:  # how Spotify says that it doesn't know the ID or the secret
            return config_error('client ID or secret refused', status=401)
        return result

    def _request(self, send: Callable[[], requests.Response], read: Callable[[dict], LookupResult]) -> LookupResult:
        wait = self._last_request + self.RATE_LIMIT_DELAY - time.time()
        if wait > 0:
            time.sleep(wait)
        self._last_request = time.time()
        try:
            response = send()
        except requests.RequestException as e:
            return classify_exception(e)
        bad = result_from_response(response)
        if bad is not None:
            return bad
        try:
            return read(response.json())
        except (ValueError, KeyError, TypeError, AttributeError) as e:
            return retryable(f'malformed reply: {type(e).__name__}: {e}', status=response.status_code)
