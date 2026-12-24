SET SESSION lock_wait_timeout = 60;

-- "Frankfurt (Oder)" was stored as a spelling of "Frankfurt", 500 km away: on the map, and in every
-- travel time (#273). It becomes a city of its own, as lib/ingest/city.ts stores it from now on.
-- A database that has never seen it stays as it is.
INSERT IGNORE INTO `CityNormalized` (`normalizedCity`, `countryId`, `createdAt`, `updatedAt`)
SELECT `originalCity`, `countryId`, UNIX_TIMESTAMP(), UNIX_TIMESTAMP() FROM `CityMapping` WHERE `originalCity` = 'Frankfurt (Oder)';

UPDATE `CityMapping` m
JOIN `CityNormalized` n ON n.`normalizedCity` = m.`originalCity` AND n.`countryId` = m.`countryId`
SET m.`cityNormalizedId` = n.`id`, m.`latitude` = 52.3412273, m.`longitude` = 14.549452, m.`updatedAt` = UNIX_TIMESTAMP()
WHERE m.`originalCity` = 'Frankfurt (Oder)';

-- What flights to the other Frankfurt cost: they are searched again.
DELETE o FROM `FlightOffer` o
JOIN `Concert` c ON c.`id` = o.`concertId`
JOIN `CityMapping` m ON m.`id` = c.`cityMappingId`
WHERE m.`originalCity` = 'Frankfurt (Oder)';
