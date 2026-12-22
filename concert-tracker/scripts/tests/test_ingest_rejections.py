#!/usr/bin/env python3
"""
Ingest never drops a record silently (#60): every record the writer doesn't
write comes back in `rejected` with its input index, a reason, and whether it is
invalid (a retry won't help) or failed (a retry may). The one exception is a
listing with no lineup yet (#81): normal on the source, so it is only counted,
unless most of a page has none.

Real DB through get_engine() (DATABASE_URL). Writes only rows named __test_rej_*
and removes them; no network (geocode off).

    ~/lastfm-parser/venv/bin/python concert-tracker/scripts/tests/test_ingest_rejections.py
"""
import json
import os
import subprocess
import sys
import tempfile

SCRIPTS = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, SCRIPTS)

from database.config import get_engine  # noqa: E402,F401
from database.models import Artist, ArtistConcert, Concert, ConcertSource, CityMapping, Country  # noqa: E402
from database.writer import ConcertDatabaseWriter  # noqa: E402

P = '__test_rej_'
HOST = 'https://en.concerts-metal.com'
failures = []


def check(cond, msg):
    print(f"  {'✅' if cond else '❌'} {msg}")
    if not cond:
        failures.append(msg)


N = 10  # fixture records __test_rej_0 .. __test_rej_9


def fixture_names():
    return [f'{P}{n}' for n in range(N)], [f'{P}Band {n}' for n in range(N)]


def cleanup(s):
    """Delete exactly the fixture rows (no LIKE: '_' is a wildcard there)."""
    s.rollback()
    names, bands = fixture_names()
    ids = [c.id for c in s.query(Concert).filter(Concert.eventName.in_(names)).all()]
    if ids:
        s.query(ConcertSource).filter(ConcertSource.concertId.in_(ids)).delete(synchronize_session=False)
        s.query(ArtistConcert).filter(ArtistConcert.concertId.in_(ids)).delete(synchronize_session=False)
        s.query(Concert).filter(Concert.id.in_(ids)).delete(synchronize_session=False)
    s.query(Artist).filter(Artist.name.in_(bands)).delete(synchronize_session=False)
    s.commit()


