#!/usr/bin/env python3
"""
A user's play counts, read from Last.fm again.

For the artists they follow, and only from a complete library: then an artist who isn't in
it really has 0 plays. If Last.fm fails, every stored number stays as it was.

Usage:
    python refresh_playcounts.py --user-id 1

Exit codes:
    0 = done; also when Last.fm is not configured for this user, or they follow nobody
    1 = error (bad user / DB)
    2 = EXIT_PARTIAL: Last.fm failed; nothing was changed, try again later
"""

import argparse
import sys
import time

from dotenv import load_dotenv
from sqlalchemy.orm import Session

from database.artist_mbid import set_artist_mbid
from database.models import Artist, UserArtist, get_session
from database.transaction import run_in_transaction
from services.lastfm_service import LastFMService, LastfmLibrary
from utils import get_logger, setup_logging
from utils.credentials import load_credentials
from utils.job_result import job_result, run_job

logger = get_logger(__name__)

EXIT_PARTIAL = 2


def write_playcounts(session: Session, user_id: int, library: LastfmLibrary) -> int:
    """The numbers of every artist the user follows now → how many.

    Last.fm's MBID is taken only for whom MusicBrainz doesn't know: it goes by the name alone, and
    MusicBrainz isn't asked about them any more once they have one.
    """
    followed = (session.query(UserArtist, Artist).join(Artist, UserArtist.artistId == Artist.id)
                .filter(UserArtist.userId == user_id).all())
    for follow, artist in followed:
        plays, recent, mbid = LastFMService.lookup_artist_playcounts(
            artist.name, artist.mbid, library.overall, library.month12)
        if mbid and not artist.mbid and artist.mbidCheckedAt is not None:
            set_artist_mbid(session, artist, mbid)
        follow.playcount, follow.playcount12month, follow.recent = plays, recent, recent > 0
        follow.playcountAt = library.asked_at or int(time.time())
    return len(followed)


def main(argv=None) -> int:
    load_dotenv()

    parser = argparse.ArgumentParser(description="Read a user's play counts from Last.fm again")
    parser.add_argument('--user-id', type=int, required=True)
    parser.add_argument('--db-path', help='SQLite path (optional if DATABASE_URL set)')
    parser.add_argument('--debug', action='store_true', help='Verbose logging')
    parser.add_argument('--no-color-log', action='store_true', help='Disable colored log output')
    args = parser.parse_args(argv)
    setup_logging(verbose=args.debug, use_colors=not args.no_color_log)

    credentials, validation = load_credentials(user_id=args.user_id, db_path=args.db_path)
    if validation.is_error():
        validation.log(logger)
        job_result(error=validation.message)
        return 1
    if not credentials.has_lastfm():
        logger.info('Last.fm is not configured for this user: no play counts to read')
        job_result('Last.fm is not configured')
        return 0

    with get_session(args.db_path) as session:
        if not session.query(UserArtist.id).filter_by(userId=args.user_id).first():
            job_result('the user follows nobody')
            return 0
        session.commit()  # no transaction stays open while Last.fm is asked (#130)

        library = LastFMService(credentials.lastfm_api_key).fetch_all_user_artists(credentials.lastfm_user)
        if not library.complete:
            logger.error(f'Last.fm library incomplete ({library.status}: {library.detail}), play counts left unchanged')
            job_result(error=f'Last.fm failed ({library.detail}): play counts left unchanged')
            return EXIT_PARTIAL
        written = run_in_transaction(session, lambda: write_playcounts(session, args.user_id, library))
    logger.info(f'{written} play count(s) updated')
    job_result(f'{written} play count(s) updated')
    return 0


if __name__ == '__main__':
    sys.exit(run_job(main))
