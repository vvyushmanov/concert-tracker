#!/usr/bin/env python3
"""
The guard itself (#67): no test runs against a real database, reaches the
network, reads .env or creates a missing table; and every test uses the guard.

Needs a test database (tools/test-db.sh).

    ~/lastfm-parser/venv/bin/python concert-tracker/scripts/tests/test_testenv.py
"""
import ast
import glob
import os
import subprocess
import sys
import tempfile

import testenv

from database.config import get_engine
from sqlalchemy import Column, Integer, MetaData, Table, text

failures = []


def check(cond, msg):
    print(f"  {'✅' if cond else '❌'} {msg}")
    if not cond:
        failures.append(msg)


print('which databases are test ones')
for url, expected in {
    'mysql://ci:ci@127.0.0.1:3306/concerts_test': True,
    'mysql://ci:ci@127.0.0.1:3306/concerts_test?charset=utf8mb4': True,
    'mysql://user:pass@db:3306/concerts': False,
    'mysql://user:pass@db:3306/concerts-backup': False,
    'mysql://user:pass@db:3306/latest': False,
    'mysql://user:pass@db:3306/concerts_test_old': False,
    'mysql://user:pass@db:3306/concerts?name=_test': False,
    'mysql://user:pass@db:3306/concerts_test?database=concerts': False,
    'mysql://user:pass@db:3306/': False,
    'not a url': False,
}.items():
    check(testenv.is_test_database(url) is expected, f'{"test" if expected else "real"}: {url}')

print('every test, and every smoke script, refuses a real database')
FILES = sorted(glob.glob(os.path.join(testenv.TESTS, 'test_*.py'))
               + glob.glob(os.path.join(testenv.TESTS, 'smoke', '*.py')))
check(os.path.abspath(__file__) in map(os.path.abspath, FILES) and any('smoke' in f for f in FILES), f'{len(FILES)} files found')
PROJECT = {os.path.splitext(n)[0] for n in os.listdir(testenv.SCRIPTS)}


def imports_before_guard(path):
    """Project modules (or dotenv) a file imports before testenv; None if it never imports testenv."""
    before = []
    with open(path, encoding='utf-8') as f:
        body = ast.parse(f.read()).body
    for node in body:
        names = ([a.name for a in node.names] if isinstance(node, ast.Import)
                 else [node.module or ''] if isinstance(node, ast.ImportFrom) else [])
        for name in names:
            if name == 'testenv':
                return before
            if name.split('.')[0] in PROJECT | {'dotenv', 'fake_http'}:
                before.append(name)
    return None


for path in FILES:
    found = imports_before_guard(path)
    if found != []:
        check(False, f'{os.path.relpath(path, testenv.TESTS)}: '
                     + ('does not import testenv' if found is None else f'imports {found} before testenv'))


def run(code, **env):
    """Run code in a fresh process that starts like a test does. A variable that is None is not set."""
    with tempfile.TemporaryDirectory() as tmp:
        with open(os.path.join(tmp, 'case.py'), 'w') as f:
            f.write(f'import sys\nsys.path.insert(0, {testenv.TESTS!r})\nimport testenv\n{code}')
        return subprocess.run([sys.executable, f.name], capture_output=True, text=True, timeout=60,
                              env={k: v for k, v in {**os.environ, **env}.items() if v is not None})


# Port 1 answers nobody: had the guard let one of these through, it would say so.
REAL = 'mysql://user:hunter2@127.0.0.1:1/concerts'
done = run('print("went on")', DATABASE_URL=REAL)
check(done.returncode == 1 and 'REFUSED' in done.stderr and not done.stdout, 'a real DATABASE_URL: stopped at the import')
check('hunter2' not in done.stderr, 'without printing the password')
done = subprocess.run([sys.executable, FILES[0]], capture_output=True, text=True, timeout=60,
                      env={**os.environ, 'DATABASE_URL': REAL})
check(done.returncode == 1 and 'REFUSED' in done.stderr, f'the same for {os.path.basename(FILES[0])} itself')

print('no database set')
done = run('from database.config import get_engine\n'
           'try:\n    get_engine()\nexcept ValueError:\n    print("no engine")\n'
           'testenv.Fixtures("x")', DATABASE_URL=None)
check(done.stdout == 'no engine\n' and done.returncode == 1 and 'tools/test-db.sh' in done.stderr,
      'no engine, and Fixtures says how to start one')
with tempfile.NamedTemporaryFile('w', suffix='.env') as f:
    f.write(f'DATABASE_URL={REAL}\nLASTFM_API_KEY=k\n')
    f.flush()
    done = run(f'import dotenv, os\nfrom dotenv import load_dotenv\ndotenv.load_dotenv({f.name!r})\nload_dotenv({f.name!r})\n'
               'print(os.environ.get("DATABASE_URL"), os.environ.get("LASTFM_API_KEY"))', DATABASE_URL=None)
check(done.stdout == ' None\n', f'and a .env brings in neither a database nor keys (got {done.stdout!r})')

print('the network')
done = run('try:\n    import requests\n    requests.get("https://example.com", timeout=5)\nexcept Exception as e:\n'
           '    print(type(e).__name__)')
