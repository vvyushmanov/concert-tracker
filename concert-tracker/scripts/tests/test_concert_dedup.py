#!/usr/bin/env python3
"""
Concert dedup by source listing number (#33): renames, reposts, stale primaries; one
show posted again with its venue, or at another one (#89), or under another headliner (#135).

Needs a test database (tools/test-db.sh). Calls ConcertDatabaseWriter.upsert_concert
directly with listing URLs of the form .../concert_-_<slug>-<number>.html.

    ~/lastfm-parser/venv/bin/python concert-tracker/scripts/tests/test_concert_dedup.py
"""
import itertools
import json
import sys
import time

import testenv

from database.models import Artist, ArtistConcert, Concert, ConcertSource  # noqa: E402
from database.writer import ConcertDatabaseWriter, source_id_from_url  # noqa: E402

P = '__test_dedup_'
# Listing numbers far above anything real, so a leftover real row can't collide.
# X, Y and Z were posted weeks after A to J.
N = {k: str(9_000_000 + i) for i, k in enumerate('ABCDEFGHIJ')} | {k: str(9_005_000 + i) for i, k in enumerate('XYZ')}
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
        fx = testenv.Fixtures('dedup')
        self.cities = [(P + 'City', 'Germany'), (P + 'Other city', 'France')]
        self.city0, _ = [fx.city(*c) for c in self.cities]
        self.writer = ConcertDatabaseWriter(geocode=False)
        self.s = self.writer.session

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

    def next_day(self):
        """Everything stored was last seen a day earlier."""
        self.s.query(ConcertSource).filter(ConcertSource.eventUrl.like('%' + P + '%')).update(
            {'lastSeenAt': ConcertSource.lastSeenAt - 86400}, synchronize_session=False)
        self.s.commit()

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

        print("7. same day, venue and headliner, another lineup")
        head, sup, other = P + 'Headliner', P + 'Support', P + 'OtherSupport'
        for second, expected, what in (([head, sup, other], [head, sup, other], 'a fuller lineup is taken'),
                                       ([head], [head, sup], 'a shorter one is not'),
                                       ([head, other], [head, other], 'of two different ones the later')):
            t.up(t.data(url('x', 'A')))
            t.up(t.data(url('x', 'B'), performers=second))
            cs = t.concerts()
            check(len(cs) == 1 and json.loads(cs[0].performers) == expected, f'one concert, {what}')
            t.cleanup()
        t.up(t.data(url('x', 'A')))
        t.up(t.data(url('x', 'B'), performers=[other, head]))
        check(len(t.concerts()) == 2, 'another headliner: two concerts')
        t.cleanup()

        print("8. venue differs only in case/accents")
        t.up(t.data(url('x', 'A'), venue=P + 'Zenith'))
        t.up(t.data(url('x', 'B'), venue=P + 'ZÉNITH '))
        cs = t.concerts()
        check(len(cs) == 1 and cs[0].venue == P + 'Zenith', 'one concert, as it was')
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

        print("11. pre-existing row (no ConcertSource) gets one; without a headliner nothing is a repost")
        t.s.add(Concert(eventName=P + 'Event', eventUrl=url('x', 'C'), dateStart=d_may, dateEnd=d_may,
                        venue='TBD', cityMappingId=t.city0.id, countryId=t.city0.countryId,
                        performers='[]', ticketLinks='[]'))
        t.s.commit()
        t.up(t.data(url('x', 'C'), venue='TBD', performers=[]))
        check(len(t.sources()) == 1, 'source row created for the old row')
        t.up(t.data(url('x', 'D'), venue='TBD', performers=[]))
        check(len(t.concerts()) == 2, 'no performers: no match')

        t.cleanup()
        print("12. a secondary listing's lineup is not linked to the concert")
        xa, xb = P + 'ArtistX', P + 'ArtistY'
        t.writer.write_concerts([t.data(url('x', 'A'), performers=[xa])])
        t.writer.write_concerts([t.data(url('x', 'B'), performers=[xa])])
        t.writer.write_concerts([t.data(url('x', 'B'), performers=[xb])])
        check(len(t.concerts()) == 1, 'one concert')
        t.next_day()
        t.writer.write_concerts([t.data(url('x', 'A'), performers=[xa])])
        t.writer.write_concerts([t.data(url('x', 'B'), performers=[xb])])
        t.s.expire_all()
        cid = t.concerts()[0].id
        linked = {a.artist.name for a in t.s.query(ArtistConcert).filter_by(concertId=cid).all()}
        check(linked == {xa}, f'links stay {{X}} (got {sorted(linked)})')
        cs = t.concerts()
        check([json.loads(c.performers) for c in cs] == [[xa], [xb]] and len(t.sources()) == 2,
              'the first listing still names somebody else: the second is a concert of its own (#135)')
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
        t.cleanup()

        hall, club, arena = P + 'Hall', P + 'Club', P + 'Arena'

        def crawls(*listings, times=2):
            """Every listing on the source, a crawl a day, page order and the other way round."""
            for i in range(times):
                t.next_day()
                for d in listings if i % 2 == 0 else reversed(listings):
                    t.writer.write_concerts([d])

        def is_one(event_url, venue, sources, what):
            cs = t.concerts()
            check(len(cs) == 1 and cs[0].venue == venue and cs[0].eventUrl == event_url and len(t.sources()) == sources,
                  f'{what} (got {[(c.venue, c.eventUrl) for c in cs]}, {len(t.sources())} listings)')

        for unknown in ('TBD', 'tbc', 'T.B.A.', 'Venue TBA', 'To be announced', '', None):
            print(f"15. the venue was unknown ({unknown!r}), then it is posted again with one")
            nowhere = t.data(url('nowhere', 'A'), venue=unknown, performers=[head])
            t.writer.write_concerts([nowhere])
            first = t.concerts()[0].id
            known = t.data(url('hall', 'B'), venue=hall, performers=[head, sup])
            t.writer.write_concerts([known])
            is_one(url('hall', 'B'), hall, 2, 'one concert at the venue')
            check(t.concerts()[0].id == first, 'the first row stays')
            links = {a.artist.name: a.isPrimary for a in t.s.query(ArtistConcert).filter_by(concertId=first)}
            check(links == {head: True, sup: False}, f'with the lineup of the listing that knows more: {links}')
            crawls(nowhere, known)
            is_one(url('hall', 'B'), hall, 2, 'later crawls change nothing')
            t.cleanup()

        print("16. the other way round: the listing without a venue comes second")
        known, nowhere = t.data(url('hall', 'A'), venue=hall), t.data(url('nowhere', 'X'), venue='TBD')
        crawls(known, nowhere)
        is_one(url('hall', 'A'), hall, 2, 'one concert, the venue stays')
        t.s.query(ConcertSource).filter_by(sourceId=f"cm:{N['A']}").update({'lastSeenAt': old})
        t.s.commit()
        for _ in range(3):
            t.up(nowhere)
            is_one(url('hall', 'A'), hall, 2, 'also once the first listing is gone')
        t.up(t.data(url('nowhere', 'X'), venue=club))
        is_one(url('nowhere', 'X'), club, 2, 'until the second one names a venue')
        t.cleanup()
        crawls(known, nowhere)
        later = t.data(url('nowhere', 'X'), venue='TBD', date_start='2027-09-09', date_end='2027-09-09')
        t.up(later)
        is_one(url('hall', 'A'), hall, 2, 'the second one names another day: nothing changes while the first one is up')
        t.s.query(ConcertSource).filter_by(sourceId=f"cm:{N['A']}").update({'lastSeenAt': old})
        t.s.commit()
        t.up(later)
        is_one(url('nowhere', 'X'), 'TBD', 2, 'then it is postponed, and the old venue is not that of the new day')
        check(t.concerts()[0].dateStart == ConcertDatabaseWriter.parse_date('2027-09-09'), 'the new day is stored')
        t.cleanup()
        t.up(t.data(url('hall', 'A'), venue=hall))
        t.up(t.data(url('hall', 'A'), venue='TBD'))
        is_one(url('hall', 'A'), 'TBD', 1, 'the only listing takes its venue back: unknown again')
        t.cleanup()
        nowhere = t.data(url('nowhere', 'A'), venue='TBD')
        crawls(nowhere, t.data(url('hall', 'B'), venue=hall))
        crawls(nowhere, t.data(url('hall', 'B'), venue='TBD'))
        is_one(url('hall', 'B'), 'TBD', 2, 'so does the one of two that named it')
        t.cleanup()

        print("17. both without a venue, then one learns it")
        a, b = t.data(url('a', 'A'), venue='TBD'), t.data(url('b', 'B'), venue='TBC')
        crawls(a, b)
        is_one(url('a', 'A'), 'TBD', 2, 'one concert')
        crawls(a, t.data(url('b', 'B'), venue=hall))
        is_one(url('b', 'B'), hall, 2, 'the venue comes from the listing that has it')
        t.cleanup()

        print("18. a move: posted again at another venue weeks later, the old listing stays up")
        before, after = t.data(url('hall', 'A'), venue=hall), t.data(url('club', 'X'), venue=club)
        crawls(before, after, times=4)
        is_one(url('club', 'X'), club, 2, 'one concert at the new venue, crawl after crawl')
        t.s.query(ConcertSource).filter(ConcertSource.concertId == t.concerts()[0].id).update({'lastSeenAt': old})
        t.s.commit()
        crawls(before, after)
        is_one(url('club', 'X'), club, 2, 'also after a break in the crawls, with the old listing first')
        t.cleanup()
        crawls(after, before)
        is_one(url('club', 'X'), club, 2, 'the same when the later listing is met first')
        t.cleanup()
        for first_said in ('TBD', hall):
            crawls(before, t.data(url('club', 'X'), venue=first_said))
            is_one(url('hall', 'A'), hall, 2, f'the later listing says {first_said!r} at first')
            crawls(before, after, times=3)
            is_one(url('hall', 'A'), hall, 2, 'and another venue later: nothing changes while the first one is up')
            t.s.query(ConcertSource).filter_by(sourceId=f"cm:{N['A']}").update({'lastSeenAt': old})
            t.s.commit()
            t.up(after)
            is_one(url('club', 'X'), club, 2, 'then it moves')
            t.cleanup()
        crawls(before, t.data(url('hall2', 'X'), venue=hall))
        crawls(t.data(url('hall', 'A'), venue=club), t.data(url('hall2', 'X'), venue=hall), times=3)
        is_one(url('hall', 'A'), club, 2, 'the first listing is edited: a later repost that still names the old venue changes nothing')
        t.cleanup()

        print("19. two shows on one day, posted together")
        early, late = t.data(url('hall', 'A'), venue=hall), t.data(url('club', 'B'), venue=club)
        crawls(early, late)
        check(sorted(c.venue for c in t.concerts()) == [club, hall], 'two concerts')
        crawls(early, late, t.data(url('club2', 'Y'), venue=club), t.data(url('hall2', 'Z'), venue=hall))
        cs = {c.venue: {s.eventUrl for s in c.sources} for c in t.concerts()}
        check(cs == {hall: {url('hall', 'A'), url('hall2', 'Z')}, club: {url('club', 'B'), url('club2', 'Y')}},
              f'each is posted again: to the concert at its own venue ({cs})')
        t.up(t.data(url('arena', 'X'), venue=arena))
        check(len(t.concerts()) == 3, 'a third venue: which of the two moved is unknown, so a third concert')
        t.cleanup()
        crawls(early, late)
        crawls(early, late, t.data(url('again', 'X'), venue='TBD'))
        crawls(early, late, t.data(url('again', 'X'), venue=club))
        check({(c.venue, c.eventUrl) for c in t.concerts()} == {(hall, url('hall', 'A')), (club, url('club', 'B'))},
              'a repost that names its venue late overwrites neither')
        t.cleanup()

        print("20. what else must be the same")
        t.up(t.data(url('hall', 'A'), venue='TBD'))
        t.up(t.data(url('x', 'X'), venue=hall, date_start='2027-05-21', date_end='2027-05-21'))
        t.up(t.data(url('y', 'Y'), venue=hall, date_end='2027-05-22'))
        t.up(t.data(url('z', 'Z'), venue=hall, city=t.cities[1][0], country=t.cities[1][1]))
        check(len(t.concerts()) == 4, 'the day, the last day, the city')
        t.cleanup()

        print("21. a listing crawled for one user's artists brings the venue, and removes nobody")
        t.writer.write_concerts([t.data(url('a', 'A'), venue='TBD')])
        t.writer.write_concerts([t.data(url('b', 'B'), venue=hall, matched_artists=[sup])])
        is_one(url('b', 'B'), hall, 2, 'one concert at the venue')
        links = {a.artist.name: a.isPrimary for a in t.s.query(ArtistConcert).filter_by(concertId=t.concerts()[0].id)}
        check(links == {head: True, sup: False}, f'both artists still linked: {links}')
        t.cleanup()

        band, fest, third = P + 'Band', P + 'Fest head', P + 'Third'

        def state():
            """Everything a crawl could change: per concert what it says, its artists and its listings."""
            return [(c.id, c.eventName, c.eventUrl, c.venue, c.performers, c.organizer,
                     sorted((a.artist.name, a.isPrimary) for a in c.artists), sorted(s.sourceId for s in c.sources))
                    for c in t.concerts()]

        def settles(listings, expected, what):
            """In every order: the expected concerts after one crawl, and each later one changes nothing.

            expected: per concert the listing it says everything of, and how many listings it has.
            """
            for order in itertools.permutations(listings):
                crawls(*order, times=1)
                first = state()
                got = sorted((c.eventUrl, c.eventName, c.venue, json.loads(c.performers), c.organizer,
                              sorted(a.artist.name for a in c.artists), [a.artist.name for a in c.artists if a.isPrimary],
                              len(c.sources)) for c in t.concerts())
                want = sorted((d['event_url'], d['event_name'], d['venue'], d['performers'], d.get('organizer'),
                               sorted(d['performers']), d['performers'][:1], n) for d, n in expected)
                keys = ' '.join(k for d in order for k, n in N.items() if n in d['event_url'])
                check(got == want, f'{what}, {keys}' + ('' if got == want else f': {got}'))
                seen = []
                for again in (order[::-1], order):
                    crawls(*again, times=1)
                    seen.append(state() == first)
                check(all(seen), f'    and stays so, crawl after crawl {"" if all(seen) else seen}')
                t.cleanup()

        def listing(key, name, performers, venue=hall, **kw):
            return t.data(url(name, key), event_name=P + name, performers=performers, venue=venue, **kw)

        weekend = {'date_start': '2027-05-20', 'date_end': '2027-05-22'}
        print("22. one show under different headliners: the fuller bill keeps the name and the headliner")
        festival = [fest, third, band]
        own = listing('A', 'own', [band], organizer='The band')
        for what, few, all_ in (
                ("a band's own evening at a festival", own, listing('B', 'fest', festival)),
                ('the festival was posted first', listing('B', 'own', [band]), listing('A', 'fest', festival)),
                ('the same over a weekend', listing('A', 'own', [band], **weekend), listing('B', 'fest', festival, **weekend)),
                ('eleven of twenty-two', listing('A', 'few', [band, third]), listing('B', 'all', [fest, band, third, sup])),
                ('the same two in another order: the later one', listing('A', 'ab', [band, fest]), listing('B', 'ba', [fest, band])),
                ("the band doesn't know the venue yet", listing('A', 'own', [band], 'TBD'), listing('B', 'fest', festival)),
                ('nobody knows the venue', listing('A', 'own', [band], 'TBD'), listing('B', 'fest', festival, 'TBC')),
                ('the bill was posted weeks later, elsewhere', listing('A', 'own', [band], club), listing('X', 'fest', festival))):
            settles([few, all_], [(all_, 2)], what)

        print("23. two shows with a band in common")
        spirit = listing('A', 'spirit', [head, band, sup], **weekend)
        for what, a, b in (
                ('two festivals', spirit, listing('X', 'rewind', [fest, third, band], club, **weekend)),
                ('one of them has announced only that band', listing('A', 'spirit', [band], **weekend),
                 listing('X', 'rewind', festival, club, **weekend)),
                ('... and has no venue yet', listing('A', 'spirit', [band], 'TBD', **weekend), listing('X', 'rewind', festival, **weekend)),
                ('at one venue', listing('A', 'early', [head, band]), listing('B', 'late', [fest, band])),
                ("the band's own show elsewhere, posted together", listing('A', 'own', [band], club), listing('B', 'fest', festival)),
                ("the band's own show elsewhere, posted after the festival", listing('A', 'fest', festival), listing('X', 'own', [band], club)),
                ("the festival doesn't know its venue, the band does", listing('A', 'own', [band]), listing('B', 'fest', festival, 'TBD')),
                ('another day', listing('A', 'own', [band]), listing('B', 'fest', festival, **weekend))):
            settles([a, b], [(a, 1), (b, 1)], what)

        print("24. three listings, in every order")
        eleven, unsure = listing('A', 'eleven', [band, third]), listing('B', 'unsure', [band, third], 'TBD')
        everybody = listing('C', 'everybody', [fest, band, third, sup])
        settles([eleven, unsure, everybody], [(everybody, 3)], 'a short bill, the same without a venue, the full one')

        def seen_last_week(key):
            t.s.query(ConcertSource).filter_by(sourceId=f'cm:{N[key]}').update({'lastSeenAt': old})
            t.s.commit()

        own, full = listing('A', 'own', [band], organizer='The band'), listing('B', 'fest', festival)

        print("25. the festival's listing is gone, and comes back")
        for own_venue in (hall, club):
            own_, full_ = {**own, 'venue': own_venue}, {**full, 'event_url': url('fest', 'X')}
            crawls(own_, full_)
            kept = t.concerts()[0].id
            crawls(own_)
            is_one(full_['event_url'], hall, 2, 'nothing changes for a week')
            seen_last_week('X')
            crawls(own_)
            is_one(own_['event_url'], own_venue, 2, "then it is the band's own evening")
            crawls(own_, full_)
            is_one(full_['event_url'], hall, 2, 'and the festival again once it is back')
            check(t.concerts()[0].id == kept, 'the same concert all along')
            t.cleanup()

        print("26. the festival takes its venue back")
        crawls(own, full)
        crawls(own, {**full, 'venue': 'TBD'})
        is_one(full['event_url'], 'TBD', 2, "the band's listing names one: still the festival, with everybody")
        t.cleanup()

        print("27. the festival had announced only that band")
        crawls(own, {**full, 'performers': [band]})
        is_one(own['event_url'], hall, 2, "the band's own listing says the same: it stays")
        crawls(own, full, times=1)
        is_one(full['event_url'], hall, 2, 'then the bill grows: the concert is the festival')
        steady = state()
        crawls(own, full)
        check(state() == steady, 'and stays so')
        t.cleanup()

        print("28. the band leaves the festival's bill, its own listing stays")
        crawls(own, full)
        kept = t.concerts()[0].id
        without = {**full, 'performers': [fest, third]}
        crawls(own, without, times=1)
        crawls(own, without)
        steady = state()
        check([(c.id == kept, c.eventUrl, {a.artist.name for a in c.artists}, len(c.sources)) for c in t.concerts()]
              == [(True, full['event_url'], {fest, third}, 1), (False, own['event_url'], {band}, 1)],
              f"two concerts: the band's followers still find it: {steady}")
        crawls(own, without)
        check(state() == steady, 'and stays so')
        t.writer.observed_at = int(time.time()) - 3600
        t.writer.write_concerts([{**own, 'performers': [third]}])
        t.writer.observed_at = None
        check(state() == steady, 'a replay of an older page moves nothing')
        t.cleanup()
        crawls(own, full)
        crawls({**full, 'performers': [fest, third]}, {**own, 'performers': [], 'matched_artists': [band]})
        check(len(t.concerts()) == 1, 'a record that names no bill is moved nowhere')
        t.cleanup()

        def turns_into(before, after, expected, what):
            """The listings change on one day, and the crawl may reach either first; settled a day later."""
            for order in (0, 1), (1, 0):
                crawls(*before)
                kept = t.concerts()[0].id
                crawls(*(after[i] for i in order), times=1)
                at_once = len(t.concerts())
                crawls(*(after[i] for i in order), times=1)
                first = state()
                got = [(c.eventUrl, c.dateStart, json.loads(c.performers), {a.artist.name for a in c.artists}, len(c.sources))
                       for c in t.concerts()]
                want = [(d['event_url'], ConcertDatabaseWriter.parse_date(d['date_start']), d['performers'],
                         set(d['performers']), n) for d, n in expected]
                check(got == want and t.concerts()[0].id == kept, f'{what}, {"AB" if order == (0, 1) else "BA"}'
                      + ('' if got == want else f': {got}'))
                check(at_once <= len(expected), '    never more concerts than that')
                crawls(*(after[i] for i in order))
                crawls(*(after[i] for i in order[::-1]))
                check(state() == first, '    and stays so')
                t.cleanup()

        new = P + 'New name'
        print("29. a change reaches both listings: nothing is split")
        pair = [listing('A', 'one', [head, sup]), listing('B', 'two', [head, sup])]
        renamed = [{**d, 'performers': [new, sup]} for d in pair]
        turns_into(pair, renamed, [(renamed[0], 2)], 'the headliner of both is written in another way')
        renamed = [{**own, 'performers': [new]}, {**full, 'performers': [fest, third, new]}]
        turns_into([own, full], renamed, [(renamed[1], 2)], 'the band is, on its own evening and at the festival')
        moved = [{**d, 'date_start': '2027-06-01', 'date_end': '2027-06-01'} for d in (own, full)]
        turns_into([own, full], moved, [(moved[1], 2)], 'another day')

        crawls(own, full)
        # The last crawl was interrupted between the two, and went on five hours later
        t.s.query(ConcertSource).filter_by(sourceId=f"cm:{N['A']}").update({'lastSeenAt': ConcertSource.lastSeenAt - 5 * 3600})
        t.s.commit()
        crawls(*renamed)
        is_one(renamed[1]['event_url'], hall, 2, 'the last crawl had seen them five hours apart')
        t.cleanup()

        print("30. one listing says more, or something else")
        more = {**own, 'performers': [band, new]}
        turns_into([own, full], [more, full], [(full, 1), (more, 1)], 'the band brings somebody to an evening of its own')
        turns_into([own, full], [moved[0], full], [(full, 2)], 'another day: one of the two is late with it, as in 16')
        turns_into([own, full], [own, moved[1]], [(moved[1], 2)], "the festival's day, before the band's own listing has it")
        ab, ba = listing('A', 'ab', [band, fest]), listing('B', 'ba', [fest, band])
        grown = {**ab, 'performers': [band, fest, third]}
        turns_into([ab, ba], [grown, ba], [(grown, 2)], 'the first of two listings of one bill gets a third band')
        both = {**ba, 'performers': [fest, band, third]}
        turns_into([ab, ba], [grown, both], [(both, 2)], 'both get it: still the later one')

        print("... the festival has the whole bill now, the band's own listing is gone")
        crawls(own, {**full, 'performers': [band]})
        crawls(full, times=1)
        is_one(full['event_url'], hall, 2, 'nothing to wait for: it is the same concert')
        t.cleanup()

        print("31. ... while the festival's listing is gone")
        crawls(own, full)
        crawls(more, times=5)
        check(len(t.concerts()) == 1, 'one concert for a week')
        crawls(more, times=3)
        check([(c.eventUrl, len(c.sources)) for c in t.concerts()] == [(full['event_url'], 1), (more['event_url'], 1)],
              'then two: the band has its evening, the festival is no longer listed')
        t.cleanup()

        print("32. a repost goes to the concert with its headliner")
        at_club, at_hall = listing('A', 'own', [band], club), listing('B', 'fest', festival)
        arena = listing('X', 'moved', festival, P + 'Arena')
        crawls(at_club, at_hall)
        crawls(at_club, at_hall, arena)
        check([(c.eventUrl, c.venue, len(c.sources)) for c in t.concerts()]
              == [(at_club['event_url'], club, 1), (arena['event_url'], P + 'Arena', 2)],
              f'the festival moves, the band keeps its show elsewhere: {[(c.eventUrl, c.venue) for c in t.concerts()]}')
        t.cleanup()
        crawls(own, {**full, 'performers': [fest, third]})
        again = {**full, 'event_url': url('again', 'C')}
        crawls(own, {**full, 'performers': [fest, third]}, again)
        check([(c.eventUrl, len(c.sources)) for c in t.concerts()] == [(own['event_url'], 1), (again['event_url'], 2)],
              'the festival posted again with the band: the festival, not the band\'s own evening')
    finally:
        t.cleanup()


test_helper()
suite = Suite()
run(suite)
print(f"\n{'FAILED' if failures else 'OK'}: {len(failures)} failure(s)")
sys.exit(1 if failures else 0)
