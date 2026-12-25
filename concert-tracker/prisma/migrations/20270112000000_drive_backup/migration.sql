SET SESSION lock_wait_timeout = 60;

-- A copy of a user's backup on their Google Drive (#326).
-- Before going back to an image without the new type: DELETE FROM `Notification` WHERE `type` = 'BACKUP';
-- that image can't read such a row, and the bell stays empty.
ALTER TABLE `Notification` MODIFY `type` ENUM('FRIEND_REQUEST', 'FRIEND_ACCEPTED', 'CONCERT_GONE', 'CONCERT_BACK', 'NEW_CONCERTS', 'SPOTIFY', 'CALENDAR', 'TRIP', 'BACKUP') NOT NULL;

CREATE TABLE `DriveBackup` (
    `userId` INTEGER NOT NULL,
    `refreshToken` TEXT NOT NULL,
    `origin` VARCHAR(255) NOT NULL,
    `state` VARCHAR(8) NOT NULL DEFAULT 'ok',
    `problem` VARCHAR(255) NULL,
    `told` VARCHAR(8) NULL,
    `firstLook` BOOLEAN NOT NULL DEFAULT true,
    `copiedAt` INTEGER NULL,
    `checkedAt` INTEGER NULL,
    `nextAt` INTEGER NOT NULL,
    `createdAt` INTEGER NOT NULL,
    `updatedAt` INTEGER NOT NULL,

    PRIMARY KEY (`userId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `DriveBackup` ADD CONSTRAINT `DriveBackup_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
