"""
Artist metadata service

Orchestrates fetching artist metadata from MusicBrainz and Last.fm.
Handles MBID repair and playcount updates; images are services/artist_images.py.
"""

from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Set, Tuple
from sqlalchemy import update
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session
from datetime import datetime, timezone

from database.artist_mbid import set_artist_mbid, SOURCE_LASTFM, SOURCE_MUSICBRAINZ, SOURCE_REJECTED
from database.models import Artist, UserArtist


def stamp_no_mbid(session: Session, artist_id: int, now: int) -> bool:
    """MusicBrainz has no such artist: don't ask again for a while."""
    return session.execute(
        update(Artist).where(Artist.id == artist_id, Artist.mbid.is_(None))
        .values(mbidCheckedAt=now)
        .execution_options(synchronize_session=False)
    ).rowcount == 1
from services.artist_images import ImageFinder, build_image_finder
from services.lastfm_service import LastFMService, LastfmLibrary
from services.fanart_service import FanartService
from services.provider_guard import ProviderGuard
from services.provider_result import not_found
from services.spotify_ids import SOURCE_USER
from services.spotify_service import SpotifyService
from utils import get_logger

logger = get_logger(__name__)

@dataclass
class MbidRepairReport:
    """What an MBID repair pass found.

    ``mb_not_found``: ids of the artists stamped mbidCheckedAt (a MusicBrainz-only
    negative cache): MusicBrainz answered that it has no such artist.
    ``failed_ids``: artists whose lookup failed or was skipped (provider down, in
    cooldown, Last.fm library incomplete) or whose answer could not be stored:
    retried by a later run. A set, as MusicBrainz and Last.fm may both fail for
    one artist. ``store_errors``: the answers that could not be stored.
    """
    repaired: int = 0
    mb_not_found: List[int] = field(default_factory=list)
    failed_ids: Set[int] = field(default_factory=set)
    store_errors: int = 0
    lastfm_failed: bool = False  # the user's Last.fm library could not be fetched

    @property
    def failed(self) -> int:
        return len(self.failed_ids)


