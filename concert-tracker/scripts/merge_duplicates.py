#!/usr/bin/env python3
"""
Merge stored concerts that are one show under several listing numbers (#89, #135).

    python merge_duplicates.py           # what it would merge; changes nothing
    python merge_duplicates.py --apply   # merge them, all or nothing

Which concerts are one show, and whose data stays, is decided as the writer decides it for
a new listing (database/same_show.py): the writer attaches those, so this is for the ones
stored before, for two stored concerts a later listing shows to be one (a festival that now
names the band whose own evening is stored too), or when the data check (lib/dataSanity.ts) lists likely
duplicates in one city.

The oldest concert is kept with its id. It gets the listings of the others, so the next
crawl brings none of them back, and every user's mark, notes and privacy: the stronger
mark, all the notes, private if one was. The merged ids become aliases: old links work.

Exit codes: 0 done (or nothing to do), 1 failed, with nothing changed.
"""
import argparse
import json
import os
import sys
import time
from collections import defaultdict
from dataclasses import dataclass, replace

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from sqlalchemy import text
from sqlalchemy.orm.attributes import flag_modified

from database.models import (ArtistConcert, CityMapping, Concert, ConcertAlias, ConcertSource, UserConcert,
                             get_session)
from database.same_show import Show, find_show, fold, knows_better, lineup_of
from database.transaction import run_in_transaction
from database.writer import can_be_merged, source_id_from_url
from utils import get_logger, setup_logging

logger = get_logger(__name__)

MARKS = ('NONE', 'INTERESTED', 'GOING')  # weakest first
MAX_NOTES_BYTES = 65535  # UserConcert.notes is TEXT


@dataclass
class Merge:
    """One show: `keep` stays, the `others` go into it, and it says what `content` says."""
    keep: Concert
    others: list[Concert]
    content: Concert
    show: Show

    def __str__(self):
        def one(c):
            return f'{c.id} "{c.eventName}" at {c.venue or "?"} ({source_id_from_url(c.eventUrl)})'
        day = time.strftime('%Y-%m-%d', time.gmtime(self.keep.dateStart))
        return (f'{day} {self.keep.city_mapping.originalCity}: {one(self.keep)} + {" + ".join(map(one, self.others))}'
                f' → {self.keep.id} "{self.content.eventName}" at {self.content.venue or "?"}')


def joined(a: Merge, b: Merge) -> Merge:
    """Two of them are one show."""
    old, new = sorted((a, b), key=lambda m: m.keep.id)
    best = new if knows_better(new.show, old.show) else old
    return Merge(old.keep, sorted([*old.others, new.keep, *new.others], key=lambda c: c.id), best.content,
                 replace(best.show, numbers=old.show.numbers | new.show.numbers,
                         listed_at=max(old.show.listed_at or 0, new.show.listed_at or 0)))


def find_merges(session) -> list[Merge]:
    """Every group of concerts that are one show."""
    listings, listed_at = defaultdict(list), {}
    for concert_id, source_id, at in session.query(ConcertSource.concertId, ConcertSource.sourceId, ConcertSource.listedAt):
        listings[concert_id].append(source_id)
        listed_at[concert_id] = max(at or 0, listed_at.get(concert_id, 0))
    by_day = defaultdict(list)
    for c, city_id in (session.query(Concert, CityMapping.cityNormalizedId)
                       .join(CityMapping, CityMapping.id == Concert.cityMappingId).order_by(Concert.id)):
        if can_be_merged(c):
            by_day[c.dateStart, c.dateEnd, city_id].append((c, Show.of(
                c.dateStart, c.dateEnd, city_id, c.venue, c.performers, source_id_from_url(c.eventUrl),
                listings[c.id], listed_at.get(c.id))))
    merges = []
    for concerts in by_day.values():
        shows: list[Merge] = []
        for c, show in concerts:
            m = Merge(c, [], c, show)
            # Again after each match: two bands' own evenings are one show once the festival with both is there
            while (found := find_show(m.show, [s.show for s in shows])) is not None:
                m = joined(shows.pop(found), m)
            shows.append(m)
        merges += [m for m in shows if m.others]
    return sorted(merges, key=lambda m: (m.keep.dateStart, m.keep.id))


def merge_user_rows(session, keep_id: int, other_ids: list[int]) -> int:
    """One row per user on the kept concert; returns how many users had marked or noted something.

    The row with the strongest mark is the one that stays: it moves as a whole, with the
    columns only the web app knows. Locked, so that a click meanwhile waits instead of getting lost.
    """
    by_user = defaultdict(list)
    for row in (session.query(UserConcert).filter(UserConcert.concertId.in_([keep_id, *other_ids]))
                .order_by(UserConcert.concertId, UserConcert.id).with_for_update()):
        by_user[row.userId].append(row)
    marked = 0
    for rows in by_user.values():
        rows.sort(key=lambda r: (r.concertId != keep_id, r.concertId))
        notes = list(dict.fromkeys(r.notes.strip() for r in rows if (r.notes or '').strip()))
        private = any(r.isPrivate for r in rows)
        created, updated = min(r.createdAt for r in rows), max(r.updatedAt for r in rows)
        stays = max(rows, key=lambda r: MARKS.index(r.status))  # the kept concert's own, if equal
        if len('\n\n'.join(notes).encode()) > MAX_NOTES_BYTES:
            raise ValueError(f'the notes of user {stays.userId} on concerts {keep_id}, {other_ids} are too long to join')
        for r in rows:
            if r is not stays:
                session.delete(r)
        session.flush()  # (userId, concertId) is unique: free the place first
        stays.concertId = keep_id
        if len(rows) > 1:
            stays.notes = '\n\n'.join(notes) or None
        stays.isPrivate, stays.createdAt, stays.updatedAt = private, created, updated
        flag_modified(stays, 'updatedAt')  # or the model stamps it with now: the user did nothing now
        marked += bool(notes) or stays.status != 'NONE'
    session.flush()
    return marked


