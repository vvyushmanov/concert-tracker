"""
SQLAlchemy database models for concert tracker
Matches Prisma schema for Next.js web app
"""

from sqlalchemy import Column, Integer, String, Boolean, ForeignKey, Text, Float, UniqueConstraint, Index, Enum
from sqlalchemy.ext.declarative import declarative_base
from sqlalchemy.orm import relationship, sessionmaker
from datetime import datetime, timezone
from typing import Optional

from database.config import get_engine

Base = declarative_base()


class TimestampMixin:
    """Mixin to add timestamp fields to models."""

    createdAt = Column(
        Integer,
        nullable=False,
        default=lambda: int(datetime.now(timezone.utc).timestamp())
    )
    updatedAt = Column(
        Integer,
        nullable=False,
        default=lambda: int(datetime.now(timezone.utc).timestamp()),
        onupdate=lambda: int(datetime.now(timezone.utc).timestamp())
    )


class Artist(TimestampMixin, Base):
    """Artist model - shared artist data (no user-specific fields)"""
    __tablename__ = 'Artist'
    
    id = Column(Integer, primary_key=True, autoincrement=True)
    name = Column(String(255), unique=True, nullable=False, index=True)
    mbid = Column(String(255), nullable=True)  # MusicBrainz ID
    # Where the MBID came from: 'musicbrainz' | 'lastfm'; null = set before #64.
    # 'rejected': it was a stranger's and was dropped (recheck_mbids.py).
    mbidSource = Column(String(20), nullable=True)
    # Unix ts of the last MBID lookup that found nothing; null = never checked.
    # Throttles re-querying MusicBrainz for artists it has no entry for.
    mbidCheckedAt = Column(Integer, nullable=True)
    imageUrl = Column(String(500), nullable=True)  # Artist image (services/artist_images.py)
    # Where the image came from: 'fanart' | 'spotify' | 'coverart'. Any but the first is a
    # fallback, replaced once a better source has an image.
    imageSource = Column(String(20), nullable=True)
    # Unix ts when every source better than the stored image (all of them without
    # one) last answered that it has nothing; null = ask them. Throttles asking
    # again for artists they have no image for (mirror of mbidCheckedAt).
    imageCheckedAt = Column(Integer, nullable=True)
    # The artist on Spotify (services/spotify_ids.py), who says so, and when MusicBrainz
    # last answered that it has no link.
    spotifyId = Column(String(22), nullable=True)
    spotifyIdSource = Column(String(12), nullable=True)
    spotifyCheckedAt = Column(Integer, nullable=True)

    # Relationship
    concerts = relationship('ArtistConcert', back_populates='artist', cascade='all, delete-orphan', passive_deletes=True)
    user_stats = relationship('UserArtist', back_populates='artist', passive_deletes='all')
    
    def __repr__(self):
        return f"<Artist(id={self.id}, name='{self.name}', mbid={self.mbid})>"


class Country(TimestampMixin, Base):
    """Country model - stores country metadata"""
    __tablename__ = 'Country'

    id = Column(Integer, primary_key=True, autoincrement=True)
    name = Column(String(100), unique=True, nullable=False, index=True)  # Full name: "Turkey", "France"
    code = Column(String(10), unique=True, nullable=False, index=True)  # ISO code: "tr", "fr"
    # The old `active` column is still in the table (DEFAULT true) until the last step of #70
    # drops it; nothing reads or writes it. Whose countries count is UserActiveCountry.

    normalized_cities = relationship('CityNormalized', back_populates='country', passive_deletes='all')
    user_active_countries = relationship('UserActiveCountry', back_populates='country', passive_deletes='all')

    def __repr__(self):
        return f"<Country(id={self.id}, name='{self.name}', code='{self.code}')>"


class CityNormalized(TimestampMixin, Base):
    """Normalized city model - stores unique normalized city names per country"""
    __tablename__ = 'CityNormalized'

    id = Column(Integer, primary_key=True, autoincrement=True)
    normalizedCity = Column(String(255), nullable=False, index=True)
    countryId = Column(Integer, ForeignKey('Country.id'), nullable=False, index=True)

    # Relationships
    country = relationship('Country', back_populates='normalized_cities')
    city_mappings = relationship('CityMapping', back_populates='city_normalized', passive_deletes='all')

    __table_args__ = (UniqueConstraint('normalizedCity', 'countryId'),)
    
    def __repr__(self):
        return f"<CityNormalized(id={self.id}, normalizedCity='{self.normalizedCity}', countryId={self.countryId})>"


