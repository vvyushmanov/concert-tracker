SET SESSION lock_wait_timeout = 60;

-- Spotify: a connected account and its plays (#165).
-- Before going back to an image without the new type: DELETE FROM `Notification` WHERE `type` = 'SPOTIFY';
-- that image can't read such a row, and the bell stays empty.
ALTER TABLE `Notification` MODIFY `type` ENUM('FRIEND_REQUEST', 'FRIEND_ACCEPTED', 'CONCERT_GONE', 'CONCERT_BACK', 'NEW_CONCERTS', 'SPOTIFY') NOT NULL;

ALTER TABLE `UserArtist` ADD COLUMN `extraPlays` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `extraPlays12` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `playcountAt` INTEGER NULL;

CREATE TABLE `SpotifyAccount` (
    `userId` INTEGER NOT NULL,
    `name` VARCHAR(255) NOT NULL,
    `refreshToken` TEXT NOT NULL,
    `scopes` VARCHAR(500) NOT NULL,
    `connectedAt` INTEGER NOT NULL,
    `collectPlays` BOOLEAN NOT NULL DEFAULT true,
    `nextAt` INTEGER NOT NULL,
    `checkedAt` INTEGER NULL,
    `state` VARCHAR(8) NOT NULL DEFAULT 'ok',
    `problem` VARCHAR(255) NULL,
    `gapFrom` INTEGER NULL,
    `gapTo` INTEGER NULL,
    `troubleSince` INTEGER NULL,
    `told` VARCHAR(8) NULL,
    `remindedAt` INTEGER NULL,
    `createdAt` INTEGER NOT NULL,
    `updatedAt` INTEGER NOT NULL,

    PRIMARY KEY (`userId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `SpotifyPlay` (
    `userId` INTEGER NOT NULL,
    `playedAt` INTEGER NOT NULL,
    `trackId` VARCHAR(22) NOT NULL,
    `artistName` VARCHAR(255) NOT NULL,
    `artistId` VARCHAR(22) NULL,
    `source` VARCHAR(8) NOT NULL,

    INDEX `SpotifyPlay_userId_artistName_playedAt_idx`(`userId`, `artistName`, `playedAt`),
    PRIMARY KEY (`userId`, `playedAt`, `trackId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `SpotifyAccount` ADD CONSTRAINT `SpotifyAccount_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE `SpotifyPlay` ADD CONSTRAINT `SpotifyPlay_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- Last.fm's numbers are as old as the row at most, and from before 1 December 2026, when it stopped
-- giving them out (#77). What Spotify adds counts from there.
UPDATE `UserArtist` SET `playcountAt` = LEAST(`updatedAt`, 1796083200) WHERE `playcount` > 0;
