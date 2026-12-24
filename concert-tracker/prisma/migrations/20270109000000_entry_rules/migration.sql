-- Who needs a visa where, by passport (#219). Filled by the job entry-rules; until then the copy in the app counts.
SET SESSION lock_wait_timeout = 60;

CREATE TABLE `EntryRules` (
    `passport` CHAR(2) NOT NULL,
    `article` VARCHAR(255) NOT NULL,
    `revision` VARCHAR(32) NOT NULL,
    `asOf` INTEGER NOT NULL,
    `rules` TEXT NOT NULL,

    PRIMARY KEY (`passport`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
