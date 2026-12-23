#!/usr/bin/env python3
"""
CLI entry point for artist metadata fetching

Fetches artist metadata (MBIDs, images, playcounts) from multiple sources.

Metadata Sources:
    - MusicBrainz: Primary source for MBIDs (always available, no auth required)
    - Last.fm: Optional source for playcounts and fallback MBIDs
    - Fanart.tv: Optional first source for artist images
    - Cover Art Archive: front covers for artists Fanart.tv has nothing for (no auth required)

Credential Loading:
    - Uses centralized load_credentials() for all modes
    - User-specific mode: --user-id (for per-user metadata)
    - Global mode: no --user-id (for refreshing all artists, admin tasks)
    - Validates credentials and provides helpful error messages

Usage:
    python cli/fetch_metadata.py [options]
"""

import argparse
import os
import tempfile
import time
from typing import List, Dict, Tuple, Optional
from dotenv import load_dotenv
from sqlalchemy.orm import sessionmaker, Session

# Import from library modules
from database.models import Artist, UserArtist
from database.config import get_engine
from services import ArtistMetadataService
from services.artist_images import (
    RECHECK_SECONDS as IMAGE_RECHECK_SECONDS, refresh_artist_image)
from services.provider_guard import ProviderGuard
from services.spotify_ids import SpotifyIdReport, look_up as look_up_spotify_ids
from utils import get_logger, setup_logging
from utils.credentials import load_credentials
from utils.job_lock import release_lock, take_lock
from utils.job_result import NO_PROGRESS, JobProgress, job_result, run_job

logger = get_logger(__name__)

# Load environment variables
load_dotenv()

# Single-flight lock: the ingest worker spawns this after every drain-with-new, and
# a full MBID+image pass over thousands of artists can run well over an hour at
# MusicBrainz's ~1 req/s. Without a lock, a second scan mid-run would spawn an
# overlapping process and double the API load on the same artist set.
LOCK_PATH = os.path.join(tempfile.gettempdir(), 'concert-tracker-metadata.lock')

# Exit codes: 0 done, EXIT_FAILED the run or some of its writes failed, EXIT_PARTIAL
# lookups failed or a provider was in cooldown / misconfigured, EXIT_BUSY another pass
# holds the lock (nothing done). In every case what was found is written and nothing is
# stored for the rest: a later run asks about them again.
STEPS = ['mbids', 'spotify', 'spotify-alone', 'images']  # their words: lib/jobProgress.ts
EXIT_FAILED = 1
EXIT_PARTIAL = 2
EXIT_BUSY = 3

# How long to wait before re-querying MusicBrainz for an artist it previously had
# no entry for. Without this, every crawl re-runs the FULL no-MBID backlog through
# MusicBrainz (~1 req/s) — thousands of obscure acts it will never have. They're
# retried after this window in case MusicBrainz has since added them.
MBID_RECHECK_SECONDS = 30 * 24 * 60 * 60  # 30 days


def needs_mbid_lookup(artist, now: int) -> bool:
    """True if the artist has no MBID and MusicBrainz hasn't said "no such artist"
    within the recheck window (mbidCheckedAt is a MusicBrainz-only negative cache)."""
    if artist.mbid:
        return False
    checked = artist.mbidCheckedAt
    return checked is None or checked < now - MBID_RECHECK_SECONDS


def acquire_lock() -> Optional[int]:
    """Take the single-flight lock. Returns its fd, or None if a live run holds it."""
    return take_lock(LOCK_PATH)


