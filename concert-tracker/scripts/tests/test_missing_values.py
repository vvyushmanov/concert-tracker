#!/usr/bin/env python3
"""
A record never replaces what is known with nothing (#68): a field the source left out
keeps its stored value, unless the thing it belongs to changed. A record without a real
date is refused, where it used to move the concert to today.

Needs a test database (tools/test-db.sh).

    ~/lastfm-parser/venv/bin/python concert-tracker/scripts/tests/test_missing_values.py
"""
import json
import sys

import testenv

from database.models import Artist, Concert, UserArtist
from database.writer import ConcertDatabaseWriter

P = '__test_missing_'
failures = []


def check(cond, msg):
    print(f"  {'✅' if cond else '❌'} {msg}")
    if not cond:
        failures.append(msg)


fx = testenv.Fixtures('missing')
user = fx.user()
fx.city(P + 'Town')
fx.city(P + 'Elsewhere')
DAY = ConcertDatabaseWriter.parse_date
numbers = iter(range(100))

FULL = {'event_name': P + 'Fest', 'date_start': '2027-05-20', 'date_end': '2027-05-22', 'venue': 'Old Hall',
        'postal_code': '10115', 'performers': [P + 'A', P + 'B'], 'image_url': 'https://test.example/a.jpg',
        'organizer': 'Promoter', 'organizer_url': 'https://test.example/promoter',
        'ticket_links': ['https://test.example/tickets']}
OPTIONAL = {k: None for k in FULL if k not in ('performers', 'date_start')}


def write(*records, user_id=None, **metadata):
    with ConcertDatabaseWriter(user_id=user_id) as writer:
        writer.write_concerts(list(records), **metadata)
    fx.fresh()
    return writer


def after(**changes):
    """(before, after) of a concert that is stored in full and then crawled as `changes` say;
    a key set to None is one the source left out, a function changes the stored value."""
    n = next(numbers)
    base = {**FULL, 'event_url': f'https://en.concerts-metal.com/concert_-_{P}{n}-97{n:04}.html',
            'venue': f'Old Hall {n}', 'city': P + 'Town', 'country': 'Germany'}
    write(base)
    stored = fx.session.query(Concert).filter_by(eventUrl=base['event_url']).one()
    fields = [c.name for c in Concert.__table__.columns if c.name != 'updatedAt']
    old = {f: getattr(stored, f) for f in fields}
    writer = write({**base, **{k: v(base[k]) if callable(v) else v for k, v in changes.items()}})
    stored = fx.session.query(Concert).filter_by(eventUrl=base['event_url']).one()
    new = {f: getattr(stored, f) for f in fields}
    return old, new, {f for f in fields if old[f] != new[f]}, writer


print('fields the source left out')
for what, nothing in (('null', OPTIONAL), ('blank', {**OPTIONAL, 'venue': ' ', 'event_name': '', 'postal_code': '',
                                                     'image_url': '', 'organizer': ' ', 'organizer_url': '',
                                                     'date_end': ''})):
    old, new, changed, writer = after(**nothing)
    check(not changed and not writer.rejected, f'{what}: all stored values stay ({changed or "-"})')
old, new, changed, writer = after(performers=[], matched_artists=[P + 'A'])
check(not changed and not writer.rejected, f'no lineup, but a matched artist: the stored lineup stays ({changed or "-"})')

print('a value the source does give')
old, new, changed, _ = after(ticket_links=[])
check(changed == {'ticketLinks'} and new['ticketLinks'] == '[]', f'no offers on the page: the old ones go ({changed})')
old, new, changed, _ = after(venue='New Hall', image_url=None)
check(new['venue'] == 'New Hall' and new['imageUrl'] == old['imageUrl'], 'a new hall is stored, the poster stays')

print('what belonged to something that changed')
old, new, changed, _ = after(city=P + 'Elsewhere', venue=None, postal_code=None)
check(changed == {'cityMappingId', 'venue', 'postalCode'} and new['venue'] == '' and new['postalCode'] is None,
      f'another city: not the old hall, not its postal code ({changed})')
old, new, changed, _ = after(venue='New Hall', postal_code=None)
check(changed == {'venue', 'postalCode'} and new['postalCode'] is None, f'another hall: not the old postal code ({changed})')
old, new, changed, _ = after(venue=str.upper, postal_code=None)
check(changed == {'venue'}, f'the same hall in other letters: it stays ({changed})')
old, new, changed, _ = after(organizer='Somebody else', organizer_url=None)
check(changed == {'organizer', 'organizerUrl'} and new['organizerUrl'] is None, f"another organizer: not the old one's link ({changed})")
old, new, changed, _ = after(date_start='2027-06-01', date_end=None)
check((new['dateStart'], new['dateEnd']) == (DAY('2027-06-01'), DAY('2027-06-01')), 'another day: not the old last day')
old, new, changed, writer = after(date_end='soon')
check(not changed and not writer.rejected, f'a last day nobody can read: as if it was left out ({changed or "-"})')

