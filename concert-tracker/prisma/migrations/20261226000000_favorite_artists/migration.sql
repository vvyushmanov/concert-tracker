SET SESSION lock_wait_timeout = 60;

-- An artist the user marked as a favorite (#15). The previous image ignores the column.
-- AlterTable
ALTER TABLE `UserArtist` ADD COLUMN `favorite` BOOLEAN NOT NULL DEFAULT false;