def merge_playlists(session, keep_id: int, other_ids: list[int]) -> None:
    """Playlists on Spotify (#182), a table only the web app knows: one per user, the kept concert's own if there is one."""
    for i in other_ids:
        session.execute(text('UPDATE ConcertPlaylist p LEFT JOIN ConcertPlaylist own ON own.userId = p.userId AND own.concertId = :keep '
                             'SET p.concertId = :keep WHERE p.concertId = :other AND own.userId IS NULL'),
                        {'keep': keep_id, 'other': i})


def merge_links(session, m: Merge) -> None:
    """The kept concert's artists are those of the listing it follows from now on."""
    ids = [m.keep.id, *(c.id for c in m.others)]
    lineup = m.show.lineup  # headliner first
    links = session.query(ArtistConcert).filter(ArtistConcert.concertId.in_(ids)).all()
    links.sort(key=lambda link: (link.concertId != m.content.id, link.id))
    # A crawl for one user's artists linked only those, the first of them as the headliner:
    # another copy may have the rest of the lineup, and who is first in it
    first = next((link.artistId for link in links if fold(link.artist.name) == lineup[0]), None)
    wanted, joined = {}, {}
    for link in links:
        if link.concertId == m.content.id or fold(link.artist.name) in lineup:
            headlines = link.isPrimary and link.concertId == m.content.id if first is None else link.artistId == first
            wanted.setdefault(link.artistId, headlines)
            joined[link.artistId] = min(link.createdAt, joined.get(link.artistId, link.createdAt))
    own = {link.artistId: link for link in links if link.concertId == m.keep.id}
    for artist_id, link in own.items():
        if artist_id not in wanted:
            session.delete(link)
    for artist_id, headliner in wanted.items():
        if artist_id in own:
            own[artist_id].isPrimary = headliner
        else:  # with the day they joined, or the web app takes the merge for news (lib/news.ts)
            session.add(ArtistConcert(artistId=artist_id, concertId=m.keep.id, isPrimary=headliner, createdAt=joined[artist_id]))


def merge(session, m: Merge) -> str:
    """The work of one merge, inside the caller's transaction. Returns what it did."""
    keep, others = m.keep, m.others
    ids = [c.id for c in others]
    line = str(m)
    marked = merge_user_rows(session, keep.id, ids)
    if session.bind.dialect.name != 'sqlite':  # a scratch run has only the tables Python knows
        merge_playlists(session, keep.id, ids)
    merge_links(session, m)
    for model in (ConcertSource, ConcertAlias):
        session.query(model).filter(model.concertId.in_(ids)).update({'concertId': keep.id}, synchronize_session=False)
    now = int(time.time())
    session.add_all(ConcertAlias(oldId=i, concertId=keep.id, createdAt=now) for i in ids)

    new = {f: getattr(m.content, f) for f in ('eventName', 'eventUrl', 'venue', 'cityMappingId', 'countryId', 'postalCode',
                                              'performers', 'ticketLinks')}
    # What the listing doesn't say stays, as in the writer
    if m.content.imageUrl:
        new['imageUrl'] = m.content.imageUrl
    if not m.content.postalCode and fold(m.content.venue) == fold(keep.venue):
        del new['postalCode']
    if m.content.organizer or m.show.lineup[0] != lineup_of(keep.performers)[0]:
        new |= {'organizer': m.content.organizer, 'organizerUrl': m.content.organizerUrl}
    if any(c.delistedAt is None for c in (keep, *others)):
        new['delistedAt'] = None
    session.flush()
    for c in others:
        session.expire(c)  # its listings and links are the kept one's now, or go with it
        session.delete(c)
    session.flush()  # eventUrl is unique
    for field, value in new.items():
        setattr(keep, field, value)
    keep.updatedAt = now
    session.flush()
    return line + (f'; {marked} user(s) had marked it' if marked else '')


def main(argv=None):
    parser = argparse.ArgumentParser(description='Merge concerts that are one show under several listing numbers.')
    parser.add_argument('--apply', action='store_true', help='merge them (default: only show what would be merged)')
    parser.add_argument('--db-path', help='SQLite file instead of DATABASE_URL (scratch runs)')
    args = parser.parse_args(argv)
    setup_logging()

    session = get_session(args.db_path)
    try:
        if not args.apply:
            merges = find_merges(session)
            for m in merges:
                logger.info(str(m))
            logger.info(f'{len(merges)} show(s) stored more than once. '
                        + ('Nothing was changed: --apply merges them.' if merges else 'Nothing to merge.'))
            return 0

        def work():
            session.expire_all()
            return [merge(session, m) for m in find_merges(session)]
        done = run_in_transaction(session, work)
        for line in done:
            logger.info(line)
        logger.info(f'Merged {len(done)} show(s)')
        return 0
    except Exception:
        session.rollback()
        logger.error('Nothing was changed', exc_info=True)
        return 1
    finally:
        session.close()


if __name__ == '__main__':
    sys.exit(main())
