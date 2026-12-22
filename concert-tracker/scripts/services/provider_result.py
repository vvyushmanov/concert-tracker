"""
One result type for every call to an external provider (MusicBrainz, Last.fm,
fanart.tv, Nominatim).

The rule it exists for: a provider that did not answer is not a provider that
said "nothing". Only NOT_FOUND may be stored as a negative result ("checked,
nothing there"); RETRYABLE and CONFIG_ERROR leave the stored data as it was and
make the job end with EXIT_PARTIAL.
"""

import email.utils
import time
from dataclasses import dataclass
from enum import Enum
from typing import Any, Optional

import requests


MAX_INLINE_WAIT = 30.0  # longer Retry-After: give up now, let the cooldown carry it
BUSY_MAX_BACKOFF = 4.0  # between two tries of a busy provider, unless it asks for longer


class Outcome(Enum):
    FOUND = 'found'
    NOT_FOUND = 'not_found'        # the provider answered: there is nothing
    RETRYABLE = 'retryable'        # 429, 5xx, timeout, connection error, malformed reply
    CONFIG_ERROR = 'config_error'  # our key, user name or request is wrong


@dataclass
class LookupResult:
    outcome: Outcome
    value: Any = None
    detail: str = ''
    status: Optional[int] = None
    retry_after: Optional[float] = None  # seconds, from a Retry-After header

    @property
    def found(self) -> bool:
        return self.outcome is Outcome.FOUND

    @property
    def not_found(self) -> bool:
        return self.outcome is Outcome.NOT_FOUND

    @property
    def failed(self) -> bool:
        """The provider did not give an answer: nothing may be stored from this."""
        return self.outcome in (Outcome.RETRYABLE, Outcome.CONFIG_ERROR)

    @property
    def busy(self) -> bool:
        """The provider is up but turned this request away: a 503 that says to come
        back in a moment. MusicBrainz sheds load like that at random, whoever asks
        (X-RateLimit-Zone "global", Retry-After 1), so asking again soon is what
        works, and a run of these does not mean an outage (#157)."""
        return (self.outcome is Outcome.RETRYABLE and self.status == 503
                and self.retry_after is not None and self.retry_after <= MAX_INLINE_WAIT)


def found(value: Any, detail: str = '') -> LookupResult:
    return LookupResult(Outcome.FOUND, value=value, detail=detail)


def not_found(detail: str = '') -> LookupResult:
    return LookupResult(Outcome.NOT_FOUND, detail=detail)


def retryable(detail: str, status: Optional[int] = None,
              retry_after: Optional[float] = None) -> LookupResult:
    return LookupResult(Outcome.RETRYABLE, detail=detail, status=status, retry_after=retry_after)


def config_error(detail: str, status: Optional[int] = None) -> LookupResult:
    return LookupResult(Outcome.CONFIG_ERROR, detail=detail, status=status)


def is_retryable_status(status: int) -> bool:
    return status in (408, 425, 429) or status >= 500


def classify_status(status: int, retry_after: Optional[float] = None,
                    not_found_on_404: bool = False) -> Optional[LookupResult]:
    """The result an HTTP status means, or None for a 2xx (read the body).

    404 is "not found" only where the provider documents it so (fanart.tv: no
    entry for this MBID); elsewhere a 404 is a wrong URL, i.e. our error.
    """
    if 200 <= status < 300:
        return None
    if status == 404 and not_found_on_404:
        return not_found(f'HTTP {status}')
    if is_retryable_status(status):
        kind = 'rate limited' if status == 429 else 'server error' if status >= 500 else 'timeout'
        return retryable(f'HTTP {status} ({kind})', status=status, retry_after=retry_after)
    return config_error(f'HTTP {status}', status=status)


def parse_retry_after(value: Optional[str], now: Optional[float] = None) -> Optional[float]:
    """Seconds to wait from a Retry-After header (delta-seconds or an HTTP date)."""
    if not value:
        return None
    value = value.strip()
    try:
        return max(0.0, float(value))
    except ValueError:
        pass
    try:
        when = email.utils.parsedate_to_datetime(value)
    except (TypeError, ValueError):
        return None
    if when is None:
        return None
    return max(0.0, when.timestamp() - (now if now is not None else time.time()))


def classify_exception(exc: Exception) -> LookupResult:
    """A requests exception (no response) as a result: always retryable."""
    if isinstance(exc, requests.Timeout):
        return retryable('timeout')
    if isinstance(exc, requests.ConnectionError):
        return retryable('connection error')
    return retryable(f'request error: {type(exc).__name__}')


def call_with_retries(call, attempts: int = 3, backoff: float = 2.0,
                      max_wait: float = MAX_INLINE_WAIT, on_retry=None,
                      busy_attempts: Optional[int] = None) -> LookupResult:
    """Run call() -> LookupResult, retrying RETRYABLE results.

    Waits backoff**n seconds, or the provider's Retry-After when longer. A
    Retry-After beyond max_wait ends the attempts at once: the caller's breaker
    turns it into a cooldown instead of holding the job.

    ``busy_attempts``: how often to ask while the provider is only busy (see
    LookupResult.busy), at most BUSY_MAX_BACKOFF seconds apart or as it says. Those
    tries and the other failures are counted apart: neither uses up the other's.
    """
    result = call()
    tries = {True: 0, False: 0}
    while result.outcome is Outcome.RETRYABLE:
        busy = bool(busy_attempts and result.busy)
        tries[busy] += 1
        attempt, total = tries[busy], busy_attempts if busy else attempts
        if attempt >= total:
            return result
        wait = backoff ** (attempt - 1)
        if busy:
            wait = min(wait, BUSY_MAX_BACKOFF)
        if result.retry_after is not None:
            if result.retry_after > max_wait:
                return result
            wait = max(wait, result.retry_after)
        if on_retry:
            on_retry(result, attempt + 1, total, wait)
        time.sleep(wait)
        result = call()
    return result


def result_from_response(response: requests.Response,
                         not_found_on_404: bool = False) -> Optional[LookupResult]:
    """classify_status() for a response, Retry-After included."""
    return classify_status(
        response.status_code,
        retry_after=parse_retry_after(response.headers.get('Retry-After')),
        not_found_on_404=not_found_on_404,
    )
