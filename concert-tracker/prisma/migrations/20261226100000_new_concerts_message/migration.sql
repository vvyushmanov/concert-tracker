SET SESSION lock_wait_timeout = 60;

-- One message after a crawl about the new concerts a user wants to hear of (#9).
-- The image before this can't read the new type: its GET /api/notifications fails for
-- whoever has one among the latest 20. Going back to it, delete them first:
--   DELETE FROM Notification WHERE type = 'NEW_CONCERTS';
ALTER TABLE `Notification` ADD COLUMN `concertIds` TEXT NULL,
    MODIFY `type` ENUM('FRIEND_REQUEST', 'FRIEND_ACCEPTED', 'CONCERT_GONE', 'CONCERT_BACK', 'NEW_CONCERTS') NOT NULL;

-- What is there already is no news.
ALTER TABLE `User` ADD COLUMN `notifiedUntil` INTEGER NULL;
UPDATE `User` SET `notifiedUntil` = UNIX_TIMESTAMP();
