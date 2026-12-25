-- What the user chose for the ways of a trip (#358), and flights on sale (#357). A new column and a new table, which the release before this one doesn't know.
SET SESSION lock_wait_timeout = 60;

-- AlterTable
ALTER TABLE `Trip` ADD COLUMN `tickets` TEXT NULL;

-- CreateTable
CREATE TABLE `FlightSearch` (
    `legs` VARCHAR(64) NOT NULL,
    `offers` MEDIUMTEXT NOT NULL,
    `askedAt` INTEGER NOT NULL,

    PRIMARY KEY (`legs`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
