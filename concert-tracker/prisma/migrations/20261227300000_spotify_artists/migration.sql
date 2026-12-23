SET SESSION lock_wait_timeout = 60;

-- Artists from Spotify (#179): which follows came from there, and the daily comparison with
-- whom the user follows on Spotify.
CREATE INDEX `Artist_spotifyId_idx` ON `Artist`(`spotifyId`);

ALTER TABLE `UserArtist` ADD COLUMN `viaSpotify` BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE `SpotifyAccount`
    ADD COLUMN `pullFollows` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `pushFollows` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `followsSeen` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `followsNextAt` INTEGER NULL,
    ADD COLUMN `followsAt` INTEGER NULL,
    ADD COLUMN `followsProblem` VARCHAR(255) NULL;

CREATE TABLE `SpotifyFollow` (
    `userId` INTEGER NOT NULL,
    `spotifyId` VARCHAR(22) NOT NULL,
    `there` BOOLEAN NOT NULL,

    PRIMARY KEY (`userId`, `spotifyId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `SpotifyFollow` ADD CONSTRAINT `SpotifyFollow_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
