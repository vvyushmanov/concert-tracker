-- Concerts that vanished from the source (#92): when that was noticed, when a listing
-- was last on a crawled page, and what each page held, to know what a crawl looked at.
ALTER TABLE `Concert` ADD COLUMN `delistedAt` INTEGER NULL;
ALTER TABLE `ConcertSource` ADD COLUMN `listedAt` INTEGER NULL;
ALTER TABLE `IngestBatch` ADD COLUMN `listings` INTEGER NULL, ADD COLUMN `firstDay` INTEGER NULL;
