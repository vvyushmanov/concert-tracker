SET SESSION lock_wait_timeout = 60;

-- The calendar "Concerts" that the app keeps in a user's Google Calendar (#237).
-- Before going back to an image without the new type: DELETE FROM `Notification` WHERE `type` = 'CALENDAR';
-- that image can't read such a row, and the bell stays empty.
ALTER TABLE `Notification` MODIFY `type` ENUM('FRIEND_REQUEST', 'FRIEND_ACCEPTED', 'CONCERT_GONE', 'CONCERT_BACK', 'NEW_CONCERTS', 'SPOTIFY', 'CALENDAR') NOT NULL;

CREATE TABLE `GoogleCalendar` (
    `userId` INTEGER NOT NULL,
    `refreshToken` TEXT NOT NULL,
    `calendarId` VARCHAR(255) NULL,
    `origin` VARCHAR(255) NOT NULL,
    `state` VARCHAR(8) NOT NULL DEFAULT 'ok',
    `problem` VARCHAR(255) NULL,
    `told` VARCHAR(8) NULL,
    `checkedAt` INTEGER NULL,
    `nextAt` INTEGER NULL,
    `createdAt` INTEGER NOT NULL,
    `updatedAt` INTEGER NOT NULL,

    PRIMARY KEY (`userId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `CalendarEntry` (
    `userId` INTEGER NOT NULL,
    `eventId` VARCHAR(64) NOT NULL,
    `concertId` INTEGER NULL,
    `sent` TEXT NULL,

    INDEX `CalendarEntry_concertId_idx`(`concertId`),
    UNIQUE INDEX `CalendarEntry_userId_concertId_key`(`userId`, `concertId`),
    PRIMARY KEY (`userId`, `eventId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `GoogleCalendar` ADD CONSTRAINT `GoogleCalendar_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `CalendarEntry` ADD CONSTRAINT `CalendarEntry_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `GoogleCalendar`(`userId`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `CalendarEntry` ADD CONSTRAINT `CalendarEntry_concertId_fkey` FOREIGN KEY (`concertId`) REFERENCES `Concert`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
