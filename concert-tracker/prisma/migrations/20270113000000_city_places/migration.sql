-- Which place a spelling of a city is, and which one a city is named after (#346). Both empty until the app knows them,
-- and unknown to the release before this one.
SET SESSION lock_wait_timeout = 60;

-- AlterTable
ALTER TABLE `CityNormalized` ADD COLUMN `geonameId` INTEGER NULL;
ALTER TABLE `CityMapping` ADD COLUMN `geonameId` INTEGER NULL;

-- CreateIndex
CREATE INDEX `CityNormalized_geonameId_idx` ON `CityNormalized`(`geonameId`);
CREATE INDEX `CityMapping_geonameId_idx` ON `CityMapping`(`geonameId`);
