SET SESSION lock_wait_timeout = 60;

-- What the user's own history file covers (#180): every play in between is known from it.
CREATE TABLE `SpotifyFileRange` (
    `userId` INTEGER NOT NULL,
    `fromAt` INTEGER NOT NULL,
    `toAt` INTEGER NOT NULL,

    PRIMARY KEY (`userId`, `fromAt`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `SpotifyFileRange` ADD CONSTRAINT `SpotifyFileRange_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- From when on no play is missing among the collected ones. NULL until the next collection.
ALTER TABLE `SpotifyAccount` ADD COLUMN `wholeSince` INTEGER NULL;
