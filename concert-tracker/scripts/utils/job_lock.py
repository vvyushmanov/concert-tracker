"""
One run of a job at a time.

    fd = take_lock(LOCK_PATH)
    if fd is None:
        return EXIT_BUSY        # another run is on it
    try:
        ...
    finally:
        release_lock(fd)

An OS advisory lock (flock): the kernel drops it when its holder exits or is killed, so
a dead run never blocks the next one, and a live one can't lose it, however long it takes.
"""

import fcntl
import os
import stat
import time
from typing import Optional


def take_lock(path: str) -> Optional[int]:
    """Take the lock. Returns its fd, or None if a live run holds it."""
    # O_NOFOLLOW + regular-file check: a symlink planted at the path can't make
    # us truncate another file.
    fd = os.open(path, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o644)
    if not stat.S_ISREG(os.fstat(fd).st_mode):
        os.close(fd)
        raise RuntimeError(f"{path} is not a regular file")
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        os.close(fd)
        return None
    os.ftruncate(fd, 0)
    os.write(fd, f"{os.getpid()} {int(time.time())}\n".encode())
    return fd


def release_lock(fd: Optional[int]) -> None:
    # Closing the fd releases the flock. The file stays: unlinking it would let a
    # waiter lock an inode a newcomer no longer sees.
    if fd is not None:
        try:
            os.close(fd)
        except OSError:
            pass
