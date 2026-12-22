#!/usr/bin/env python3
"""
Centralized configuration manager with DB-first, ENV fallback strategy

Priority:
1. Database (Setting table)
2. Environment variables (.env)
3. Hardcoded defaults

Features:
- In-memory caching (60s TTL by default)
- Thread-safe singleton
- Auto-migration from ENV to DB on first run
"""

import os
import threading
import time
from typing import Optional, Tuple
from datetime import datetime, UTC
from dotenv import load_dotenv
from sqlalchemy.orm import sessionmaker

from database.config import get_engine
from database.models import Setting, create_tables
from utils import get_logger

logger = get_logger(__name__)

# Load environment variables
load_dotenv()


class ConfigManager:
    """
    Singleton configuration manager with DB-first, ENV fallback strategy
    """
    
    _instance = None
    _lock = threading.Lock()
    
    # Configuration keys with defaults (value, type, description)
    # NOTE: Only GLOBAL settings belong here. User-specific settings (LASTFM_USER, MIN_PLAYCOUNT)
    # should ONLY exist in UserSetting table, never in global Setting table.
    DEFAULTS = {
        'LASTFM_API_KEY': ('', 'string', 'Last.fm API key for fetching artist data'),
        'FANART_API_KEY': ('', 'string', 'Fanart.tv API key for fetching artist images'),
    }
    
    def __new__(cls) -> 'ConfigManager':
        """Singleton pattern with thread safety"""
        if cls._instance is None:
            with cls._lock:
                if cls._instance is None:
                    cls._instance = super(ConfigManager, cls).__new__(cls)
                    cls._instance._initialized = False
        return cls._instance

    def __init__(self) -> None:
        """Initialize cache and DB connection"""
        if self._initialized:
            return
        
        self._cache = {}  # {key: (value, value_type, timestamp)}
        self._cache_ttl = 60  # Cache TTL in seconds
        self._cache_lock = threading.Lock()
        self._engine = None
        self._Session = None
        self._initialized = True
        
        # Initialize database connection
        try:
            self._engine = get_engine(echo=False)
            self._Session = sessionmaker(bind=self._engine)
            self._ensure_settings_table()
            self._migrate_from_env()
        except Exception as e:
            logger.warning(f"ConfigManager DB initialization failed: {e}")
            logger.warning("Falling back to environment variables only")
    
    def _ensure_settings_table(self) -> None:
        """Create the Setting table of a scratch SQLite database (elsewhere the migrations do)"""
        try:
            create_tables(self._engine, [Setting.__table__])
        except Exception as e:
            logger.warning(f"Could not create Setting table: {e}")

    def _migrate_from_env(self) -> None:
        """Auto-migrate ENV vars to DB on first run"""
        if not self._Session:
            return

        session = None
        try:
            session = self._Session()
            # Check if Setting table is empty
            count = session.query(Setting).count()
            if count > 0:
                # Already migrated
                return
            
            logger.info("🔄 First run detected - migrating settings from .env to database...")
            
            # Migrate all default settings
            migrated = 0
            for key, (default_value, value_type, description) in self.DEFAULTS.items():
                # Get value from ENV or use default
                env_value = os.getenv(key)
                
                value = env_value if env_value is not None else default_value
                
                # Create setting
                setting = Setting(
                    key=key,
                    value=value,
                    valueType=value_type,
                    description=description,
                    createdAt=int(datetime.now(UTC).timestamp()),
                    updatedAt=int(datetime.now(UTC).timestamp())
                )
                session.add(setting)
                migrated += 1
            
            session.commit()
            logger.info(f"✅ Migrated {migrated} settings from .env to database")
            
        except Exception as e:
            if session:
                session.rollback()
            logger.warning(f"Settings migration failed: {e}")
        finally:
            if session:
                session.close()
    
    def get(self, key: str, default: Optional[str] = None) -> str:
        """Get setting as string

        Args:
            key: Setting key
            default: Default value if key not found

        Returns:
            Setting value as string, or default if not found
        """
        value, _ = self._get_value(key)
        if value is None:
            return default
        return str(value)
    
    def invalidate_cache(self, key: Optional[str] = None) -> None:
        """Invalidate cache (all keys or specific key)

        Args:
            key: Specific key to invalidate, or None to clear entire cache
        """
        with self._cache_lock:
            if key is None:
                self._cache.clear()
            elif key in self._cache:
                del self._cache[key]
    
    def _get_value(self, key: str) -> Tuple[Optional[str], Optional[str]]:
        """
        Internal: Get value with three-tier fallback
        Returns: (value, value_type) or (None, None)
        """
        # Check cache first
        with self._cache_lock:
            if key in self._cache:
                value, value_type, timestamp = self._cache[key]
                # Check if cache is still valid
                if time.time() - timestamp < self._cache_ttl:
                    return value, value_type
                else:
                    # Cache expired
                    del self._cache[key]
        
        # Try DB
        value, value_type = self._get_from_db(key)
        if value is not None:
            # Cache it
            with self._cache_lock:
                self._cache[key] = (value, value_type, time.time())
            return value, value_type
        
        # Try ENV
        env_value = self._get_from_env(key)
        if env_value is not None:
            # Determine type from defaults (use env value, but type from defaults)
            _, default_type, _ = self.DEFAULTS.get(key, (None, 'string', None))
            return env_value, default_type
        
        # Try defaults
        default_value, default_type, _ = self._get_default(key)
        return default_value, default_type
    
    def _get_from_db(self, key: str) -> Tuple[Optional[str], Optional[str]]:
        """Internal: Get from DB, returns (value, value_type)"""
        if not self._Session:
            return None, None
        
        session = self._Session()
        try:
            setting = session.query(Setting).filter(Setting.key == key).first()
            if setting:
                return setting.value, setting.valueType
            return None, None
        except Exception as e:
            logger.error(f"DB query failed for key '{key}': {e}")
            return None, None
        finally:
            session.close()
    
    def _get_from_env(self, key: str) -> Optional[str]:
        """Internal: Get from ENV"""
        return os.getenv(key)
    
    def _get_default(self, key: str) -> Tuple[Optional[str], Optional[str], Optional[str]]:
        """Internal: Get default value, type, and description"""
        return self.DEFAULTS.get(key, (None, None, None))
