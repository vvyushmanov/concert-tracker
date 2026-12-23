"""
Circuit breaker for one external provider in one job run, with the cooldown kept
in the database (ProviderCooldown) so the next job — a separate process — honours it.

    guard = ProviderGuard('musicbrainz', session)
    for artist in artists:
        if guard.blocked():
            guard.skip()            # left for a later run, nothing stored
            continue
        result = mb.lookup_artist(artist.name)
        guard.record(result)
        ...
    guard.log_summary()
    exit_code = EXIT_PARTIAL if guard.had_problems else 0

The breaker trips after TRIP_AFTER retryable results in a row, or at once on a
Retry-After longer than the provider-call code waits inline. A provider that is
only busy (LookupResult.busy) is no outage: it is asked on, as fast as it says,
and trips the breaker only after BUSY_TRIP_AFTER lookups in a row lost that way. A config error
(bad key) stops the provider for this run only: fixing the key should work at once.
"""

import math
import time
from typing import Optional

from sqlalchemy import text
from sqlalchemy.orm import Session

from services.provider_result import MAX_INLINE_WAIT, LookupResult, Outcome
from utils import get_logger, redact

logger = get_logger(__name__)

TRIP_AFTER = 3
BASE_COOLDOWN = 15 * 60
BUSY_TRIP_AFTER = 10  # about 5 minutes of refusals only, at MusicBrainz's 8 tries a lookup
MAX_COOLDOWN = 24 * 60 * 60
REREAD_EVERY = 60  # seconds: a long run notices a cooldown another job set


def _fmt(ts: int) -> str:
    return time.strftime('%Y-%m-%d %H:%M:%S UTC', time.gmtime(ts))


