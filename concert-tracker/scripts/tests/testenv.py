"""
The environment every Python test runs in. Import it before anything else:

    import testenv  # noqa: F401  (first: refuses a real database, blocks the network)

A test that needs the database also takes its fixtures from here:

    fx = testenv.Fixtures('mytest')
    fx.city('Testville')                   # a CityMapping with coordinates, in Germany
    user = fx.user()                       # __test_mytest_user
    ...                                    # rows written by the code under test count too

Importing it:
  - ends the run unless DATABASE_URL is unset or names a test database (its name
    ends in "_test": CI's, or the one from tools/test-db.sh);
  - ignores .env files, provider keys and proxies of the shell: a test sees the
    same settings everywhere, and .env can't bring a real DATABASE_URL in;
  - blocks every connection except to this machine and the test database. An
    attempt fails the test even when the code under test swallows the error.
    Providers are faked with fake_http.py;
  - gives the test its own temporary directory: the jobs keep their lock files in
    it, so another session's run, or a real one, can't make them exit as busy;
  - makes create_all() fail on a missing table instead of creating it: that is a
    missing migration.

Fixtures puts the database back, when the process ends, to what it was when it
was made: rows added since are deleted, changed ones restored. So a test needs no
cleanup of its own. One test at a time uses the database: a second one waits.

Live-provider scripts are in smoke/ and call testenv.allow_network().
"""
import atexit
import ipaddress
import os
import runpy
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time

TESTS = os.path.dirname(os.path.abspath(__file__))
SCRIPTS = os.path.dirname(TESTS)
sys.path[:0] = [p for p in (SCRIPTS, TESTS) if p not in sys.path]

import dotenv  # noqa: E402
from sqlalchemy import MetaData, inspect, select, text, tuple_  # noqa: E402
from sqlalchemy.engine import make_url  # noqa: E402
from sqlalchemy.exc import ArgumentError, IntegrityError  # noqa: E402

START_ONE = 'Start one: eval "$(tools/test-db.sh up)"'


# -- the database: only one whose name says it is for tests --------------------

def is_test_database(url):
    """Whether the database this URL connects to is named as a test database."""
    try:
        parsed = make_url(url)
    except (ArgumentError, ValueError):
        return False
    # ?database=... in a URL overrides its path when the driver connects.
    return (parsed.database or '').endswith('_test') and not {'db', 'database'} & set(parsed.query)


def _check_database():
    # Setting it, even to nothing, also stops load_dotenv() from filling it in.
    url = os.environ.setdefault('DATABASE_URL', '')
    if url and not is_test_database(url):
        sys.exit(f'REFUSED: tests delete rows, and the database in DATABASE_URL is not named *_test. {START_ONE}')


# -- settings and lock files: none from outside the test ------------------------

_SHELL_ONLY = ('LASTFM_API_KEY', 'LASTFM_USER', 'FANART_API_KEY', 'WEBSHARE_PROXY_URL', 'FLARESOLVERR_URL',
               'COUNTRY_CODES', 'MIN_PLAYCOUNT', 'LOG_LEVEL', 'INGEST_GEOCODE',
               *(v for p in ('HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY') for v in (p, p.lower())))
_real_load_dotenv = dotenv.load_dotenv
_removed_env = {}


def _isolate_settings():
    dotenv.load_dotenv = lambda *args, **kwargs: False
    _removed_env.update({k: os.environ.pop(k) for k in _SHELL_ONLY if k in os.environ})
    own = tempfile.mkdtemp(prefix='ct-test-')
    atexit.register(shutil.rmtree, own, ignore_errors=True)
    os.environ['TMPDIR'] = tempfile.tempdir = own  # subprocesses too


# -- the network: this machine and the test database ---------------------------

class NetworkBlocked(RuntimeError):
    """A test tried to reach the network."""


network_attempts = []  # any entry fails the test at exit; fake_http adds to it too
_real_sockets = {'getaddrinfo': socket.getaddrinfo, 'connect': socket.socket.connect,
                 'connect_ex': socket.socket.connect_ex}


