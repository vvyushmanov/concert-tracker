"""
One piece of work, one transaction, tried again when another writer got in its way (#68).

The ingest, a Last.fm sync and a user following an artist write at the same time, and
each looks for a row before it inserts it. MariaDB refuses the slower one:

    1062  the row it was about to insert is there now
    1020  a row it wanted to change has changed since its transaction began
    1213  the two waited for each other (deadlock)

Nothing repairs that inside the transaction: its snapshot is from before the other's
commit, so a savepoint or INSERT ... ON DUPLICATE KEY still can't see the row. The same
work in a new transaction finds it. lib/retryWrite.ts is the web app's counterpart.
"""
import random
import time
from typing import Callable, TypeVar

from sqlalchemy.exc import DBAPIError
from sqlalchemy.orm import Session
from sqlalchemy.orm.exc import StaleDataError

from utils import get_logger

logger = get_logger(__name__)

T = TypeVar('T')
CONFLICTS = {1020, 1062, 1213}
ATTEMPTS = 4


def is_conflict(error: Exception) -> bool:
    """May the same work succeed in a new transaction?

    A unique key violated by the work itself looks the same as a race; it fails again
    and is raised after the last attempt.
    """
    if isinstance(error, StaleDataError):  # the row to update was deleted meanwhile
        return True
    args = getattr(error.orig, 'args', ()) if isinstance(error, DBAPIError) else ()
    return bool(args) and args[0] in CONFLICTS


def run_in_transaction(session: Session, work: Callable[[], T]) -> T:
    """work() and a commit; both again, in a new transaction, after a conflict.

    work() must start from scratch every time: read what it needs through the session,
    and change nothing outside the database that a second call would change again. It
    must not commit, roll back, or wait for a network. Rows the caller added before are
    committed first, on their own. Raises what the last attempt raised, rolled back.
    """
    session.commit()  # also ends a read that would leave work() with an old snapshot
    for attempt in range(1, ATTEMPTS + 1):
        try:
            result = work()
            session.commit()
            return result
        except Exception as e:
            session.rollback()
            if attempt == ATTEMPTS or not is_conflict(e):
                raise
            logger.debug(f"Another writer was faster, trying again ({attempt}/{ATTEMPTS - 1}): "
                         f"{getattr(e, 'orig', None) or e}")
            time.sleep(attempt * random.uniform(0.01, 0.03))
