#!/usr/bin/env python3
"""
fix_artist_links.py: the one-off pass over links from before #57.

    ~/lastfm-parser/venv/bin/python concert-tracker/scripts/tests/test_fix_artist_links.py
"""
import json
import sys

import testenv

from database.models import ArtistConcert, Concert, UserConcert  # noqa: E402

P = '__test_fixlinks_'
failures = []


def check(cond, msg):
    print(f"  {'✅' if cond else '❌'} {msg}")
    if not cond:
        failures.append(msg)


fx = testenv.Fixtures('fixlinks')
city = fx.city(P + 'City')
artist = {x: fx.artist(P + x) for x in ('Alpha', 'Bravo', 'Charlie', 'Motörhead')}


def concert(name, performers, linked, headliner):
    """A stored concert; performers is a list of short names, or the raw column."""
    raw = performers if isinstance(performers, str) else json.dumps([P + p for p in performers])
    c = fx._add(Concert(eventName=P + name, eventUrl=f'https://test.local/{P}{name}', dateStart=1, dateEnd=1,
                        venue='', cityMappingId=city.id, countryId=city.countryId, performers=raw, ticketLinks='[]'))
    for x in linked:
        fx._add(ArtistConcert(artistId=artist[x].id, concertId=c.id, isPrimary=x == headliner))
    return c.id


def links(concert_id):
    rows = fx.fresh().query(ArtistConcert).filter_by(concertId=concert_id).all()
    return {r.artist.name.removeprefix(P) for r in rows}, [r.artist.name.removeprefix(P) for r in rows if r.isPrimary]


def run(*args):
    done = testenv.run_script('fix_artist_links.py', '--no-color-log', *args)
    out = done.stdout + done.stderr
    check(done.returncode == 0, f'exit 0 (got {done.returncode})')
    return out


stale = concert('stale', ['Alpha', 'Bravo'], ['Alpha', 'Bravo', 'Charlie'], 'Alpha')
renamed = concert('renamed', ['Bravo', 'Alpha'], ['Alpha', 'Bravo', 'Charlie'], 'Charlie')
spelled = concert('spelled', ['MOTORHEAD', 'alpha'], ['Alpha', 'Motörhead'], 'Motörhead')
partly = concert('partly', ['Somebody', 'Bravo', 'Alpha'], ['Alpha', 'Bravo'], 'Bravo')
nobody = concert('nobody', ['Somebody'], ['Alpha'], 'Alpha')
broken = concert('broken', '{"not a list', ['Alpha'], 'Alpha')
untouched = {spelled: links(spelled), partly: links(partly), nobody: links(nobody), broken: links(broken)}

user = fx.user()  # follows Charlie only, and is going to a concert Charlie left
fx.follow(user, artist['Charlie'])
fx._add(UserConcert(userId=user.id, concertId=stale, status='GOING'))
COUNTS = '2 concerts: 2 stale links, 1 headliners to move; left alone: 1 without a readable lineup, ' \
         '1 with nobody of it linked'

print('1. without --apply it only counts')
out = run()
check(COUNTS in out, f'the counts\n{out}' if COUNTS not in out else 'the counts')
check('1 marks' in out, 'the mark of a user who follows only the artist that left')
check('Nothing was written' in out and links(stale) == ({'Alpha', 'Bravo', 'Charlie'}, ['Alpha']), 'nothing written')

print('2. --apply writes it')
out = run('--apply')
check(COUNTS in out and 'Applied.' in out, 'the same counts')
check(links(stale) == ({'Alpha', 'Bravo'}, ['Alpha']), f'the stale link is gone (got {links(stale)})')
check(links(renamed) == ({'Alpha', 'Bravo'}, ['Bravo']), f'and the headliner is the first (got {links(renamed)})')
for concert_id, before in untouched.items():
    check(links(concert_id) == before, f'left alone: {before}')
check(fx.fresh().query(UserConcert).filter_by(concertId=stale).one().status == 'GOING', 'the mark stays')

print('3. a second run finds nothing')
out = run('--apply')
check('0 concerts: 0 stale links, 0 headliners to move' in out, 'nothing left to do')

print(f"\n{'FAILED: ' + str(len(failures)) if failures else 'ALL PASSED'}")
sys.exit(1 if failures else 0)
