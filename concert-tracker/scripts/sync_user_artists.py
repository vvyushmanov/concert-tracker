#!/usr/bin/env python3
"""
Sync a user's followed artists from Last.fm — WITHOUT scraping concerts.

This is the decoupled counterpart to the old parser-coupled flow: in the
read-time personalization model, a user's followed artists (the `UserArtist`
table) drive what concerts they see. This script refreshes that set from the
user's Last.fm top artists on demand (additive: it creates/updates UserArtist
rows; it never removes — manual unfollow handles removal).

Usage:
    python sync_user_artists.py --user-id 1
    python sync_user_artists.py --user-id 1 --debug

Exit codes:
    0 = success
    1 = error (bad user / DB)
    2 = EXIT_PARTIAL: Last.fm failed (down, rate limit, malformed or incomplete
        reply); nothing was changed, try again later
    4 = EXIT_NOT_CONFIGURED: Last.fm is not configured for this user, or it
        rejected the user name / API key (use manual follow instead)
"""

import sys
import os
import json
import argparse
from typing import Dict, Optional, Tuple
from dotenv import load_dotenv

from utils import setup_logging, get_logger
from utils.validation import is_musicbrainz_id
from utils.credentials import load_credentials
from services.lastfm_service import LastFMService, LastfmLibrary
from services.provider_result import Outcome
from database import ConcertDatabaseWriter

logger = get_logger(__name__)

EXIT_PARTIAL = 2
EXIT_NOT_CONFIGURED = 4
BATCH = 50  # artists per transaction: short, so that it rarely meets the ingest's


class LastfmUnavailable(Exception):
    """The user's Last.fm library could not be fetched completely."""

    def __init__(self, library: LastfmLibrary):
        super().__init__(library.detail)
        self.library = library


def upsert_lastfm_artists(
    writer: ConcertDatabaseWriter,
    overall_dict: Dict[str, dict],
    month12_dict: Dict[str, dict],
    min_playcount: int,
    asked_at: Optional[int] = None,
) -> int:
    """Upsert Last.fm artists into UserArtist for writer.user_id.

    Pure DB logic (no network) so it can be tested with synthetic dicts.
    Mirrors ArtistSourceManager's Last.fm processing, but WRITES UserArtist.

    Args:
        writer: ConcertDatabaseWriter constructed with a user_id.
        overall_dict: Last.fm overall artists, keyed by lowercase name AND mbid;
                      each value has {'name', 'playcount', 'mbid'}.
        month12_dict: 12-month artists, same keys. Must be complete: an artist
                      absent from it gets 0 plays for the last 12 months.
        min_playcount: only sync artists at/above this overall playcount.
        asked_at: Unix ts when Last.fm was asked (default: now).

    Returns:
        Number of artists synced (created or updated).

    Committed in batches; one that meets another writer is done again (#68). An error
    in a later batch leaves the earlier ones: the next sync goes over all of them anyway.
    """
    if not writer.user_id:
        raise ValueError("writer must be constructed with a user_id")

    # Filter by playcount threshold; exclude MBID-keyed duplicate entries.
    filtered = {
        key: data
        for key, data in overall_dict.items()
        if data.get("playcount", 0) >= min_playcount and not is_musicbrainz_id(key)
    }

    artists = [data for data in filtered.values() if data.get("name")]

    def write(data: dict) -> None:
        name = data["name"]
        playcount = data.get("playcount", 0)
        # The 12-month count by the same resolver as the metadata refresh (MBID,
        # then name): an alias with the same MBID still counts.
        _, pc12, _ = LastFMService.lookup_artist_playcounts(
            name, data.get("mbid"), {}, month12_dict)
        recent = pc12 > 0
        mbid = (data.get("mbid") or "").strip() or None

        artist = writer.get_or_create_artist(name, mbid=mbid)
        writer.get_or_create_user_artist(
            artist, playcount=playcount, playcount12month=pc12, recent=recent, playcount_at=asked_at
        )

    for i in range(0, len(artists), BATCH):
        writer.in_transaction(lambda: [write(data) for data in artists[i:i + BATCH]])
    return len(artists)


def sync_user_artists(
    writer: ConcertDatabaseWriter,
    lastfm_service: LastFMService,
    lastfm_user: str,
    min_playcount: int,
) -> int:
    """Fetch the user's Last.fm artists and upsert them into UserArtist.

    Raises LastfmUnavailable, writing nothing, unless the library came back
    complete (the overall period down to min_playcount, the 12-month one whole).
    """
    library = lastfm_service.fetch_all_user_artists(lastfm_user, min_playcount=min_playcount)
    if not library.ok:
        raise LastfmUnavailable(library)
    return upsert_lastfm_artists(writer, library.overall, library.month12, min_playcount, library.asked_at)


def main(argv=None) -> int:
    load_dotenv()

    parser = argparse.ArgumentParser(
        description="Sync a user's followed artists from Last.fm (no concert scraping)"
    )
    parser.add_argument("--user-id", type=int, required=True, help="User ID to sync")
    parser.add_argument("--db-path", help="SQLite path (optional if DATABASE_URL set)")
    parser.add_argument("--debug", action="store_true", help="Verbose logging")
    parser.add_argument("--no-color-log", action="store_true", help="Disable colored log output")
    args = parser.parse_args(argv)

    setup_logging(verbose=args.debug, use_colors=not args.no_color_log)

    credentials, validation = load_credentials(user_id=args.user_id, db_path=args.db_path)
    if validation.is_error():
        validation.log(logger)
        return 1

    if not (credentials.lastfm_api_key and credentials.lastfm_user):
        logger.error(
            "Last.fm is not configured for this user "
            "(need a Last.fm username + API key). Add artists manually instead."
        )
        return EXIT_NOT_CONFIGURED

    logger.info(
        f"Syncing Last.fm artists for user {args.user_id} "
        f"(lastfm_user={credentials.lastfm_user}, min_playcount={credentials.min_playcount})"
    )

    writer = ConcertDatabaseWriter(args.db_path, user_id=args.user_id, debug=args.debug)
    try:
        lastfm_service = LastFMService(credentials.lastfm_api_key)
        synced = sync_user_artists(
            writer, lastfm_service, credentials.lastfm_user, credentials.min_playcount
        )
        logger.info(
            f"Synced {synced} artists "
            f"(created={writer.stats['user_artists_created']}, "
            f"updated={writer.stats['user_artists_updated']})"
        )
        # Machine-readable line for the API route to parse.
        print(
            "SYNC_RESULT "
            + json.dumps(
                {
                    "synced": synced,
                    "created": writer.stats["user_artists_created"],
                    "updated": writer.stats["user_artists_updated"],
                }
            )
        )
    except LastfmUnavailable as e:
        if e.library.outcome is Outcome.CONFIG_ERROR:
            logger.error(f"Last.fm rejected the request ({e}); check the Last.fm user name "
                         f"and API key. Nothing was changed.")
            # Last.fm's own words, for the API route to show the user.
            print("SYNC_ERROR " + json.dumps({"detail": e.library.detail}))
            return EXIT_NOT_CONFIGURED
        logger.error(f"Last.fm did not answer completely ({e}). Nothing was changed; try again later.")
        return EXIT_PARTIAL
    except Exception as e:
        logger.error(f"Last.fm sync failed: {e}", exc_info=args.debug)
        return 1
    finally:
        writer.close()

    return 0


if __name__ == "__main__":
    sys.exit(main())
