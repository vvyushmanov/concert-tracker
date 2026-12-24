SET SESSION lock_wait_timeout = 60;

-- Artists a user plays a lot and doesn't follow, suggested to them (#243).
ALTER TABLE `SpotifyAccount` ADD COLUMN `topNextAt` INTEGER NULL;

CREATE TABLE `SpotifyTop` (
    `userId` INTEGER NOT NULL,
    `spotifyId` VARCHAR(22) NOT NULL,
    `name` VARCHAR(255) NOT NULL,
    `place` INTEGER NOT NULL,

    PRIMARY KEY (`userId`, `spotifyId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `ArtistHint` (
    `userId` INTEGER NOT NULL,
    `artistId` INTEGER NOT NULL,
    `dismissed` BOOLEAN NOT NULL DEFAULT false,
    `createdAt` INTEGER NOT NULL,

    INDEX `ArtistHint_artistId_idx`(`artistId`),
    PRIMARY KEY (`userId`, `artistId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `SpotifyTop` ADD CONSTRAINT `SpotifyTop_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `SpotifyAccount`(`userId`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ArtistHint` ADD CONSTRAINT `ArtistHint_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ArtistHint` ADD CONSTRAINT `ArtistHint_artistId_fkey` FOREIGN KEY (`artistId`) REFERENCES `Artist`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
