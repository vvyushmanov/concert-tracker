"""
Database writer for concert data
Handles upserts and data conversion from parser format to database format
"""

import json
import re
from datetime import datetime, timezone
from urllib.parse import urlsplit
from typing import Callable, List, Dict, Set, Optional, Any, TypeVar, TYPE_CHECKING
from sqlalchemy import or_
from utils import get_logger

if TYPE_CHECKING:
    from services.proxy import ProxyManager

logger = get_logger(__name__)

T = TypeVar('T')

MAX_EVENT_URL_LENGTH = 500  # Concert.eventUrl is VARCHAR(500)
MAX_REASON_LENGTH = 200     # reason, URL and name of a rejection are stored with the batch
NO_LINEUP = "no performers"  # app/api/ingest/outcome.ts matches this text
MIN_PAGE_FOR_LINEUP_CHECK = 10  # a full page has 25 listings; see lineups_missing

from database.models import (Artist, Concert, ArtistConcert, ConcertSource, CityMapping,
                             UserArtist, UserConcert, get_session)
from database.normalizers.city import CityNormalizer
from database.artist_mbid import clean_mbid, set_artist_mbid, SOURCE_LASTFM
from database.normalizers.country import UnknownCountryError
from database.same_show import Show, find_show, fold, knows_better, lineup_of, no_venue
from database.transaction import run_in_transaction


_SOURCE_HOST = 'concerts-metal.com'
_SOURCE_PATH_RE = re.compile(r'-(\d+)\.html$')
# A listing stops being the primary one when the source hasn't shown it for this long.
PRIMARY_STALE_SECONDS = 7 * 86400
# Seen closer together than this, two listings may be of one crawl: an interrupted one goes on
# for up to 6 hours (agent/crawlCheckpoint.js).
ONE_CRAWL_SECONDS = 6 * 3600


def source_id_from_url(url: Optional[str]) -> Optional[str]:
    """`cm:<number>` for a concerts-metal.com listing URL, else None.

    The number at the end of the URL survives a rename of the event (only the
    slug changes). Other hosts, or paths without `-<digits>.html`, give None.
    """
    if not url:
        return None
    try:
        parts = urlsplit(url.strip())
        host = (parts.hostname or '').lower()
    except ValueError:
        return None
    if host != _SOURCE_HOST and not host.endswith('.' + _SOURCE_HOST):
        return None
    m = _SOURCE_PATH_RE.search(parts.path)
    return f'cm:{m.group(1)}' if m else None