def main():
    writer = ConcertDatabaseWriter(geocode=False)
    s = writer.session
    cm = s.query(CityMapping).order_by(CityMapping.id).first()
    if not cm:
        raise RuntimeError("Need a CityMapping row in the DB")
    city, country = cm.originalCity, s.get(Country, cm.countryId).name
    countries_before = s.query(Country).count()

    def rec(n, **kw):
        d = {
            'event_url': f'{HOST}/concert_-_{P}{n}-99{n}0001.html', 'event_name': f'{P}{n}',
            'date_start': '2027-05-20', 'city': city, 'country': country,
            'performers': [f'{P}Band {n}'], 'ticket_links': [],
        }
        d.update(kw)
        return d

    batch = [
        rec(0),                                   # written
        'not an object',                          # invalid
        rec(2, performers=[]),                    # skipped: no lineup yet (#81)
        rec(3, performers='Band'),                # invalid: not a list
        rec(4, country=''),                       # invalid: no country
        rec(5, country='Narnia'),                 # invalid: unknown country (#32)
        rec(6, event_url=None),                   # invalid: no URL
        rec(7),                                   # written
    ]
    cleanup(s)
    try:
        print("1. writer: written vs rejected")
        writer.write_concerts(batch)
        by_index = {r['index']: r for r in writer.rejected}
        check(sorted(by_index) == [1, 3, 4, 5, 6], f'rejected indexes {sorted(by_index)}')
        check(all(r['kind'] == 'invalid' for r in writer.rejected), 'all of them invalid (no retry)')
        check(writer.stats['skipped_no_lineup'] == 1, 'a listing with no lineup yet is skipped and counted')
        check(by_index[3]['reason'] == 'performers is not a list of strings', 'performers type checked')
        check(by_index[4]['reason'] == 'no country', 'missing country')
        check('unknown country' in by_index[5]['reason'] and 'Narnia' in by_index[5]['reason'],
              f"unknown country named ({by_index[5]['reason']})")
        check(by_index[1]['event_url'] is None and by_index[5]['event_url'].endswith('9950001.html'),
              'URL kept when there is one')
        s.expire_all()
        written = s.query(Concert).filter(Concert.eventName.in_(fixture_names()[0])).all()
        check(sorted(c.eventName for c in written) == [P + '0', P + '7'], 'the good records around them were written')
        check(s.query(Country).count() == countries_before, 'no country row created for Narnia')

        print("1b. no lineup: normal for a few listings, a broken parser for most of a page (#81)")
        writer.rejected, writer.stats['skipped_no_lineup'] = [], 0
        writer.write_concerts([rec(2, performers=[])])
        writer.write_concerts([rec(2, performers=[]) for _ in range(5)] + [rec(0) for _ in range(5)])
        check(not writer.rejected and writer.stats['skipped_no_lineup'] == 6,
              'a lone listing, and half of a page, are skipped')
        writer.stats['skipped_no_lineup'] = 0
        writer.write_concerts([rec(2, performers=[]) for _ in range(6)] + [rec(0) for _ in range(4)])
        check([r['index'] for r in writer.rejected] == list(range(6))
              and {(r['reason'], r['kind']) for r in writer.rejected} == {('no performers', 'invalid')}
              and writer.stats['skipped_no_lineup'] == 0,
              'most of a page without lineups: rejected, so the batch is PARTIAL')
        writer.rejected = []
        writer.write_concerts([rec(2, performers=[], _lineups_missing=True)])
        check([r['reason'] for r in writer.rejected] == ['no performers'],
              'such a record stays rejected when it is retried on its own')

        print("2. a missing venue (null from the agent) is written, not retried")
        writer.rejected = []
        writer.write_concerts([rec(8, venue=None)])
        s.expire_all()
        c8 = s.query(Concert).filter_by(eventName=P + '8').first()
        check(not writer.rejected and c8 is not None and c8.venue == '', 'null venue stored as empty')

        print("3. replaying an older observation keeps the newer data")
        import time
        now = int(time.time())
        writer.observed_at = now
        writer.write_concerts([rec(9, venue=P + 'new venue')])
        writer.observed_at = now - 3600  # a batch from an hour ago, retried now
        writer.write_concerts([rec(9, venue=P + 'old venue')])
        writer.observed_at = None
        s.expire_all()
        c9 = s.query(Concert).filter_by(eventName=P + '9').first()
        check(c9 is not None and c9.venue == P + 'new venue', 'venue from the later scrape kept')
        check(writer.stats['concerts_stale_skipped'] == 1, 'counted as a stale replay')

        print("4. a listing on the page counts as listed, written or not (#92)")
        def listed():
            s.expire_all()
            return s.get(ConcertSource, 'cm:9990001').listedAt
        written_at = s.get(ConcertSource, 'cm:9990001').lastSeenAt
        for i, (what, kw) in enumerate([
                ('no lineup any more', {'performers': []}),
                ('rejected (no country)', {'country': None}),
                ('failed to write', {'venue': 'x' * 5000})], 1):
            writer.observed_at = now + i * 60
            writer.write_concerts([rec(9, **kw)])
            check(listed() == now + i * 60, what)
        writer.observed_at = now
        writer.write_concerts([rec(9, performers=[])])
        check(listed() == now + 180, 'an older observation does not turn it back')
        check(s.get(ConcertSource, 'cm:9990001').lastSeenAt == written_at,
              'lastSeenAt still says when its data was last written')
        writer.observed_at, writer.rejected = None, []

        print("5. ingest_json.py reports rejected in INGEST_RESULT")
        with tempfile.NamedTemporaryFile('w', suffix='.json', delete=False) as f:
            json.dump([rec(5, country='Narnia'), rec(2, performers=[])], f)
            path = f.name
        try:
            out = subprocess.run([sys.executable, os.path.join(SCRIPTS, 'ingest_json.py'), '--input-json', path],
                                 cwd=SCRIPTS, capture_output=True, text=True, timeout=120,
                                 env={**os.environ, 'INGEST_GEOCODE': '0'})
        finally:
            os.unlink(path)
        line = next((ln for ln in out.stdout.splitlines() if ln.startswith('INGEST_RESULT ')), None)
        check(out.returncode == 0 and line is not None, f'exit 0 with a result line (exit {out.returncode})')
        result = json.loads(line[len('INGEST_RESULT '):]) if line else {}
        check([r['index'] for r in result.get('rejected', [])] == [0], 'the invalid record reported, by index')
        check(result.get('skipped') == 1, 'the listing with no lineup yet counted as skipped')
    finally:
        cleanup(s)
        s.close()

    print(f"\n{'FAILED: ' + str(len(failures)) if failures else 'All checks passed'}")
    return 1 if failures else 0


if __name__ == '__main__':
    sys.exit(main())
