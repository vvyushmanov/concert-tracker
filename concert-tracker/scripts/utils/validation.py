"""
Validation results with messages and suggestions, and the check of a MusicBrainz id
"""

import re
from typing import Optional
from enum import Enum
import logging


class ValidationStatus(Enum):
    """Validation result status"""
    VALID = "valid"
    WARNING = "warning"
    ERROR = "error"


class ValidationResult:
    """Result of a validation check"""

    def __init__(
        self,
        status: ValidationStatus,
        message: str = "",
        suggestions: Optional[list] = None
    ):
        self.status = status
        self.message = message
        self.suggestions = suggestions or []

    def is_valid(self) -> bool:
        """Check if validation passed (valid or warning)"""
        return self.status in (ValidationStatus.VALID, ValidationStatus.WARNING)

    def is_error(self) -> bool:
        """Check if validation failed"""
        return self.status == ValidationStatus.ERROR

    def __str__(self) -> str:
        """Format validation result as string"""
        output = []

        if self.message:
            output.append(f"{self.message}")

        if self.suggestions:
            output.append("\nSuggestions:")
            for i, suggestion in enumerate(self.suggestions, 1):
                output.append(f"  {i}. {suggestion}")

        return "\n".join(output)

    def log(self, logger: logging.Logger) -> None:
        """Log validation result at appropriate level based on status.

        Args:
            logger: Logger instance to use for output

        Example:
            >>> validation_result.log(logger)
        """
        message = str(self)
        if self.status == ValidationStatus.ERROR:
            logger.error(message)
        elif self.status == ValidationStatus.WARNING:
            logger.warning(message)
        else:
            logger.info(message)


def is_musicbrainz_id(value: str) -> bool:
    """
    Check if a string is a valid MusicBrainz ID (MBID).

    MBIDs are UUIDs in format: xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx
    where x is a hexadecimal digit (0-9, a-f).

    Args:
        value: String to check

    Returns:
        True if value matches MBID/UUID format, False otherwise

    Examples:
        >>> is_musicbrainz_id("5b11f4ce-a62d-471e-81fc-a69a8278c7da")
        True
        >>> is_musicbrainz_id("Metallica")
        False
        >>> is_musicbrainz_id("5b11f4ce")  # Too short
        False
    """
    # UUID v4 format: 8-4-4-4-12 hexadecimal digits
    uuid_pattern = r'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    return bool(re.match(uuid_pattern, value.lower()))