def can_be_merged(concert: Concert) -> bool:
    """Only a numbered listing's concert, and one whose date is surely its own.

    A row from another host must never get a source attached and then be overwritten.
    Before #68 a record with a bad date got the ingest day: a row whose start is the
    UTC midnight of its own createdAt day may hold that, not a real date.
    """
    return (source_id_from_url(concert.eventUrl) is not None
            and concert.dateStart != (concert.createdAt // 86400) * 86400)


# The fields that say which show it is and who plays: a second listing that differs
# in one of these may know something the first one doesn't.
SHOW_FIELDS = ('dateStart', 'dateEnd', 'venue', 'cityMappingId', 'performers')
# Too long to be useful in a log line: say only that they changed.
_LONG_FIELDS = ('imageUrl', 'organizerUrl', 'ticketLinks')


def given(value: Optional[str]) -> Optional[str]:
    """A text field of a record, or None when the source didn't say."""
    return value if value and value.strip() else None


def describe_change(field: str, old: Any, new: Any) -> str:
    """One changed field for a log line: "venue 'A' → 'B'", "performers +X -Y"."""
    if field in ('dateStart', 'dateEnd'):
        old, new = (datetime.fromtimestamp(v, timezone.utc).strftime('%Y-%m-%d') if v is not None else None
                    for v in (old, new))
        return f"{field} {old} → {new}"
    if field == 'performers':
        try:
            before, after = json.loads(old or '[]'), json.loads(new or '[]')
            parts = [f"+{p}" for p in after if p not in before] + [f"-{p}" for p in before if p not in after]
            return f"performers {', '.join(parts)}" if parts else "performers reordered"
        except (ValueError, TypeError):
            return "performers changed"
    if field in _LONG_FIELDS:
        empty = (None, '', '[]')
        return f"{field} {'removed' if new in empty else 'added' if old in empty else 'changed'}"
    return f"{field} {str(old)[:80]!r} → {str(new)[:80]!r}"


class ConcertDatabaseWriter:
    """Writes concert data to database (SQLite or MySQL)"""

    def __init__(self, db_path: Optional[str] = None, user_id: Optional[int] = None,
                 proxy_manager: Optional['ProxyManager'] = None, auto_add_mappings: bool = False,
                 debug: bool = False, geocode: bool = True) -> None:
        """Initialize database writer

        Args:
            db_path: Path to SQLite database file (for SQLite) or None to use DATABASE_URL env var (for MySQL)
            user_id: User ID for per-user data (UserArtist, UserConcert). If None, uses legacy global mode.
            proxy_manager: Optional ProxyManager for proxy rotation in geocoding APIs
            auto_add_mappings: If True, automatically add common manual city mappings
            debug: If True, enable verbose logging in normalizer
            geocode: When False, city normalization makes NO external geocoding calls
                (stores text-normalized mappings only; coords are backfilled later by
                backfill_city_coords.py). The async per-page ingest path sets this so
                the write side never touches a rate-limited API. Defaults True.
        """
        self.db_path = db_path
        self.user_id = user_id
        self.debug = debug
        self.geocode = geocode
        self.proxy_manager = proxy_manager
        self.session = get_session(db_path)
        self.normalizer = CityNormalizer(self.session, proxy_manager=proxy_manager, verbose=debug, geocode=geocode)
        
        self.stats = {
            'artists_created': 0,
            'artists_updated': 0,
            'concerts_created': 0,
            'concerts_updated': 0,
            'concerts_renamed': 0,
            'concerts_matched_repost': 0,
            'user_artists_created': 0,
            'user_artists_updated': 0,
            'user_concerts_created': 0,
            'artist_concert_links_created': 0,
            'artist_concert_links_skipped': 0,
            'artist_concert_links_removed': 0,
            'cities_normalized': 0,
            'concerts_stale_skipped': 0,
            'skipped_no_lineup': 0,
            'errors': 0
        }
        # What upsert_concert did to the current record: (counters, log line), or None
        self._outcome: Optional[tuple] = None
        # Artists that lost their link to the current record's concert: they left its lineup
        self._unlinked: List[str] = []
        # One entry per input record that was not written (except listings with no
        # lineup yet, only counted in skipped_no_lineup): its position in the
        # input, URL and name if any, why, and whether it was refused as invalid
        # (retrying won't help) or failed while writing (a retry may).
        self.rejected: List[Dict[str, Any]] = []
        # Unix time the records were scraped at; None = now (see upsert_concert).
        self.observed_at: Optional[int] = None

        # Automatically add common manual mappings if enabled
        if auto_add_mappings:
            self._add_common_manual_mappings()

    def _add_common_manual_mappings(self) -> None:
        """Add common manual city mappings for known metropolitan areas"""
        mappings = [
            # Lyon agglomeration (France)
            ('Lyon (Décines-Charpieu)', 'France', 'Lyon'),
            ('Décines-Charpieu', 'France', 'Lyon'),
            ('Villeurbanne', 'France', 'Lyon'),
            
            # Paris agglomeration (France)
            ('Saint-Denis', 'France', 'Paris'),
            ('Montreuil', 'France', 'Paris'),
            ('Clichy', 'France', 'Paris'),
            
            # London agglomeration (UK)
            ('Camden', 'United Kingdom', 'London'),
            ('Brixton', 'United Kingdom', 'London'),
            ('Islington', 'United Kingdom', 'London'),
            
            # Berlin agglomeration (Germany)
            ('Kreuzberg', 'Germany', 'Berlin'),
            ('Friedrichshain', 'Germany', 'Berlin'),
            
            # Frankfurt agglomeration (Germany)
            ('Wiesbaden', 'Germany', 'Frankfurt'),
        ]
        
        for mapping in mappings:
            original, _, normalized = mapping
            try:
                self.in_transaction(lambda: self.normalizer.add_manual_mapping(*mapping))
            except Exception as e:
                logger.debug(f"Skipping manual mapping '{original}' -> '{normalized}': {e}")
    
    def in_transaction(self, work: Callable[[], T]) -> T:
        """run_in_transaction() with counters: only the attempt that was committed counts."""
        before = dict(self.stats)

        def attempt() -> T:
            self.stats.update(before)
            return work()

        try:
            return run_in_transaction(self.session, attempt)
        except Exception:
            self.stats.update(before)
            raise

    def close(self) -> None:
        """Close database session"""
        self.session.close()

    def __enter__(self) -> 'ConcertDatabaseWriter':
        return self

    def __exit__(self, exc_type: Optional[type], exc_val: Optional[BaseException], exc_tb: Optional[Any]) -> None:
        self.close()
    
    def get_or_create_artist(self, name: str, mbid: Optional[str] = None,
                             mbid_source: str = SOURCE_LASTFM) -> Artist:
        """Get existing artist or create new one (shared data only)

        Args:
            name: Artist name
            mbid: MusicBrainz ID for fetching images later
            mbid_source: where ``mbid`` came from (the callers pass Last.fm's)

        Returns:
            Artist object
        """
        artist = self.session.query(Artist).filter_by(name=name).first()
        
        if artist:
            # Fill a missing MBID (never replaces a stored one)
            if set_artist_mbid(self.session, artist, mbid, mbid_source):
                self.stats['artists_updated'] += 1
        else:
            # Create new artist (shared data only)
            mbid = clean_mbid(mbid)
            artist = Artist(name=name, mbid=mbid, mbidSource=mbid_source if mbid else None)
            self.session.add(artist)
            self.session.flush()  # Flush to populate artist.id
            self.stats['artists_created'] += 1

        return artist
    
    def get_or_create_user_artist(self, artist: Artist, playcount: Optional[int] = None,
                                  playcount12month: Optional[int] = None, recent: Optional[bool] = None) -> UserArtist:
        """Get existing UserArtist or create new one (user-specific artist metrics)

        A metric that is None isn't known: the stored one stays, a new row gets 0.

        Args:
            artist: Artist object
            playcount: Last.fm overall playcount for this user
            playcount12month: Last.fm 12-month playcount for this user
            recent: Whether artist is recently listened to by this user
            
        Returns:
            UserArtist object
        """
        if not self.user_id:
            raise ValueError("user_id must be set to use per-user artist metrics")
        
        now = int(datetime.now(timezone.utc).timestamp())
        user_artist = self.session.query(UserArtist).filter_by(
            userId=self.user_id,
            artistId=artist.id
        ).first()
        
        if user_artist:
            # Update metrics if changed
            updated = False
            for field, value in (('playcount', playcount), ('playcount12month', playcount12month), ('recent', recent)):
                if value is not None and getattr(user_artist, field) != value:
                    setattr(user_artist, field, value)
                    updated = True
            if updated:
                user_artist.updatedAt = now
                self.stats['user_artists_updated'] += 1
            if playcount is not None:
                # Also for the same number: Spotify's plays until now are in it (lib/spotify/count.ts)
                user_artist.playcountAt = now
        else:
            # Create new UserArtist
            user_artist = UserArtist(
                userId=self.user_id,
                artistId=artist.id,
                playcount=playcount or 0,
                playcount12month=playcount12month or 0,
                playcountAt=None if playcount is None else now,
                recent=bool(recent)
            )
            self.session.add(user_artist)
            self.stats['user_artists_created'] += 1
        
        return user_artist
    
    def create_user_concert_link(self, concert: Concert) -> None:
        """Create UserConcert link if it doesn't exist

        Args:
            concert: Concert object to link to user
        """
        if not self.user_id:
            raise ValueError("user_id must be set to create user-concert links")
        
        # Check if link already exists
        existing = self.session.query(UserConcert).filter_by(
            userId=self.user_id,
            concertId=concert.id
        ).first()
        
        if not existing:
            user_concert = UserConcert(
                userId=self.user_id,
                concertId=concert.id,
                status='NONE',
                notes=None
            )
            self.session.add(user_concert)
            self.stats['user_concerts_created'] += 1
            if self.debug:
                logger.debug(f"Created UserConcert link for concert ID {concert.id}")
    
    def link_artists_to_concert(
        self,
        concert: Concert,
        matched_artists: List[str],
        artist_mbids: Optional[Dict[str, str]] = None,
        artist_playcounts: Optional[Dict[str, int]] = None,
        artist_playcounts_12month: Optional[Dict[str, int]] = None,
        recent_artists: Optional[Set[str]] = None,
        allow_primary: bool = True,
        full_lineup: bool = False
    ) -> None:
        """Create ArtistConcert links for all matched artists

        Creates Artist records if they don't exist. With full_lineup the links are
        the lineup afterwards (#57): an artist that isn't in it loses its link, and
        its first artist is the headliner. Without it matched_artists says nothing
        about the others: links are only added, and the first artist becomes the
        headliner only of a concert that has none.

        Also creates/updates UserArtist records for all matched artists with
        playcount statistics.

        Args:
            concert: Concert object to link artists to
            matched_artists: List of artist names (first one considered headliner)
            artist_mbids: Optional MBID mappings
            artist_playcounts: Optional overall playcount mappings
            artist_playcounts_12month: Optional 12-month playcount mappings
            recent_artists: Optional set of recently played artists
            allow_primary: False for a listing that doesn't own the concert
            full_lineup: matched_artists is everybody who plays, headliner first

        Behavior:
            - All artists linked via ArtistConcert junction table
            - UserArtist records updated with latest playcounts
            - Skips artists that are already linked to this concert
        """
        if not matched_artists:
            return

        artist_mbids = artist_mbids or {}
        artist_playcounts = artist_playcounts or {}
        artist_playcounts_12month = artist_playcounts_12month or {}
        recent_artists = recent_artists or set()

        # Check if a primary artist already exists for this concert
        existing_primary = self.session.query(ArtistConcert).filter_by(
            concertId=concert.id,
            isPrimary=True
        ).first()

        # Phase 1: Create all artist objects and collect them
        artist_objects = []
        for idx, artist_name in enumerate(matched_artists):
            mbid = artist_mbids.get(artist_name)
            artist = self.get_or_create_artist(name=artist_name, mbid=mbid)
            artist_objects.append((idx, artist_name, artist))

            # Create/update UserArtist with user-specific stats for ALL matched artists
            if self.user_id:
                playcount = artist_playcounts.get(artist_name)
                playcount12month = artist_playcounts_12month.get(artist_name)
                # Only Last.fm says who is recent: nobody at all means it wasn't asked
                is_recent = artist_name in recent_artists if recent_artists else None

                self.get_or_create_user_artist(
                    artist=artist,
                    playcount=playcount,
                    playcount12month=playcount12month,
                    recent=is_recent
                )

                if self.debug:
                    logger.debug(f"UserArtist: playcount={playcount}, 12mo={playcount12month}, recent={is_recent}")

        # Phase 2: Batch query all existing links for this concert (N+1 optimization)
        artist_ids = [artist.id for _, _, artist in artist_objects]
        existing_links = self.session.query(ArtistConcert).filter(
            ArtistConcert.artistId.in_(artist_ids),
            ArtistConcert.concertId == concert.id
        ).all()

        # Create lookup dict for O(1) access
        existing_links_dict = {link.artistId: link for link in existing_links}
        # Every artistId already linked to this concert — seeded from the DB, then
        # extended as we add links in this loop. The set (not just the DB dict) is
        # what dedupes WITHIN a single call: two performer names can resolve to the
        # SAME Artist ("GOJIRA"/"Gojira", or a name repeated in the source). Without
        # tracking the just-added ids, the second occurrence would add a duplicate
        # ArtistConcert and the unique (artistId, concertId) constraint would abort
        # the whole concert's transaction on commit — dropping a valid concert.
        linked_ids = set(existing_links_dict.keys())

        # Phase 3: Create links using batch results
        for idx, artist_name, artist in artist_objects:
            # Determine if this should be primary
            # Only mark as primary if: it's first in list AND no primary exists yet
            is_primary = allow_primary and (idx == 0) and (existing_primary is None)

            # Skip if this artist is already linked — whether from a prior scan (DB)
            # or earlier in THIS concert's performer list (intra-call duplicate).
            if artist.id in linked_ids:
                self.stats['artist_concert_links_skipped'] += 1
                continue

            # Create new link
            artist_concert = ArtistConcert(
                artistId=artist.id,
                concertId=concert.id,
                isPrimary=is_primary,
                createdAt=int(datetime.now(timezone.utc).timestamp())
            )
            self.session.add(artist_concert)
            linked_ids.add(artist.id)
            self.stats['artist_concert_links_created'] += 1

            logger.debug(f"Linked {artist.name} to concert {concert.id}{' as headliner' if is_primary else ''}")

        if full_lineup:
            headliner_id = artist_ids[0]
            for link in self.session.query(ArtistConcert).filter_by(concertId=concert.id).all():
                if link.artistId not in artist_ids:
                    self._unlinked.append(link.artist.name)
                    self.session.delete(link)
                elif link.isPrimary != (link.artistId == headliner_id):
                    link.isPrimary = not link.isPrimary
    
    @staticmethod
    def parse_date(date_str: Optional[str]) -> int:
        """Parse a concert day (YYYY-MM-DD) into midnight UTC, as unix seconds.

        Concert dates are calendar days at the venue; the sources give no start
        time. The day is stored as midnight UTC, whatever the time zone of the
        process: a naive strptime().timestamp() would use the local zone, and a
        process at UTC+4 then stores the day before (20:00 UTC).
        The web app reads it the same way (concert-tracker/lib/concertDates.ts).

        Raises ValueError for anything else: a made-up day would overwrite a real one (#68).
        """
        if not date_str:
            raise ValueError("no date")
        try:
            day = int(datetime.strptime(date_str, '%Y-%m-%d').replace(tzinfo=timezone.utc).timestamp())
        except ValueError:
            raise ValueError(f"{date_str[:40]!r} is not a day (YYYY-MM-DD)") from None
        if not 0 <= day < 2 ** 31:  # the column is a signed INT
            raise ValueError(f"{date_str!r} can't be stored")
        return day

    @classmethod
    def parse_date_range(cls, concert_data: Dict[str, Any]) -> tuple:
        """(dateStart, dateEnd) as concert days. The end is None when the record has none, or
        none that can be read: the start alone says enough to keep the record."""
        start = cls.parse_date(concert_data.get('date_start'))
        end = None
        if given(concert_data.get('date_end')):
            try:
                end = max(start, cls.parse_date(concert_data['date_end']))
            except ValueError as e:
                logger.warning(f"Ignored the last day of {concert_data.get('event_url')}: {e}")
        return start, end

    def upsert_concert(
        self,
        concert_data: Dict[str, Any]
    ) -> Concert:
        """Insert or update a concert and return it.

        Lookup order (#33): the source listing number (ConcertSource), then the
        exact eventUrl (rows from before ConcertSource), then an already known show
        posted under another number (database/same_show.py), else a new row.

        Args:
            concert_data: Concert data from parser

        Returns:
            The Concert the listing belongs to.
        """
        event_url = concert_data.get('event_url')
        if not event_url:
            raise ValueError("Concert must have event_url")

        # When the record was scraped: now, or the batch's enqueue time for a
        # queued (possibly retried) batch. A listing seen later than that keeps
        # what that later observation wrote.
        now = self.observed_at or int(datetime.now(timezone.utc).timestamp())
        sid = source_id_from_url(event_url)
        # Whether this listing owns the concert's content (lineup included). False for a
        # non-primary listing or a repost: the caller must not link its artists.
        self.last_owns_content = True
        self._outcome = None
        self._unlinked = []

        date_start, date_end = self.parse_date_range(concert_data)

        # Get or create city mapping (this handles normalization internally)
        original_city = concert_data.get('city', '')
        country_name = concert_data.get('country', '')
        city_mapping = self.normalizer.get_or_create_mapping(original_city, country_name)

        if city_mapping:
            city_mapping_id = city_mapping.id
            country_id = city_mapping.countryId
            self.stats['cities_normalized'] += 1
        else:
            # We cannot insert a concert without a valid cityMappingId (NOT NULL constraint)
            raise ValueError(f"Failed to create city mapping for '{original_city}' in '{country_name}'")

        # None: the record doesn't say. An empty ticket list does: the page has no offers.
        ticket_links = concert_data.get('ticket_links')
        new_values = {
            'eventName': given(concert_data.get('event_name')),
            'dateStart': date_start,
            'dateEnd': date_end,
            'venue': given(concert_data.get('venue')),
            'cityMappingId': city_mapping_id,
            'countryId': country_id,
            'postalCode': given(concert_data.get('postal_code')),
            'performers': json.dumps(concert_data['performers']) if concert_data.get('performers') else None,
            'imageUrl': given(concert_data.get('image_url')),
            'organizer': given(concert_data.get('organizer')),
            'organizerUrl': given(concert_data.get('organizer_url')),
            'ticketLinks': json.dumps(ticket_links) if ticket_links is not None else None,
        }
        listing = Show.of(date_start, date_start if date_end is None else date_end, city_mapping.cityNormalizedId,
                          new_values['venue'], new_values['performers'], sid)

        # a. by the listing number
        source = self.session.get(ConcertSource, sid) if sid else None
        if source is not None and source.lastSeenAt <= now and self._left_the_bill(source, listing):
            if self._find_show(listing) is not source.concert and self._may_agree_yet(source, now):
                # lastSeenAt stays: since then it says something else
                self.last_owns_content = False
                logger.info(f"Second listing {sid} is no longer a part of concert {source.concert.id} "
                            f"'{source.concert.eventName}': waiting for what the concert's own listing says")
                return source.concert
            logger.info(f"Second listing {sid} is no longer a part of concert {source.concert.id} "
                        f"'{source.concert.eventName}': looking it up again")
            source = None  # _attach() moves it
        if source is not None:
            concert = source.concert
            if source.lastSeenAt > now:
                # A replay of an older observation (a retried batch): newer data wins.
                self.last_owns_content = False
                self.stats['concerts_stale_skipped'] += 1
                logger.info(f"Listing {sid} was seen after this record was scraped; keeping the newer data")
                return concert
            takes_over = self._is_primary_listing(concert, source, listing)
            source.lastSeenAt = now
            source.eventUrl = event_url
            if takes_over:
                self._apply_changes(concert, self._keep_known(concert, new_values, city_mapping), event_url)
            else:
                self.last_owns_content = False
                differs = self._disagreements(concert, self._keep_known(concert, new_values, city_mapping),
                                              city_mapping)
                if differs:
                    logger.info(f"Second listing {sid} of concert {concert.id} '{concert.eventName}' "
                                f"disagrees, kept as it was: {'; '.join(differs)}")
            return concert

        # b. by exact URL (rows from before ConcertSource)
        concert = self.session.query(Concert).filter_by(eventUrl=event_url).first()
        if concert is not None:
            self._apply_changes(concert, self._keep_known(concert, new_values, city_mapping), event_url)
            if sid:
                self._attach(sid, concert, event_url, now)
            return concert

        # c. a show we already have under another number
        concert = self._find_show(listing) if sid else None
        if concert is not None:
            self._attach(sid, concert, event_url, now)
            self.stats['concerts_matched_repost'] += 1
            self.last_owns_content = knows_better(listing, self._show_of(concert))
            logger.info(f"Listing {sid} is concert {concert.id} posted again"
                        f"{', and knows more about it' if self.last_owns_content else ''}")
            if self.last_owns_content:
                self._apply_changes(concert, self._keep_known(concert, new_values, city_mapping), event_url)
            return concert

        # d. new concert (without status/notes - those are in UserConcert now)
        # Nothing stored to keep: what the record doesn't say is empty
        for field, empty in (('eventName', ''), ('dateEnd', date_start), ('venue', ''),
                             ('performers', '[]'), ('ticketLinks', '[]')):
            if new_values[field] is None:
                new_values[field] = empty
        concert = Concert(eventUrl=event_url, **new_values)
        self.session.add(concert)
        self.session.flush()
        if sid:
            self._attach(sid, concert, event_url, now)
        self._outcome = (['concerts_created'],
                         f"New concert {concert.id} '{concert.eventName}': {concert_data.get('date_start')}, "
                         f"{concert.venue or 'no venue'}, {original_city}, {country_name}")
        return concert

    def _attach(self, sid: str, concert: Concert, event_url: str, now: int) -> None:
        """This listing is one of the concert's from now on, wherever it was before."""
        source = self.session.get(ConcertSource, sid) or ConcertSource(sourceId=sid)
        source.concert, source.eventUrl, source.lastSeenAt = concert, event_url, now
        self.session.add(source)
        self.session.flush()

    def _left_the_bill(self, source: ConcertSource, listing: Show) -> bool:
        """Is this a second listing that isn't a part of the concert's bill (any more)? (#135)

        A band's own evening is a listing of the festival's concert only while the festival
        names everybody it names: else their followers would find neither. The other way
        round, a festival that named only that band at first may name everybody now: looked
        up again, it takes over. Under one headliner both stay one show, and another day or
        venue is no reason either: one of the two may only be late with it (#89).
        """
        if self._primary_source(source.concert) in (None, source):
            return False
        bill = lineup_of(source.concert.performers)
        return bool(listing.lineup and bill) and listing.lineup[0] != bill[0] and not set(listing.lineup) <= set(bill)

    def _may_agree_yet(self, source: ConcertSource, now: int) -> bool:
        """Has the concert's own listing not been seen since this one said something else?

        A name changes on both, and the crawl may reach this one first: two concerts then,
        which nobody merges. So until the next crawl the concert stays as it is, or for as
        long as it takes the other listing to count as gone.
        """
        return (self._primary_source(source.concert).lastSeenAt <= source.lastSeenAt + ONE_CRAWL_SECONDS
                and now - source.lastSeenAt <= PRIMARY_STALE_SECONDS)

    def _primary_source(self, concert: Concert) -> Optional[ConcertSource]:
        """The listing the concert's eventUrl belongs to."""
        sid = source_id_from_url(concert.eventUrl)
        return self.session.get(ConcertSource, sid) if sid else None

    def _is_primary_listing(self, concert: Concert, source: ConcertSource, listing: Show) -> bool:
        """Whether this listing is the one that owns the concert's content.

        It is when the concert's eventUrl is this listing's. It takes over when it knows
        the venue and the concert has none, or when the listing the eventUrl belongs to
        was last seen 7 days before this one (or has no ConcertSource row at all); but
        never without a venue from one that knew it for the same day. Nor does a band's own
        listing of a festival's evening (#135) only because it knows the venue. Of one bill in
        two orders the later listing takes over, whichever of the two named a new band first.
        `source` still says when this one was seen before today: after a break in the
        crawls the old listing of a moved show may only come first, not alone.

        Another venue is no reason: whether this listing has just learned it, or missed
        that the other one changed, can't be told. It is logged (_disagreements).
        """
        primary = self._primary_source(concert)
        if primary is source:
            return True
        stored = self._show_of(concert)
        if (listing.lineup and set(listing.lineup) == set(stored.lineup) and listing.start == stored.start
                and fold(listing.venue) == fold(stored.venue) and knows_better(listing, stored)):
            return True
        bands_own = (bool(listing.lineup) and set(listing.lineup) < set(stored.lineup)
                     and listing.lineup[0] != stored.lineup[0])
        if no_venue(stored.venue) and not no_venue(listing.venue) and not bands_own:
            return True
        if no_venue(listing.venue) and not no_venue(stored.venue) and stored.start == listing.start:
            return False
        return primary is None or primary.lastSeenAt < source.lastSeenAt - PRIMARY_STALE_SECONDS

    def _in_city(self, concert: Concert, city_mapping: CityMapping) -> bool:
        """Is the concert stored in this city, however either is spelled?"""
        stored = self.session.get(CityMapping, concert.cityMappingId)
        return stored is not None and stored.cityNormalizedId == city_mapping.cityNormalizedId

    def _keep_known(self, concert: Concert, new_values: Dict[str, Any], city_mapping: CityMapping) -> Dict[str, Any]:
        """The record's values, with the stored one wherever the record doesn't say (None) (#68).

        Unless what it belongs to has changed: the old hall isn't in the new city, nor the
        old postal code at the new hall, and the old last day doesn't end the new date. Nor does
        the organizer of a band's own evening organize the festival it is a part of (#135).
        """
        out = {field: getattr(concert, field) if value is None else value for field, value in new_values.items()}
        moved = not self._in_city(concert, city_mapping)
        if new_values['venue'] is None and moved:
            out['venue'] = ''
        if new_values['postalCode'] is None and (moved or not self._same_venue(concert.venue, out['venue'])):
            out['postalCode'] = None
        if new_values['organizer'] is None and lineup_of(out['performers'])[:1] != lineup_of(concert.performers)[:1]:
            out['organizer'] = None
        if new_values['organizerUrl'] is None and out['organizer'] != concert.organizer:
            out['organizerUrl'] = None
        if new_values['dateEnd'] is None and out['dateStart'] != concert.dateStart:
            out['dateEnd'] = out['dateStart']
        return out

    @staticmethod
    def _same_venue(a: Optional[str], b: Optional[str]) -> bool:
        return (a or '').lower().strip() == (b or '').lower().strip()

    @staticmethod
    def _changes(concert: Concert, new_values: Dict[str, Any]) -> List[tuple]:
        """(field, stored value, new value) for every field that differs."""
        return [(field, getattr(concert, field), new) for field, new in new_values.items()
                if getattr(concert, field) != new]

    def _disagreements(self, concert: Concert, new_values: Dict[str, Any], city_mapping: CityMapping) -> List[str]:
        """What a second listing says differently about the show, for the log.

        Not the venue's case, a missing venue or a city's spelling: such a pair would be
        logged on every crawl.
        """
        out = []
        for field, old, new in self._changes(concert, new_values):
            if field not in SHOW_FIELDS:
                continue
            if field == 'venue' and (self._same_venue(old, new) or no_venue(new)):
                continue
            if field == 'cityMappingId':
                if self._in_city(concert, city_mapping):
                    continue
                stored = self.session.get(CityMapping, old)
                out.append(f"city {stored.originalCity if stored else old!r} → {city_mapping.originalCity}")
                continue
            out.append(describe_change(field, old, new))
        return out

    def _report_outcome(self, concert: Concert) -> None:
        """Count and log what became of the current record. Only once it is committed: a
        record that failed after that point was rolled back and changed nothing."""
        if self._outcome:
            counters, message = self._outcome
            for name in counters:
                self.stats[name] += 1
            logger.info(message)
        if self._unlinked:
            self.stats['artist_concert_links_removed'] += len(self._unlinked)
            logger.info(f"Concert {concert.id} '{concert.eventName}': left the lineup: {', '.join(self._unlinked)}")
        self._outcome = None
        self._unlinked = []

    def _apply_changes(self, concert: Concert, new_values: Dict[str, Any], event_url: str) -> None:
        """Write changed fields (and a changed eventUrl) onto an existing concert."""
        changed_fields = []
        counters = ['concerts_updated']
        for field, old_value, new_value in self._changes(concert, new_values):
            changed_fields.append(describe_change(field, old_value, new_value))
            setattr(concert, field, new_value)

        if concert.eventUrl != event_url:
            taken = self.session.query(Concert.id).filter(
                Concert.eventUrl == event_url, Concert.id != concert.id).first()
            if taken:
                logger.warning(f"Concert {concert.id}: not moving eventUrl to {event_url}; "
                               f"concert {taken[0]} already has it")
            else:
                changed_fields.append(f"eventUrl → {event_url}")
                concert.eventUrl = event_url
                counters.append('concerts_renamed')

        if changed_fields:
            concert.updatedAt = int(datetime.now(timezone.utc).timestamp())
            self._outcome = (counters, f"Updated concert {concert.id} '{concert.eventName}': "
                                       f"{'; '.join(changed_fields)}")
        else:
            logger.debug(f"No changes: concert {concert.id} '{concert.eventName}'")

    def _show_of(self, concert: Concert) -> Show:
        """A stored concert, to compare a listing with."""
        return Show.of(concert.dateStart, concert.dateEnd, self.session.get(CityMapping, concert.cityMappingId).cityNormalizedId,
                       concert.venue, concert.performers, source_id_from_url(concert.eventUrl),
                       [s.sourceId for s in concert.sources])

    def _find_show(self, listing: Show) -> Optional[Concert]:
        """The stored concert this listing is another posting of, or None.

        `listed_at` stays out of it: when a listing is new, a page of the same crawl
        may still bring the other one.
        """
        candidates = (
            self.session.query(Concert)
            .join(CityMapping, Concert.cityMappingId == CityMapping.id)
            .filter(Concert.dateStart == listing.start, Concert.dateEnd == listing.end,
                    CityMapping.cityNormalizedId == listing.city_id)
            .order_by(Concert.id)
            .all()
        )
        concerts = [c for c in candidates if can_be_merged(c)]
        found = find_show(listing, [self._show_of(c) for c in concerts])
        return None if found is None else concerts[found]

    @staticmethod
    def record_problem(concert_data: Any) -> Optional[str]:
        """Why a scraped record can't be written as it is, or None if it can.

        A missing field the writer can live with (no venue, no last day) is not a problem.
        """
        if not isinstance(concert_data, dict):
            return f"record is {type(concert_data).__name__}, not an object"
        url = concert_data.get('event_url')
        if not isinstance(url, str) or not url.strip():
            return "no event_url"
        if len(url) > MAX_EVENT_URL_LENGTH:
            return f"event_url longer than {MAX_EVENT_URL_LENGTH} characters"
        for key in ('event_name', 'date_start', 'date_end', 'venue', 'city', 'country',
                    'postal_code', 'image_url', 'organizer', 'organizer_url'):
            value = concert_data.get(key)
            if value is not None and not isinstance(value, str):
                return f"{key} is {type(value).__name__}, not a string"
        for key in ('performers', 'matched_artists'):
            value = concert_data.get(key)
            if value is not None and not (isinstance(value, list) and all(isinstance(v, str) for v in value)):
                return f"{key} is not a list of strings"
        ticket_links = concert_data.get('ticket_links')
        if ticket_links is not None and not isinstance(ticket_links, list):
            return "ticket_links is not a list"
        if not concert_data.get('performers') and not concert_data.get('matched_artists'):
            return NO_LINEUP
        for key in ('city', 'country'):  # a concert needs a city mapping (NOT NULL)
            if not (concert_data.get(key) or '').strip():
                return f"no {key}"
        try:
            ConcertDatabaseWriter.parse_date(concert_data.get('date_start'))
        except ValueError as e:
            return f"date_start: {e}"
        return None

    @staticmethod
    def lineups_missing(concerts: List[Any]) -> bool:
        """Most of a page has no lineup: the scraper stopped seeing them (#81).

        A listing without a lineup is normal on the source (a festival announced
        early, a tribute night), one or two on a page of 25. Small batches prove
        nothing: a country's only listing may well be such a festival.
        """
        bare = sum(1 for c in concerts
                   if isinstance(c, dict) and not c.get('performers') and not c.get('matched_artists'))
        return len(concerts) >= MIN_PAGE_FOR_LINEUP_CHECK and bare * 2 > len(concerts)

    def _reject(self, index: int, concert_data: Any, reason: str, kind: str) -> None:
        record = concert_data if isinstance(concert_data, dict) else {}
        url = record.get('event_url')
        name = record.get('event_name')
        self.rejected.append({
            'index': index,
            'event_url': url[:MAX_REASON_LENGTH] if isinstance(url, str) else None,
            'event_name': name[:MAX_REASON_LENGTH] if isinstance(name, str) else None,
            'reason': reason[:MAX_REASON_LENGTH],
            'kind': kind,
        })

    def _mark_listed(self, concerts: List[Any]) -> None:
        """Every listing on this page is still on the source, whether its record gets
        written or not.

        A known listing that lost its lineup is skipped, and one bad field rejects a
        record: neither means the concert is gone (#92, lib/delisted.ts reads this).
        Not lastSeenAt: that says whose data is the newest and when a second listing
        takes over, so only a record that is written moves it. Committed on its own;
        if it fails the whole batch fails and is tried again.
        """
        now = self.observed_at or int(datetime.now(timezone.utc).timestamp())
        sids = {source_id_from_url(c.get('event_url')) for c in concerts
                if isinstance(c, dict) and isinstance(c.get('event_url'), str)} - {None}
        if sids:
            self.in_transaction(lambda: self.session.query(ConcertSource).filter(
                ConcertSource.sourceId.in_(sids),
                or_(ConcertSource.listedAt.is_(None), ConcertSource.listedAt < now),
            ).update({'listedAt': now}, synchronize_session=False))

    def _write_record(
        self,
        concert_data: Dict[str, Any],
        artist_playcounts: Dict[str, int],
        artist_playcounts_12month: Dict[str, int],
        recent_artists: Set[str],
        artist_mbids: Dict[str, str]
    ) -> Concert:
        """One valid record with everything it brings: city, concert, artists and links.

        The work of one transaction (run_in_transaction): it may run more than once.
        """
        # Get matched artists (primary artist for this concert)
        # In filter mode: matched_artists is set by parser
        # In no-filter mode: matched_artists may be missing, use all performers
        matched_artists = concert_data.get('matched_artists', [])
        all_performers = concert_data.get('performers', [])

        # If no matched_artists (no-filter mode), use all performers: the full lineup
        if not matched_artists:
            matched_artists = all_performers

        # (A record without performers was skipped or rejected above.)

        # Upsert concert
        # Note: Artist creation is handled in link_artists_to_concert() below
        concert = self.upsert_concert(concert_data)
        
        if concert:
            # Create ArtistConcert links for all matched artists
            # Also creates/updates UserArtist records for all matched artists.
            # Only the listing that owns the content does this: a repost or a
            # non-primary listing must not add its own lineup to the concert.
            if self.last_owns_content:
                self.link_artists_to_concert(
                    concert, 
                    matched_artists, 
                    artist_mbids,
                    artist_playcounts,
                    artist_playcounts_12month,
                    recent_artists,
                    full_lineup=not concert_data.get('matched_artists')
                )
            else:
                # Same show under another listing: link only matched artists that
                # are in the surviving lineup, never as primary. Names compared the
                # way the parser matches them (lower, stripped): a matched name
                # carries Last.fm's spelling, the lineup the source's.
                try:
                    lineup = {str(p).lower().strip()
                              for p in json.loads(concert.performers or '[]')}
                except ValueError:
                    lineup = set()
                in_lineup = [a for a in matched_artists if a.lower().strip() in lineup]
                self.link_artists_to_concert(
                    concert, in_lineup, artist_mbids, artist_playcounts,
                    artist_playcounts_12month, recent_artists, allow_primary=False
                )
            
            # If user_id is set, create UserConcert link
            if self.user_id:
                self.create_user_concert_link(concert)

        return concert

    def write_concerts(
        self,
        concerts: List[Dict[str, Any]],
        artist_playcounts: Optional[Dict[str, int]] = None,
        artist_playcounts_12month: Optional[Dict[str, int]] = None,
        recent_artists: Optional[Set[str]] = None,
        artist_mbids: Optional[Dict[str, str]] = None
    ) -> None:
        """Write multiple concerts to database

        Args:
            concerts: List of concert data from parser
            artist_playcounts: Dict of artist overall playcounts (optional, can be empty if Last.fm not used)
            artist_playcounts_12month: Dict of artist 12-month playcounts (optional, can be empty if Last.fm not used)
            recent_artists: Set of recent artists (optional, can be empty if Last.fm not used)
            artist_mbids: Dict of artist MusicBrainz IDs (can be from Last.fm, MusicBrainz, or database)

        Note:
            This method gracefully handles missing Last.fm data. If playcounts/recent artists
            are not provided, artists will still be created with default values (0 playcounts).
            MBIDs can come from any source (Last.fm, MusicBrainz, or existing database records).
        """
        artist_playcounts = artist_playcounts or {}
        artist_playcounts_12month = artist_playcounts_12month or {}
        recent_artists = recent_artists or set()
        artist_mbids = artist_mbids or {}

        # Log data availability for debugging
        if self.debug:
            has_playcounts = bool(artist_playcounts or artist_playcounts_12month)
            has_mbids = bool(artist_mbids)
            has_recent = bool(recent_artists)
            logger.debug(f"Writing {len(concerts)} concerts with metadata:")
            logger.debug(f"  - Playcounts available: {'Yes' if has_playcounts else 'No'}")
            logger.debug(f"  - MBIDs available: {'Yes' if has_mbids else 'No'}")
            logger.debug(f"  - Recent artists marked: {'Yes' if has_recent else 'No'}")
        
        self._mark_listed(concerts)

        lineups_missing = self.lineups_missing(concerts)
        if lineups_missing:
            logger.error(f"Most of these {len(concerts)} records have no lineup: is the page parser broken?")

        for index, concert_data in enumerate(concerts):
            problem = self.record_problem(concert_data)
            # _lineups_missing: rejected as part of such a page in an earlier try.
            if problem == NO_LINEUP and not lineups_missing and not concert_data.get('_lineups_missing'):
                # Not a problem to fix or retry: the next crawl brings the listing
                # again, with its lineup once the source has one.
                logger.info(f"Skipped record {index}, no lineup yet: "
                            f"{concert_data.get('event_name')} ({concert_data['event_url']})")
                self.stats['skipped_no_lineup'] += 1
                continue
            if problem:
                logger.warning(f"Rejected record {index}: {problem}")
                self._reject(index, concert_data, problem, 'invalid')
                continue
            try:
                self.normalizer.look_up(concert_data['city'], concert_data['country'])
                concert = self.in_transaction(lambda: self._write_record(
                    concert_data, artist_playcounts, artist_playcounts_12month, recent_artists, artist_mbids))
                self._report_outcome(concert)
                self.session.commit()  # nothing to write: it ends the read _report_outcome() began

            except Exception as e:
                # The DB driver's own message, not SQLAlchemy's wrapper with the SQL
                # statement and parameters: it is stored with the batch.
                cause = getattr(e, 'orig', None) or e
                reason = f"{type(cause).__name__}: {str(cause).splitlines()[0] if str(cause) else ''}"
                # With the traceback, except for a country nobody knows: that is the data.
                logger.error(f"Error writing concert {concert_data.get('event_name', 'Unknown')}: {reason}",
                             exc_info=not isinstance(cause, UnknownCountryError))
                self.session.rollback()
                self.stats['errors'] += 1
                # A country no ISO entry or alias knows won't resolve on a retry:
                # it waits as PARTIAL until the alias is added (#32).
                self._reject(index, concert_data, reason,
                             'invalid' if isinstance(cause, UnknownCountryError) else 'failed')
                continue

        self.session.commit()  # no record written: the caller's own read ends here

    def print_stats(self) -> None:
        """Print statistics about database operations"""
        logger.info("=" * 80)
        logger.info("DATABASE WRITE STATISTICS")
        logger.info("=" * 80)
        logger.info(f"Artists created: {self.stats['artists_created']}")
        logger.info(f"Artists updated: {self.stats['artists_updated']}")
        logger.info(f"Concerts created: {self.stats['concerts_created']}")
        logger.info(f"Concerts updated: {self.stats['concerts_updated']}")
        logger.info(f"Concerts renamed (new URL): {self.stats['concerts_renamed']}")
        logger.info(f"Concerts matched as reposts: {self.stats['concerts_matched_repost']}")
        logger.info(f"Artist-Concert links created: {self.stats['artist_concert_links_created']}")
        logger.info(f"Artist-Concert links skipped: {self.stats['artist_concert_links_skipped']}")
        logger.info(f"Artist-Concert links removed (left the lineup): {self.stats['artist_concert_links_removed']}")
        if self.user_id:
            logger.info(f"User-Artist links created: {self.stats['user_artists_created']}")
            logger.info(f"User-Artist links updated: {self.stats['user_artists_updated']}")
            logger.info(f"User-Concert links created: {self.stats['user_concerts_created']}")
        logger.info(f"Cities normalized: {self.stats['cities_normalized']}")
        if self.stats['errors'] > 0:
            logger.info(f"Errors: {self.stats['errors']}")
        logger.info("=" * 80)
