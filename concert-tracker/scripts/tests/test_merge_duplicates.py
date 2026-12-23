#!/usr/bin/env python3
"""
merge_duplicates.py (#89, #135): concerts stored before the writer knew that two listings are one show.

Needs a test database (tools/test-db.sh).

    ~/lastfm-parser/venv/bin/python concert-tracker/scripts/tests/test_merge_duplicates.py
"""
import contextlib
import io
import itertools
import json
import sys
import time

import testenv

import data_sanity_report
import merge_duplicates
from sqlalchemy import text
from database.models import ArtistConcert, Concert, ConcertAlias, ConcertSource, UserConcert
from database.writer import ConcertDatabaseWriter

failures = []


def check(cond, msg):
    print(f"  {'✅' if cond else '❌'} {msg}")
    if not cond:
        failures.append(msg)


DAY = 86400
NOW = int(time.time())
fx = testenv.Fixtures('merge')
db = fx.session
P = fx.prefix
city = fx.city(P + 'City')
anna, ben, cleo = (fx.user(n) for n in ('anna', 'ben', 'cleo'))
head, sup, guest, stranger = (fx.artist(P + n) for n in ('Head', 'Support', 'Guest', 'Stranger'))
days = iter(range(100, 1000))


def day():
    """A day of its own for every show."""
    return (NOW // DAY + next(days)) * DAY


def url(number):
    return f'https://en.concerts-metal.com/concert_-_{P}{number}-{number}.html'


def stored(start, number, venue, lineup=(head,), linked=None, listed=None, **fields):
    """A concert as an earlier version of the writer left it, with its one listing."""
    c = Concert(**{'eventName': f'{P}{number}', 'eventUrl': url(number), 'dateStart': start, 'dateEnd': start,
                   'venue': venue, 'cityMappingId': city.id, 'countryId': city.countryId,
                   'performers': json.dumps([a.name for a in lineup]), 'ticketLinks': '[]',
                   'createdAt': NOW - 9 * DAY, 'updatedAt': NOW - 9 * DAY, **fields})
    db.add(c)
    db.flush()
    db.add(ConcertSource(sourceId=f'cm:{number}', concertId=c.id, eventUrl=c.eventUrl, lastSeenAt=NOW, listedAt=listed))
    for i, artist in enumerate(lineup if linked is None else linked):
        db.add(ArtistConcert(artistId=artist.id, concertId=c.id, isPrimary=i == 0, createdAt=NOW, updatedAt=NOW))
    db.commit()
    return c.id


def mark(user, concert_id, status='NONE', notes=None, private=False, at=NOW - DAY):
    db.add(UserConcert(userId=user.id, concertId=concert_id, status=status, notes=notes, isPrivate=private,
                       createdAt=at, updatedAt=at))
    db.commit()


def run(*args):
    out = io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
        code = merge_duplicates.main(list(args))
    fx.fresh()
    return code, out.getvalue()


def everything():
    fx.fresh()
    with fx.engine.connect() as conn:
        return {t: sorted(map(tuple, conn.execute(text(f'SELECT * FROM `{t}`'))), key=repr) for t in
                ('Concert', 'ConcertSource', 'ConcertAlias', 'ArtistConcert', 'UserConcert', 'ConcertPlaylist')}


def concerts(start):
    return fx.fresh().query(Concert).filter_by(dateStart=start).order_by(Concert.id).all()


def links(concert_id):
    return {link.artist.name.removeprefix(P): link.isPrimary for link in db.query(ArtistConcert).filter_by(concertId=concert_id)}


print('what is one show, and the dry run')
unknown = day()
u1, u2 = stored(unknown, 9100001, 'TBD'), stored(unknown, 9100002, 'Hall', (head, sup), postalCode='10115',
                                                 imageUrl='https://img.example/new.jpg')
moved = day()
m1 = stored(moved, 9100010, 'Hall', (head, guest), postalCode='10115', organizer='Old hand', organizerUrl='https://o.example')
m2 = stored(moved, 9105000, 'Club', (head, sup), ticketLinks='["https://t.example"]')
two = day()
stored(two, 9100020, 'Hall'), stored(two, 9100021, 'Club')
gone = day()
g1 = stored(gone, 9100030, 'Hall', listed=NOW - 5 * DAY, delistedAt=NOW - DAY)
g2 = stored(gone, 9100031, 'Club', listed=NOW)
latest_gone = day()
stored(latest_gone, 9100040, 'Hall', listed=NOW), stored(latest_gone, 9100041, 'Club', listed=NOW - 5 * DAY)
down_again = day()
stored(down_again, 9100045, 'Hall', listed=NOW), stored(down_again, 9105045, 'Club', listed=NOW - 5 * DAY, delistedAt=NOW - DAY)
reposted = day()
r1, r2 = stored(reposted, 9105050, 'Hall', (head, sup)), stored(reposted, 9100047, 'Club')
db.add(ConcertSource(sourceId='cm:9100046', concertId=r1, eventUrl=url(9100046), lastSeenAt=NOW))
db.commit()
other_head = day()
stored(other_head, 9100050, 'TBD', (head, guest)), stored(other_head, 9100051, 'Hall', (sup, head))
past = (NOW // DAY - 20) * DAY
p1 = stored(past, 9100060, 'TBC', createdAt=NOW - 90 * DAY)
stored(past, 9100061, 'Hall', createdAt=NOW - 90 * DAY)
other_site = day()
stored(other_site, 9100070, 'TBD', eventUrl=f'https://other.example/{P}')
stored(other_site, 9100071, 'Hall')
for who, concert_id, playlist in ((anna, u2, 'anna-2'), (ben, m1, 'ben-1'), (ben, m2, 'ben-2')):  # on Spotify (#182)
    db.execute(text('INSERT INTO ConcertPlaylist (userId, concertId, spotifyId, everybody, createdAt, updatedAt) VALUES (:u, :c, :p, 0, 0, 0)'),
               {'u': who.id, 'c': concert_id, 'p': playlist})
db.commit()
before = everything()
code, log = run()
check(code == 0 and everything() == before, 'the dry run changes nothing')
check('4 show(s) stored more than once' in log and '--apply' in log, 'it finds four')
lines = {i: next((line for line in log.splitlines() if f'City: {i} ' in line), '') for i in (u1, m1, g1, p1)}
check(all(lines.values()), 'the unknown venue, the later posting, the listing that is gone, and a past one')
check(f'{u2} ' in lines[u1] and f'→ {u1} "{P}9100002" at Hall' in lines[u1], f'it says which stays, its name and where: {lines[u1]}')

print('--apply')
code, log = run('--apply')
check(code == 0 and 'Merged 4 show(s)' in log, f'exit 0, four merged (got {code})')
c, = concerts(unknown)
check((c.id, c.venue, c.eventUrl, c.eventName, c.postalCode, c.imageUrl) ==
      (u1, 'Hall', url(9100002), f'{P}9100002', '10115', 'https://img.example/new.jpg'),
      'unknown venue: the older id, what the listing with the venue says')
check(links(u1) == {'Head': True, 'Support': False}, f'and its lineup: {links(u1)}')
c, = concerts(moved)
check((c.id, c.venue, c.ticketLinks, c.postalCode, c.organizer) == (m1, 'Club', '["https://t.example"]', None, 'Old hand'),
      'a move: the new venue and its tickets, no old postal code; the organizer stays, the new one names none')
check(links(m1) == {'Head': True, 'Support': False}, f'who left the lineup is not linked any more: {links(m1)}')
c, = concerts(gone)
check((c.id, c.venue, c.delistedAt) == (g1, 'Club', None), 'the old listing is gone: the new venue, and it is listed')
check([len(concerts(d)) for d in (two, latest_gone, down_again, other_head, other_site)] == [2] * 5,
      'untouched: two venues posted together, the later one gone (posted together, or weeks later), another headliner and bill, another site')
check([c.id for c in concerts(reposted)] == [r1, r2], 'untouched: two shows posted together, one of them again weeks later')
check({s.sourceId for s in db.query(ConcertSource).filter_by(concertId=u1)} == {'cm:9100001', 'cm:9100002'}, 'both listings are its own')
check(db.get(ConcertAlias, u2).concertId == u1 and db.get(ConcertAlias, m2).concertId == m1 and db.get(ConcertAlias, g2).concertId == g1,
      'the merged ids still lead to it')
playlists = db.execute(text('SELECT concertId, spotifyId FROM ConcertPlaylist WHERE userId IN (:a, :b)'), {'a': anna.id, 'b': ben.id})
check(set(map(tuple, playlists)) == {(u1, 'anna-2'), (m1, 'ben-1')}, "a playlist moves along, unless the kept concert has the user's own")
before = everything()
code, log = run('--apply')
check(code == 0 and 'Merged 0 show(s)' in log and everything() == before, 'a second run finds nothing')

print('the next crawl brings nothing back')


def record(number, start, venue, lineup):
    d = time.strftime('%Y-%m-%d', time.gmtime(start))
    return {'event_url': url(number), 'event_name': f'{P}{number}', 'date_start': d, 'date_end': d, 'venue': venue,
            'city': city.originalCity, 'country': 'Germany', 'performers': [a.name for a in lineup], 'ticket_links': []}


for _ in range(2):
    with ConcertDatabaseWriter(geocode=False) as writer:
        writer.write_concerts([record(9100001, unknown, 'TBD', (head,)), record(9100002, unknown, 'Hall', (head, sup)),
                               record(9100010, moved, 'Hall', (head, guest)), record(9105000, moved, 'Club', (head, sup))])
check([(c.id, c.venue) for d in (unknown, moved) for c in concerts(d)] == [(u1, 'Hall'), (m1, 'Club')], 'still one each, at the right venue')

print('three listings, and an id merged before')
three = day()
t1, t2, t3 = stored(three, 9100080, 'TBD'), stored(three, 9100081, 'tbc', (head, sup)), stored(three, 9109000, 'Hall', (head, sup, guest))
db.add(ConcertAlias(oldId=900_000_001, concertId=t2, createdAt=NOW))
db.commit()
code, log = run('--apply')
c, = concerts(three)
check((c.id, c.venue) == (t1, 'Hall') and links(t1) == {'Head': True, 'Support': False, 'Guest': False}, 'one concert')
check({db.get(ConcertAlias, i).concertId for i in (900_000_001, t2, t3)} == {t1}, 'every old id leads straight to it')

print('one artist linked only on the other copy (a crawl for one user links only theirs)')
partly = day()
a1 = stored(partly, 9100090, 'TBD', (head, sup, stranger), linked=(head, sup, stranger))
stored(partly, 9100091, 'Hall', (head, sup), linked=(head,))
run('--apply')
check(links(a1) == {'Head': True, 'Support': False}, f'linked because the lineup names them, others not: {links(a1)}')

filtered = day()
f1 = stored(filtered, 9100095, 'TBD', (head, sup))
f2 = stored(filtered, 9100096, 'Hall', (head, sup, guest), linked=(sup, guest))
db.query(ArtistConcert).filter_by(concertId=f2).update({'createdAt': NOW - 3 * DAY})
db.commit()
run('--apply')
check(links(f1) == {'Head': True, 'Support': False, 'Guest': False}, f'the headliner is the first of the lineup: {links(f1)}')
joined = db.query(ArtistConcert.createdAt).filter_by(concertId=f1, artistId=guest.id).scalar()
check(joined == NOW - 3 * DAY, f'who comes from the other copy keeps the day they joined, or they would be news: {joined}')

print('one show under different headliners (#135)')
stranger_too = (head, sup, guest, stranger)
fest = day()
o1 = stored(fest, 9100200, 'Hall', (guest,), organizer='The band', organizerUrl='https://band.example', postalCode='10115')
o2 = stored(fest, 9100201, 'Hall', stranger_too)
mark(anna, o1, 'GOING', 'With the band')
mark(ben, o2, 'INTERESTED')
two_fests = day()
stored(two_fests, 9100210, 'Hall', (head, sup)), stored(two_fests, 9100211, 'Hall', (guest, sup))
swapped = day()
stored(swapped, 9100220, 'Hall', (head, sup)), stored(swapped, 9100221, 'Hall', (sup, head), ticketLinks='["https://t.example"]')
before = everything()
code, log = run()
check(everything() == before and '2 show(s) stored more than once' in log and f'{o1} "' in log and f'{o2} "' in log,
      'the dry run lists the band at its festival, and one bill in two orders')
code, log = run('--apply')
c, = concerts(fest)
check((c.id, c.eventName, c.eventUrl, c.organizer, c.organizerUrl, c.postalCode) == (o1, f'{P}9100201', url(9100201), None, None, '10115'),
      f'the festival, under the older id; the band does not organize it: {c.eventName}, {c.organizer}')
check(links(o1) == {'Head': True, 'Support': False, 'Guest': False, 'Stranger': False}, f'with everybody on its bill: {links(o1)}')
rows = {r.userId: (r.concertId, r.status, r.notes) for r in db.query(UserConcert).filter(UserConcert.concertId.in_([o1, o2]))}
check(rows == {anna.id: (o1, 'GOING', 'With the band'), ben.id: (o1, 'INTERESTED', None)}, f'marks on either copy stay: {rows}')
check(db.get(ConcertAlias, o2).concertId == o1, 'the merged id leads to it')
c, = concerts(swapped)
check((c.eventUrl, c.ticketLinks) == (url(9100221), '["https://t.example"]'), 'the same bill in another order: the later listing')
check(len(concerts(two_fests)) == 2, 'untouched: two bills with one band in common')

chains = []
for order in itertools.permutations(range(3)):  # the three in every order of their ids
    chain, n = day(), 9200000 + 10 * len(chains)
    a_bands_own = [lambda: stored(chain, n, 'Hall', (guest,)), lambda: stored(chain, n + 1, 'Hall', (sup,)),
                   lambda: stored(chain, n + 2, 'Hall', (head, sup, guest))]
    chains.append((chain, n, [a_bands_own[i]() for i in order]))
    # the bill's other listing knows no venue, one of its bands was announced elsewhere before
    chain, n = day(), 9300000 + 10 * len(chains)
    elsewhere = [lambda: stored(chain, n, 'TBD', (head,)), lambda: stored(chain, n + 1, 'Club', (sup,)),
                 lambda: stored(chain, n + 20000, 'Hall', (head, sup))]
    chains.append((chain, n, [elsewhere[i]() for i in order]))
code, log = run('--apply')
left = [[(c.id, c.venue, len(json.loads(c.performers)), len(links(c.id))) for c in concerts(d)] for d, _, _ in chains]
wanted = [[(min(ids), 'Hall', k, k)] for (_, _, ids), k in zip(chains, itertools.cycle((3, 2)))]
check(code == 0 and left == wanted, f'two bands and the evening they share are one, whichever came first: {left if left != wanted else "12 of 12"}')
before = everything()
code, log = run('--apply')
check('Merged 0 show(s)' in log and everything() == before, 'a second run finds nothing')


def says(start):
    return [(c.id, c.eventUrl, c.venue, c.performers, links(c.id)) for c in concerts(start)]


chain, n, _ = chains[0]
settled = [says(d) for d in (fest, swapped, chain)]
crawl = [record(9100200, fest, 'Hall', (guest,)), record(9100201, fest, 'Hall', stranger_too),
         record(9100220, swapped, 'Hall', (head, sup)), record(9100221, swapped, 'Hall', (sup, head)),
         record(n, chain, 'Hall', (guest,)), record(n + 1, chain, 'Hall', (sup,)), record(n + 2, chain, 'Hall', (head, sup, guest))]
for page in (crawl, crawl[::-1], crawl):
    with ConcertDatabaseWriter(geocode=False) as writer:
        writer.write_concerts(page)
    check([says(d) for d in (fest, swapped, chain)] == settled, 'a crawl brings nothing back and changes nothing')

print("the users' marks and notes")
both = day()
b1, b2 = stored(both, 9100100, 'TBD'), stored(both, 9100101, 'Hall')
mark(anna, b1, 'INTERESTED', 'Ask Eva', at=NOW - 5 * DAY)
mark(anna, b2, 'GOING', 'Got two tickets', private=True)
mark(ben, b2, 'INTERESTED', 'From the new one')
mark(cleo, b1, 'GOING')
mark(cleo, b2, 'NONE', '  ')
code, log = run('--apply')
check(code == 0 and '3 user(s) had marked it' in log, f'it says that users are affected (exit {code})')
rows = {r.userId: r for r in db.query(UserConcert).filter(UserConcert.concertId.in_([b1, b2]))}
check(len(rows) == 3 and {r.concertId for r in rows.values()} == {b1}, 'one row each, on the kept concert')
r = rows[anna.id]
check((r.status, r.notes, r.isPrivate, r.createdAt, r.updatedAt) == ('GOING', 'Ask Eva\n\nGot two tickets', True, NOW - 5 * DAY, NOW - DAY),
      f'marked twice: the stronger mark, both notes, private: {r.status}, {r.notes!r}, {r.isPrivate}')
check((rows[ben.id].status, rows[ben.id].notes) == ('INTERESTED', 'From the new one'), 'marked on the merged one only: it moves')
check((rows[cleo.id].status, rows[cleo.id].notes) == ('GOING', None), 'a mark is stronger than none')

print('all or nothing')
ok, long = day(), day()
stored(ok, 9100110, 'TBD'), stored(ok, 9100111, 'Hall')
l1, l2 = stored(long, 9100120, 'TBD'), stored(long, 9100121, 'Hall')
mark(anna, l1, 'GOING', 'a' * 40000)
mark(anna, l2, 'GOING', 'b' * 40000)
before = everything()
code, log = run('--apply')
check(code == 1 and 'too long' in log and everything() == before, f'notes that do not fit: exit 1, nothing changed (got {code})')
db.query(UserConcert).filter_by(concertId=l2).delete()
db.commit()
done = testenv.run_script('merge_duplicates.py', '--apply')
check(done.returncode == 0 and len(concerts(ok)) == len(concerts(long)) == 1, f'as a script: exit {done.returncode}')

print('the sanity report agrees')
with fx.engine.connect() as conn:
    found = data_sanity_report.find_problems(conn, NOW)
dupes = next(lines for name, lines in found.items() if name.startswith('likely duplicates'))
check(dupes == [line for line in dupes if 'other.example' in line] and len(dupes) == 1,
      f'only the one from another site is left, for a person to look at: {dupes}')

print(f"\n{'FAILED: ' + str(len(failures)) if failures else 'All checks passed'}")
sys.exit(1 if failures else 0)
