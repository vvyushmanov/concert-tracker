-- Trips that friends see and join (#221). The release before this one doesn't mind the new columns.
SET SESSION lock_wait_timeout = 60;

-- AlterTable
ALTER TABLE `Trip` ADD COLUMN `groupId` INTEGER NULL,
    ADD COLUMN `shown` BOOLEAN NOT NULL DEFAULT false;

-- CreateIndex
CREATE INDEX `Trip_groupId_idx` ON `Trip`(`groupId`);
