"""
The one way a script gives an artist the MBID that Last.fm has for it (#64).
Those from MusicBrainz: lib/metadata/mbids.ts.

- Fill-only: an MBID is set on an artist that has none. A different one does not
  replace it — a provider's guess must not overwrite a stored identity (and the
  image that belongs to it). Conflicts are logged.
- Atomic: a conditional UPDATE (`WHERE id = ? AND mbid IS NULL`), so two jobs
  can't both set one, and a job's stale view can't overwrite another's.
- Records where it came from (Artist.mbidSource) and clears the MusicBrainz
  "checked, nothing" stamp, which no longer applies.
- An artist whose MBID was dropped as somebody else's (SOURCE_REJECTED, #78)
  takes only one from MusicBrainz: Last.fm would give the same wrong one back.
"""

from datetime import datetime, timezone
from typing import Optional

from sqlalchemy import and_, or_, update
from sqlalchemy.orm.attributes import set_committed_value

from database.models import Artist
from utils import get_logger
from utils.validation import is_musicbrainz_id

logger = get_logger(__name__)

SOURCE_LASTFM = 'lastfm'
SOURCE_REJECTED = 'rejected'  # no MBID: the stored one was a stranger's


def clean_mbid(mbid: Optional[str]) -> Optional[str]:
    mbid = (mbid or '').strip().lower()
    return mbid if is_musicbrainz_id(mbid) else None


def set_artist_mbid(session, artist: Artist, mbid: Optional[str]) -> bool:
    """Give ``artist`` this MBID if it has none; True if it was set. Does not commit."""
    mbid = clean_mbid(mbid)
    if not mbid:
        return False
    if artist.mbid:
        if artist.mbid != mbid:
            logger.info(f"Last.fm gives {artist.name} MBID {mbid}; keeping {artist.mbid} "
                        f"({artist.mbidSource or 'source unknown'})")
        return False
    empty = and_(or_(Artist.mbid.is_(None), Artist.mbid == ''),
                 or_(Artist.mbidSource.is_(None), Artist.mbidSource != SOURCE_REJECTED),
                 # Last.fm knows names only; whom a user took from Spotify (#179) is known by an ID
                 or_(Artist.spotifyIdSource.is_(None), Artist.spotifyIdSource != 'user'))
    now = int(datetime.now(timezone.utc).timestamp())
    values = {'mbid': mbid, 'mbidSource': SOURCE_LASTFM, 'mbidCheckedAt': None,
              'spotifyCheckedAt': None, 'imageCheckedAt': None, 'updatedAt': now}
    result = session.execute(
        update(Artist)
        .where(Artist.id == artist.id, empty)
        .values(**values)
        .execution_options(synchronize_session=False)
    )
    if result.rowcount != 1:
        return False  # another job set one meanwhile, or Last.fm's was rejected before
    for key, value in values.items():
        set_committed_value(artist, key, value)
    return True
