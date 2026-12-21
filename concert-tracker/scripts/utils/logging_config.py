"""
Centralized logging configuration for concert tracker scripts.

Usage:
    from utils import get_logger, setup_logging

    # Setup logging (call once at script start)
    setup_logging(verbose=args.verbose)

    # Get logger for your module
    logger = get_logger(__name__)
    logger.info("Processing started")
    logger.warning("No artists found")
    logger.error("Database connection failed", exc_info=True)
"""

import logging
import os
import re
import sys
from typing import Optional


# --- Secrets never reach a log line -------------------------------------------
# Applied to every formatted line, tracebacks included, by every handler that
# setup_logging() installs. The sources also avoid logging secrets (see
# services/proxy.py); this is the safety net for exception text, third-party
# messages and anything missed.
_REDACTIONS = [
    # scheme://user:password@host  ->  scheme://***@host
    (re.compile(r'(\b[a-zA-Z][a-zA-Z0-9+.-]*://)[^/\s:@]+:[^@\s/]+@'), r'\1***@'),
    # a bare user:password@host:port proxy line
    (re.compile(r'(?<![/\w])[\w.%-]+:[^@\s/:]+@(?=[\w.-]+:\d+)'), '***@'),
    # ?api_key=...&token=...  (query strings, form bodies, key=value in messages)
    (re.compile(r'(?i)\b(api_?key|apikey|access_?token|token|password|passwd|secret|client_secret|auth)=([^&\s\'"]+)'),
     r'\1=***'),
    # Webshare's proxy-list URL carries its token as a path segment:
    # .../proxy/list/download/<token>/...
    (re.compile(r'(/download/)[^/\s?#]+'), r'\1***'),
    # Authorization: Bearer xxx / Basic xxx
    (re.compile(r'(?i)\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}'), r'\1 ***'),
]


def redact(text: str) -> str:
    """Mask credentials in a string: URL userinfo, key=value secrets, bearer tokens."""
    for pattern, repl in _REDACTIONS:
        text = pattern.sub(repl, text)
    return text


class LogColors:
    """ANSI color codes for terminal output"""
    RESET = '\033[0m'
    RED = '\033[91m'
    YELLOW = '\033[93m'
    GREEN = '\033[92m'
    BLUE = '\033[94m'
    GRAY = '\033[90m'
    BOLD = '\033[1m'


class RedactingFormatter(logging.Formatter):
    """Formatter whose output (message and traceback) has secrets masked."""

    def format(self, record):
        return redact(super().format(record))


class ColoredFormatter(RedactingFormatter):
    """Coloured level names, for a terminal only."""

    COLORS = {
        logging.DEBUG: LogColors.GRAY,
        logging.INFO: LogColors.BLUE,
        logging.WARNING: LogColors.YELLOW,
        logging.ERROR: LogColors.RED,
        logging.CRITICAL: LogColors.RED + LogColors.BOLD,
    }

    def format(self, record):
        color = self.COLORS.get(record.levelno, LogColors.RESET)
        original = record.levelname
        record.levelname = f"{color}{original}{LogColors.RESET}"
        try:
            return super().format(record)
        finally:
            record.levelname = original  # other handlers see the plain name


def level_from_env(default: int = logging.INFO) -> int:
    """LOG_LEVEL=DEBUG|INFO|WARNING|ERROR (case-insensitive); anything else: default."""
    name = (os.environ.get('LOG_LEVEL') or '').strip().upper()
    level = logging.getLevelName(name) if name else None
    return level if isinstance(level, int) else default


def setup_logging(
    level: Optional[int] = None,
    log_file: Optional[str] = None,
    verbose: bool = False,
    format_string: Optional[str] = None,
    use_colors: bool = True
) -> None:
    """
    Configure logging for a script. Call once at start.

    - Level: DEBUG if `verbose` (a script's --debug/--verbose), else `level`,
      else the LOG_LEVEL environment variable, else INFO.
    - Logs go to **stderr**. stdout is the script's result only (JSON, the
      INGEST_RESULT line), which the web app parses.
    - Colours only on a terminal (never in pod logs), and not with NO_COLOR.
    - Every line has secrets masked (see redact()).

    Each line starts with the level name, so the web app can forward a job's
    errors as errors: `LEVEL [module]: message`.
    """
    if verbose:
        level = logging.DEBUG
    elif level is None:
        level = level_from_env()

    console_format = format_string or '%(levelname)s [%(module)s]: %(message)s'
    file_format = '%(asctime)s - %(name)s - %(levelname)s - %(message)s'

    stream = sys.stderr
    colors = use_colors and not os.environ.get('NO_COLOR') and hasattr(stream, 'isatty') and stream.isatty()
    console_formatter = ColoredFormatter(console_format) if colors else RedactingFormatter(console_format)
    file_formatter = RedactingFormatter(file_format, datefmt='%Y-%m-%d %H:%M:%S')

    root_logger = logging.getLogger()
    root_logger.setLevel(level)
    root_logger.handlers.clear()

    console_handler = logging.StreamHandler(stream)
    console_handler.setLevel(level)
    console_handler.setFormatter(console_formatter)
    root_logger.addHandler(console_handler)

    if log_file:
        file_handler = logging.FileHandler(log_file)
        file_handler.setLevel(logging.DEBUG)  # Always log everything to file
        file_handler.setFormatter(file_formatter)
        root_logger.addHandler(file_handler)

    # Third-party loggers that echo full request URLs (with query strings) at DEBUG.
    for noisy in ('urllib3', 'requests', 'musicbrainzngs'):
        logging.getLogger(noisy).setLevel(max(level, logging.INFO))


def get_logger(name: str) -> logging.Logger:
    """
    Get a logger instance for a module.

    Args:
        name: Logger name (typically __name__)

    Returns:
        Logger instance
    """
    return logging.getLogger(name)


# Convenience functions for backward compatibility with print()
def info(msg: str) -> None:
    """Print info message (backward compatible with print())"""
    logging.getLogger().info(msg)


def warning(msg: str) -> None:
    """Print warning message"""
    logging.getLogger().warning(msg)


def error(msg: str) -> None:
    """Print error message"""
    logging.getLogger().error(msg)


def debug(msg: str) -> None:
    """Print debug message"""
    logging.getLogger().debug(msg)


if __name__ == '__main__':
    # Test the logging module
    setup_logging(verbose=True)
    logger = get_logger(__name__)

    print("\n=== Logging Configuration Test ===\n")

    logger.debug("This is a DEBUG message")
    logger.info("This is an INFO message")
    logger.warning("This is a WARNING message")
    logger.error("This is an ERROR message")
    logger.critical("This is a CRITICAL message")

    print("\n=== Test with convenience functions ===\n")

    debug("Debug via convenience function")
    info("Info via convenience function")
    warning("Warning via convenience function")
    error("Error via convenience function")

    print("\n=== Logging test complete ===")
