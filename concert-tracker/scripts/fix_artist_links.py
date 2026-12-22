#!/usr/bin/env python3
"""
One-off: artist links left from before #57, when a crawl never removed any.

A link is stale when its artist isn't in the concert's stored lineup any more. The
writer now corrects a concert whenever a crawl brings it; this does the same for those
no crawl brings again (they are over, or delisted). It also moves the headliner mark
to the first performer.

    python fix_artist_links.py            # only counts and lists, changes nothing
    python fix_artist_links.py --apply    # the same, and writes it, in one transaction

Performers are matched to artists the way the writer does it, by the database's own
comparison (case and accents don't matter). A concert whose lineup can't be read, is
empty, or has nobody linked is left alone: there is nothing to go by.

Exit codes: 0 done, 1 failed (nothing was written; run it again).
"""
import argparse
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from dotenv import load_dotenv
from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import joinedload, selectinload, sessionmaker

from database.config import get_engine
from database.models import Artist, ArtistConcert, Concert, UserArtist, UserConcert
from utils import get_logger, setup_logging

logger = get_logger(__name__)


def lineup_of(raw):
    """The stored lineup as a list of names; [] when there is none or it can't be read."""
    try:
        performers = json.loads(raw or '[]')
    except ValueError:
        return []
    return [p for p in performers if isinstance(p, str)] if isinstance(performers, list) else []


def only_marked(session, concert_id, removed, kept):
    """How many users marked this concert and follow only artists that leave it: the mark alone keeps it on their list."""
    marked = select(UserConcert.userId).where(UserConcert.concertId == concert_id, UserConcert.status != 'NONE')
    follow = session.execute(select(UserArtist.userId, UserArtist.artistId).where(
        UserArtist.userId.in_(marked), UserArtist.artistId.in_(removed | kept))).all()
    return len({u for u, a in follow if a in removed} - {u for u, a in follow if a in kept})


def fix(session, examples):
    """Correct every concert in the session (the caller commits or not); returns the counts."""
    done = dict.fromkeys(('concerts', 'removed', 'headliners', 'unreadable', 'nobody_linked', 'marks'), 0)
    concerts = (session.query(Concert).filter(Concert.artists.any()).order_by(Concert.id)
                .options(selectinload(Concert.artists).joinedload(ArtistConcert.artist)))
    for concert in concerts:
        lineup = lineup_of(concert.performers)
        if not lineup:
            done['unreadable'] += 1
            continue
        links = {link.artistId: link for link in concert.artists}
        by_name = {link.artist.name: link.artistId for link in concert.artists}
        # Only a name spelled differently needs the database's comparison.
        playing = [by_name.get(name) or session.scalar(select(Artist.id).where(Artist.name == name))
                   for name in lineup]
        playing = [i for i in playing if i in links]
        if not playing:
            done['nobody_linked'] += 1
            logger.info(f"Concert {concert.id} '{concert.eventName}': nobody of its lineup is linked, left alone")
            continue
        stale = {i: link for i, link in links.items() if i not in playing}
        moved = [link for i, link in links.items() if i in playing and link.isPrimary != (i == playing[0])]
        if not stale and not moved:
            continue
        done['concerts'] += 1
        done['removed'] += len(stale)
        done['headliners'] += bool(moved)
        if stale:
            done['marks'] += only_marked(session, concert.id, set(stale), set(playing))
        if done['concerts'] <= examples:
            what = [f"-{link.artist.name}" for link in stale.values()]
            if moved:
                what.append(f"headliner → {links[playing[0]].artist.name}")
            logger.info(f"Concert {concert.id} '{concert.eventName}': {', '.join(what)}")
        for link in moved:
            link.isPrimary = not link.isPrimary
        for link in stale.values():
            session.delete(link)
    return done


def main(argv=None):
    parser = argparse.ArgumentParser(description='Remove artist links that the stored lineup no longer has (#57)')
    parser.add_argument('--apply', action='store_true', help='write it (default: only count and list)')
    parser.add_argument('--examples', type=int, default=50, help='concerts to list (default: 50)')
    parser.add_argument('--db-path', help='SQLite database (default: DATABASE_URL)')
    parser.add_argument('--verbose', action='store_true')
    parser.add_argument('--no-color-log', action='store_true')
    args = parser.parse_args(argv)
    setup_logging(verbose=args.verbose, use_colors=not args.no_color_log)
    load_dotenv()

    session = sessionmaker(bind=get_engine(args.db_path), autoflush=False)()
    try:
        done = fix(session, args.examples)
        logger.info(f"{done['concerts']} concerts: {done['removed']} stale links, "
                    f"{done['headliners']} headliners to move; left alone: {done['unreadable']} without a "
                    f"readable lineup, {done['nobody_linked']} with nobody of it linked")
        if done['marks']:
            logger.info(f"{done['marks']} marks (interested or going) are by users who follow only artists that "
                        f"left: the concert stays on their list, marked 'None of your artists'")
        if args.apply:
            session.commit()
            logger.info('Applied.')
        else:
            session.rollback()
            logger.info('Nothing was written. To write it: the same command with --apply')
        return 0
    except SQLAlchemyError as e:
        session.rollback()
        logger.error(f'Nothing was written, run it again: {getattr(e, "orig", None) or e}')
        return 1
    finally:
        session.close()


if __name__ == '__main__':
    sys.exit(main())
