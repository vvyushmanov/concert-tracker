"""
A user's Last.fm settings, checked (docs/CONFIGURATION_HIERARCHY.md: which setting is whose).

LASTFM_USER and MIN_PLAYCOUNT are always the user's own; LASTFM_API_KEY is theirs if they
have one, else the global one.
"""

from typing import Dict, Optional, Tuple
from dataclasses import dataclass

from config import ConfigManager, load_user_config
from utils.validation import ValidationResult, ValidationStatus


@dataclass
class UserCredentials:
    """Container for user-specific credentials and configuration"""
    user_id: int
    username: str
    lastfm_api_key: Optional[str]
    lastfm_user: Optional[str]
    min_playcount: int
    settings: Dict[str, str]

    def has_lastfm(self) -> bool:
        """Check if Last.fm credentials are configured"""
        return bool(self.lastfm_api_key and self.lastfm_user)


def load_credentials(
    user_id: int,
    db_path: Optional[str] = None,
    require_lastfm: bool = False
) -> Tuple[UserCredentials, ValidationResult]:
    """
    Load a user's credentials with validation

    Args:
        user_id: User ID
        db_path: Database path (for SQLite)
        require_lastfm: If True, return error if Last.fm not configured

    Returns:
        Tuple of (UserCredentials, ValidationResult)
        - UserCredentials: Loaded credentials (may be incomplete)
        - ValidationResult: Validation status (ERROR or VALID)

    Example:
        credentials, validation = load_credentials(user_id=1)
        if validation.is_error():
            validation.log(logger)  # Logs at ERROR level
            return 1
        validation.log(logger)  # Logs at INFO level
    """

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

        credentials = UserCredentials(
            user_id=user_id,
            username=user.username,
            lastfm_api_key=lastfm_api_key,
            lastfm_user=lastfm_user,
            min_playcount=min_playcount,
            settings=user_settings,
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
