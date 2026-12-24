SET SESSION lock_wait_timeout = 60;

-- Trips a user has saved (#217).
CREATE TABLE `Trip` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `userId` INTEGER NOT NULL,
    `name` VARCHAR(100) NOT NULL,
    `notes` TEXT NULL,
    `dayOut` INTEGER NOT NULL,
    `dayBack` INTEGER NOT NULL,
    `version` INTEGER NOT NULL DEFAULT 1,
    `deletedAt` INTEGER NULL,
    `createdAt` INTEGER NOT NULL,
    `updatedAt` INTEGER NOT NULL,

    INDEX `Trip_userId_dayBack_idx`(`userId`, `dayBack`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `TripConcert` (
    `tripId` INTEGER NOT NULL,
    `concertId` INTEGER NOT NULL,
    `must` BOOLEAN NOT NULL,

    INDEX `TripConcert_concertId_idx`(`concertId`),
    PRIMARY KEY (`tripId`, `concertId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `Trip` ADD CONSTRAINT `Trip_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `TripConcert` ADD CONSTRAINT `TripConcert_tripId_fkey` FOREIGN KEY (`tripId`) REFERENCES `Trip`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `TripConcert` ADD CONSTRAINT `TripConcert_concertId_fkey` FOREIGN KEY (`concertId`) REFERENCES `Concert`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