class ArtistMetadataService:
    """Service for fetching and updating artist metadata"""

    def __init__(self, lastfm_api_key: Optional[str] = None, fanart_api_key: Optional[str] = None,
                 lastfm_user: Optional[str] = None, spotify_app: Optional[Tuple[str, str]] = None) -> None:
        """Initialize metadata service

        Args:
            lastfm_api_key: Last.fm API key (optional)
            fanart_api_key: Fanart.tv API key (optional)
            lastfm_user: Last.fm username (optional, for playcount fetching)
            spotify_app: client ID and secret of this server's app at Spotify (optional, for photos)
        """
        self.lastfm_service = LastFMService(lastfm_api_key) if lastfm_api_key else None
        self.fanart_service = FanartService(fanart_api_key) if fanart_api_key else None
        self.spotify_service = SpotifyService(*spotify_app) if spotify_app else None
        self.lastfm_user = lastfm_user
        self.musicbrainz_service = None  # Lazy initialization
        self._library: Optional[LastfmLibrary] = None

    def has_lastfm(self) -> bool:
        """Check if Last.fm is configured"""
        return self.lastfm_service is not None and self.lastfm_user is not None

    def has_fanart(self) -> bool:
        """Check if Fanart.tv is configured"""
        return self.fanart_service is not None

    def _get_musicbrainz_service(self) -> Any:
        """Lazy initialize MusicBrainz service"""
        if self.musicbrainz_service is None:
            from services.musicbrainz_service import MusicBrainzService
            self.musicbrainz_service = MusicBrainzService()
        return self.musicbrainz_service

    def get_library(self) -> Optional[LastfmLibrary]:
        """The user's whole Last.fm library, fetched once per run; None if not configured."""
        if not self.has_lastfm():
            return None
        if self._library is None:
            self._library = self.lastfm_service.fetch_all_user_artists(self.lastfm_user)
        return self._library

    def image_finder(self, session: Session, mb_guard: ProviderGuard) -> ImageFinder:
        """The image sources of one run, sharing its MusicBrainz client (one rate
        limit) and guard (one cooldown) with the MBID lookups."""
        return build_image_finder(session, self.fanart_service, self._get_musicbrainz_service(), mb_guard,
                                  self.spotify_service)

    def update_user_artist_stats(self, session: Session, user_id: int, artist: Artist,
                                 library: Optional[LastfmLibrary]) -> Optional[Tuple[int, int]]:
        """Write the user's playcounts (and ``recent``) for an artist they follow.

        Only from a complete library: then an artist absent from it really has
        0 plays. Updates an existing follow only and never creates one, so a
        follow removed while the job runs stays removed. Returns the playcounts
        written, or None if nothing was written.
        """
        if library is None or not library.complete:
            return None

        playcount, playcount12month, mbid = self.lastfm_service.lookup_artist_playcounts(
            artist.name, artist.mbid, library.overall, library.month12
        )
        if mbid and not artist.mbid and artist.spotifyIdSource != SOURCE_USER:  # as in fill_mbids_from_lastfm
            set_artist_mbid(session, artist, mbid, SOURCE_LASTFM)

        now = int(datetime.now(timezone.utc).timestamp())
        updated = session.execute(
            update(UserArtist)
            .where(UserArtist.userId == user_id, UserArtist.artistId == artist.id)
            .values(playcount=playcount, playcount12month=playcount12month,
                    playcountAt=library.asked_at or now, recent=playcount12month > 0, updatedAt=now)
            .execution_options(synchronize_session=False)
        ).rowcount
        return (playcount, playcount12month) if updated else None

    @staticmethod
    def _store_mbid(session: Session, artist: Artist, artist_id: int, name: str, mbid: str,
                    source: str, report: MbidRepairReport) -> bool:
        """Set the MBID in a transaction of its own; True if it was set.

        The row is read again and written at once. If it changes even in between
        (MariaDB's error 1020), or is gone, that costs this artist only: a later
        run asks about it again.
        """
        try:
            stored = set_artist_mbid(session, artist, mbid, source)
            session.commit()
        except SQLAlchemyError as e:
            session.rollback()
            report.store_errors += 1
            report.failed_ids.add(artist_id)
            logger.warning(f"Could not store the MBID of {name}, a later run asks again: {e}")
            return False
        report.repaired += stored
        return stored

    @staticmethod
    def _store_no_mbid(session: Session, artist_id: int, name: str, report: MbidRepairReport) -> None:
        """Stamp an artist MusicBrainz doesn't have, in a transaction of its own: a run
        that is stopped later doesn't ask about it again (#65).

        An UPDATE only, no read before it: an artist that changed since doesn't make
        MariaDB refuse it (error 1020).
        """
        try:
            stamped = stamp_no_mbid(session, artist_id, int(datetime.now(timezone.utc).timestamp()))
            session.commit()
        except SQLAlchemyError as e:
            session.rollback()
            report.store_errors += 1
            report.failed_ids.add(artist_id)
            logger.warning(f"Could not store that MusicBrainz has no {name}, a later run asks again: {e}")
            return
        if stamped:
            report.mb_not_found.append(artist_id)

    def lookup_mbids_on_musicbrainz(self, artists: List[Artist], guard: ProviderGuard,
                                    report: MbidRepairReport, session: Session) -> None:
        """MusicBrainz lookups for artists without an MBID, into ``report``.

        Commits each answer it stores, and once before asking: MariaDB refuses an
        UPDATE of a row that changed after the transaction's snapshot (error
        1020), and this loop runs for minutes at 1 request/second. So it holds
        plain values: reading an artist would begin a transaction again.
        """
        mb_service = self._get_musicbrainz_service()
        todo = [(a, a.id, a.name, a.mbidSource, a.spotifyId) for a in artists if not a.mbid]
        if not todo:
            return
        session.commit()
        logger.info(f"Looking up {len(todo)} MBIDs on MusicBrainz...")
        # Taken from somebody's Spotify (#179): the exact ID says who it is, the name doesn't.
        by_spotify, unanswered = self._mbids_by_spotify_id([s for *_, s in todo if s], guard)
        for idx, (artist, artist_id, name, mbid_source, spotify_id) in enumerate(todo, 1):
            if spotify_id in by_spotify:
                if self._store_mbid(session, artist, artist_id, name, by_spotify[spotify_id], SOURCE_MUSICBRAINZ, report):
                    logger.info(f"Found MBID for {name} by its Spotify link: {by_spotify[spotify_id]}")
                continue
            if spotify_id in unanswered:
                report.failed_ids.add(artist_id)  # the name alone might be a stranger's
                continue
            if guard.blocked():
                guard.skip()
                report.failed_ids.add(artist_id)
                continue
            # An artist that had a stranger's MBID gets a new one only on the exact name.
            result = mb_service.lookup_artist(name, by_alias=mbid_source != SOURCE_REJECTED)
            guard.record(result)
            if result.found and spotify_id:
                # Nobody links the ID. If who has the name is linked to another one, it is a namesake.
                theirs = mb_service.lookup_spotify_id(result.value['id'])
                guard.record(theirs)
                if theirs.failed:
                    result = theirs
                elif theirs.found and theirs.value != spotify_id:
                    result = not_found(f"{result.value['id']} is somebody else on Spotify")
            if result.found:
                mbid = result.value['id']
                if self._store_mbid(session, artist, artist_id, name, mbid, SOURCE_MUSICBRAINZ, report):
                    logger.info(f"Found MBID for {name} via MusicBrainz: {mbid}")
            elif result.not_found:
                # The artist isn't looked up again for a month: say why
                logger.info(f"MusicBrainz has no {name}: {result.detail}")
                self._store_no_mbid(session, artist_id, name, report)
            else:
                report.failed_ids.add(artist_id)
                logger.warning(f"MusicBrainz lookup failed for {name}: {result.detail}")
            if idx % 25 == 0:
                logger.info(f"MusicBrainz: {idx}/{len(todo)} looked up")

    def _mbids_by_spotify_id(self, spotify_ids: List[str], guard: ProviderGuard) -> Tuple[Dict[str, str], Set[str]]:
        """{Spotify ID: MBID}, for those MusicBrainz links to exactly one artist, and the IDs
        that got no answer."""
        mbids: Dict[str, str] = {}
        unanswered = set(spotify_ids)
        for start in range(0, len(spotify_ids), 100):
            if guard.blocked():
                guard.skip(len(spotify_ids) - start)
                break
            result = self._get_musicbrainz_service().artists_on_spotify(spotify_ids[start:start + 100])
            guard.record(result)
            if result.found:
                unanswered.difference_update(spotify_ids[start:start + 100])
                mbids.update((i, owners[0]) for i, owners in result.value.items() if len(set(owners)) == 1)
        return mbids, unanswered

    def fill_mbids_from_lastfm(self, artists: List[Artist], report: MbidRepairReport,
                               session: Session) -> bool:
        """MBIDs Last.fm reports for the user's own artists, for any artist still
        without one (whatever the MusicBrainz cache says). Commits each. False if the
        user's library could not be fetched: those artists wait for a later run."""
        if not self.has_lastfm():
            return True
        # Last.fm knows names only, and whom a user took from Spotify (#179) is known better than that.
        todo = [(a, a.id, a.name) for a in artists if not a.mbid and a.spotifyIdSource != SOURCE_USER]
        if not todo:
            return True
        session.commit()  # the library is many requests: as in lookup_mbids_on_musicbrainz
        library = self.get_library()
        if not library.ok:
            logger.warning(f"Last.fm MBIDs unavailable ({library.detail}); "
                           f"{len(todo)} artist(s) wait for a later run")
            report.failed_ids.update(artist_id for _, artist_id, _ in todo)
            report.lastfm_failed = True
            return False
        for artist, artist_id, name in todo:
            _, _, mbid = self.lastfm_service.lookup_artist_playcounts(
                name, None, library.overall, library.month12)
            if mbid and self._store_mbid(session, artist, artist_id, name, mbid, SOURCE_LASTFM, report):
                report.failed_ids.discard(artist_id)  # resolved after all
                logger.info(f"Found MBID for {name} via Last.fm: {mbid}")
        return True
