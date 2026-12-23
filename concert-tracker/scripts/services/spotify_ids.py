"""
Which artist it is on Spotify (#178): the link MusicBrainz has for the artist's MBID, never a
search by name. For the player on the pages.

MusicBrainz's search gives the links of 50 artists at once, and nearly all there are. An artist
it has none for is asked about alone: that takes a request each, so only so many per run, and
until then the artist stays as it is.

``Artist.spotifyCheckedAt`` is when MusicBrainz last answered, for this artist alone, that it has
no link. A failure stores nothing, so the next run asks again.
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
from utils.job_result import NO_PROGRESS, JobProgress

logger = get_logger(__name__)

SOURCE_MUSICBRAINZ = 'musicbrainz'
SOURCE_USER = 'user'  # taken from somebody's Spotify (#179)
RECHECK_SECONDS = 30 * 24 * 60 * 60
ALONE_PER_RUN = 100  # 1 to 4 s each, and the images of new artists come after them


@dataclass
class SpotifyIdReport:
    found: int = 0
    without: int = 0
    failed: int = 0
    waiting: int = 0       # to be asked about alone, in a later run
    store_errors: int = 0

    @property
    def answered(self) -> int:
        return self.found + self.without + self.store_errors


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
            limit: Optional[int] = None, progress: JobProgress = NO_PROGRESS) -> SpotifyIdReport:
    """Ask MusicBrainz and store each answer in a transaction of its own. Holds plain values:
    no transaction stays open while MusicBrainz is asked (as in lookup_mbids_on_musicbrainz)."""
    report = SpotifyIdReport()
    todo = [(a.id, a.name, a.mbid) for a in pick(session, artists, int(time.time()))[:limit]]
    session.commit()
    if todo:
        logger.info(f"Looking up {len(todo)} artist(s) on Spotify via MusicBrainz")
        progress.start('spotify', len(todo))

    alone = []
    for start in range(0, len(todo), musicbrainz.MBIDS_PER_REQUEST):
        progress.at(start, report.found)
        batch = todo[start:start + musicbrainz.MBIDS_PER_REQUEST]
        if guard.blocked():
            break
        result = musicbrainz.spotify_ids([mbid for _, _, mbid in batch])
        guard.record(result)
        if result.failed:
            logger.warning(f"Spotify links of {len(batch)} artists: {result.detail}")
            continue
        for artist in batch:
            if artist[2] in result.value:
                _store(session, artist, result.value[artist[2]], report)
            else:
                alone.append(artist)

    report.waiting = max(0, len(alone) - ALONE_PER_RUN)
    if alone:
        progress.start('spotify-alone', min(len(alone), ALONE_PER_RUN))  # each takes as long as 50 did before
    before = report.found
    for n, artist in enumerate(alone[:ALONE_PER_RUN]):
        progress.at(n, report.found - before)
        if guard.blocked():
            break
        result = musicbrainz.lookup_spotify_id(artist[2])
        guard.record(result)
        if result.failed:
            logger.warning(f"Spotify link of {artist[1]}: {result.detail} (asked again next run)")
        else:
            _store(session, artist, result.value, report)
    # Whatever got no answer, or none that could be stored
    report.failed = len(todo) - report.answered - report.waiting
    if report.failed and guard.blocked():
        guard.skip(report.failed)
    return report


def _store(session: Session, artist: tuple, spotify_id: Optional[str], report: SpotifyIdReport) -> None:
    """The answer for one artist; None: MusicBrainz has no link."""
    artist_id, name, mbid = artist
    now = int(time.time())
    values = ({'spotifyId': spotify_id, 'spotifyIdSource': SOURCE_MUSICBRAINZ, 'spotifyCheckedAt': None, 'updatedAt': now,
               'imageCheckedAt': None}  # Spotify may have a photo (#181)
              if spotify_id else {'spotifyCheckedAt': now})
    try:
        # Not if the artist has got another MBID meanwhile, or an ID
        session.execute(update(Artist).where(Artist.id == artist_id, Artist.mbid == mbid, Artist.spotifyId.is_(None))
                        .values(**values).execution_options(synchronize_session=False))
        session.commit()
    except SQLAlchemyError as e:
        session.rollback()
        report.store_errors += 1
        logger.warning(f"Could not store the Spotify link of {name}, a later run asks again: {e}")
        return
    if spotify_id:
        report.found += 1
    else:
        report.without += 1
