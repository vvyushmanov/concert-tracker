"""
Artist metadata service

Orchestrates fetching artist metadata from MusicBrainz and Last.fm.
Handles MBID repair and playcount updates; images are services/artist_images.py.
"""

from dataclasses import dataclass, field
from typing import Optional, Set, Tuple, List, Any, TYPE_CHECKING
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
from services.artist_images import ImageFinder, build_image_finder, refresh_artist_image
from services.lastfm_service import LastFMService, LastfmLibrary
from services.fanart_service import FanartService
from services.provider_guard import ProviderGuard
from utils import get_logger

if TYPE_CHECKING:
    from services.proxy import ProxyManager

logger = get_logger(__name__)

EXIT_PARTIAL = 2  # same meaning as fetch_metadata.EXIT_PARTIAL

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
                 lastfm_user: Optional[str] = None, proxy_manager: Optional['ProxyManager'] = None) -> None:
        """Initialize metadata service

        Args:
            lastfm_api_key: Last.fm API key (optional)
            fanart_api_key: Fanart.tv API key (optional)
            lastfm_user: Last.fm username (optional, for playcount fetching)
            proxy_manager: Optional ProxyManager for proxy rotation
        """
        self.lastfm_service = LastFMService(lastfm_api_key) if lastfm_api_key else None
        self.fanart_service = FanartService(fanart_api_key) if fanart_api_key else None
        self.lastfm_user = lastfm_user
        self.proxy_manager = proxy_manager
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
            self.musicbrainz_service = MusicBrainzService(proxy_manager=self.proxy_manager)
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
        return build_image_finder(session, self.fanart_service, self._get_musicbrainz_service(), mb_guard)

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
        if mbid and not artist.mbid:
            set_artist_mbid(session, artist, mbid, SOURCE_LASTFM)

        updated = session.execute(
            update(UserArtist)
            .where(UserArtist.userId == user_id, UserArtist.artistId == artist.id)
            .values(playcount=playcount, playcount12month=playcount12month,
                    recent=playcount12month > 0,
                    updatedAt=int(datetime.now(timezone.utc).timestamp()))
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
        todo = [(a, a.id, a.name, a.mbidSource) for a in artists if not a.mbid]
        if not todo:
            return
        session.commit()
        logger.info(f"Looking up {len(todo)} MBIDs on MusicBrainz...")
        for idx, (artist, artist_id, name, mbid_source) in enumerate(todo, 1):
            if guard.blocked():
                guard.skip()
                report.failed_ids.add(artist_id)
                continue
            # An artist that had a stranger's MBID gets a new one only on the exact name.
            result = mb_service.lookup_artist(name, by_alias=mbid_source != SOURCE_REJECTED)
            guard.record(result)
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

    def fill_mbids_from_lastfm(self, artists: List[Artist], report: MbidRepairReport,
                               session: Session) -> bool:
        """MBIDs Last.fm reports for the user's own artists, for any artist still
        without one (whatever the MusicBrainz cache says). Commits each. False if the
        user's library could not be fetched: those artists wait for a later run."""
        if not self.has_lastfm():
            return True
        todo = [(a, a.id, a.name) for a in artists if not a.mbid]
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

    def bulk_repair_mbids(self, session: Session, artists: List[Artist],
                          guard: Optional[ProviderGuard] = None) -> MbidRepairReport:
        """MusicBrainz for ``artists``, then the user's Last.fm library."""
        report = MbidRepairReport()
        guard = guard or ProviderGuard('musicbrainz', label='MusicBrainz')
        self.lookup_mbids_on_musicbrainz(artists, guard, report, session)
        self.fill_mbids_from_lastfm(artists, report, session)
        return report


# =============================================================================
# Convenience Function for CLI/Script Usage
# =============================================================================

def fetch_artist_metadata(
    db_path: Optional[str] = None,
    silent: bool = False,
    user_id: Optional[int] = None,
    batch_size: int = 5,
    proxy_manager: Optional['ProxyManager'] = None
) -> int:
    """
    Convenience function for post-parser metadata enrichment.

    This is a simplified version optimized for calling after parser runs.
    Focuses on MBID repair and image fetching, skipping playcount refresh.

    Strategy:
        - MBID repair: MusicBrainz (primary) → Last.fm (fallback if configured)
        - Images: Fanart.tv (if configured), then a Cover Art Archive front cover
        - Playcounts: Skipped (use fetch_metadata.py for full refresh)
        - Batch commits: Saves progress every N artists to prevent data loss

    Args:
        db_path: Path to SQLite database or None to use DATABASE_URL env var
        silent: If True, suppress most output
        user_id: If provided, only process artists associated with this user
        batch_size: Number of artists to process before committing (default: 5)

    Returns:
        0 on success, 1 on error, EXIT_PARTIAL (2) if a provider failed for
        some artists or an MBID could not be stored (nothing was stored for
        them; a later run retries)

    Example:
        >>> from services.metadata_service import fetch_artist_metadata
        >>> result = fetch_artist_metadata(db_path="data/concerts.db", user_id=1)
    """
    import time
    from sqlalchemy.orm import sessionmaker
    from database.models import Artist, UserArtist
    from database.config import get_engine
    from utils.credentials import load_credentials

    def query_artists():
        """Helper to query artists (with or without user filter)"""
        if user_id:
            user_artist_ids = session.query(UserArtist.artistId).filter_by(
                userId=user_id
            ).distinct().all()
            artist_ids = [id[0] for id in user_artist_ids]

            if not artist_ids:
                return None, []

            artists = session.query(Artist).filter(Artist.id.in_(artist_ids)).all()
            return artist_ids, artists
        else:
            return None, session.query(Artist).all()

    # Load credentials using centralized loader
    try:
        credentials, _ = load_credentials(
            user_id=user_id,
            db_path=db_path,
            require_lastfm=False,
            require_countries=False
        )
        lastfm_api_key = credentials.lastfm_api_key
        lastfm_user = credentials.lastfm_user
        fanart_api_key = credentials.fanart_api_key
    except Exception as e:
        logger.warning(f"Could not load credentials: {e}")
        logger.warning("Proceeding with MusicBrainz only (no Last.fm/Fanart)")
        lastfm_api_key = lastfm_user = fanart_api_key = None

    # Check what services are available
    fanart_available = bool(fanart_api_key)
    lastfm_available = bool(lastfm_api_key and lastfm_user)

    logger.info("Metadata sources:")
    logger.info(f"  MusicBrainz: ✓ Available (no auth required)")
    logger.info(f"  Last.fm: {'✓ Configured' if lastfm_available else '✗ Not configured'}")
    logger.info(f"  Fanart.tv: {'✓ Configured' if fanart_available else '✗ Not configured'}")

    logger.info(f"  Cover Art Archive: ✓ Available (no auth required)")

    # Create metadata service
    metadata_service = ArtistMetadataService(
        lastfm_api_key=lastfm_api_key,
        fanart_api_key=fanart_api_key,
        lastfm_user=lastfm_user,
        proxy_manager=proxy_manager
    )

    # Connect to database
    try:
        engine = get_engine(db_path)
    except ValueError as e:
        raise ValueError(f"Database configuration error: {e}")

    Session = sessionmaker(bind=engine)
    session = Session()

    try:
        # Query artists - filter by user if user_id provided
        user_artist_ids, all_artists = query_artists()

        if user_artist_ids is not None and not all_artists:
            logger.warning(f"No artists found for user ID {user_id}")
            return 0

        logger.info(f"Processing {len(all_artists)} artists" +
                    (f" for user ID {user_id}" if user_id else ""))

        # =====================================================================
        # Phase 1: MBID Auto-Repair
        # =====================================================================
        mb_guard = ProviderGuard('musicbrainz', session, label='MusicBrainz')
        finder = metadata_service.image_finder(session, mb_guard)
        mbids_incomplete = False
        artists_missing_mbid = [a for a in all_artists if not a.mbid]

        if artists_missing_mbid:
            logger.info(f"Repairing MBIDs for {len(artists_missing_mbid)} artists...")
            report = metadata_service.bulk_repair_mbids(session, artists_missing_mbid, guard=mb_guard)
            mbids_incomplete = report.lastfm_failed or report.store_errors > 0

            try:
                session.commit()
                logger.info(f"✓ Repaired {report.repaired}/{len(artists_missing_mbid)} MBIDs")
            except Exception as e:
                session.rollback()
                logger.error(f"Commit failed: {e}")

        # =====================================================================
        # Phase 2: Image Fetching
        # =====================================================================
        # Re-query artists after Phase 1 to ensure we see updated MBIDs
        # (SQLAlchemy session may have expired objects after commit)
        _, all_artists = query_artists()
        now = int(time.time())
        artists_needing_images = [a for a in all_artists if finder.needs_lookup(a, now)]

        if artists_needing_images:
            logger.info(f"Fetching images for {len(artists_needing_images)} artists ({finder.names})...")
            images_found = 0

            for idx, artist in enumerate(artists_needing_images, 1):
                if finder.all_blocked():
                    finder.skip(len(artists_needing_images) - idx + 1)
                    break
                logger.info(f"[{idx}/{len(artists_needing_images)}] {artist.name}")

                lookup = refresh_artist_image(session, artist, finder)
                if lookup.found:
                    images_found += lookup.stored
                    logger.info(f"Found {lookup.kind} ({lookup.source}): {lookup.url[:60]}...")
                elif lookup.complete:
                    logger.info("✗ No image")
                for failure in lookup.failures:
                    logger.warning(f"✗ {failure}")

                # Commit after each artist to prevent data loss on errors
                try:
                    session.commit()
                except Exception as e:
                    session.rollback()
                    logger.error(f"Commit failed for {artist.name}: {e}")

                time.sleep(0.5)  # Rate limiting for Fanart.tv

                if idx % batch_size == 0:
                    logger.info(f"Progress: {idx}/{len(artists_needing_images)} artists processed")

            logger.info(f"✓ Found {images_found}/{len(artists_needing_images)} images")

        guards = list(dict.fromkeys([mb_guard, *finder.guards]))
        for guard in guards:
            guard.log_summary()
        if any(g.had_problems for g in guards) or mbids_incomplete:
            return EXIT_PARTIAL
        return 0

    except Exception as e:
        logger.error(f"Error fetching metadata: {e}")
        return 1
    finally:
        session.close()
