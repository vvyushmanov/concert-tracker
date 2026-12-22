"""HTTP client of the outside APIs: one session, retries, and why a request failed."""

import time
from typing import Optional

import requests

from services.provider_result import (
    MAX_INLINE_WAIT, classify_exception, is_retryable_status, parse_retry_after,
    result_from_response, retryable as retryable_result,
)
from utils import get_logger
from utils.user_agent import HEADERS

logger = get_logger(__name__)

# In English: Nominatim answers in the local language otherwise, and its names become the cities'.
DEFAULT_HEADERS = {**HEADERS, 'Accept-Language': 'en'}


class HTTPClient:
    """GET and POST with retries. A request that failed returns None, and says why in
    ``last_failure`` (a LookupResult: status, Retry-After) and ``last_error_response``
    (the HTTP error behind it, if there was a reply), so a caller can tell a provider
    outage from "nothing there"."""

    def __init__(self, timeout: int = 15, proxy_manager: None = None, use_flaresolverr: bool = False):
        # The last two are for database/normalizers/city.py, which still names them (#70).
        self.timeout = timeout
        self.session = requests.Session()
        self.last_failure = None
        self.last_error_response = None

    def get(self, url: str, max_retries: int = 3, headers: Optional[dict] = None, **kwargs) -> Optional[requests.Response]:
        return self._request('GET', url, max_retries, headers, **kwargs)

    def post(self, url: str, max_retries: int = 3, headers: Optional[dict] = None, **kwargs) -> Optional[requests.Response]:
        return self._request('POST', url, max_retries, headers, **kwargs)

    def _request(self, method: str, url: str, max_retries: int, headers: Optional[dict], **kwargs) -> Optional[requests.Response]:
        self.last_failure = None
        for attempt in range(1, max_retries + 1):
            self.last_error_response = None
            logger.debug(f'{method} {url}')
            try:
                response = self.session.request(method, url, timeout=self.timeout, headers={**DEFAULT_HEADERS, **(headers or {})}, **kwargs)
                response.raise_for_status()
                return response
            except requests.RequestException as e:
                retry_after = None
                retryable = True
                if e.response is not None:
                    self.last_error_response = e.response
                    status = e.response.status_code
                    detail = f'HTTP {status}'
                    retry_after = parse_retry_after(e.response.headers.get('Retry-After'))
                    retryable = is_retryable_status(status)
                    self.last_failure = result_from_response(e.response) or retryable_result(detail, status=status)
                else:
                    self.last_failure = classify_exception(e)
                    detail = self.last_failure.detail

            # A 4xx other than 408/425/429 answers the same every time. A Retry-After longer
            # than we'd wait here ends the attempts too: the caller decides when to come back.
            if not retryable or (retry_after or 0) > MAX_INLINE_WAIT or attempt == max_retries:
                # With max_retries=1 the caller retries and logs the outcome itself
                # (provider lookups): one failed attempt is not yet an error.
                (logger.warning if max_retries > 1 else logger.debug)(f'{method} {url} failed: {detail}')
                return None
            delay = max(attempt, retry_after or 0)  # 1 s, 2 s, 3 s... or Retry-After
            logger.warning(f'{method} {url} failed ({attempt}/{max_retries}): {detail} - retrying in {delay:.0f}s')
            time.sleep(delay)
        return None

    def close(self) -> None:
        self.session.close()
