#!/usr/bin/env python3
"""
Concert dedup by source listing number (#33): renames, reposts, stale primaries.

Real DB through get_engine() (DATABASE_URL). Calls ConcertDatabaseWriter.upsert_concert
directly with listing URLs of the form .../concert_-_<slug>-<number>.html.

    ~/lastfm-parser/venv/bin/python concert-tracker/scripts/tests/test_concert_dedup.py
"""
import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from database.config import get_engine  # noqa: E402
from database.models import Artist, ArtistConcert, Concert, ConcertAlias, ConcertSource, CityMapping, Country  # noqa: E402
from database.writer import ConcertDatabaseWriter, source_id_from_url  # noqa: E402

P = '__test_dedup_'
# Listing numbers far above anything real, so a leftover real row can't collide.
N = {k: str(9_000_000 + i) for i, k in enumerate('ABCDEFGHIJ')}
HOST = 'https://en.concerts-metal.com/concert_-_'

failures = []


def check(cond, msg):
    print(f"  {'✅' if cond else '❌'} {msg}")
    if not cond:
        failures.append(msg)


def url(slug, key, host=HOST):
    return f"{host}{P}{slug}-{N[key]}.html"


class Suite:
    def __init__(self):
        self.engine = get_engine()
        ConcertSource.__table__.create(self.engine, checkfirst=True)
        ConcertAlias.__table__.create(self.engine, checkfirst=True)
        self.writer = ConcertDatabaseWriter(geocode=False)
        self.s = self.writer.session
        cms = self.s.query(CityMapping).order_by(CityMapping.id).all()
        seen, picks = set(), []
        for cm in cms:
            if cm.cityNormalizedId not in seen:
                seen.add(cm.cityNormalizedId)
                picks.append(cm)
            if len(picks) == 2:
                break
        if len(picks) < 2:
            raise RuntimeError("Need CityMapping rows for two different cities in the DB")
        self.cities = [(cm.originalCity, self.s.get(Country, cm.countryId).name) for cm in picks]
        self.city0 = picks[0]

    def data(self, event_url, **kw):
        d = {
            'event_url': event_url, 'event_name': P + 'Event',
            'date_start': '2027-05-20', 'date_end': '2027-05-20',
            'venue': P + 'Venue', 'city': self.cities[0][0], 'country': self.cities[0][1],
            'performers': [P + 'Headliner', P + 'Support'], 'ticket_links': [],
        }
        d.update(kw)
        return d

    def up(self, d):
        c = self.writer.upsert_concert(d)
        self.s.commit()
        return c

    def concerts(self):
        self.s.expire_all()
        return self.s.query(Concert).filter(Concert.eventName.like(P + '%')).order_by(Concert.id).all()

    def sources(self):
        self.s.expire_all()
        return self.s.query(ConcertSource).filter(ConcertSource.eventUrl.like('%' + P + '%')).all()

    def cleanup(self):
        self.s.rollback()
        ids = [c.id for c in self.s.query(Concert).filter(Concert.eventName.like(P + '%')).all()]
        if ids:
            self.s.query(ConcertSource).filter(ConcertSource.concertId.in_(ids)).delete(synchronize_session=False)
        self.s.query(ConcertSource).filter(ConcertSource.eventUrl.like('%' + P + '%')).delete(synchronize_session=False)
        if ids:
            self.s.query(ArtistConcert).filter(ArtistConcert.concertId.in_(ids)).delete(synchronize_session=False)
        self.s.query(Artist).filter(Artist.name.like(P + '%')).delete(synchronize_session=False)
        self.s.query(Concert).filter(Concert.eventName.like(P + '%')).delete(synchronize_session=False)
        self.s.commit()


def test_helper():
    print("source_id_from_url")
    f = source_id_from_url
    check(f('https://en.concerts-metal.com/concert_-_Hole_in_the_Svn_2026-233624.html') == 'cm:233624', 'subdomain, number')
    check(f('https://CONCERTS-METAL.com/x-12.html?a=1#b') == 'cm:12', 'apex host, case, query/fragment ignored')
    check(f('https://evil-concerts-metal.com/x-12.html') is None, 'lookalike host rejected')
    check(f('https://concerts-metal.com.evil.org/x-12.html') is None, 'suffix host rejected')
    check(f('https://other.example/x-12.html') is None, 'other host rejected')
    check(f('https://en.concerts-metal.com/x.html') is None, 'no number')
    check(f('https://en.concerts-metal.com/x-12.htm') is None, 'not .html')
    check(f('') is None and f(None) is None, 'empty / None')