class CityMapping(TimestampMixin, Base):
    """City mapping model for normalization

    Note: In MySQL, originalCity uses utf8mb4_bin collation (binary/accent-sensitive)
    to preserve diacritics. This ensures "Düsseldorf" and "Dusseldorf" are treated
    as distinct cities. See migration: prisma/migrations/fix_citymapping_collation.sql
    """
    __tablename__ = 'CityMapping'

    id = Column(Integer, primary_key=True, autoincrement=True)
    # Binary collation in MySQL to preserve diacritics (Düsseldorf ≠ Dusseldorf)
    originalCity = Column(String(255), nullable=False)
    countryId = Column(Integer, ForeignKey('Country.id'), nullable=False, index=True)
    cityNormalizedId = Column(Integer, ForeignKey('CityNormalized.id'), nullable=False, index=True)  # FK to CityNormalized
    latitude = Column(Float, nullable=True)
    longitude = Column(Float, nullable=True)
    # Unix ts of the last geocode attempt that found nothing (clean Nominatim "no
    # match" only — never a rate-limit miss, which stays retryable). Throttles
    # re-geocoding cities Nominatim can't resolve (mirror of mbid/imageCheckedAt).
    coordsCheckedAt = Column(Integer, nullable=True)
    source = Column(String(50), nullable=False)  # 'manual', 'geocoded', 'text_normalized'

    # Relationships
    city_normalized = relationship('CityNormalized', back_populates='city_mappings')
    concerts = relationship('Concert', back_populates='city_mapping', passive_deletes='all')

    __table_args__ = (UniqueConstraint('originalCity', 'countryId'),)
    
    def __repr__(self):
        normalized = self.city_normalized.normalizedCity if self.city_normalized else 'None'
        return f"<CityMapping('{self.originalCity}' -> '{normalized}', countryId={self.countryId})>"


class Concert(TimestampMixin, Base):
    """Concert model - matches Prisma Concert schema"""
    __tablename__ = 'Concert'

    id = Column(Integer, primary_key=True, autoincrement=True)
    eventName = Column(String(500), nullable=False)
    eventUrl = Column(String(500), nullable=False, unique=True, index=True)  # Unique constraint for upserts
    dateStart = Column(Integer, nullable=False, index=True)  # Unix timestamp
    dateEnd = Column(Integer, nullable=False)  # Unix timestamp
    venue = Column(String(500), nullable=False)
    cityMappingId = Column(Integer, ForeignKey('CityMapping.id'), nullable=False, index=True)  # FK to CityMapping
    countryId = Column(Integer, ForeignKey('Country.id'), nullable=False, index=True)
    postalCode = Column(String(20), nullable=True)
    performers = Column(Text, nullable=False)  # JSON array stored as text
    imageUrl = Column(String(500), nullable=True)
    organizer = Column(String(255), nullable=True)
    organizerUrl = Column(String(500), nullable=True)
    ticketLinks = Column(Text, nullable=False, default='[]')  # JSON array stored as text
    delistedAt = Column(Integer, nullable=True)  # Gone from the source since (#92); set by the web app

    # Relationships
    city_mapping = relationship('CityMapping', back_populates='concerts')
    artists = relationship('ArtistConcert', back_populates='concert', cascade='all, delete-orphan', passive_deletes=True)
    user_interactions = relationship('UserConcert', back_populates='concert', passive_deletes='all')
    sources = relationship('ConcertSource', back_populates='concert', cascade='all, delete-orphan', passive_deletes=True)
    
    def __repr__(self):
        return f"<Concert(id={self.id}, name='{self.eventName}', date={self.dateStart})>"


class ConcertSource(Base):
    """One listing on the source site, keyed by its own number (`cm:233624`).

    The number survives renames (only the URL slug changes), and a show the
    source posted twice has two listings for one concert (same_show.py). The writer looks
    a concert up by this first, then by eventUrl (#33). Mirrors prisma ConcertSource.
    """
    __tablename__ = 'ConcertSource'

    sourceId = Column(String(64), primary_key=True)
    concertId = Column(Integer, ForeignKey('Concert.id', ondelete='CASCADE'), nullable=False, index=True)
    eventUrl = Column(String(500), nullable=False)
    lastSeenAt = Column(Integer, nullable=False)
    listedAt = Column(Integer, nullable=True)  # last on a crawled page, written or not (#92)

    concert = relationship('Concert', back_populates='sources')


