-- Which days a live search covered (#117): what others found for other days still counts.
-- NULL on rows from before and on the month's offers. The previous image ignores the column.
-- AlterTable
ALTER TABLE `FlightOffer` ADD COLUMN `searched` VARCHAR(191) NULL;
