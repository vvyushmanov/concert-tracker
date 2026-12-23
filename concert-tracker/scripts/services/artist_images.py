"""
Where an artist's image comes from, and the one way a job stores it (#69).

Sources, best first; every one is looked up by the artist's MBID or their ID on
Spotify, never by name, so a namesake's picture can't be attached:

    fanart    fanart.tv: a photo of the artist (needs FANART_API_KEY)
    spotify   Spotify: a photo of the artist (#181; needs the app's own key there)
    coverart  the front cover of one of their releases: MusicBrainz lists the
              releases, the Cover Art Archive has the picture (no key)

``Artist.imageSource`` records which one it was. An image from any source but
the best is a fallback: the better sources are asked again after the recheck
window and replace it when they have something.

``Artist.imageCheckedAt`` is when every source better than the stored image (all
of them, for an artist without one) last answered "nothing". It is written only
if each of them really answered (#64): a source that failed or was paused
leaves it empty, so the next run asks again. A source without a key has not
answered either: an artist nobody else has an image of is then asked about once
a day, so a key added later takes effect by the next day. Spotify is the exception: most
servers have no key for it, and saving one empties the stamps (lib/spotify/job.ts).
"""

import functools
import string
import time
from dataclasses import dataclass, field
from typing import Callable, Dict, List, NamedTuple, Optional, Tuple

from sqlalchemy import update
from sqlalchemy.orm import Session

from database.models import Artist, Setting
from services.cover_art_service import CoverArtService
from services.fanart_service import FanartService
from services.musicbrainz_service import MusicBrainzService
from services.provider_guard import ProviderGuard
from services.provider_result import LookupResult, found, not_found, retryable
from services.spotify_service import SpotifyService

FANART = 'fanart'
SPOTIFY = 'spotify'
COVERART = 'coverart'
RANKING = (FANART, SPOTIFY, COVERART)  # best first

RECHECK_SECONDS = 30 * 24 * 60 * 60   # 30 days between two rounds of "nothing"
RECHECK_UNCONFIGURED_SECONDS = 24 * 60 * 60  # a day, while a better source has no key


def is_fallback(source: Optional[str]) -> bool:
    """True for an image a better source may replace. NULL (stored before
    imageSource existed) counts as the best: those all came from fanart.tv."""
    return source in RANKING[1:]


class Ids(NamedTuple):
    """Who an artist is, for the sources."""
    mbid: Optional[str]
    spotify: Optional[str]


_BASE62 = string.digits + string.ascii_lowercase + string.ascii_uppercase


def is_spotify_id(text: Optional[str]) -> bool:
    """128 bits as 22 digits. Spotify refuses a whole request for one that is more."""
    if not text or len(text) != 22 or not all(c in _BASE62 for c in text):
        return False
    return functools.reduce(lambda n, c: n * 62 + _BASE62.index(c), text, 0) < 2 ** 128


def ids_of(artist: Artist) -> Ids:
    return Ids(artist.mbid or None, artist.spotifyId if is_spotify_id(artist.spotifyId) else None)


@dataclass
class ImageSource:
    name: str
    label: str
    guards: Tuple[ProviderGuard, ...]           # the providers one lookup calls
    key: str                                    # which of the Ids it asks by; without it, it has nothing
    lookup: Callable[[str], LookupResult]       # by that ID; records on its guards
    expect: Callable[[List[str]], None] = lambda ids: None  # whom this run will ask about

    def knows(self, ids: Ids) -> bool:
        return getattr(ids, self.key) is not None


@dataclass
class ImageLookup:
    """What the sources said about one artist."""
    url: Optional[str] = None
    kind: str = ''
    source: Optional[str] = None
    failures: List[str] = field(default_factory=list)  # sources that gave no answer
    unconfigured: bool = False  # a better source was not asked: it has no key
    without_spotify: bool = False  # Spotify was not asked about an artist it knows, for the same reason
    gone: bool = False  # the source of the stored image doesn't have it any more
    stored: bool = False

    @property
    def found(self) -> bool:
        return self.url is not None

    @property
    def complete(self) -> bool:
        """No source that was asked failed: those before this result answered "nothing"."""
        return not self.failures


