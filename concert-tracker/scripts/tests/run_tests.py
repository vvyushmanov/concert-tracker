#!/usr/bin/env python3
"""
Run the Python tests: every tests/test_*.py, each in its own process.

    eval "$(tools/test-db.sh up)"
    ~/lastfm-parser/venv/bin/python concert-tracker/scripts/tests/run_tests.py            # all
    ~/lastfm-parser/venv/bin/python concert-tracker/scripts/tests/run_tests.py scenario   # names containing "scenario"

The order is random (--seed repeats one) and doesn't matter: a test that leaves
the database other than it found it fails here, so none can lean on another's
leftovers. One at a time, because some checks count whole tables; all of them
take well under a minute. smoke/ (live providers) is never run from here.
"""
import argparse
import glob
import os
import random
import subprocess
import sys
import time

import testenv

from sqlalchemy import inspect, text

TIMEOUT = 300  # seconds, per test


def table_checksums(engine):
    """{table: checksum of its rows}: two equal results mean equal contents."""
    with engine.connect() as db:
        testenv.take_lock(db)  # a test of another run cleans up before it lets go of this
        tables = inspect(db).get_table_names()
        rows = db.execute(text('CHECKSUM TABLE ' + ', '.join(f'`{t}`' for t in tables))).all()
        testenv.release_lock(db)
    return {name.split('.', 1)[1]: checksum for name, checksum in rows}


def run(path):
    """(problem or None, output) of one test file."""
    test = subprocess.Popen([sys.executable, path], stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                            text=True, errors='replace')
    try:
        output, _ = test.communicate(timeout=TIMEOUT)
    except subprocess.TimeoutExpired:
        test.terminate()  # it still cleans up
        try:
            output, _ = test.communicate(timeout=30)
        except subprocess.TimeoutExpired:
            test.kill()
            output, _ = test.communicate()
        return f'no result in {TIMEOUT} s', output
    return (f'exit {test.returncode}' if test.returncode else None), output


def main():
    parser = argparse.ArgumentParser(description='Run the Python tests (tests/test_*.py).')
    parser.add_argument('names', nargs='*', help='only the tests whose file name contains one of these')
    parser.add_argument('--seed', type=int, default=random.randrange(10_000), help='order of the tests')
    parser.add_argument('-v', '--verbose', action='store_true', help="print passing tests' output too")
    args = parser.parse_args()

    if not os.environ['DATABASE_URL']:
        sys.exit(f'DATABASE_URL is not set. {testenv.START_ONE}')
    paths = sorted(p for p in glob.glob(os.path.join(testenv.TESTS, 'test_*.py'))
                   if not args.names or any(n in os.path.basename(p) for n in args.names))
    if not paths:
        sys.exit('No such test.')
    random.Random(args.seed).shuffle(paths)
    print(f'{len(paths)} test files, --seed {args.seed}', flush=True)

    from database.config import get_engine
    engine = get_engine()
    in_ci = os.environ.get('GITHUB_ACTIONS') == 'true'
    failed = []
    before = table_checksums(engine)
    for path in paths:
        name = os.path.basename(path)[:-len('.py')]
        started = time.monotonic()
        problem, output = run(path)
        after = table_checksums(engine)
        changed = sorted(t for t in after if after[t] != before.get(t))
        before = after  # the next test isn't to blame
        if changed:
            left = f'left the database changed: {", ".join(changed)} (create rows through testenv.Fixtures)'
            problem = f'{problem}; {left}' if problem else left
        print(f'{"❌" if problem else "✅"} {name} ({time.monotonic() - started:.1f} s)'
              + (f': {problem}' if problem else ''), flush=True)
        if problem:
            failed.append(name)
        if problem or args.verbose or in_ci:
            print(f'::group::{name}' if in_ci else '-' * 80)
            print(output.rstrip())
            print('::endgroup::' if in_ci else '-' * 80, flush=True)

    print(f'\n{len(paths) - len(failed)} of {len(paths)} passed'
          + (f'. Failed: {", ".join(sorted(failed))}. Same order again: --seed {args.seed}' if failed else ''))
    return 1 if failed else 0


if __name__ == '__main__':
    sys.exit(main())
