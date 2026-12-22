"""
When two listings are one show, and which of them to believe (#33, #89).

The source posts a show again under a new number: once the venue is known, when the show
moves, or because somebody else adds it too. The old listing usually stays up beside the
new one, so its disappearance can't be waited for. The writer asks this about a listing it
sees for the first time, merge_duplicates.py and data_sanity_report.py about stored concerts.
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
        try:
            lineup = tuple(fold(str(p)) for p in json.loads(performers or '[]'))
        except ValueError:
            lineup = ()
        number = number_of(source_id)
        numbers = frozenset(n for n in (number, *map(number_of, listings)) if n is not None)
        return cls(start, end, city_id, venue or '', lineup, number, numbers, listed_at)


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


def _same_bill(a: Show, b: Show) -> bool:
    return (bool(a.lineup and b.lineup) and a.lineup[0] == b.lineup[0]
            and (a.start, a.end, a.city_id) == (b.start, b.end, b.city_id))


def same_show(a: Show, b: Show) -> bool:
    """Same days, same city, same headliner, and venues that don't say otherwise."""
    return _same_bill(a, b) and same_place(a, b)


def moved_to(new: Show, stored: Show) -> bool:
    """Does a listing of the stored show, posted weeks after the one the show follows, name another venue?"""
    return (_same_bill(new, stored) and not no_venue(new.venue) and not no_venue(stored.venue)
            and fold(new.venue) != fold(stored.venue)
            and None not in (new.number, stored.number) and new.number - stored.number >= POSTED_LATER)


def find_show(listing: Show, stored: list[Show]) -> Optional[int]:
    """Which of the stored shows this listing is another posting of (its index), or None.

    The one at its own venue comes first, then one where a venue is unknown. A move from
    one of two stored shows can't be told from a third show: None.
    """
    same = [i for i, s in enumerate(stored) if same_show(listing, s)]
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
    names, and more; what says the same changes nothing. Else the later one.
    """
    if no_venue(new.venue) != no_venue(stored.venue):
        return no_venue(stored.venue)
    if no_venue(new.venue) or fold(new.venue) == fold(stored.venue):
        if set(new.lineup) <= set(stored.lineup):
            return False
        if set(new.lineup) > set(stored.lineup):
            return True
    return new.number is not None and stored.number is not None and new.number > stored.number
