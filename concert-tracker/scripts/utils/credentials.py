"""
Credential loading utilities for user-specific and global configuration

Provides centralized credential loading with validation.

Configuration Hierarchy:
========================

Per-User Settings (UserSetting table):
- LASTFM_USER: ALWAYS user-specific, NEVER global
- MIN_PLAYCOUNT: ONLY user-specific
- LASTFM_API_KEY: Can be user-specific (overrides global if set)

Global Settings (Setting table):
- FANART_API_KEY: ALWAYS global (shared resource)
- LASTFM_API_KEY: Can be global (fallback if user doesn't have their own)

Usage:
======

User-specific mode:
    credentials, validation = load_credentials(user_id=1)
    # credentials.lastfm_user comes from UserSetting
    # credentials.min_playcount comes from UserSetting
    # credentials.lastfm_api_key from UserSetting or global fallback
    # credentials.fanart_api_key always from global Setting

Global mode (all artists):
    credentials, validation = load_credentials()  # No user_id
    # All credentials come from global Setting table
"""

from typing import Dict, Optional, Tuple
from dataclasses import dataclass

from config import ConfigManager, load_user_config
from utils.validation import ValidationResult, ValidationStatus


@dataclass
class UserCredentials:
    """Container for user-specific credentials and configuration"""
    user_id: Optional[int]
    username: Optional[str]
    lastfm_api_key: Optional[str]
    lastfm_user: Optional[str]
    fanart_api_key: Optional[str]
    min_playcount: int
    settings: Dict[str, str]
    spotify_app: Optional[Tuple[str, str]] = None  # client ID and secret, always the global ones

    def has_lastfm(self) -> bool:
        """Check if Last.fm credentials are configured"""
        return bool(self.lastfm_api_key and self.lastfm_user)

    def has_fanart(self) -> bool:
        """Check if Fanart.tv API key is configured"""
        return bool(self.fanart_api_key)


def _spotify_app(config: ConfigManager) -> Optional[Tuple[str, str]]:
    """This server's app at Spotify, if it has one: the web app connects users with it, too."""
    client_id, secret = ((config.get(key) or '').strip() for key in ('SPOTIFY_CLIENT_ID', 'SPOTIFY_CLIENT_SECRET'))
    return (client_id, secret) if client_id and secret else None


def load_credentials(
    user_id: Optional[int] = None,
    db_path: Optional[str] = None,
    require_lastfm: bool = False
) -> Tuple[UserCredentials, ValidationResult]:
    """
    Load credentials with validation - supports both user-specific and global modes

    This function centralizes credential loading logic used across scripts.
    - With user_id: Loads per-user credentials from UserSetting table
      Use for: a user's Last.fm sync and playcounts
    - Without user_id: Loads global credentials from Setting table
      Use for: the metadata of all artists

    Args:
        user_id: User ID (optional - if None, uses global mode)
        db_path: Database path (for SQLite)
        require_lastfm: If True, return error if Last.fm not configured

    Returns:
        Tuple of (UserCredentials, ValidationResult)
        - UserCredentials: Loaded credentials (may be incomplete)
        - ValidationResult: Validation status (ERROR or VALID)

    Example (user-specific mode):
        credentials, validation = load_credentials(user_id=1, db_path="data/db.sqlite")
        if validation.is_error():
            validation.log(logger)  # Logs at ERROR level
            return 1
        validation.log(logger)  # Logs at INFO level

    Example (global mode):
        credentials, validation = load_credentials(db_path="data/db.sqlite")
        validation.log(logger)  # Automatically uses appropriate log level
        # Returns global configuration for admin/maintenance tasks
    """

    # Global mode - no user_id provided
    if user_id is None:
        config = ConfigManager()

        credentials = UserCredentials(
            user_id=None,
            username=None,
            lastfm_api_key=config.get('LASTFM_API_KEY'),
            lastfm_user=None,
            fanart_api_key=config.get('FANART_API_KEY'),
            min_playcount=0,  # Not applicable in global mode (no user filtering)
            settings={},
            spotify_app=_spotify_app(config),
        )

        # Validation
        validation_messages = []
        has_errors = False

        # Check Last.fm if required
        if require_lastfm and not credentials.has_lastfm():
            validation_messages.append("Last.fm credentials required but not configured")
            has_errors = True

        if has_errors:
            return credentials, ValidationResult(
                status=ValidationStatus.ERROR,
                message="\n".join(validation_messages),
                suggestions=[
                    "Configure global settings in the Setting table",
                    "Or use --user-id for per-user configuration"
                ]
            )

        # Success - global mode
        return credentials, ValidationResult(
            status=ValidationStatus.VALID,
            message="Using global configuration (all artists)"
        )

    # User-specific mode - load user configuration
    try:
        user_config_data = load_user_config(user_id, db_path)
        user = user_config_data['user']
        user_settings = user_config_data['settings']

        # Extract user-specific credentials
        # LASTFM_USER: ALWAYS user-specific (NEVER global)
        lastfm_user = user_settings.get('LASTFM_USER')

        # MIN_PLAYCOUNT: ONLY user-specific
        min_playcount = int(user_settings.get('MIN_PLAYCOUNT', '1'))

        # Get global config for fallback
        config = ConfigManager()

        # LASTFM_API_KEY: User-specific if set, otherwise fall back to global
        lastfm_api_key = user_settings.get('LASTFM_API_KEY')
        if not lastfm_api_key:
            lastfm_api_key = config.get('LASTFM_API_KEY')

        # FANART_API_KEY: ALWAYS global (shared resource)
        fanart_api_key = config.get('FANART_API_KEY')

        credentials = UserCredentials(
            user_id=user_id,
            username=user.username,
            lastfm_api_key=lastfm_api_key,
            lastfm_user=lastfm_user,
            fanart_api_key=fanart_api_key,
            min_playcount=min_playcount,
            settings=user_settings,
            spotify_app=_spotify_app(config),
        )

        # Validation
        validation_messages = []
        has_errors = False

        # Check Last.fm if required
        if require_lastfm and not credentials.has_lastfm():
            validation_messages.append("Last.fm credentials required but not configured")
            has_errors = True

        if has_errors:
            return credentials, ValidationResult(
                status=ValidationStatus.ERROR,
                message="\n".join(validation_messages),
                suggestions=[
                    "Configure user settings in the Settings page",
                    "Ensure Last.fm API key and username are set"
                ]
            )

        # Success - return credentials with valid status
        return credentials, ValidationResult(
            status=ValidationStatus.VALID,
            message=f"User credentials loaded: {user.username} (ID: {user_id})"
        )

    except ValueError as e:
        # User not found or database error
        return None, ValidationResult(
            status=ValidationStatus.ERROR,
            message=str(e),
            suggestions=[
                f"Ensure user ID {user_id} exists in database",
                "Check database path and connection"
            ]
        )
