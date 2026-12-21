-- #64: provider failures are not "not found".
-- Additive only. Artist.mbidSource records who supplied an MBID ('musicbrainz' |
-- 'lastfm'; NULL for MBIDs stored before this column). ProviderCooldown holds
-- one row per external provider that a job paused after repeated failures, so
-- the next job (a separate process) waits until nextAttemptAt instead of
-- hammering it. Stale "not found" stamps from past outages are NOT cleared
-- here: scripts/clear_outage_negative_cache.py does that, run by hand.

-- AlterTable
ALTER TABLE `Artist` ADD COLUMN `mbidSource` VARCHAR(20) NULL;

-- CreateTable
CREATE TABLE `ProviderCooldown` (
    `provider` VARCHAR(32) NOT NULL,
    `nextAttemptAt` INTEGER NOT NULL,
    `reason` VARCHAR(255) NOT NULL,
    `updatedAt` INTEGER NOT NULL,

    PRIMARY KEY (`provider`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
