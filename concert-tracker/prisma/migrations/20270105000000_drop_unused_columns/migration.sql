SET SESSION lock_wait_timeout = 60;

-- Two columns the release before this one no longer knows: `UserConcert.status` replaced
-- `interested` (#86), and nothing has read `active` since the scanner went (#70). IF EXISTS:
-- when the second table is still in use, the whole migration can simply run again.
ALTER TABLE `UserConcert` DROP COLUMN IF EXISTS `interested`;

DROP INDEX IF EXISTS `Country_active_idx` ON `Country`;
ALTER TABLE `Country` DROP COLUMN IF EXISTS `active`;
