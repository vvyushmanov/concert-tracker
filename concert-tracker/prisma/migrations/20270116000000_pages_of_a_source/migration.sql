-- The pages that name a concert a search has found (#345), and what 20270114000000_what_sources_say couldn't
-- fill: while that release was rolled out, the one before it still wrote listings without `said`, `leads` and
-- `firstSeenAt`. Most have them since the next crawl; those that no crawl has met again get them here.
--
-- If it fails after the ALTER, `prisma migrate resolve --rolled-back <name>` and deploy again. Nothing in it
-- minds a second time.
SET SESSION lock_wait_timeout = 60;

-- AlterTable
ALTER TABLE `ConcertSource` ADD COLUMN IF NOT EXISTS `pages` TEXT NULL;

-- The listing a concert follows says what the concert says, as in the migration before.
UPDATE `ConcertSource` s
JOIN `Concert` c ON c.`id` = s.`concertId`
JOIN `CityMapping` m ON m.`id` = c.`cityMappingId`
JOIN `Country` l ON l.`id` = c.`countryId`
SET s.`said` = JSON_OBJECT(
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
WHERE s.`said` IS NULL
  AND s.`sourceId` = CONCAT('cm:', REGEXP_SUBSTR(REGEXP_SUBSTR(c.`eventUrl`, '-[0-9]+[.]html'), '[0-9]+'))
  AND JSON_VALID(c.`performers`) AND JSON_VALID(c.`ticketLinks`);

-- One of a concert's listings is marked: that one.
UPDATE `ConcertSource` s
JOIN `Concert` c ON c.`id` = s.`concertId`
JOIN `ConcertSource` own ON own.`concertId` = c.`id`
  AND own.`sourceId` = CONCAT('cm:', REGEXP_SUBSTR(REGEXP_SUBSTR(c.`eventUrl`, '-[0-9]+[.]html'), '[0-9]+'))
SET s.`leads` = (s.`sourceId` = own.`sourceId`)
WHERE s.`sourceId` LIKE 'cm:%' AND s.`leads` <> (s.`sourceId` = own.`sourceId`);

UPDATE `ConcertSource` s
JOIN `Concert` c ON c.`id` = s.`concertId`
JOIN (SELECT `concertId` FROM `ConcertSource` GROUP BY `concertId` HAVING COUNT(*) = 1) o ON o.`concertId` = s.`concertId`
SET s.`firstSeenAt` = c.`createdAt`
WHERE s.`firstSeenAt` IS NULL AND c.`createdAt` > 0;