class ImageFinder:
    """Asks the configured sources in order until one has an image."""

    def __init__(self, sources: List[ImageSource]):
        self._by_name = {s.name: s for s in sources}
        self.sources = [self._by_name[name] for name in RANKING if name in self._by_name]

    @property
    def guards(self) -> List[ProviderGuard]:
        return list(dict.fromkeys(g for s in self.sources for g in s.guards))

    @property
    def names(self) -> str:
        return ', '.join(s.label for s in self.sources)

    def all_blocked(self) -> bool:
        return all(any(g.blocked() for g in s.guards) for s in self.sources)

    def skip(self, n: int) -> None:
        """Count ``n`` artists not looked up because every source is blocked."""
        for guard in self.guards:
            if guard.blocked():
                guard.skip(n)

    def needs_lookup(self, artist: Artist, now: int) -> bool:
        """True if the artist has no image, or a fallback one, and a source that
        could give a (better) one hasn't said "nothing" within RECHECK_SECONDS.
        Without that, every run would ask again about thousands of obscure acts
        nobody has an image of."""
        ids = ids_of(artist)
        names = [s.name for s in self.sources if s.knows(ids)]
        if artist.imageUrl:
            if not is_fallback(artist.imageSource):
                return False
            names = [name for name in names if name in _worth_asking(artist.imageSource)]
        if not names:
            return False
        checked = artist.imageCheckedAt
        return checked is None or checked < now - RECHECK_SECONDS

    def expect(self, artists: List[Artist]) -> None:
        """This run will look these up: a source that can asks about many at once."""
        for source in self.sources:
            source.expect([getattr(ids, source.key) for ids in map(ids_of, artists) if source.knows(ids)])

    def find(self, ids: Ids, current: Optional[str] = None, again: bool = False) -> ImageLookup:
        """The best image for an artist. With ``current`` (the source of the image
        the artist has), only better sources are asked; ``again`` asks that
        source too."""
        if current is None:
            names = list(RANKING)
        else:
            names = [*_better_than(current), current] if again else [*_worth_asking(current)]
        result = ImageLookup()
        for name in names:
            source = self._by_name.get(name)
            if source is None:
                if name != SPOTIFY:
                    result.unconfigured = True
                elif ids.spotify:
                    result.without_spotify = True
                continue
            if not source.knows(ids):
                continue
            blocked = [g for g in source.guards if g.blocked()]
            if blocked:
                for guard in blocked:
                    guard.skip()
                result.failures.append(f'{source.label}: paused')
                continue
            answer = source.lookup(getattr(ids, source.key))
            if answer.found:
                result.url, result.kind = answer.value
                result.source = source.name
                return result
            if answer.failed:
                result.failures.append(f'{source.label}: {answer.detail}')
            elif name == current == SPOTIFY:
                # The photo was taken down, so its address is dead or will be: what else is there?
                result.gone = True
                names.extend(RANKING[RANKING.index(SPOTIFY) + 1:])
        return result


def _better_than(source: str) -> Tuple[str, ...]:
    return RANKING[:RANKING.index(source)]


def _worth_asking(source: str) -> Tuple[str, ...]:
    """The better sources. Spotify itself too: a photo that was replaced there may be gone."""
    return _better_than(source) + ((SPOTIFY,) if source == SPOTIFY else ())


def fanart_source(service: FanartService, guard: ProviderGuard) -> ImageSource:
    def lookup(mbid: str) -> LookupResult:
        result = service.lookup_image(mbid)
        guard.record(result)
        return result
    return ImageSource(FANART, 'fanart.tv', (guard,), 'mbid', lookup)


def spotify_source(service: SpotifyService, guard: ProviderGuard) -> ImageSource:
    photos: Dict[str, Optional[str]] = {}  # answered in this run; None: there is none
    waiting: List[str] = []

    def lookup(spotify_id: str) -> LookupResult:
        if spotify_id not in photos:
            size = service.IDS_PER_REQUEST
            batch = list(dict.fromkeys([spotify_id, *(i for i in waiting if i not in photos)]))[:size]
            result = service.photos(batch)
            guard.record(result)
            if not result.found:
                return result
            photos.update((i, result.value.get(i)) for i in batch)
        url = photos[spotify_id]
        return found((url, 'photo')) if url else not_found('no photo')
    return ImageSource(SPOTIFY, 'Spotify', (guard,), 'spotify', lookup, waiting.extend)


