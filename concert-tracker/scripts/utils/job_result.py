"""
What a job tells the web app about its run: one line on stdout, `JOB_RESULT {"summary": …, "error": …}`.
lib/jobRuns.ts stores it in the run's JobRun row, and the admin page shows it (#65).

    job_result(summary='12 MBIDs found, 3 images')
    return EXIT_PARTIAL

    if __name__ == '__main__':
        sys.exit(run_job(main))

How the run ended is its exit code. Without the line the web app has only that and the last line of the log.

A run that takes long also says how far it is (JobProgress, #192): Global settings shows it.
"""

import json
import time
from typing import Callable, Optional, Sequence

from utils.logging_config import get_logger, redact

logger = get_logger(__name__)


def job_result(summary: Optional[str] = None, error: Optional[str] = None) -> None:
    """summary: what it did. error: what went wrong, or what a person must look at."""
    clean = {k: redact(v) if v else None for k, v in (('summary', summary), ('error', error))}
    print(f'JOB_RESULT {json.dumps(clean)}', flush=True)


class JobProgress:
    """How far a run is: `JOB_PROGRESS {"step": …, "n": …, "steps": …, "done": …, "of": …, "found": …}` on stdout.
    lib/jobRuns.ts keeps the last one, lib/jobProgress.ts has the words for each step.

        progress = JobProgress(['mbids', 'images'])
        progress.start('images', len(artists))
        progress.at(120, found=31)
    """

    EVERY_S = 5

    def __init__(self, steps: Sequence[str]):
        self.steps = list(steps)
        self._step = ''
        self._of = 0
        self._said_at = 0.0

    def start(self, step: str, of: int = 0) -> None:
        """`of`: how many there are to do. 0: not known yet."""
        self._step, self._of = step, of
        self._say(0, 0)

    def at(self, done: int, found: int = 0) -> None:
        """Said at most every EVERY_S seconds, so a loop may call it each time."""
        if time.monotonic() - self._said_at >= self.EVERY_S:
            self._say(done, found)

    def _say(self, done: int, found: int) -> None:
        if not self.steps:
            return
        self._said_at = time.monotonic()
        said = {'step': self._step, 'n': self.steps.index(self._step) + 1, 'steps': len(self.steps),
                'done': done, 'of': self._of, 'found': found}
        print(f'JOB_PROGRESS {json.dumps(said)}', flush=True)


NO_PROGRESS = JobProgress([])  # nobody waits: it says nothing


def describe(e: BaseException) -> str:
    """An exception in one line. SQLAlchemy's go on with the statement and its parameters."""
    first = next(iter(str(e).strip().splitlines()), '')
    return f'{type(e).__name__}: {first}'.rstrip(': ')


def run_job(main: Callable[[], int]) -> int:
    """main(), and an exception that nobody caught is reported, too."""
    try:
        return main()
    except Exception as e:
        logger.error(f'Failed: {describe(e)}', exc_info=True)
        job_result(error=describe(e))
        return 1
