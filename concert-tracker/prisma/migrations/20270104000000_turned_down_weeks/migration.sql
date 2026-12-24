SET SESSION lock_wait_timeout = 60;

-- Weeks the app suggested for a trip and the user didn't want (#218).
CREATE TABLE `TurnedDownWeek` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `userId` INTEGER NOT NULL,
    `dayBack` INTEGER NOT NULL,
    `concertIds` TEXT NOT NULL,
    `createdAt` INTEGER NOT NULL,

    INDEX `TurnedDownWeek_userId_idx`(`userId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `TurnedDownWeek` ADD CONSTRAINT `TurnedDownWeek_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
