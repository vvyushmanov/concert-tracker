#!/usr/bin/env python3
"""
M1.5 regression test — concert population is decoupled from user preferences.

Pins the invariant the whole multi-user model relies on:
  * Writing concerts with user_id=None (the global population path the admin
    scan / M2 agent uses) creates ONLY global rows — Concert, Artist,
    ArtistConcert — and NEVER materializes per-user UserConcert / UserArtist.
  * Writing the same shape with a real user_id still materializes the per-user
    rows (proves the guard is about user_id, not a global regression).

Needs a test database (tools/test-db.sh):
    ~/lastfm-parser/venv/bin/python concert-tracker/scripts/tests/test_global_population_decoupled.py
"""
import sys

import testenv

from utils import get_logger, setup_logging
from database.models import Concert, Artist, ArtistConcert, UserConcert, UserArtist
from database.writer import ConcertDatabaseWriter

logger = get_logger(__name__)
setup_logging(verbose=True)

P = '__test_m15_'
CITY, COUNTRY = P + 'City', 'Germany'
GLOBAL_URL = 'https://test-m15.example/global-concert'
USER_URL = 'https://test-m15.example/user-concert'
GLOBAL_ARTIST = P + 'GlobalOnlyBand'
USER_ARTIST = P + 'PerUserBand'


class Suite:
    def __init__(self):
        self.fx = testenv.Fixtures('m15')
        self.fx.city(CITY, COUNTRY)  # known, so the writer doesn't geocode it
        self.session = self.fx.session
        self.results = []
        self.test_user_id = self.fx.user().id

    def refresh(self):
        self.fx.fresh()

    def check(self, ok, msg):
        self.results.append(('PASS' if ok else 'FAIL', msg))
        logger.info(f"  {'✅' if ok else '❌'} {msg}")
        return ok

    def make_concert(self, url, artist):
        return {
            'event_url': url,
            'event_name': P + 'Event',
            'date_start': '2027-01-15',
            'date_end': '2027-01-15',
            'venue': P + 'Venue',
            'city': CITY,
            'country': COUNTRY,
            'performers': [artist],  # no 'matched_artists' → writer links all performers
        }

    # ---- the two scenarios -------------------------------------------------

    def test_global_path(self):
        logger.info("— GLOBAL population (user_id=None) —")
        w = ConcertDatabaseWriter(user_id=None)
        w.write_concerts([self.make_concert(GLOBAL_URL, GLOBAL_ARTIST)])
        w.close()
        self.refresh()

        concert = self.session.query(Concert).filter_by(eventUrl=GLOBAL_URL).first()
        artist = self.session.query(Artist).filter_by(name=GLOBAL_ARTIST).first()
        self.check(concert is not None, 'global Concert row created')
        self.check(artist is not None, 'global Artist row created')
        if concert and artist:
            link = self.session.query(ArtistConcert).filter_by(
                concertId=concert.id, artistId=artist.id).first()
            self.check(link is not None, 'ArtistConcert link created (artist linked to concert)')
            uc = self.session.query(UserConcert).filter_by(concertId=concert.id).count()
            self.check(uc == 0, f'NO UserConcert materialized for global concert (got {uc})')
        if artist:
            ua = self.session.query(UserArtist).filter_by(artistId=artist.id).count()
            self.check(ua == 0, f'NO UserArtist materialized for global artist (got {ua})')

    def test_user_path(self):
        logger.info("— PER-USER population (user_id set) —")
        w = ConcertDatabaseWriter(user_id=self.test_user_id)
        w.write_concerts([self.make_concert(USER_URL, USER_ARTIST)])
        w.close()
        self.refresh()

        concert = self.session.query(Concert).filter_by(eventUrl=USER_URL).first()
        artist = self.session.query(Artist).filter_by(name=USER_ARTIST).first()
        self.check(concert is not None, 'concert row created (user path)')
        if concert:
            uc = self.session.query(UserConcert).filter_by(
                concertId=concert.id, userId=self.test_user_id).count()
            self.check(uc == 1, f'UserConcert materialized when user_id set (got {uc})')
        if artist:
            ua = self.session.query(UserArtist).filter_by(
                artistId=artist.id, userId=self.test_user_id).count()
            self.check(ua == 1, f'UserArtist materialized when user_id set (got {ua})')

    def summary(self):
        passed = sum(1 for r, _ in self.results if r == 'PASS')
        failed = len(self.results) - passed
        logger.info(f"\nTotal: {len(self.results)}, Passed: {passed}, Failed: {failed}")
        return failed == 0


def main():
    s = Suite()
    s.test_global_path()
    s.test_user_path()
    return 0 if s.summary() else 1


if __name__ == '__main__':
    sys.exit(main())
