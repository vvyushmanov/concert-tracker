-- What each source says of a concert (#345), for a second one beside concerts-metal.com (#342).
--
-- 1. New columns, which the release before this one doesn't know; what it writes meanwhile has none
--    of them, and the writer adds them the next time it meets the listing.
-- 2. `Concert.eventUrl` is unique no more: a band's tour page is the page of all its dates. The
--    plain index stays for the release before, which looks concerts up by it.
-- 3. The listings that are stored: which one the concert follows, what it said, which is what the
--    concert says, and since when, where the concert has only this one.
--
-- If it fails in 3, everything before is applied: `prisma migrate resolve --rolled-back <name>` and
-- deploy again. Nothing in it minds a second time.
SET SESSION lock_wait_timeout = 60;

-- AlterTable
ALTER TABLE `ConcertSource`
    ADD COLUMN IF NOT EXISTS `said` MEDIUMTEXT NULL,
    ADD COLUMN IF NOT EXISTS `leads` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS `firstSeenAt` INTEGER NULL,
    ADD COLUMN IF NOT EXISTS `goneAt` INTEGER NULL;

-- DropIndex
DROP INDEX IF EXISTS `Concert_eventUrl_key` ON `Concert`;

-- The listing a concert follows has the number at the end of the concert's address (sourceIdFromUrl in
-- lib/sameShow.ts). JSON_COMPACT makes a stored list a list again, not a text with a list in it.
UPDATE `ConcertSource` s
JOIN `Concert` c ON c.`id` = s.`concertId`
JOIN `CityMapping` m ON m.`id` = c.`cityMappingId`
JOIN `Country` l ON l.`id` = c.`countryId`
SET s.`leads` = true,
    s.`said` = JSON_OBJECT(
      'event_name', NULLIF(c.`eventName`, ''),
      'date_start', DATE_FORMAT(DATE_ADD('1970-01-01', INTERVAL c.`dateStart` SECOND), '%Y-%m-%d'),
      'date_end', DATE_FORMAT(DATE_ADD('1970-01-01', INTERVAL c.`dateEnd` SECOND), '%Y-%m-%d'),
      'venue', NULLIF(c.`venue`, ''),
      'city', m.`originalCity`,
      'country', l.`name`,
      'postal_code', c.`postalCode`,
      'performers', JSON_COMPACT(c.`performers`),
      'image_url', c.`imageUrl`,
      'organizer', c.`organizer`,
      'organizer_url', c.`organizerUrl`,
      'ticket_links', JSON_COMPACT(c.`ticketLinks`))
WHERE s.`sourceId` = CONCAT('cm:', REGEXP_SUBSTR(REGEXP_SUBSTR(c.`eventUrl`, '-[0-9]+[.]html'), '[0-9]+'))
  AND JSON_VALID(c.`performers`) AND JSON_VALID(c.`ticketLinks`);

UPDATE `ConcertSource` s
JOIN `Concert` c ON c.`id` = s.`concertId`
JOIN (SELECT `concertId` FROM `ConcertSource` GROUP BY `concertId` HAVING COUNT(*) = 1) o ON o.`concertId` = s.`concertId`
SET s.`firstSeenAt` = c.`createdAt`
WHERE c.`createdAt` > 0;