class ProviderGuard:
    def __init__(self, provider: str, session: Optional[Session] = None, label: Optional[str] = None):
        self.provider = provider
        self.label = label or provider
        self._session = session
        self.consecutive = 0     # failures in a row, "busy" ones aside
        self.refused = 0         # lookups in a row lost to a busy provider
        self.failures = 0        # RETRYABLE + CONFIG_ERROR results
        self.skipped = 0         # lookups not made because the provider was blocked
        self.until: Optional[int] = None
        self.config_error: Optional[str] = None
        self.last_failure: Optional[str] = None  # or why it is in cooldown
        self.store_errors = 0
        self._read_at = 0.0
        self._load_cooldown()

    # -- state -------------------------------------------------------------------

    def blocked(self, wait: bool = True) -> bool:
        """May the next lookup not be made?

        A pause that is about to end is waited out: a run with many lookups must
        not give up over a few seconds. wait=False: say so at once.
        """
        if self.config_error is not None:
            return True
        if self.until is None and time.time() - self._read_at >= REREAD_EVERY:
            self._load_cooldown()
        if self.until is None:
            return False
        left = self.until - time.time()
        if left > 0 and (left > MAX_INLINE_WAIT or not wait):
            return True
        if left > 0:
            logger.info(f"{self.label}: waiting {left:.0f}s for its pause to end")
            time.sleep(left)
        self.until = None  # expired during the run
        self.refused = 0
        return False

    @property
    def had_problems(self) -> bool:
        return bool(self.failures or self.skipped or self.store_errors)

    def skip(self, n: int = 1) -> None:
        self.skipped += n

    def record(self, result: LookupResult, wait: bool = True) -> None:
        """Count a result.

        wait=False is for a job with no next lookup: it doesn't sleep through a
        short Retry-After, it stores it for the next process to keep.
        """
        if result.outcome in (Outcome.RETRYABLE, Outcome.CONFIG_ERROR):
            self.last_failure = result.detail
        if result.outcome is Outcome.RETRYABLE:
            self.failures += 1
            if result.busy:
                self.refused += 1
                down = self.refused >= BUSY_TRIP_AFTER
            else:
                self.consecutive += 1
                down = self.consecutive >= TRIP_AFTER
            long_wait = result.retry_after is not None and result.retry_after > MAX_INLINE_WAIT
            if down or long_wait:
                self._trip(result)
            elif result.retry_after and not wait:
                self._trip(result, at_least=0)
            elif result.retry_after:
                # A short Retry-After on the last attempt holds for the next
                # lookup too (another artist is still the same provider).
                logger.info(f"{self.label}: waiting {result.retry_after:.0f}s as asked (Retry-After)")
                time.sleep(result.retry_after)
        elif result.outcome is Outcome.CONFIG_ERROR:
            self.failures += 1
            # 401/403: the key is refused, every call will fail. Another 4xx is
            # about this one request: the rest go on.
            if result.status in (401, 403) and self.config_error is None:
                self.config_error = result.detail
                logger.error(f"{self.label}: {result.detail} - check its API key; "
                             f"no more {self.label} calls in this run")
            self._answered()
        else:
            self._answered()

    def _answered(self) -> None:
        self.consecutive = self.refused = 0

    def problem(self) -> Optional[str]:
        """What went wrong with it in this run, in one line. None: nothing."""
        if not self.had_problems:
            return None
        parts = []
        if self.failures:
            parts.append(f"{self.failures} call(s) failed")
        if self.skipped:
            parts.append(f"{self.skipped} lookup(s) skipped")
        if self.store_errors:
            parts.append("its cooldown could not be read or stored")
        why = (f"in cooldown until {_fmt(self.until)}: {self.last_failure}" if self.until
               else f"config error: {self.config_error}" if self.config_error
               else f"last: {self.last_failure}" if self.last_failure else "")
        return f"{self.label}: {', '.join(parts)}{f' ({why})' if why else ''}"

    def log_summary(self) -> None:
        if self.had_problems:
            logger.warning(f"{self.problem()}; nothing was stored for them, a later run retries")

    # -- the stored cooldown -----------------------------------------------------

    def _load_cooldown(self) -> None:
        self._read_at = time.time()
        if self._session is None:
            return
        try:
            with Session(bind=self._session.get_bind()) as s:
                row = s.execute(text('SELECT nextAttemptAt, reason FROM ProviderCooldown '
                                     'WHERE provider = :p'), {'p': self.provider}).first()
        except Exception as e:
            self.store_errors += 1
            logger.error(f"Could not read the {self.label} cooldown: {e}")
            return
        if row and row[0] > int(time.time()) and (self.until is None or row[0] > self.until):
            self.until = int(row[0])
            self.last_failure = row[1]
            logger.warning(f"{self.label} is in cooldown until {_fmt(self.until)} "
                           f"({row[1]}); its lookups wait for a later run")

    def _trip(self, result: LookupResult, at_least: int = BASE_COOLDOWN) -> None:
        if self.until is not None:
            return
        now = int(time.time())
        wait = min(MAX_COOLDOWN, max(at_least, math.ceil(result.retry_after or 0)))
        self.until = now + wait
        so_far = f"{self.refused if result.busy else self.consecutive} failure(s) in a row"
        reason = self.last_failure = redact(f"{so_far}, last: {result.detail}")[:255]
        logger.warning(f"{self.label}: {reason}; pausing it until {_fmt(self.until)}")
        if self._session is None:
            return
        params = {'p': self.provider, 'until': self.until, 'reason': reason, 'now': now}
        try:
            # Own short transaction (the caller's pending changes are not ours to
            # commit); one atomic upsert that never shortens a cooldown.
            with Session(bind=self._session.get_bind()) as s:
                if s.get_bind().dialect.name == 'sqlite':
                    sql = ('INSERT INTO ProviderCooldown (provider, nextAttemptAt, reason, updatedAt) '
                           'VALUES (:p, :until, :reason, :now) ON CONFLICT(provider) DO UPDATE SET '
                           'nextAttemptAt = MAX(nextAttemptAt, excluded.nextAttemptAt), '
                           'reason = excluded.reason, updatedAt = excluded.updatedAt')
                else:
                    sql = ('INSERT INTO ProviderCooldown (provider, nextAttemptAt, reason, updatedAt) '
                           'VALUES (:p, :until, :reason, :now) ON DUPLICATE KEY UPDATE '
                           'nextAttemptAt = GREATEST(nextAttemptAt, VALUES(nextAttemptAt)), '
                           'reason = VALUES(reason), updatedAt = VALUES(updatedAt)')
                s.execute(text(sql), params)
                s.commit()
        except Exception as e:
            self.store_errors += 1
            logger.error(f"Could not store the {self.label} cooldown, other jobs won't see it: {e}")
