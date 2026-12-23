SET SESSION lock_wait_timeout = 60;

-- Last.fm is gone (#77), and nobody uses its keys any more. The image before this one may still run
-- while this does: it takes a missing setting as "not set". Play counts and follows stay.
DELETE FROM `Setting` WHERE `key` = 'LASTFM_API_KEY';
DELETE FROM `UserSetting` WHERE `key` IN ('LASTFM_API_KEY', 'LASTFM_USER', 'MIN_PLAYCOUNT');

-- No background job is a script any more. v1.5.0, the release before this, has no such table yet.
ALTER TABLE `JobRun` DROP COLUMN `exitCode`;