def coverart_source(musicbrainz: MusicBrainzService, mb_guard: ProviderGuard,
                    archive: CoverArtService, archive_guard: ProviderGuard) -> ImageSource:
    def lookup(mbid: str) -> LookupResult:
        releases = musicbrainz.lookup_cover_releases(mbid)
        mb_guard.record(releases)
        if not releases.found:
            return releases
        for release_id in releases.value:
            if archive_guard.blocked():
                return retryable('Cover Art Archive paused')
            result = archive.lookup_front(release_id)
            archive_guard.record(result)
            if not result.not_found:
                return result
        return not_found(f'no front cover in {len(releases.value)} release(s) that should have one')
    return ImageSource(COVERART, 'Cover Art Archive', (mb_guard, archive_guard), 'mbid', lookup)


def build_image_finder(session: Session, fanart: Optional[FanartService], musicbrainz: MusicBrainzService,
                       mb_guard: ProviderGuard, spotify: Optional[SpotifyService] = None) -> ImageFinder:
    """The configured sources. ``mb_guard`` is the run's own MusicBrainz guard:
    covers count against the same rate limit and cooldown as the MBID lookups."""
    sources = []
    if fanart:
        sources.append(fanart_source(fanart, ProviderGuard('fanart', session, label='fanart.tv')))
    if spotify:
        sources.append(spotify_source(spotify, ProviderGuard('spotify', session, label='Spotify')))
    sources.append(coverart_source(
        musicbrainz, mb_guard, CoverArtService(),
        ProviderGuard('coverartarchive', session, label='Cover Art Archive')))
    return ImageFinder(sources)


def _has_spotify_key(session: Session) -> bool:
    """Both halves of it, as a run needs them. Leaves no snapshot behind: an UPDATE follows."""
    values = session.query(Setting.value).filter(Setting.key.in_(('SPOTIFY_CLIENT_ID', 'SPOTIFY_CLIENT_SECRET'))).all()
    session.commit()
    return sum(1 for value, in values if (value or '').strip()) == 2


def refresh_artist_image(session: Session, artist: Artist, finder: ImageFinder,
                         force: bool = False) -> ImageLookup:
    """Look the artist's image up and store what came of it; the caller commits.

    ``force`` also asks the source of the image the artist has already. Commits
    once before asking, to end the read transaction: MariaDB refuses an UPDATE
    of a row that changed after the transaction's snapshot (error 1020), and the
    providers may take many seconds.
    """
    artist_id, ids, had_url, had_source = artist.id, ids_of(artist), artist.imageUrl, artist.imageSource
    had = {column: getattr(artist, column.key) for column in (Artist.mbid, Artist.spotifyId, Artist.imageUrl)}
    session.commit()
    current = (had_source if had_source in RANKING else FANART) if had_url else None
    lookup = finder.find(ids, current=current, again=force)
    now = int(time.time())

    if lookup.found:
        # A better source without a key is asked as soon as it has one; Spotify's photo can wait for that.
        settled = (is_fallback(lookup.source) and lookup.complete
                   and (lookup.source == SPOTIFY or not lookup.unconfigured))
        values = {'imageUrl': lookup.url, 'imageSource': lookup.source, 'updatedAt': now,
                  'imageCheckedAt': now if settled else None}
    elif lookup.complete and (current is None or is_fallback(current)):
        # Without a better source's key the stamp is dated so that it runs out in a day.
        early = RECHECK_SECONDS - RECHECK_UNCONFIGURED_SECONDS if lookup.unconfigured else 0
        values = {'imageCheckedAt': now - early}
        if lookup.gone:
            values |= {'imageUrl': None, 'imageSource': None, 'updatedAt': now}
    else:
        return lookup
    if lookup.without_spotify and _has_spotify_key(session):
        values['imageCheckedAt'] = None  # saved while this run was at work: the next one has it
    # Only if neither the IDs nor the image changed since we read them: another
    # job may have replaced either while the providers were answering.
    lookup.stored = session.execute(
        update(Artist)
        .where(Artist.id == artist_id, *(column.is_(None) if value is None else column == value for column, value in had.items()))
        .values(**values)
        .execution_options(synchronize_session=False)
    ).rowcount == 1
    return lookup
