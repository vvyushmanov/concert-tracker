"""
What a job tells the web app about its run: one line on stdout, `JOB_RESULT {"summary": …, "error": …}`.
lib/jobRuns.ts stores it in the run's JobRun row, and the admin page shows it (#65).

    job_result(summary='120 play count(s) updated')
    return EXIT_PARTIAL

    if __name__ == '__main__':
        sys.exit(run_job(main))

How the run ended is its exit code. Without the line the web app has only that and the last line of the log.
"""

import json
from typing import Callable, Optional

from utils.logging_config import get_logger, redact

logger = get_logger(__name__)


def job_result(summary: Optional[str] = None, error: Optional[str] = None) -> None:
    """summary: what it did. error: what went wrong, or what a person must look at."""
    clean = {k: redact(v) if v else None for k, v in (('summary', summary), ('error', error))}
    print(f'JOB_RESULT {json.dumps(clean)}', flush=True)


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