def _block_network():
    allowed = {make_url(os.environ['DATABASE_URL']).host} if os.environ['DATABASE_URL'] else set()

    def check(host):
        name = host.decode() if isinstance(host, bytes) else host
        try:
            local = ipaddress.ip_address(name).is_loopback
        except ValueError:
            local = name in (None, '', 'localhost')
        if not local and name not in allowed:
            network_attempts.append(str(name))
            raise NetworkBlocked(f'a test tried to reach {name}: fake it with fake_http.py')

    def getaddrinfo(host, *args, **kwargs):
        check(host)
        found = _real_sockets['getaddrinfo'](host, *args, **kwargs)
        allowed.update(info[4][0] for info in found)
        return found

    def guarded(real):
        def connect(sock, address):
            if sock.family in (socket.AF_INET, socket.AF_INET6):
                check(address[0])
            return real(sock, address)
        return connect

    socket.getaddrinfo = getaddrinfo
    socket.socket.connect = guarded(_real_sockets['connect'])
    socket.socket.connect_ex = guarded(_real_sockets['connect_ex'])
    atexit.register(_fail_if_network_was_tried)


def _fail_if_network_was_tried():
    if network_attempts:
        print(f'\n❌ FAILED: the test tried to reach the network: {", ".join(sorted(set(network_attempts)))}', file=sys.stderr)
        sys.stdout.flush()
        sys.stderr.flush()
        os._exit(1)  # an exit handler can't change the exit code any other way


def allow_network():
    """For smoke/ only: real network, .env and the shell's keys. Never a real database."""
    socket.getaddrinfo = _real_sockets['getaddrinfo']
    socket.socket.connect = _real_sockets['connect']
    socket.socket.connect_ex = _real_sockets['connect_ex']
    os.environ.update(_removed_env)
    dotenv.load_dotenv = _real_load_dotenv
    # The nearest .env, then the repo's own for what is still missing: Docker leaves an empty
    # concert-tracker/.env behind. DATABASE_URL is set already, if only to nothing, so it stays.
    dotenv.load_dotenv()
    dotenv.load_dotenv(os.path.join(SCRIPTS, '..', '..', '.env'))
    if os.environ['DATABASE_URL']:
        Fixtures('smoke')  # ConfigManager copies the keys into Setting: they go again at exit


# -- the schema: migrations only -----------------------------------------------

_real_create_all = MetaData.create_all


def _create_nothing(self, bind, tables=None, **kwargs):
    if bind.dialect.name == 'sqlite':  # a scratch file, not the migrated database
        return _real_create_all(self, bind, tables=tables, **kwargs)
    have = set(inspect(bind).get_table_names())
    missing = [t.name for t in (tables or self.sorted_tables) if t.name not in have]
    if missing:
        raise AssertionError(f'no such table in the test database, so a migration is missing: {", ".join(missing)}')


# -- subprocesses --------------------------------------------------------------

def run_script(name, *args, timeout=300):
    """Run scripts/<name> as its own process, behind the same guard."""
    return subprocess.run([sys.executable, '-u', os.path.abspath(__file__), os.path.join(SCRIPTS, name), *args],
                          cwd=SCRIPTS, capture_output=True, text=True, timeout=timeout)


# -- one test at a time --------------------------------------------------------

LOCK_WAIT = 300  # seconds


def take_lock(db):
    """Have the test database to ourselves until this connection closes or calls release_lock()."""
    if not db.execute(text("SELECT GET_LOCK('concert-tracker-tests', :s)"), {'s': LOCK_WAIT}).scalar():
        sys.exit(f'Another test has been using this database for {LOCK_WAIT} s.')


def release_lock(db):
    db.execute(text("SELECT RELEASE_LOCK('concert-tracker-tests')"))


# -- fixtures ------------------------------------------------------------------