class MetadataProcessor:
    """
    Orchestrates artist metadata fetching.

    Phases:
        0: MBIDs - MusicBrainz for artists without one (negative-cached for
           MBID_RECHECK_SECONDS only on a real "no such artist"), then the
           user's Last.fm library for any still without one
        1: Spotify links - which artist it is on Spotify, from MusicBrainz's links
           (services/spotify_ids.py)
        2: Images - for artists with an MBID but no image: fanart.tv, then a
           Cover Art Archive front cover (services/artist_images.py)
        3: Playcounts (--refresh-playcounts) - every followed artist, with or
           without an MBID, from the user's complete Last.fm library

    A provider that fails never turns into data: no stamp, no zero playcount.
    It shows in the log (WARNING/ERROR) and in the exit code (EXIT_PARTIAL).
    """

    def __init__(
        self,
        session: Session,
        metadata_service: ArtistMetadataService,
        lastfm_api_key: Optional[str],
        lastfm_user: Optional[str],
        user_id: Optional[int],
        delay: float = 0.25,
        progress: JobProgress = NO_PROGRESS
    ):
        self.session = session
        self.metadata_service = metadata_service
        self.lastfm_user = lastfm_user
        self.user_id = user_id
        self.delay = delay

        self.lastfm_available = bool(lastfm_api_key and lastfm_user)

        self.mb_guard = ProviderGuard('musicbrainz', session, label='MusicBrainz')
        self.image_finder = metadata_service.image_finder(session, self.mb_guard)
        self.lastfm_failed = False
        self.spotify_ids = SpotifyIdReport()
        self.progress = progress

        self.stats = {
            'processed': 0,
            'mbid_fetched': 0,
            'mbid_not_found': 0,
            'playcounts_updated': 0,
            'images_found': 0,
            'images_not_found': 0,
            'errors': 0
        }

        self.images_by_source: Dict[str, int] = {}
        self.artists_to_ask: List[Artist] = []
        self.current_index = 0
        self.total_count = 0

    @property
    def provider_problems(self) -> bool:
        return any(g.had_problems for g in self.guards) or self.lastfm_failed

    @property
    def guards(self) -> List[ProviderGuard]:
        return list(dict.fromkeys([self.mb_guard, *self.image_finder.guards]))

    def _commit(self, what: str) -> bool:
        try:
            self.session.commit()
            return True
        except Exception as e:
            logger.error(f"Error saving {what}: {e}")
            self.session.rollback()
            self.stats['errors'] += 1
            return False

    def phase_0_mbid_repair(self, all_artists: List[Artist], limit: Optional[int] = None) -> int:
        """
        Phase 0: MBIDs for artists without one. Always runs.

        MusicBrainz is asked about artists not negative-cached; only those it
        says it has no entry for are stamped. Then the user's Last.fm library
        fills any artist still without an MBID, cached or not.

        Returns:
            Number of MBIDs found
        """
        now = int(time.time())
        without_mbid = [a for a in all_artists if not a.mbid]
        candidates = [a for a in without_mbid if needs_mbid_lookup(a, now)]
        skipped = len(without_mbid) - len(candidates)
        if limit:
            # Each source gets its own batch: negative-cached artists don't use
            # up MusicBrainz's, and the Last.fm fallback stays bounded too.
            candidates = candidates[:limit]
            without_mbid = without_mbid[:limit]
        recheck_days = MBID_RECHECK_SECONDS // 86400

        if not without_mbid:
            return 0

        logger.info("=" * 60)
        msg = f"PHASE 0: MBID Auto-Repair ({len(candidates)} to ask MusicBrainz"
        if skipped:
            msg += f", {skipped} skipped — MusicBrainz had none within {recheck_days}d"
        logger.info(msg + ")")
        logger.info("=" * 60 + "\n")

        from services.metadata_service import MbidRepairReport
        report = MbidRepairReport()
        try:
            self.metadata_service.lookup_mbids_on_musicbrainz(
                candidates, self.mb_guard, report, self.session, self.progress)
            self.metadata_service.fill_mbids_from_lastfm(without_mbid, report, self.session)
            self.lastfm_failed = self.lastfm_failed or report.lastfm_failed
            stamped = len(report.mb_not_found)
            tail = (f"; {stamped} not on MusicBrainz (not asked again for {recheck_days}d)"
                    if stamped else "")
            if report.failed:
                tail += f"; {report.failed} unresolved because a lookup failed (retried next run)"
            logger.info(f"\n✓ Found {report.repaired} MBIDs{tail}\n")
        except Exception as e:
            logger.error(f"Error during MBID repair: {e}")
            self.session.rollback()
            self.stats['errors'] += 1

        self.stats['errors'] += report.store_errors
        self.stats['mbid_not_found'] = len(report.mb_not_found)
        self.stats['mbid_fetched'] = report.repaired
        return report.repaired

    def phase_1_spotify_links(self, all_artists: List[Artist], limit: Optional[int] = None) -> None:
        """Phase 1: the artists' IDs on Spotify, for the player on the pages."""
        self.spotify_ids = look_up_spotify_ids(
            self.session, all_artists, self.metadata_service._get_musicbrainz_service(), self.mb_guard, limit, self.progress)
        self.stats['errors'] += self.spotify_ids.store_errors

    def categorize_artists(
        self,
        all_artists: List[Artist],
        force: bool = False,
        limit: Optional[int] = None,
        refresh_playcounts: bool = False
    ) -> List[Artist]:
        """
        Pick the artists that need an image.

        Returns:
            Artists to ask the image sources about: with an MBID, or an ID on Spotify
        """
        now = int(time.time())
        recheck_days = IMAGE_RECHECK_SECONDS // 86400
        throttled_images = (
            0 if force
            else sum(1 for a in all_artists
                     if (a.mbid or a.spotifyId) and not a.imageUrl and not self.image_finder.needs_lookup(a, now))
        )

        if force:
            logger.info("Force mode: Will re-fetch images for all artists with an MBID or a Spotify ID")
        unresolved = sum(1 for a in all_artists if not a.mbid and not a.spotifyId)
        if unresolved:
            logger.info(f"{unresolved} artists still have no MBID: no image lookup for them")
        to_ask = [a for a in all_artists if (a.mbid or a.spotifyId) and (force or self.image_finder.needs_lookup(a, now))]
        if limit and not refresh_playcounts:
            to_ask = to_ask[:limit]
            logger.info(f"Limiting to {limit} artists")

        if throttled_images:
            logger.info(
                f"  Skipping {throttled_images} artists without an image — "
                f"no source had one within the last {recheck_days}d (will retry after)"
            )

        self.artists_to_ask = to_ask
        self.total_count = len(to_ask)
        if self.total_count:
            fallbacks = sum(1 for a in to_ask if a.imageUrl)
            logger.info(f"Found {self.total_count} artists to look up images for"
                        + (f" ({fallbacks} have one a better source may replace)" if fallbacks else "") + "\n")
        return to_ask

    def phase_2_fetch_images(self, force: bool = False) -> None:
        """
        Phase 2: Look up images for the artists categorize_artists picked.
        """
        if not self.artists_to_ask:
            return

        logger.info("=" * 60)
        logger.info(f"PHASE 2: Fetching images ({self.image_finder.names})")
        logger.info("=" * 60 + "\n")

        self.progress.start('images', self.total_count)
        self.image_finder.expect(self.artists_to_ask)
        # Picking the artists has read them all, and a source may start with a pause to sit
        # out: no transaction stays open meanwhile (#130). refresh_artist_image() ends the next ones.
        self.session.commit()
        for n, artist in enumerate(self.artists_to_ask):
            if self.image_finder.all_blocked():
                self.image_finder.skip(len(self.artists_to_ask) - n)
                break
            self.progress.at(n, self.stats['images_found'])
            self.current_index += 1
            logger.info(f"[{self.current_index}/{self.total_count}] Processing: {artist.name}")
            logger.info(f"  MBID: {artist.mbid}")

            lookup = refresh_artist_image(self.session, artist, self.image_finder, force=force)
            for failure in lookup.failures:
                logger.warning(f"  ✗ {failure} (asked again next run)")
            if lookup.found:
                if lookup.stored:
                    logger.info(f"  ✓ Found image ({lookup.source}, {lookup.kind}): {lookup.url[:60]}...")
                    self.stats['images_found'] += 1
                    self.images_by_source[lookup.source] = self.images_by_source.get(lookup.source, 0) + 1
            elif lookup.complete:
                logger.info("  ✗ No image, or none better than the stored one")
                # Not asked again for IMAGE_RECHECK_SECONDS.
                self.stats['images_not_found'] += 1

            self.stats['processed'] += 1
            self._commit(f"the image of {artist.name}")

            if self.current_index < self.total_count:
                time.sleep(self.delay)

    def phase_3_refresh_playcounts(
        self,
        all_artists: List[Artist],
        limit: Optional[int] = None
    ) -> None:
        """
        Phase 3: Refresh the user's playcounts for every followed artist.

        Only from a complete Last.fm library: if Last.fm fails, every stored
        playcount stays as it was and the run ends with EXIT_PARTIAL. Artists
        without an MBID are matched by name.
        """
        if not self.lastfm_available:
            logger.info("=" * 60)
            logger.info("PHASE 3: Playcount Refresh SKIPPED")
            logger.info("=" * 60)
            logger.warning("Last.fm not configured - cannot refresh playcounts")
            logger.info("   Configure LASTFM_API_KEY and LASTFM_USER to enable playcount tracking\n")
            return
        if not self.user_id:
            logger.warning("PHASE 3: Playcount Refresh SKIPPED - playcounts are per user (--user-id)")
            return

        logger.info("=" * 60)
        logger.info("PHASE 3: Refreshing playcounts for all artists")
        logger.info("=" * 60 + "\n")

        artists = all_artists[:limit] if limit else all_artists
        # No transaction stays open while Last.fm is asked: MariaDB would refuse to
        # update a follow that changed meanwhile (error 1020).
        self.session.commit()
        self.progress.start('playcounts')  # the library comes first, in many requests
        library = self.metadata_service.get_library()
        if library is None or not library.complete:
            self.lastfm_failed = True
            logger.error(
                f"Last.fm library incomplete ({library.status if library else 'not configured'}"
                f": {library.detail if library else ''}) — playcounts of {len(artists)} artists "
                f"left unchanged; retry the refresh later"
            )
            return

        logger.info(f"Will refresh playcounts for {len(artists)} artists\n")
        self.progress.start('playcounts', len(artists))
        for idx, artist in enumerate(artists, 1):
            self.progress.at(idx - 1, self.stats['playcounts_updated'])
            written = self.metadata_service.update_user_artist_stats(
                self.session, self.user_id, artist, library)
            if written is None:
                logger.info(f"[{idx}/{len(artists)}] {artist.name}: not followed any more, skipped")
                continue
            playcount, playcount_12month = written
            logger.info(f"[{idx}/{len(artists)}] {artist.name}: overall={playcount}, 12-month={playcount_12month}")
            self.stats['playcounts_updated'] += 1
        self._commit('playcounts')
        logger.info("\n")

    def print_summary(self) -> None:
        """Print processing summary statistics."""
        logger.info("=" * 60)
        logger.info("SUMMARY")
        logger.info("=" * 60)
        logger.info(f"Artists processed: {self.stats['processed']}")
        logger.info(f"MBIDs fetched: {self.stats['mbid_fetched']}")
        logger.info(f"MBIDs not on MusicBrainz: {self.stats['mbid_not_found']}")
        logger.info(f"Spotify links found: {self.spotify_ids.found} ({self.spotify_ids.without} without, "
                    f"{self.spotify_ids.waiting} to be asked about alone in a later run)")
        logger.info(f"Playcounts updated: {self.stats['playcounts_updated']}")
        by_source = ', '.join(f'{k} {v}' for k, v in self.images_by_source.items())
        logger.info(f"Images found: {self.stats['images_found']}{f' ({by_source})' if by_source else ''}")
        logger.info(f"Images not found: {self.stats['images_not_found']}")
        logger.info(f"Errors: {self.stats['errors']}")
        logger.info("=" * 60)
        for guard in self.guards:
            guard.log_summary()
        if self.lastfm_failed:
            logger.warning("Last.fm failed: what depends on it was left unchanged")

    def report_result(self) -> None:
        """The same for the admin page, in one line."""
        s = self.stats
        did = [f"{s['mbid_fetched']} MBID(s) found", f"{s['mbid_not_found']} artist(s) not on MusicBrainz",
               f"{s['images_found']} image(s) found, {s['images_not_found']} without one"]
        ids = self.spotify_ids
        if ids.found or ids.without:
            did.append(f"{ids.found} Spotify link(s) found, {ids.without} artist(s) without one")
        if s['playcounts_updated']:
            did.append(f"{s['playcounts_updated']} playcount(s) updated")
        problems = [g.problem() for g in self.guards if g.had_problems]
        if s['errors']:
            problems.insert(0, f"{s['errors']} artist update(s) failed and were rolled back")
        if self.lastfm_failed:
            problems.append('Last.fm failed: what depends on it was left unchanged')
        job_result(', '.join(did), '. '.join(problems) or None)

    def exit_code(self) -> int:
        if self.stats['errors']:
            logger.error(f"{self.stats['errors']} artist update(s) failed and were rolled back")
            return EXIT_FAILED
        return EXIT_PARTIAL if self.provider_problems else 0


