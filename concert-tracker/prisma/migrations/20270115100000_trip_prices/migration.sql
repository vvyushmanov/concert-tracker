-- Exact prices of a trip, in the currency they were paid in (#391): what was paid for housing, and what a euro is in
-- other currencies. The release before this one knows neither, and loses nothing.
SET SESSION lock_wait_timeout = 60;

-- AlterTable
ALTER TABLE `Trip` ADD COLUMN `stays` TEXT NULL;

-- CreateTable
CREATE TABLE `ExchangeRate` (
    `currency` CHAR(3) NOT NULL,
    `perEuro` DOUBLE NOT NULL,
    `day` INTEGER NOT NULL,

    PRIMARY KEY (`currency`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