class Fixtures:
    """Rows for one test, all gone when it ends: see the top of this file."""

    def __init__(self, name):
        from database.config import get_engine
        from sqlalchemy.orm import sessionmaker

        if not os.environ['DATABASE_URL']:
            sys.exit(f'This test needs a test database, and DATABASE_URL is not set. {START_ONE}')
        self.prefix = f'__test_{name}_'
        self.engine = get_engine()
        self._lock = self.engine.connect()
        connected_to = self._lock.execute(text('SELECT DATABASE()')).scalar()
        if not (connected_to or '').endswith('_test'):
            sys.exit(f'REFUSED: connected to {connected_to!r}, which is not named *_test. {START_ONE}')
        take_lock(self._lock)
        self._tables = MetaData()
        self._tables.reflect(self.engine)
        self._before = self._rows()
        self.session = sessionmaker(bind=self.engine)()
        atexit.register(self.close)

    def _rows(self):
        """{table: {primary key: row}}, everything in the database."""
        with self.engine.connect() as db:
            return {t: {tuple(getattr(row, c.name) for c in t.primary_key): row for row in db.execute(select(t))}
                    for t in self._tables.sorted_tables}

    def fresh(self):
        """See what other sessions committed: MariaDB keeps a transaction's first snapshot."""
        self.session.commit()
        self.session.expire_all()
        return self.session

    def _add(self, row):
        row.createdAt = row.updatedAt = int(time.time())
        self.session.add(row)
        try:
            self.session.commit()
        except IntegrityError as e:
            sys.exit(f'{e.orig}\nThis fixture is there already: the test makes it twice, or a killed run left it '
                     'behind (then: tools/test-db.sh down, and up again).')
        return row

    def user(self, name='user', **fields):
        from database.models import User
        return self._add(User(username=self.prefix + name, hashedPassword='x', role='USER', **fields))

    def country(self, name='Germany'):
        from database.normalizers.country import get_or_create_country
        country = get_or_create_country(self.session, name)
        self.session.commit()
        return country

    def city(self, name, country='Germany', latitude=52.5, longitude=13.4):
        """A city the writer already knows, so it asks no geocoder."""
        from database.models import CityMapping, CityNormalized
        country_id = self.country(country).id
        normalized = self._add(CityNormalized(normalizedCity=name, countryId=country_id))
        return self._add(CityMapping(originalCity=name, countryId=country_id, cityNormalizedId=normalized.id,
                                     latitude=latitude, longitude=longitude, source='manual'))

    def artist(self, name, **fields):
        from database.models import Artist
        return self._add(Artist(name=name, **fields))

    def follow(self, user, artist, playcount=0, playcount12month=0, recent=False):
        from database.models import UserArtist
        return self._add(UserArtist(userId=user.id, artistId=artist.id, playcount=playcount,
                                    playcount12month=playcount12month, recent=recent))

    def close(self):
        """Put the database back to what it was at the start. Runs by itself at exit."""
        from sqlalchemy.orm import close_all_sessions

        atexit.unregister(self.close)
        close_all_sessions()  # an open transaction of the test would hold row locks
        now = self._rows()
        with self.engine.begin() as db:
            db.execute(text('SET FOREIGN_KEY_CHECKS = 0'))  # they hold again once every table is back
            for table, before in self._before.items():
                key = tuple_(*table.primary_key)
                stale = [k for k, row in now[table].items() if before.get(k) != row]
                if stale:
                    db.execute(table.delete().where(key.in_(stale)))
                lost = [row._asdict() for k, row in before.items() if now[table].get(k) != row]
                if lost:
                    db.execute(table.insert(), lost)
        self._lock.close()
        self.engine.dispose()


signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))  # so that the exit handlers run
_check_database()
_block_network()  # first: its exit handler ends the process, so it has to run last
_isolate_settings()
MetaData.create_all = _create_nothing

if __name__ == '__main__':  # run_script()'s child process
    del sys.argv[0]
    runpy.run_path(sys.argv[0], run_name='__main__')