def main(argv: Optional[List[str]] = None):
    """
    Main function - orchestrates metadata fetching workflow.

    Parses arguments, loads credentials, initializes services, and
    delegates processing to MetadataProcessor for each phase.
    """
    parser = argparse.ArgumentParser(
        description='Fetch artist metadata: MBIDs, images, playcounts'
    )
    parser.add_argument(
        '--db-path',
        type=str,
        required=False,
        help='Path to SQLite database (optional if DATABASE_URL env var is set)'
    )
    parser.add_argument(
        '--user-id',
        type=int,
        help='User ID for per-user playcount updates (recommended)'
    )
    parser.add_argument(
        '--artist-id',
        type=int,
        help='Process a single artist by ID (e.g. to enrich a newly added artist)'
    )
    parser.add_argument(
        '--limit',
        type=int,
        help='Limit number of artists to process (for testing)'
    )
    parser.add_argument(
        '--force',
        action='store_true',
        help='Re-fetch images even if already present'
    )
    parser.add_argument(
        '--refresh-playcounts',
        action='store_true',
        help='Refresh playcounts for all artists (even those with MBID and images)'
    )
    parser.add_argument(
        '--delay',
        type=float,
        default=0.25,
        help='Delay in seconds between API calls (default: 0.25)'
    )
    parser.add_argument(
        '--verbose',
        action='store_true',
        help='Enable verbose logging'
    )
    parser.add_argument(
        '--no-color-log',
        action='store_true',
        help='Disable colored log output (for non-TTY callers)'
    )

    args = parser.parse_args(argv)
    setup_logging(verbose=args.verbose, use_colors=not args.no_color_log)

    # Single-flight: bail if another metadata pass is already running (the worker
    # re-triggers this after every drain; overlapping runs would double MusicBrainz
    # load on the same artists). Released when run() returns, whatever it returns.
    lock_fd = acquire_lock()
    if lock_fd is None:
        logger.info("Another metadata pass is already running — exiting.")
        job_result(error='not done: another run was at work')
        return EXIT_BUSY
    try:
        return run(args)
    finally:
        release_lock(lock_fd)


