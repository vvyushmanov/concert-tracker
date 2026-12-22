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
from typing import Optional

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


@dataclass(frozen=True)
class Show:
    """What a listing, or a stored concert, says about its show."""
    start: int
    end: int
    city_id: int                      # CityNormalized
    venue: str
    lineup: tuple[str, ...]           # folded, headliner first
    number: Optional[int]             # of the listing; None: not from the numbered source
    listed_at: Optional[int] = None   # last on a crawled page

    @classmethod
    def of(cls, start: int, end: int, city_id: int, venue: Optional[str], performers: Optional[str],
           source_id: Optional[str], listed_at: Optional[int] = None) -> 'Show':
        """From stored values: performers is the JSON text, source_id is 'cm:<number>'."""
        try:
            lineup = tuple(fold(str(p)) for p in json.loads(performers or '[]'))
        except ValueError:
            lineup = ()
        return cls(start, end, city_id, venue or '', lineup, int(source_id.split(':')[1]) if source_id else None, listed_at)


def same_place(a: Show, b: Show) -> bool:
    """Can two listings of one artist's day in one city mean the same venue, or a move?"""
    if no_venue(a.venue) or no_venue(b.venue) or fold(a.venue) == fold(b.venue):
        return True
    if a.number is None or b.number is None:
        return False
    old, new = sorted((a, b), key=lambda s: s.number)
    if new.number - old.number >= POSTED_LATER:
        return True
    return bool(old.listed_at and new.listed_at) and new.listed_at - old.listed_at >= GONE_SECONDS


def same_show(a: Show, b: Show) -> bool:
    """Same days, same city, same headliner, and venues that don't say otherwise."""
    return (bool(a.lineup and b.lineup) and a.lineup[0] == b.lineup[0]
            and (a.start, a.end, a.city_id) == (b.start, b.end, b.city_id) and same_place(a, b))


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
