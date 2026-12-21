-- Duplicate concerts (#33).
--
-- Every listing on concerts-metal.com has its own number at the end of its
-- URL (`…/concert_-_<slug>-233624.html`). Rows were matched by the whole URL,
-- so when the source renamed an event (new slug, same number) the writer
-- inserted a second row and the old one stayed, stale. The source also posts
-- a show twice now and then, under two numbers.
--
-- 1. Two tables (DDL first: MariaDB commits implicitly around DDL):
--    ConcertSource, one row per source listing, several may point at one
--    concert; ConcertAlias, the id of each merged-away row, so old links work.
-- 2. In one transaction: merge rows sharing a listing number, then reposts
--    (same days, normalized city, venue and lineup, byte for byte), keeping
--    the user data of every merged row; record listings and aliases; delete
--    the merged rows.
--
-- Recovery if it fails: the DDL may be applied, the data part is not
-- (rolled back). Fix, then `prisma migrate resolve --rolled-back <name>`,
-- drop the two tables, and deploy again.

-- CreateTable
CREATE TABLE `ConcertSource` (
    `sourceId` VARCHAR(64) NOT NULL,
    `concertId` INTEGER NOT NULL,
    `eventUrl` VARCHAR(500) NOT NULL,
    `lastSeenAt` INTEGER NOT NULL,

    INDEX `ConcertSource_concertId_idx`(`concertId`),
    PRIMARY KEY (`sourceId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ConcertAlias` (
    `oldId` INTEGER NOT NULL,
    `concertId` INTEGER NOT NULL,
    `createdAt` INTEGER NOT NULL,

    INDEX `ConcertAlias_concertId_idx`(`concertId`),
    PRIMARY KEY (`oldId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `ConcertSource` ADD CONSTRAINT `ConcertSource_concertId_fkey` FOREIGN KEY (`concertId`) REFERENCES `Concert`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ConcertAlias` ADD CONSTRAINT `ConcertAlias_concertId_fkey` FOREIGN KEY (`concertId`) REFERENCES `Concert`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;


-- ---------------------------------------------------------------------------
-- Map every concert to the row it is merged into.

-- One row per concert: its listing number and the keys duplicates share.
-- Byte comparison (BINARY): the table collation ignores case and accents.
CREATE TEMPORARY TABLE `_dd_c` AS
SELECT
  c.`id`,
  NULLIF(
    REGEXP_REPLACE(c.`eventUrl`,
      '^https?://(?:[^/?#]+[.])?concerts-metal[.]com/[^?#]*-([0-9]+)[.]html(?:[?#].*)?$', 'cm:\\1'),
    c.`eventUrl`) AS `sid`,
  c.`dateStart`, c.`dateEnd`, cm.`cityNormalizedId` AS `cn`,
  CAST(LOWER(TRIM(c.`venue`)) AS BINARY) AS `venueKey`,
  CAST(c.`performers` AS BINARY) AS `perfKey`,
  c.`eventUrl`, c.`updatedAt`
FROM `Concert` c JOIN `CityMapping` cm ON cm.`id` = c.`cityMappingId`;

-- Rows sharing a listing number: keep the most recently changed one (the
-- writer only touches the row whose URL is still live, so it has the current
-- date and lineup). User data moves onto it; old ids become aliases.
CREATE TEMPORARY TABLE `_dd_k1` AS
SELECT `id`, FIRST_VALUE(`id`) OVER (
  PARTITION BY COALESCE(`sid`, CONCAT('row:', `id`))
  ORDER BY `updatedAt` DESC, `id` DESC) AS `k1`
FROM `_dd_c`;

-- Reposts among those survivors: same days, normalized city, venue and lineup.
-- Only solid rows: a real venue and a lineup.
CREATE TEMPORARY TABLE `_dd_k2` AS
SELECT c.`id`, FIRST_VALUE(c.`id`) OVER (
  PARTITION BY c.`dateStart`, c.`dateEnd`, c.`cn`, c.`venueKey`, c.`perfKey`
  ORDER BY c.`updatedAt` DESC, c.`id` DESC) AS `k2`
FROM `_dd_c` c JOIN `_dd_k1` k ON k.`id` = c.`id` AND k.`k1` = c.`id`
WHERE c.`sid` IS NOT NULL
  AND c.`venueKey` NOT IN (CAST('' AS BINARY), CAST('tbd' AS BINARY))
  AND c.`perfKey` <> CAST('[]' AS BINARY);

CREATE TEMPORARY TABLE `_dd_map` (
  `id` INT NOT NULL PRIMARY KEY,
  `keeper` INT NOT NULL,
  INDEX (`keeper`)
) AS
SELECT k.`id`, COALESCE(r.`k2`, k.`k1`) AS `keeper`
FROM `_dd_k1` k LEFT JOIN `_dd_k2` r ON r.`id` = k.`k1`;

-- User data of every concert that takes part in a merge, one row per
-- (surviving concert, user): saved if saved anywhere, private if private
-- anywhere (never expose a private one), notes kept, the keeper's first.
CREATE TEMPORARY TABLE `_dd_notes` AS
SELECT m.`keeper`, uc.`userId`, CAST(uc.`notes` AS BINARY) AS `note`,
       MIN((uc.`concertId` <> m.`keeper`) * 1000000000 + uc.`id`) AS `ord`
FROM `UserConcert` uc JOIN `_dd_map` m ON m.`id` = uc.`concertId`
WHERE m.`keeper` IN (SELECT `keeper` FROM `_dd_map` WHERE `id` <> `keeper`)
  AND TRIM(COALESCE(uc.`notes`, '')) <> ''
GROUP BY m.`keeper`, uc.`userId`, CAST(uc.`notes` AS BINARY);

CREATE TEMPORARY TABLE `_dd_uc` AS
SELECT m.`keeper`, uc.`userId`,
       MAX(uc.`interested`) AS `interested`, MAX(uc.`isPrivate`) AS `isPrivate`,
       MIN(uc.`createdAt`) AS `createdAt`, MAX(uc.`updatedAt`) AS `updatedAt`,
       (SELECT CONVERT(GROUP_CONCAT(n.`note` ORDER BY n.`ord` SEPARATOR '\n\n') USING utf8mb4)
          FROM `_dd_notes` n WHERE n.`keeper` = m.`keeper` AND n.`userId` = uc.`userId`) AS `notes`,
       MAX(uc.`concertId` = m.`keeper`) AS `keeperHasRow`,
       MIN(CASE WHEN uc.`concertId` <> m.`keeper` THEN uc.`id` END) AS `firstLoserRow`
FROM `UserConcert` uc JOIN `_dd_map` m ON m.`id` = uc.`concertId`
WHERE m.`keeper` IN (SELECT `keeper` FROM `_dd_map` WHERE `id` <> `keeper`)
GROUP BY m.`keeper`, uc.`userId`;

-- Stop here, before changing anything, if joined notes would not fit TEXT
-- (inserting NULL into a NOT NULL column fails the migration).
CREATE TEMPORARY TABLE `_dd_guard` (`ok` INT NOT NULL);
INSERT INTO `_dd_guard`
SELECT IF(COALESCE(MAX(LENGTH(`notes`)), 0) > 65535, NULL, 1) FROM `_dd_uc`;

-- ---------------------------------------------------------------------------
START TRANSACTION;

-- The keeper's own user row takes the merged values.
UPDATE `UserConcert` uc
JOIN `_dd_uc` u ON u.`keeper` = uc.`concertId` AND u.`userId` = uc.`userId`
SET uc.`interested` = u.`interested`, uc.`isPrivate` = u.`isPrivate`,
    uc.`notes` = u.`notes`, uc.`createdAt` = u.`createdAt`, uc.`updatedAt` = u.`updatedAt`;

-- No row on the keeper yet: move the user's first merged row onto it.
UPDATE `UserConcert` uc
JOIN `_dd_uc` u ON u.`firstLoserRow` = uc.`id` AND u.`keeperHasRow` = 0
SET uc.`concertId` = u.`keeper`, uc.`interested` = u.`interested`, uc.`isPrivate` = u.`isPrivate`,
    uc.`notes` = u.`notes`, uc.`createdAt` = u.`createdAt`, uc.`updatedAt` = u.`updatedAt`;

-- Every other user row on a merged concert is now folded in.
DELETE uc FROM `UserConcert` uc
JOIN `_dd_map` m ON m.`id` = uc.`concertId`
WHERE m.`id` <> m.`keeper`;

-- One listing row per number, on its surviving concert, with the URL of the
-- newest row for that number. lastSeenAt starts at now, not at updatedAt: the
-- old writer left updatedAt alone when nothing changed, so it says nothing
-- about when the listing was last seen, and a listing that looks stale could
-- lose its concert to a repost at the first crawl.
INSERT INTO `ConcertSource` (`sourceId`, `concertId`, `eventUrl`, `lastSeenAt`)
SELECT c.`sid`, m.`keeper`, c.`eventUrl`, UNIX_TIMESTAMP()
FROM `_dd_c` c
JOIN `_dd_k1` k ON k.`id` = c.`id` AND k.`k1` = c.`id`
JOIN `_dd_map` m ON m.`id` = c.`id`
WHERE c.`sid` IS NOT NULL;

INSERT INTO `ConcertAlias` (`oldId`, `concertId`, `createdAt`)
SELECT `id`, `keeper`, UNIX_TIMESTAMP() FROM `_dd_map` WHERE `id` <> `keeper`;

-- A filtered crawl links only the matched artists, so a merged row can hold a
-- link the survivor lacks. Copy it when the artist is still in the survivor's
-- lineup; links of artists dropped from the lineup go with the old row.
INSERT INTO `ArtistConcert` (`artistId`, `concertId`, `isPrimary`, `createdAt`, `updatedAt`)
SELECT ac.`artistId`, m.`keeper`, 0, MIN(ac.`createdAt`), UNIX_TIMESTAMP()
FROM `ArtistConcert` ac
JOIN `_dd_map` m ON m.`id` = ac.`concertId` AND m.`id` <> m.`keeper`
JOIN `Artist` a ON a.`id` = ac.`artistId`
JOIN `Concert` k ON k.`id` = m.`keeper`
-- Element by element, not JSON_SEARCH: that one treats % and _ as wildcards.
-- Compared in Artist.name's collation (the one that keeps names unique):
-- JSON_TABLE's columns get the server default, which = refuses to mix.
WHERE EXISTS (SELECT 1 FROM JSON_TABLE(k.`performers`, '$[*]'
                COLUMNS (`n` VARCHAR(500) PATH '$')) jt
              WHERE jt.`n` COLLATE utf8mb4_unicode_ci = a.`name`)
  AND NOT EXISTS (SELECT 1 FROM `ArtistConcert` x
                  WHERE x.`concertId` = m.`keeper` AND x.`artistId` = ac.`artistId`)
GROUP BY ac.`artistId`, m.`keeper`;

-- A survivor that had no links of its own gets a primary artist again.
UPDATE `ArtistConcert` ac
JOIN (SELECT x.`concertId`, MIN(x.`id`) AS `id`
      FROM `ArtistConcert` x
      JOIN (SELECT DISTINCT `keeper` FROM `_dd_map` WHERE `id` <> `keeper`) k ON k.`keeper` = x.`concertId`
      GROUP BY x.`concertId`
      HAVING MAX(x.`isPrimary`) = 0) p ON p.`id` = ac.`id`
SET ac.`isPrimary` = 1;

-- The old rows' own links go with them (ON DELETE CASCADE). A user row left
-- behind would fail this (RESTRICT).
DELETE c FROM `Concert` c
JOIN `_dd_map` m ON m.`id` = c.`id`
WHERE m.`id` <> m.`keeper`;

COMMIT;

DROP TEMPORARY TABLE `_dd_guard`, `_dd_uc`, `_dd_notes`, `_dd_map`, `_dd_k2`, `_dd_k1`, `_dd_c`;
