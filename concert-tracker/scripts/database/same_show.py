"""
When two listings are one show, and which of them to believe (#33, #89, #135).

The source posts a show again under a new number: once the venue is known, when the show
moves, or because somebody else adds it too. The old listing usually stays up beside the
new one, so its disappearance can't be waited for. And a band posts its own evening at a
festival, or two bands of one bill post it each. The writer asks this about a listing it
sees for the first time, merge_duplicates.py about stored concerts.

The web app has the same rules in lib/sameShow.ts: a change goes into both, and
tests/same-show-cases.json holds them together.
"""
import json
import re
from dataclasses import dataclass
from typing import Iterable, Optional

from unidecode import unidecode

_NO_VENUE = re.compile(r'(venue |location )?(t\.?b\.?[acd]\.?|to be (announced|confirmed|determined|defined))?')

# Two venues for one artist on one day: is it a move, or two shows? Whoever posts a tour
# posts all of it in one go, so listings with close numbers are two shows. A move is posted
# later. The source gives out 100 to 200 numbers a day: this is five to ten days.
POSTED_LATER = 1000
# The source still lists one of them and hasn't listed the other for this long.
GONE_SECONDS = 3 * 86400


def fold(text: Optional[str]) -> str:
    """A name without case, accents and extra spaces, as the database compares names."""
    return ' '.join(unidecode(text or '').casefold().split())


def no_venue(venue: Optional[str]) -> bool:
    """Is this no place: empty, TBD, TBC, "Venue TBA"?"""
    return _NO_VENUE.fullmatch(fold(venue)) is not None


def number_of(source_id: Optional[str]) -> Optional[int]:
    """233624 for "cm:233624"."""
    return int(source_id.split(':')[1]) if source_id else None


def lineup_of(performers: Optional[str]) -> tuple[str, ...]:
    """The folded names in a stored JSON list, headliner first."""
    try:
        return tuple(fold(str(p)) for p in json.loads(performers or '[]'))
    except ValueError:
        return ()


@dataclass(frozen=True)
class Show:
    """What a listing, or a stored concert, says about its show."""
    start: int
    end: int
    city_id: int                      # CityNormalized
    venue: str
    lineup: tuple[str, ...]           # folded, headliner first
    number: Optional[int]             # of the listing that says so; None: not from the numbered source
    numbers: frozenset[int]           # of all listings of a stored concert
    listed_at: Optional[int] = None   # when one of them was last on a crawled page

    @classmethod
    def of(cls, start: int, end: int, city_id: int, venue: Optional[str], performers: Optional[str],
           source_id: Optional[str], listings: Iterable[str] = (), listed_at: Optional[int] = None) -> 'Show':
        """From stored values: performers is the JSON text, source ids are 'cm:<number>'."""
        number = number_of(source_id)
        numbers = frozenset(n for n in (number, *map(number_of, listings)) if n is not None)
        return cls(start, end, city_id, venue or '', lineup_of(performers), number, numbers, listed_at)


def same_place(a: Show, b: Show) -> bool:
    """Can two listings of one artist's day in one city mean the same venue, or a move?"""
    if no_venue(a.venue) or no_venue(b.venue) or fold(a.venue) == fold(b.venue):
        return True
    if a.number is None or b.number is None:
        return False
    old, new = sorted((a, b), key=lambda s: s.number)
    longer_listed = new.listed_at - old.listed_at if old.listed_at and new.listed_at else 0
    if longer_listed <= -GONE_SECONDS:
        return False  # the later one was taken down again
    # Of all their listings: a repost of one of two shows doesn't make the other one old
    if min(abs(m - n) for m in a.numbers for n in b.numbers) >= POSTED_LATER:
        return True
    return longer_listed >= GONE_SECONDS and max(old.numbers) < min(new.numbers)


def part_of(part: Show, whole: Show) -> bool:
    """Two headliners, the same days, one city: does everybody of `part` play at `whole`? (#135)

    `whole` names the bill, so it must be right about the venue too: one that is unknown, or
    was announced before, next to a venue only `part` knows, stays another show. As one
    concert they would lose either the place or the rest of the bill.
    """
    if not part.lineup or not set(part.lineup) <= set(whole.lineup):
        return False
    if fold(part.venue) == fold(whole.venue) or (no_venue(part.venue) and no_venue(whole.venue)):
        return True
    if len(set(part.lineup)) == 1 and whole.start != whole.end:
        return False  # a weekend has room for two shows of one band, or for two festivals with it
    if no_venue(part.venue) or no_venue(whole.venue):
        return no_venue(part.venue)
    if part.number is None or whole.number is None:
        return False
    if part.listed_at and whole.listed_at and whole.listed_at - part.listed_at <= -GONE_SECONDS:
        return False  # as in same_place(): the later one was taken down again
    # Of `whole` only the listing with the bill counts (another one may name only the other
    # bands), of `part` all the others: the bill's may have been one of its own before
    return whole.number - max(part.numbers - {whole.number}) >= POSTED_LATER


def same_show(a: Show, b: Show) -> bool:
    """Same days, same city, and the same headliner at venues that don't say otherwise; or,
    under two headliners, one of them is a part of the other."""
    if not (a.lineup and b.lineup) or (a.start, a.end, a.city_id) != (b.start, b.end, b.city_id):
        return False
    return same_place(a, b) if a.lineup[0] == b.lineup[0] else part_of(a, b) or part_of(b, a)


def find_show(listing: Show, stored: list[Show]) -> Optional[int]:
    """Which of the stored shows this listing is another posting of (its index), or None.

    One with the same headliner comes before the evening of another band on the bill. Of
    those, the one at its own venue, then one where a venue is unknown. A move from one of
    two stored shows can't be told from a third show: None.
    """
    same = [i for i, s in enumerate(stored) if same_show(listing, s)]
    same = [i for i in same if stored[i].lineup[0] == listing.lineup[0]] or same
    for i in same:
        if fold(stored[i].venue) == fold(listing.venue):
            return i
    for i in same:
        if no_venue(stored[i].venue) or no_venue(listing.venue):
            return i
    return same[0] if len(same) == 1 else None


def knows_better(new: Show, stored: Show) -> bool:
    """Of two listings of one show: should the concert say what `new` says?

    The one that knows the venue does. At one venue, the one that names everybody the other
    names, and more; what says the same changes nothing. Else the later one, also when they
    name the same people under another headliner.
    """
    if no_venue(new.venue) != no_venue(stored.venue):
        return no_venue(stored.venue)
    if no_venue(new.venue) or fold(new.venue) == fold(stored.venue):
        if set(new.lineup) > set(stored.lineup):
            return True
        if set(new.lineup) < set(stored.lineup) or (set(new.lineup) == set(stored.lineup)
                                                    and new.lineup[0] == stored.lineup[0]):
            return False
    return new.number is not None and stored.number is not None and new.number > stored.number
