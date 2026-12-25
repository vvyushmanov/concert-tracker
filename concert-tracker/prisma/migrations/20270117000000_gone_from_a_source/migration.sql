-- A concert is gone when all of its sources are (#349). New columns for the weekly look at the pages of what a search has
-- found: when somebody last looked, and since when they don't name the concert. The release before this one doesn't know them.
--
-- If it fails after the ALTER, `prisma migrate resolve --rolled-back <name>` and deploy again. Nothing in it
-- minds a second time.
SET SESSION lock_wait_timeout = 60;

-- AlterTable
ALTER TABLE `ConcertSource`
    ADD COLUMN IF NOT EXISTS `lookedAt` INTEGER NULL,
    ADD COLUMN IF NOT EXISTS `missedAt` INTEGER NULL;

-- A concert that was marked before its listings were (#345): they went with it, or it would pass for one that is listed again.
UPDATE `ConcertSource` s
JOIN `Concert` c ON c.`id` = s.`concertId`
SET s.`goneAt` = c.`delistedAt`
WHERE s.`goneAt` IS NULL AND s.`sourceId` LIKE 'cm:%' AND c.`delistedAt` IS NOT NULL
  AND GREATEST(s.`lastSeenAt`, COALESCE(s.`listedAt`, 0)) <= c.`delistedAt`;
