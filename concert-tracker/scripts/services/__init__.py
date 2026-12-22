"""
External service integrations

Provides API clients for Last.fm, Fanart.tv, and HTTP requests.
"""

from services.http_client import HTTPClient
from services.lastfm_service import LastFMService
from services.fanart_service import FanartService
from services.musicbrainz_service import MusicBrainzService
from services.metadata_service import ArtistMetadataService

__all__ = [
    'HTTPClient',
    'LastFMService',
    'FanartService',
    'MusicBrainzService',
    'ArtistMetadataService',
]
