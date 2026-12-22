"""
One request clock per external provider, shared by every process on this host.

The jobs are separate processes (the coordinate backfill, a user's place search),
so a clock kept in memory starts again in each of them, and two at once would go
over a provider's limit. The time of the last call lives in a small locked file.
"""

import fcntl
import os
import tempfile
import time
from typing import Dict

from utils.logging_config import get_logger

logger = get_logger(__name__)

_last_call: Dict[str, float] = {}  # when the file can't be used


def _remaining(last: float, interval: float) -> float:
    # min(): a stamp from the future (the clock was set back) can't block us.
    return min(interval, last + interval - time.time())


def wait_turn(provider: str, interval: float) -> None:
    """Sleep until `interval` seconds after the provider's last call, then claim this one."""
    path = os.path.join(tempfile.gettempdir(), f'concert-tracker-{provider}.clock')
    try:
        with open(path, 'a+') as f:
            fcntl.flock(f, fcntl.LOCK_EX)  # others queue behind us while we wait
            f.seek(0)
            try:
                last = float(f.read() or 0)
            except ValueError:
                last = 0.0
            wait = _remaining(last, interval)
            if wait > 0:
                time.sleep(wait)
            f.seek(0)
            f.truncate()
            f.write(str(time.time()))
        return
    except OSError as e:
        logger.warning(f"No shared clock for {provider} ({e}): pacing this process only")
    wait = _remaining(_last_call.get(provider, 0.0), interval)
    if wait > 0:
        time.sleep(wait)
    _last_call[provider] = time.time()