check(done.stdout == 'NetworkBlocked\n', f'a request is blocked (got {done.stdout!r})')
check(done.returncode == 1 and 'example.com' in done.stderr, 'and fails the test although the error was swallowed')
done = run('import socket\ntry:\n    socket.create_connection(("192.0.2.1", 80), timeout=5)\nexcept Exception as e:\n'
           '    print(type(e).__name__)')
check(done.stdout == 'NetworkBlocked\n' and done.returncode == 1, 'an address without a name is blocked too')
done = run('import requests\nfrom fake_http import FakeHTTP, reply\nwith FakeHTTP() as http:\n'
           '    http.on("known.example", reply(200))\n    print(requests.get("https://known.example/").status_code)\n'
           '    try:\n        requests.get("https://other.example/x")\n    except Exception as e:\n        print(type(e).__name__)')
check(done.stdout == '200\nUnroutedRequest\n' and done.returncode == 1 and 'other.example/x' in done.stderr,
      'a request FakeHTTP has no reply for fails the test too, swallowed or not')

print('subprocesses')
with tempfile.NamedTemporaryFile('w', suffix='.py', dir=testenv.TESTS, prefix='tmp_', delete=False) as f:
    f.write('import sys, requests\nprint(__name__, sys.argv[1:])\n'
            'try:\n    requests.get("https://example.com", timeout=5)\nexcept Exception:\n    pass\n')
try:
    done = testenv.run_script(os.path.relpath(f.name, testenv.SCRIPTS), '--a', 'b')
finally:
    os.unlink(f.name)
check(done.stdout == "__main__ ['--a', 'b']\n", f'run_script runs a script with its arguments (got {done.stdout!r})')
check(done.returncode == 1 and 'example.com' in done.stderr, 'behind the same network guard')

print('settings of the shell, and lock files')
done = run('import os\nprint([k for k in ("LASTFM_API_KEY", "HTTPS_PROXY", "LOG_LEVEL") if k in os.environ])',
           LASTFM_API_KEY='k', HTTPS_PROXY='http://127.0.0.1:9', LOG_LEVEL='DEBUG')
check(done.stdout == '[]\n', 'keys, proxies and switches are dropped')
done = run('import os, tempfile\nprint(tempfile.gettempdir(), os.environ["TMPDIR"])')
mine, inherited = done.stdout.split()
check(mine == inherited != tempfile.gettempdir() and not os.path.exists(mine),
      "its own temporary directory, removed at the end: another session's lock files are elsewhere")

print('fixtures')
engine = get_engine()


def contents():
    """Every row of the tables these fixtures write, read while no other test runs."""
    with engine.connect() as db:
        testenv.take_lock(db)
        rows = {t: db.execute(text(f'SELECT * FROM `{t}` ORDER BY id')).all()
                for t in ('User', 'Country', 'CityNormalized', 'CityMapping', 'Artist', 'UserArtist')}
        testenv.release_lock(db)
    return rows


before = contents()
check(any(u.username == 'admin' for u in before['User']) and any(c.code == 'fr' for c in before['Country']),
      'the seed is there to be damaged')
done = run('fx = testenv.Fixtures("inner")\nfx.city("Innerville", "Iceland")\n'
           'fx.follow(fx.user(), fx.artist("__test_inner_band"))\nprint("made")\nraise RuntimeError("boom")')
check(done.returncode == 1 and done.stdout == 'made\n' and 'boom' in done.stderr, 'a test that crashes in the middle')
check(contents() == before, 'leaves nothing behind, and the seeded rows alone')
done = run('import os, signal\nfx = testenv.Fixtures("inner")\nfx.user()\nos.kill(os.getpid(), signal.SIGTERM)')
check(done.returncode == 143 and contents() == before, 'nor does one that is stopped (SIGTERM)')
done = run('from sqlalchemy import text\nfx = testenv.Fixtures("inner")\n'
           'fx.session.execute(text("UPDATE User SET role = \'USER\' WHERE username = \'admin\'"))\n'
           'n = fx.session.execute(text("DELETE FROM Country WHERE code = \'fr\'")).rowcount\n'
           'fx.session.commit()\nprint(n)')
check(done.stdout == '1\n' and contents() == before, 'rows it changed or deleted are back')
done = run('fx = testenv.Fixtures("inner")\nfx.user()\nfx.user()')
check(done.returncode == 1 and 'there already' in done.stderr and contents() == before, 'the same fixture twice: says so')
fx = testenv.Fixtures('env')
done = run('testenv.LOCK_WAIT = 1\ntestenv.Fixtures("second")')
check(done.returncode == 1 and 'Another test' in done.stderr, 'one test at a time: a second one waits, then gives up')

print('a missing table')
extra = MetaData()
Table('NotMigrated', extra, Column('id', Integer, primary_key=True))
try:
    extra.create_all(fx.engine)
    check(False, 'create_all() on a missing table fails')
except AssertionError as e:
    check('NotMigrated' in str(e), 'create_all() on a missing table fails, and names it')

print(f"\n{'FAILED: ' + str(len(failures)) if failures else 'All checks passed'}")
sys.exit(1 if failures else 0)
