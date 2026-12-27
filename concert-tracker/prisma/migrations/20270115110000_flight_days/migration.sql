-- What a flight costs on each day of a month (#392), kept for a day. The release before this one doesn't know it.
SET SESSION lock_wait_timeout = 60;

-- CreateTable
CREATE TABLE `FlightDays` (
    `origin` CHAR(3) NOT NULL,
    `destination` CHAR(3) NOT NULL,
    `firstDay` INTEGER NOT NULL,
    `lastDay` INTEGER NOT NULL,
    `prices` TEXT NOT NULL,
    `askedAt` INTEGER NOT NULL,

    PRIMARY KEY (`origin`, `destination`, `firstDay`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