def run(args) -> int:
    """The metadata pass, under the lock."""

    # Load credentials using centralized loader
    credentials, validation = load_credentials(
        user_id=args.user_id,
        db_path=args.db_path,
        require_lastfm=False
    )

    if validation.is_error():
        validation.log(logger)
        job_result(error=validation.message)
        return 1

    # Extract credentials
    lastfm_api_key = credentials.lastfm_api_key
    lastfm_user = credentials.lastfm_user
    fanart_api_key = credentials.fanart_api_key

    # Display configuration info
    if args.user_id:
        logger.info(f"User-specific mode: {credentials.username} (ID: {args.user_id})")
        logger.info(f"Last.fm user: {lastfm_user}")
    else:
        logger.info(f"ℹ️  {validation.message}")
        logger.info("Note: Playcounts will not be saved without --user-id (global mode)")
        logger.info(f"Last.fm user: {lastfm_user}")

    # Check what services are available
    lastfm_available = bool(lastfm_api_key and lastfm_user)
    fanart_available = bool(fanart_api_key)

    metadata_service = ArtistMetadataService(
        lastfm_api_key=lastfm_api_key,
        fanart_api_key=fanart_api_key,
        lastfm_user=lastfm_user,
        spotify_app=credentials.spotify_app,
    )

    # Display metadata sources status
    logger.info("=" * 60)
    logger.info("METADATA SOURCES STATUS")
    logger.info("=" * 60)
    logger.info(f"Last.fm: {'✓ Configured' if lastfm_available else '✗ Not configured'}")
    logger.info(f"Fanart.tv: {'✓ Configured' if fanart_available else '✗ Not configured'}")
    logger.info(f"Spotify photos: {'✓ Configured' if credentials.spotify_app else '✗ Not configured'}")
    logger.info(f"MusicBrainz: ✓ Available (no auth required)")
    logger.info(f"Cover Art Archive: ✓ Available (no auth required)")
    logger.info("=" * 60 + "\n")

    if not lastfm_available:
        logger.warning("Last.fm not configured - playcount updates will be skipped")
        logger.info("To enable: Configure LASTFM_API_KEY and LASTFM_USER in settings")

    if not fanart_available:
        logger.warning("Fanart.tv not configured - artists get a release cover at best")
        logger.info("To enable: Configure FANART_API_KEY in settings")
        logger.info("Get your free API key from: https://fanart.tv/get-an-api-key/")

    # Connect to database
    try:
        if args.db_path:
            logger.info(f"Connecting to database: {args.db_path}")
        else:
            logger.info("Connecting to the database (DATABASE_URL)")
        engine = get_engine(args.db_path)
    except ValueError as e:
        logger.error(f"Error: {e}")
        job_result(error=str(e))
        return 1

    Session = sessionmaker(bind=engine)
    session = Session()

    # Query artists - single artist, per-user, or global (in priority order)
    if args.artist_id:
        all_artists = session.query(Artist).filter(Artist.id == args.artist_id).all()
        if not all_artists:
            logger.info(f"No artist found with ID {args.artist_id}")
            job_result('the artist is gone')
            return 0
        logger.info(f"Processing single artist ID {args.artist_id} ({all_artists[0].name})")
    elif args.user_id:
        user_artist_ids = session.query(UserArtist.artistId).filter_by(userId=args.user_id).distinct().all()
        user_artist_ids = [id[0] for id in user_artist_ids]

        if not user_artist_ids:
            logger.info(f"No artists found for user ID {args.user_id}")
            job_result('the user follows nobody')
            return 0

        all_artists = session.query(Artist).filter(Artist.id.in_(user_artist_ids)).all()
        logger.info(f"Processing {len(all_artists)} artists for user ID {args.user_id}")
    else:
        all_artists = session.query(Artist).all()
        logger.info(f"Processing all {len(all_artists)} artists (no user filter)")

    # Create metadata processor
    processor = MetadataProcessor(
        session=session,
        metadata_service=metadata_service,
        lastfm_api_key=lastfm_api_key,
        lastfm_user=lastfm_user,
        user_id=args.user_id,
        delay=args.delay,
        progress=JobProgress(STEPS + (['playcounts'] if args.refresh_playcounts else []))
    )

    try:
        # Phase 0: MBIDs (always runs)
        processor.phase_0_mbid_repair(all_artists, limit=args.limit)

        # Phase 1: their IDs on Spotify
        processor.phase_1_spotify_links(all_artists, limit=args.limit)

        # Phase 2: images for artists with an MBID
        processor.categorize_artists(
            all_artists,
            force=args.force,
            limit=args.limit,
            refresh_playcounts=args.refresh_playcounts
        )
        if processor.total_count == 0 and not args.refresh_playcounts:
            logger.info("No artists need images")
        processor.phase_2_fetch_images(force=args.force)

        # Phase 3: playcounts (optional)
        if args.refresh_playcounts:
            processor.phase_3_refresh_playcounts(all_artists, limit=args.limit)
    finally:
        session.close()

    processor.print_summary()
    processor.report_result()
    return processor.exit_code()

if __name__ == '__main__':
    exit(run_job(main))