def run(t):
    t.cleanup()
    d_may = ConcertDatabaseWriter.parse_date('2027-05-20')
    try:
        print("1. rename: same number, new slug, new date and city")
        t.up(t.data(url('old', 'A')))
        c = t.up(t.data(url('new', 'A'), date_start='2027-06-01', date_end='2027-06-01',
                        city=t.cities[1][0], country=t.cities[1][1]))
        cs = t.concerts()
        check(len(cs) == 1 and cs[0].id == c.id, 'one row, same id')
        check(cs[0].eventUrl == url('new', 'A'), 'new URL stored')
        check(cs[0].dateStart == ConcertDatabaseWriter.parse_date('2027-06-01'), 'new date stored')
        t.cleanup()

        print("2. slug-only rename persists")
        t.up(t.data(url('old', 'A')))
        t.up(t.data(url('renamed', 'A')))
        cs = t.concerts()
        check(len(cs) == 1 and cs[0].eventUrl == url('renamed', 'A'), 'URL persisted')
        check(len(t.sources()) == 1, 'still one source row')
        t.cleanup()

        print("3. repost under another number")
        a = t.up(t.data(url('x', 'A')))
        b = t.up(t.data(url('x', 'B')))
        check(a.id == b.id and len(t.concerts()) == 1, 'one concert')
        check(len(t.sources()) == 2, 'two source rows')
        check(t.concerts()[0].eventUrl == url('x', 'A'), 'primary URL untouched')
        t.cleanup()

        print("4. repost, then its content changes")
        a = t.up(t.data(url('x', 'A')))
        t.up(t.data(url('x', 'B')))
        b2 = t.up(t.data(url('x', 'B'), date_start='2027-07-07', date_end='2027-07-07', venue=P + 'Elsewhere'))
        cs = t.concerts()
        check(len(cs) == 1 and b2.id == a.id, 'still one concert')
        check(cs[0].venue == P + 'Venue' and cs[0].dateStart == d_may, "primary's content unchanged")
        t.cleanup()

        print("5. crawl order A,B then B,A")
        for order in ('AB', 'BA', 'AB'):
            for k in order:
                t.up(t.data(url('x', k)))
        cs = t.concerts()
        check(len(cs) == 1 and len(t.sources()) == 2, 'stable: one concert, two sources')
        check(cs[0].eventUrl == url('x', 'A'), 'primary stays A')
        t.cleanup()

        print("6. URLs without a number (other host)")
        h = 'https://other.example/'
        t.up(t.data(f'{h}{P}one'))
        t.up(t.data(f'{h}{P}two'))
        check(len(t.concerts()) == 2, 'two concerts')
        check(len(t.sources()) == 0, 'no source rows')
        t.cleanup()

        print("7. same day/venue/headliner, different support")
        t.up(t.data(url('x', 'A')))
        t.up(t.data(url('x', 'B'), performers=[P + 'Headliner', P + 'OtherSupport']))
        check(len(t.concerts()) == 2, 'two concerts')
        t.cleanup()

        print("8. venue differs only in case/accents")
        t.up(t.data(url('x', 'A'), venue=P + 'Zenith'))
        t.up(t.data(url('x', 'B'), venue=P + 'Zénith'))
        check(len(t.concerts()) == 2, 'not a repost: two concerts')
        t.cleanup()

        print("9. stale primary: the other listing takes over")
        t.up(t.data(url('x', 'A')))
        t.up(t.data(url('x', 'B')))
        old = int(time.time()) - 8 * 86400
        t.s.query(ConcertSource).filter_by(sourceId=f"cm:{N['A']}").update({'lastSeenAt': old})
        t.s.commit()
        t.up(t.data(url('x', 'B'), venue=P + 'NewVenue'))
        cs = t.concerts()
        check(len(cs) == 1 and cs[0].venue == P + 'NewVenue', 'B updated the content')
        check(cs[0].eventUrl == url('x', 'B'), 'eventUrl moved to B')
        t.cleanup()

        print("10. fresh primary: a secondary listing changes nothing")
        t.up(t.data(url('x', 'A')))
        t.up(t.data(url('x', 'B')))
        t.up(t.data(url('x', 'B'), venue=P + 'Nope'))
        check(t.concerts()[0].venue == P + 'Venue', 'content unchanged')
        t.cleanup()

        print("11. pre-existing row (no ConcertSource) gets one; TBD venue is never a repost")
        t.s.add(Concert(eventName=P + 'Event', eventUrl=url('x', 'C'), dateStart=d_may, dateEnd=d_may,
                        venue='TBD', cityMappingId=t.city0.id, countryId=t.city0.countryId,
                        performers='[]', ticketLinks='[]'))
        t.s.commit()
        t.up(t.data(url('x', 'C'), venue='TBD', performers=[]))
        check(len(t.sources()) == 1, 'source row created for the old row')
        t.up(t.data(url('x', 'D'), venue='TBD', performers=[]))
        check(len(t.concerts()) == 2, 'TBD venue / no performers: no repost match')

        t.cleanup()
        print("12. a secondary listing's lineup is not linked to the concert")
        xa, xb = P + 'ArtistX', P + 'ArtistY'
        t.writer.write_concerts([t.data(url('x', 'A'), performers=[xa])])
        t.writer.write_concerts([t.data(url('x', 'B'), performers=[xa])])
        t.writer.write_concerts([t.data(url('x', 'B'), performers=[xb])])
        t.s.expire_all()
        cid = t.concerts()[0].id
        linked = {a.artist.name for a in t.s.query(ArtistConcert).filter_by(concertId=cid).all()}
        check(len(t.concerts()) == 1, 'one concert')
        check(linked == {xa}, f'links stay {{X}} (got {sorted(linked)})')
        t.cleanup()

        t.cleanup()
        print("12b. a repost links matched artists from the surviving lineup, never as primary")
        # The source spells B in capitals; the match carries the Last.fm spelling.
        t.writer.write_concerts([t.data(url('x', 'A'), performers=[xa, xb.upper()], matched_artists=[xa])])
        t.writer.write_concerts([t.data(url('x', 'B'), performers=[xa, xb.upper()], matched_artists=[xb])])
        t.s.expire_all()
        cid = t.concerts()[0].id
        links = {a.artist.name: a.isPrimary for a in t.s.query(ArtistConcert).filter_by(concertId=cid).all()}
        check(len(t.concerts()) == 1, 'one concert')
        check(set(links) == {xa, xb}, f'both linked (got {sorted(links)})')
        check(links.get(xa) is True and links.get(xb) is False, 'primary unchanged')
        t.cleanup()

        print("13. an un-numbered row is never a repost target")
        t.up(t.data(f'https://other.example/{P}plain'))
        t.up(t.data(url('x', 'A')))
        check(len(t.concerts()) == 2, 'two concerts')
        check(len(t.sources()) == 1, 'only the numbered listing has a source')
        t.cleanup()

        print("14. a row dated on its own ingest day is not a repost target")
        now = int(time.time())
        today = (now // 86400) * 86400
        t.s.add(Concert(eventName=P + 'Event', eventUrl=url('x', 'A'), dateStart=today, dateEnd=today,
                        venue=P + 'Venue', cityMappingId=t.city0.id, countryId=t.city0.countryId,
                        performers=json.dumps([P + 'Headliner', P + 'Support']), ticketLinks='[]',
                        createdAt=now))
        t.s.commit()
        d = time.strftime('%Y-%m-%d', time.gmtime(today))
        t.up(t.data(url('x', 'B'), date_start=d, date_end=d))
        check(len(t.concerts()) == 2, 'two concerts')
    finally:
        t.cleanup()


test_helper()
suite = Suite()
run(suite)
print(f"\n{'FAILED' if failures else 'OK'}: {len(failures)} failure(s)")
sys.exit(1 if failures else 0)
