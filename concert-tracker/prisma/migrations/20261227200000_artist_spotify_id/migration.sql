SET SESSION lock_wait_timeout = 60;

-- The artist on Spotify (#178): for the player on the pages.
ALTER TABLE `Artist`
    ADD COLUMN `spotifyId` VARCHAR(22) NULL,
    ADD COLUMN `spotifyIdSource` VARCHAR(12) NULL,
    ADD COLUMN `spotifyCheckedAt` INTEGER NULL;
