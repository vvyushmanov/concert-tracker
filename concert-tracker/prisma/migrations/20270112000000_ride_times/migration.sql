-- What the timetables say about a ride of a trip (#222). A new table, which the release before this one doesn't know.
SET SESSION lock_wait_timeout = 60;

-- CreateTable
CREATE TABLE `RideTimes` (
    `fromAt` VARCHAR(16) NOT NULL,
    `toAt` VARCHAR(16) NOT NULL,
    `day` INTEGER NOT NULL,
    `part` VARCHAR(8) NOT NULL,
    `connections` TEXT NOT NULL,
    `askedAt` INTEGER NOT NULL,

    INDEX `RideTimes_day_idx`(`day`),
    PRIMARY KEY (`fromAt`, `toAt`, `day`, `part`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
