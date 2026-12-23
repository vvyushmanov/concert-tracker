SET SESSION lock_wait_timeout = 60;

-- What a band has played lately (#17), and a concert's songs as a playlist in the user's Spotify (#182).
CREATE TABLE `ArtistSetlist` (
    `artistId` INTEGER NOT NULL,
    `mbid` VARCHAR(255) NOT NULL,
    `nextAt` INTEGER NOT NULL,
    `checkedAt` INTEGER NULL,
    `shows` INTEGER NOT NULL DEFAULT 0,
    `lastSongs` INTEGER NOT NULL DEFAULT 0,
    `lastAt` INTEGER NULL,
    `lastPlace` VARCHAR(255) NULL,
    `lastUrl` VARCHAR(500) NULL,
    `songs` TEXT NOT NULL,

    PRIMARY KEY (`artistId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `SpotifySong` (
    `artistId` VARCHAR(22) NOT NULL,
    `name` VARCHAR(191) NOT NULL,
    `trackId` VARCHAR(22) NULL,
    `askedAt` INTEGER NOT NULL,

    PRIMARY KEY (`artistId`, `name`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;

CREATE TABLE `ConcertPlaylist` (
    `userId` INTEGER NOT NULL,
    `concertId` INTEGER NOT NULL,
    `spotifyId` VARCHAR(40) NOT NULL,
    `everybody` BOOLEAN NOT NULL,
    `songs` INTEGER NOT NULL DEFAULT 0,
    `basis` CHAR(40) NULL,
    `gone` BOOLEAN NOT NULL DEFAULT false,
    `problem` VARCHAR(255) NULL,
    `nextAt` INTEGER NULL,
    `createdAt` INTEGER NOT NULL,
    `updatedAt` INTEGER NOT NULL,

    INDEX `ConcertPlaylist_concertId_idx`(`concertId`),
    PRIMARY KEY (`userId`, `concertId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `ArtistSetlist` ADD CONSTRAINT `ArtistSetlist_artistId_fkey` FOREIGN KEY (`artistId`) REFERENCES `Artist`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ConcertPlaylist` ADD CONSTRAINT `ConcertPlaylist_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ConcertPlaylist` ADD CONSTRAINT `ConcertPlaylist_concertId_fkey` FOREIGN KEY (`concertId`) REFERENCES `Concert`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
