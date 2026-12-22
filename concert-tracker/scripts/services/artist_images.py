"""
Where an artist's image comes from, and the one way a job stores it (#69).

Sources, best first; every one is looked up by the artist's MBID, never by name,
so a namesake's picture can't be attached:

    fanart    fanart.tv: a photo of the artist (needs FANART_API_KEY)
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
a day, so a key added later takes effect by the next day.
"""

import time
from dataclasses import dataclass, field
from typing import Callable, List, Optional, Tuple

from sqlalchemy import update
from sqlalchemy.orm import Session

from database.models import Artist
from services.cover_art_service import CoverArtService
from services.fanart_service import FanartService
from services.musicbrainz_service import MusicBrainzService
from services.provider_guard import ProviderGuard
from services.provider_result import LookupResult, not_found, retryable

FANART = 'fanart'
COVERART = 'coverart'
RANKING = (FANART, COVERART)  # best first

RECHECK_SECONDS = 30 * 24 * 60 * 60   # 30 days between two rounds of "nothing"
RECHECK_UNCONFIGURED_SECONDS = 24 * 60 * 60  # a day, while a better source has no key


def is_fallback(source: Optional[str]) -> bool:
    """True for an image a better source may replace. NULL (stored before
    imageSource existed) counts as the best: those all came from fanart.tv."""
    return source in RANKING[1:]


@dataclass
class ImageSource:
    name: str
    label: str
    guards: Tuple[ProviderGuard, ...]           # the providers one lookup calls
    lookup: Callable[[str], LookupResult]       # by MBID; records on its guards


@dataclass
class ImageLookup:
    """What the sources said about one artist."""
    url: Optional[str] = None
    kind: str = ''
    source: Optional[str] = None
    failures: List[str] = field(default_factory=list)  # sources that gave no answer
    unconfigured: bool = False  # a better source was not asked: it has no key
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
        """True if the artist has an MBID and no image, or a fallback one, and a
        source that could give a (better) one hasn't said "nothing" within
        RECHECK_SECONDS. Without that, every run would ask again about thousands
        of obscure acts nobody has an image of."""
        if not artist.mbid:
            return False
        if artist.imageUrl:
            if not is_fallback(artist.imageSource):
                return False
            if not any(name in self._by_name for name in _better_than(artist.imageSource)):
                return False
        checked = artist.imageCheckedAt
        return checked is None or checked < now - RECHECK_SECONDS

    def find(self, mbid: str, current: Optional[str] = None, again: bool = False) -> ImageLookup:
        """The best image for an MBID. With ``current`` (the source of the image
        the artist has), only better sources are asked; ``again`` asks that
        source too."""
        names = RANKING if current is None else _better_than(current) + ((current,) if again else ())
        result = ImageLookup()
        for name in names:
            source = self._by_name.get(name)
            if source is None:
                result.unconfigured = True
                continue
            blocked = [g for g in source.guards if g.blocked()]
            if blocked:
                for guard in blocked:
                    guard.skip()
                result.failures.append(f'{source.label}: paused')
                continue
            answer = source.lookup(mbid)
            if answer.found:
                result.url, result.kind = answer.value
                result.source = source.name
                return result
            if answer.failed:
                result.failures.append(f'{source.label}: {answer.detail}')
        return result


def _better_than(source: str) -> Tuple[str, ...]:
    return RANKING[:RANKING.index(source)]


def fanart_source(service: FanartService, guard: ProviderGuard) -> ImageSource:
    def lookup(mbid: str) -> LookupResult:
        result = service.lookup_image(mbid)
        guard.record(result)
        return result
    return ImageSource(FANART, 'fanart.tv', (guard,), lookup)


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
    return ImageSource(COVERART, 'Cover Art Archive', (mb_guard, archive_guard), lookup)


def build_image_finder(session: Session, fanart: Optional[FanartService], musicbrainz: MusicBrainzService,
                       mb_guard: ProviderGuard) -> ImageFinder:
    """The configured sources. ``mb_guard`` is the run's own MusicBrainz guard:
    covers count against the same rate limit and cooldown as the MBID lookups."""
    sources = []
    if fanart:
        sources.append(fanart_source(fanart, ProviderGuard('fanart', session, label='fanart.tv')))
    sources.append(coverart_source(
        musicbrainz, mb_guard, CoverArtService(),
        ProviderGuard('coverartarchive', session, label='Cover Art Archive')))
    return ImageFinder(sources)


def refresh_artist_image(session: Session, artist: Artist, finder: ImageFinder,
                         force: bool = False) -> ImageLookup:
    """Look the artist's image up and store what came of it; the caller commits.

    ``force`` also asks the source of the image the artist has already. Commits
    once before asking, to end the read transaction: MariaDB refuses an UPDATE
    of a row that changed after the transaction's snapshot (error 1020), and the
    providers may take many seconds.
    """
    artist_id, mbid, had_url, had_source = artist.id, artist.mbid, artist.imageUrl, artist.imageSource
    session.commit()
    current = (had_source if had_source in RANKING else FANART) if had_url else None
    lookup = finder.find(mbid, current=current, again=force)
    now = int(time.time())

    if lookup.found:
        settled = is_fallback(lookup.source) and lookup.complete and not lookup.unconfigured
        values = {'imageUrl': lookup.url, 'imageSource': lookup.source, 'updatedAt': now,
                  'imageCheckedAt': now if settled else None}
    elif lookup.complete and (current is None or is_fallback(current)):
        # Without a better source's key the stamp is dated so that it runs out in a day.
        early = RECHECK_SECONDS - RECHECK_UNCONFIGURED_SECONDS if lookup.unconfigured else 0
        values = {'imageCheckedAt': now - early}
    else:
        return lookup
    # Only if neither the MBID nor the image changed since we read them: another
    # job may have replaced either while the providers were answering.
    lookup.stored = session.execute(
        update(Artist)
        .where(Artist.id == artist_id, Artist.mbid == mbid,
               Artist.imageUrl.is_(None) if had_url is None else Artist.imageUrl == had_url)
        .values(**values)
        .execution_options(synchronize_session=False)
    ).rowcount == 1
    return lookup