class ProviderCooldown(Base):
    """No call to this provider before nextAttemptAt (#64).

    Written when a job's breaker trips on repeated provider failures (429, 5xx,
    timeouts), read by every job before it calls the provider, so the pause
    holds across processes. Mirrors prisma ProviderCooldown.
    """
    __tablename__ = 'ProviderCooldown'

    provider = Column(String(32), primary_key=True)  # 'musicbrainz' | 'fanart' | 'spotify' | 'coverartarchive' | 'nominatim'
    nextAttemptAt = Column(Integer, nullable=False)
    reason = Column(String(255), nullable=False)
    updatedAt = Column(Integer, nullable=False)


class ConcertAlias(Base):
    """The id of a duplicate concert merged into another; old links still resolve (#33)."""
    __tablename__ = 'ConcertAlias'

    oldId = Column(Integer, primary_key=True, autoincrement=False)
    concertId = Column(Integer, ForeignKey('Concert.id', ondelete='CASCADE'), nullable=False, index=True)
    createdAt = Column(Integer, nullable=False)


class Setting(TimestampMixin, Base):
    """Setting model for configuration management"""
    __tablename__ = 'Setting'

    id = Column(Integer, primary_key=True, autoincrement=True)
    key = Column(String(100), unique=True, nullable=False, index=True)
    value = Column(Text, nullable=False)
    valueType = Column(String(20), nullable=False)  # 'string', 'int', 'bool', 'json'
    description = Column(Text, nullable=True)

    def __repr__(self):
        return f"<Setting(key='{self.key}', value='{self.value}', type='{self.valueType}')>"


class User(TimestampMixin, Base):
    """User model"""
    __tablename__ = 'User'

    id = Column(Integer, primary_key=True, autoincrement=True)
    username = Column(String(100), unique=True, nullable=False, index=True)
    hashedPassword = Column(String(255), nullable=False)
    role = Column(Enum('USER', 'ADMIN', name='Role'), nullable=False, default='USER', index=True)

    settings = relationship('UserSetting', back_populates='user', cascade='all, delete-orphan', passive_deletes=True)
    concerts = relationship('UserConcert', back_populates='user', cascade='all, delete-orphan', passive_deletes=True)
    artists = relationship('UserArtist', back_populates='user', cascade='all, delete-orphan', passive_deletes=True)
    activeCountries = relationship('UserActiveCountry', back_populates='user', cascade='all, delete-orphan', passive_deletes=True)
    auditLogs = relationship('SettingAuditLog', back_populates='user', cascade='all, delete-orphan', passive_deletes=True)


class UserSetting(TimestampMixin, Base):
    """Per-user settings"""
    __tablename__ = 'UserSetting'

    id = Column(Integer, primary_key=True, autoincrement=True)
    userId = Column(Integer, ForeignKey('User.id', ondelete='CASCADE'), nullable=False, index=True)
    key = Column(String(100), nullable=False)
    value = Column(Text, nullable=False)
    valueType = Column(String(20), nullable=False)

    user = relationship('User', back_populates='settings')

    __table_args__ = (
        UniqueConstraint('userId', 'key', name='uq_usersetting_user_key'),
    )


class UserConcert(TimestampMixin, Base):
    """User-specific concert interaction data"""
    __tablename__ = 'UserConcert'

    id = Column(Integer, primary_key=True, autoincrement=True)
    userId = Column(Integer, ForeignKey('User.id', ondelete='CASCADE'), nullable=False)
    concertId = Column(Integer, ForeignKey('Concert.id'), nullable=False)
    # Prisma enum ConcertStatus. The old `interested` column is still in the table
    # (DEFAULT false) until step 3 of #86 drops it; nothing reads or writes it.
    status = Column(Enum('NONE', 'INTERESTED', 'GOING', name='ConcertStatus'), nullable=False, default='NONE')
    notes = Column(Text, nullable=True)
    isPrivate = Column(Boolean, nullable=False, default=False)

    user = relationship('User', back_populates='concerts')
    concert = relationship('Concert', back_populates='user_interactions')

    __table_args__ = (
        UniqueConstraint('userId', 'concertId', name='uq_userconcert_user_concert'),
        Index('ix_userconcert_userId', 'userId'),
        Index('ix_userconcert_concertId', 'concertId'),
        Index('ix_userconcert_isPrivate', 'isPrivate'),
    )


