"""
Which artist it is on Spotify (#178): the link MusicBrainz has for the artist's MBID, never a
search by name. For the player on the pages.

``Artist.spotifyCheckedAt`` is when MusicBrainz last answered that it has no link. A failure
stores nothing, so the next run asks again.
"""

import time
from dataclasses import dataclass
from typing import Iterable, List, Optional

from sqlalchemy import update
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from database.models import Artist, ArtistConcert, Concert, UserArtist
from services.musicbrainz_service import MusicBrainzService
from services.provider_guard import ProviderGuard
from utils import get_logger

logger = get_logger(__name__)

SOURCE_MUSICBRAINZ = 'musicbrainz'
RECHECK_SECONDS = 30 * 24 * 60 * 60
# One request per artist, 1 to 4 s each. The rest waits for the next run: the images of new
# artists come after this.
PER_RUN = 500


@dataclass
class SpotifyIdReport:
    found: int = 0
    without: int = 0
    failed: int = 0
    waiting: int = 0       # more than one run looks up
    store_errors: int = 0


def pick(session: Session, artists: Iterable[Artist], now: int) -> List[Artist]:
    """The artists to look up, the ones people will see first: followed by somebody, then on
    an upcoming concert, then the rest."""
    todo = [a for a in artists if a.mbid and not a.spotifyId
            and (a.spotifyCheckedAt is None or a.spotifyCheckedAt < now - RECHECK_SECONDS)]
    if len(todo) < 2:
        return todo
    followed = {i for i, in session.query(UserArtist.artistId).distinct()}
    upcoming = {i for i, in session.query(ArtistConcert.artistId).join(Concert, Concert.id == ArtistConcert.concertId)
                .filter(Concert.dateEnd >= now - 24 * 60 * 60).distinct()}
    return sorted(todo, key=lambda a: (a.id not in followed, a.id not in upcoming, -a.id))


def look_up(session: Session, artists: List[Artist], musicbrainz: MusicBrainzService, guard: ProviderGuard,
            limit: Optional[int] = None) -> SpotifyIdReport:
    """Ask MusicBrainz and store each answer in a transaction of its own. Holds plain values:
    no transaction stays open while MusicBrainz is asked (as in lookup_mbids_on_musicbrainz)."""
    report = SpotifyIdReport()
    picked = pick(session, artists, int(time.time()))
    todo = [(a.id, a.name, a.mbid) for a in picked[:limit or PER_RUN]]
    report.waiting = len(picked) - len(todo)
    session.commit()
    if todo:
        logger.info(f"Looking up {len(todo)} artist(s) on Spotify via MusicBrainz"
                    + (f"; {report.waiting} more in later runs" if report.waiting else ""))
    for n, (artist_id, name, mbid) in enumerate(todo, 1):
        if guard.blocked():
            guard.skip(len(todo) - n + 1)
            report.failed += len(todo) - n + 1
            break
        result = musicbrainz.lookup_spotify_id(mbid)
        guard.record(result)
        if result.failed:
            report.failed += 1
            logger.warning(f"Spotify link of {name}: {result.detail} (asked again next run)")
            continue
        now = int(time.time())
        values = ({'spotifyId': result.value, 'spotifyIdSource': SOURCE_MUSICBRAINZ, 'spotifyCheckedAt': None, 'updatedAt': now}
                  if result.found else {'spotifyCheckedAt': now})
        try:
            stored = session.execute(
                update(Artist)
                .where(Artist.id == artist_id, Artist.mbid == mbid, Artist.spotifyId.is_(None))
                .values(**values).execution_options(synchronize_session=False)
            ).rowcount
            session.commit()
        except SQLAlchemyError as e:
            session.rollback()
            report.store_errors += 1
            logger.warning(f"Could not store the Spotify link of {name}, a later run asks again: {e}")
            continue
        if stored and result.found:
            report.found += 1
        elif stored:
            report.without += 1
        if n % 50 == 0:
            logger.info(f"Spotify links: {n}/{len(todo)} looked up")
    return report
