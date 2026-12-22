-- Real flights to concerts (#39): the best offer per concert and departure airport,
-- and how often the paid source was asked. Two new tables; the previous image
-- knows neither. A concert's offers go with it.
-- CreateTable
CREATE TABLE `ProviderUsage` (
    `provider` VARCHAR(32) NOT NULL,
    `day` INTEGER NOT NULL,
    `requests` INTEGER NOT NULL DEFAULT 0,

    PRIMARY KEY (`provider`, `day`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `FlightOffer` (
    `concertId` INTEGER NOT NULL,
    `origin` CHAR(3) NOT NULL,
    `kind` VARCHAR(8) NOT NULL,
    `tripKey` VARCHAR(64) NOT NULL,
    `nextAt` INTEGER NOT NULL,
    `checkedAt` INTEGER NULL,
    `destination` CHAR(3) NULL,
    `price` INTEGER NULL,
    `outMinutes` INTEGER NULL,
    `backMinutes` INTEGER NULL,
    `outStops` INTEGER NULL,
    `backStops` INTEGER NULL,
    `outDay` INTEGER NULL,
    `backDay` INTEGER NULL,
    `fits` BOOLEAN NOT NULL DEFAULT false,
    `airline` VARCHAR(64) NULL,
    `pricedAt` INTEGER NULL,

    PRIMARY KEY (`concertId`, `origin`, `kind`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `FlightOffer` ADD CONSTRAINT `FlightOffer_concertId_fkey` FOREIGN KEY (`concertId`) REFERENCES `Concert`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