print('no real date')
for bad in (None, '2027-05-20T20:00:00+02:00', '1810771200'):
    old, new, changed, writer = after(date_start=bad, venue='New Hall')
    check(not changed, f'{bad!r}: the concert stays as it was ({changed or "-"})')
    check([(r['kind'], r['reason'].split(':')[0]) for r in writer.rejected] == [('invalid', 'date_start')],
          f'and the record is handed back, not to be retried ({writer.rejected})')

print('a new concert with only what it needs')
bare = {'event_url': f'https://en.concerts-metal.com/concert_-_{P}bare-979999.html', 'date_start': '2027-07-01',
        'city': P + 'Town', 'country': 'Germany', 'performers': [P + 'A']}
writer = write(bare)
c = fx.session.query(Concert).filter_by(eventUrl=bare['event_url']).one_or_none()
check(c is not None and not writer.rejected, f'is stored ({writer.rejected})')
check(c is not None and (c.eventName, c.venue, c.dateEnd, json.loads(c.ticketLinks), c.imageUrl) ==
      ('', '', c.dateStart, [], None), 'with nothing in the other fields')

print('listening statistics')
artist = fx.session.query(Artist).filter_by(name=P + 'A').one()
fx.follow(user, artist, playcount=500, playcount12month=60, recent=True)


def stats():
    row = fx.fresh().query(UserArtist).filter_by(userId=user.id, artistId=artist.id).one()
    return row.playcount, row.playcount12month, row.recent


write({**bare, 'venue': 'Known now'}, user_id=user.id)
check(stats() == (500, 60, True), f'a scan of everything knows none and keeps them ({stats()})')
write(bare, user_id=user.id, artist_playcounts={P + 'A': 510}, artist_playcounts_12month={P + 'A': 55},
      recent_artists={P + 'A'})
check(stats() == (510, 55, True), f'one with Last.fm stores what it says ({stats()})')
write(bare, user_id=user.id, artist_playcounts={P + 'A': 510}, recent_artists={P + 'B'})
check(stats() == (510, 55, False), f'and that somebody else is recent now ({stats()})')


def follow(name, **playcounts):
    with ConcertDatabaseWriter(user_id=user.id) as writer:
        writer.get_or_create_user_artist(writer.get_or_create_artist(name), **playcounts)
        writer.session.commit()
    return fx.fresh().query(UserArtist).join(Artist).filter(UserArtist.userId == user.id, Artist.name == name).one()


row = follow(P + 'A')
row.favorite, row.playcountAt = True, 1
fx.session.commit()
row = follow(P + 'A', playcount=510, playcount_at=1000)
check((row.playcountAt, row.favorite) == (1000, True),
      f'the same number again still says when it was read (#165), and a favorite stays one ({row.playcountAt}, {row.favorite})')
check(follow(P + 'ByHand').playcountAt is None, 'a follow without a number has no time')

print('MusicBrainz IDs (database/artist_mbid.py)')
MBID, OTHER = 'aaaaaaaa-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000002'


def given(label, offered, **stored):
    """The artist after a writer was given `offered` as its MBID."""
    name = P + label
    fx.artist(name, **stored)
    with ConcertDatabaseWriter() as writer:
        writer.get_or_create_artist(name, mbid=offered)
        writer.session.commit()
    return fx.fresh().query(Artist).filter_by(name=name).one()


a = given('Unknown', MBID.upper(), mbidCheckedAt=5, spotifyCheckedAt=5, imageCheckedAt=5)
check((a.mbid, a.mbidSource) == (MBID, 'lastfm'), f'an artist without one gets it ({a.mbid}, {a.mbidSource})')
check((a.mbidCheckedAt, a.spotifyCheckedAt, a.imageCheckedAt) == (None, None, None), 'and is looked up again')
check(given('Known', OTHER, mbid=MBID).mbid == MBID, 'a stored one is never replaced')
check(given('Rejected', MBID, mbidSource='rejected').mbid is None, "one that was a stranger's is not given again (#78)")
check(given('FromSpotify', MBID, spotifyId='3o2dn2O0FCVsWDFSh8qxgG', spotifyIdSource='user').mbid is None,
      'whom a user took from Spotify gets none (#179)')
check(given('Junk', 'not-a-uuid').mbid is None, 'what is no MBID is not stored')
with ConcertDatabaseWriter() as writer:
    writer.get_or_create_artist(P + 'New', mbid='A-ha-ha')
    writer.session.commit()
a = fx.fresh().query(Artist).filter_by(name=P + 'New').one()
check((a.mbid, a.mbidSource) == (None, None), 'nor for a new artist')

print(f"\n{'❌ ' + str(len(failures)) + ' failure(s)' if failures else '✅ all passed'}")
sys.exit(1 if failures else 0)