class UserArtist(TimestampMixin, Base):
    """User-specific artist metrics"""
    __tablename__ = 'UserArtist'

    id = Column(Integer, primary_key=True, autoincrement=True)
    userId = Column(Integer, ForeignKey('User.id', ondelete='CASCADE'), nullable=False)
    artistId = Column(Integer, ForeignKey('Artist.id'), nullable=False)
    playcount = Column(Integer, nullable=False, default=0)
    playcount12month = Column(Integer, nullable=False, default=0)
    playcountAt = Column(Integer, nullable=True)  # Unix ts: when Last.fm was asked for the two above
    recent = Column(Boolean, nullable=False, default=False)
    favorite = Column(Boolean, nullable=False, default=False)  # The user's own choice: only the web app sets it (#15)

    user = relationship('User', back_populates='artists')
    artist = relationship('Artist', back_populates='user_stats')

    __table_args__ = (
        UniqueConstraint('userId', 'artistId', name='uq_userartist_user_artist'),
        Index('ix_userartist_userId', 'userId'),
        Index('ix_userartist_artistId', 'artistId'),
    )


class UserActiveCountry(TimestampMixin, Base):
    """Tracks which countries are active per user"""
    __tablename__ = 'UserActiveCountry'

    id = Column(Integer, primary_key=True, autoincrement=True)
    userId = Column(Integer, ForeignKey('User.id', ondelete='CASCADE'), nullable=False)
    countryId = Column(Integer, ForeignKey('Country.id'), nullable=False)

    user = relationship('User', back_populates='activeCountries')
    country = relationship('Country', back_populates='user_active_countries')

    __table_args__ = (
        UniqueConstraint('userId', 'countryId', name='uq_useractivecountry_user_country'),
        Index('ix_useractivecountry_userId', 'userId'),
        Index('ix_useractivecountry_countryId', 'countryId'),
    )


class SettingAuditLog(TimestampMixin, Base):
    """Audit trail for global setting changes"""
    __tablename__ = 'SettingAuditLog'

    id = Column(Integer, primary_key=True, autoincrement=True)
    userId = Column(Integer, ForeignKey('User.id', ondelete='CASCADE'), nullable=False, index=True)
    key = Column(String(100), nullable=False, index=True)
    oldValue = Column(Text, nullable=True)
    newValue = Column(Text, nullable=False)

    user = relationship('User', back_populates='auditLogs')


class ArtistConcert(TimestampMixin, Base):
    """Junction table for many-to-many Artist-Concert relationship"""
    __tablename__ = 'ArtistConcert'

    id = Column(Integer, primary_key=True, autoincrement=True)
    artistId = Column(Integer, ForeignKey('Artist.id', ondelete='CASCADE'), nullable=False)
    concertId = Column(Integer, ForeignKey('Concert.id', ondelete='CASCADE'), nullable=False)
    isPrimary = Column(Boolean, nullable=False, default=False)  # True for headliner/main artist

    artist = relationship('Artist', back_populates='concerts')
    concert = relationship('Concert', back_populates='artists')

    __table_args__ = (
        UniqueConstraint('artistId', 'concertId', name='uq_artistconcert_artist_concert'),
        Index('ix_ArtistConcert_artistId', 'artistId'),
        Index('ix_ArtistConcert_concertId', 'concertId'),
        Index('ix_ArtistConcert_isPrimary', 'isPrimary'),
    )

    def __repr__(self):
        return f"<ArtistConcert(artistId={self.artistId}, concertId={self.concertId}, isPrimary={self.isPrimary})>"



def create_tables(engine, tables=None) -> None:
    """Create what is missing in a scratch SQLite file (--db-path), and nothing in MariaDB.

    There only the migrations create tables. `prisma migrate deploy` refuses a database
    that already has some, and these models can't say everything the migrations do.
    """
    if engine.dialect.name == 'sqlite':
        Base.metadata.create_all(engine, tables=tables)


def create_database(db_path: str = None):
    """Connect, and create the tables of a scratch SQLite database

    Args:
        db_path: Path to SQLite database file (for SQLite) or None to use DB_TYPE-based configuration
    """
    engine = get_engine(db_path, echo=False)
    create_tables(engine)
    return engine


def get_session(db_path: Optional[str] = None):
    """Get a database session

    Args:
        db_path: Path to SQLite database file (for SQLite) or None to use DB_TYPE-based configuration

    Returns:
        SQLAlchemy session
    """
    engine = create_database(db_path)
    Session = sessionmaker(bind=engine)
    return Session()
