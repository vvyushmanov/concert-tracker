SET SESSION lock_wait_timeout = 60;

-- Last.fm's numbers of artists somebody has unfollowed (#279): they were deleted with the follow, and can't be asked for again.
CREATE TABLE `UnfollowedPlays` (
    `userId` INTEGER NOT NULL,
    `artistId` INTEGER NOT NULL,
    `playcount` INTEGER NOT NULL,
    `playcount12month` INTEGER NOT NULL,
    `playcountAt` INTEGER NOT NULL,

    INDEX `UnfollowedPlays_artistId_idx`(`artistId`),
    PRIMARY KEY (`userId`, `artistId`),
    CONSTRAINT `UnfollowedPlays_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `UnfollowedPlays_artistId_fkey` FOREIGN KEY (`artistId`) REFERENCES `Artist`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
