-- What a user is told about a saved trip, and the price of its flights (#220).
-- Before going back to an image without the new type:
--   DELETE FROM `Notification` WHERE `type` = 'TRIP';
--   UPDATE `Notification` SET `telegramAt` = NULL WHERE `type` IN ('CONCERT_GONE', 'CONCERT_BACK');
SET SESSION lock_wait_timeout = 60;

-- AlterTable
ALTER TABLE `Notification` ADD COLUMN `tripId` INTEGER NULL,
    MODIFY `type` ENUM('FRIEND_REQUEST', 'FRIEND_ACCEPTED', 'CONCERT_GONE', 'CONCERT_BACK', 'NEW_CONCERTS', 'SPOTIFY', 'CALENDAR', 'TRIP') NOT NULL;

-- AlterTable
ALTER TABLE `Trip` ADD COLUMN `fareKey` VARCHAR(100) NOT NULL DEFAULT '',
    ADD COLUMN `fareNextAt` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `newSince` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `paidNextAt` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `remindGone` BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN `remindNear` BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN `remindPrice` BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN `remindVisa` BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE `TripConcert` ADD COLUMN `knownCityId` INTEGER NULL,
    ADD COLUMN `knownDay` INTEGER NULL;

-- CreateTable
CREATE TABLE `TripTold` (
    `tripId` INTEGER NOT NULL,
    `what` VARCHAR(64) NOT NULL,
    `at` INTEGER NOT NULL,
    `day` INTEGER NULL,

    PRIMARY KEY (`tripId`, `what`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `TripFare` (
    `tripId` INTEGER NOT NULL,
    `key` VARCHAR(100) NOT NULL,
    `live` BOOLEAN NOT NULL,
    `day` INTEGER NOT NULL,
    `euros` INTEGER NULL,
    `minutes` INTEGER NULL,
    `route` VARCHAR(100) NOT NULL,
    `told` BOOLEAN NOT NULL DEFAULT false,

    PRIMARY KEY (`tripId`, `key`, `live`, `day`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `TripTold` ADD CONSTRAINT `TripTold_tripId_fkey` FOREIGN KEY (`tripId`) REFERENCES `Trip`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `TripFare` ADD CONSTRAINT `TripFare_tripId_fkey` FOREIGN KEY (`tripId`) REFERENCES `Trip`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- For the trips there are, what comes from now on is new
UPDATE `Trip` SET `newSince` = UNIX_TIMESTAMP();
