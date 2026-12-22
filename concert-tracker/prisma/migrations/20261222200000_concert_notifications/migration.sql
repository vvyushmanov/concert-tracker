-- A user hears when a concert they saved vanishes from the source, or comes back (#92).
-- The image before this can't read the two new types: its GET /api/notifications fails for
-- whoever has one among the latest 20. Going back to it, delete them first:
--   DELETE FROM Notification WHERE type IN ('CONCERT_GONE', 'CONCERT_BACK');
ALTER TABLE `Notification` ADD COLUMN `concertId` INTEGER NULL,
    MODIFY `type` ENUM('FRIEND_REQUEST', 'FRIEND_ACCEPTED', 'CONCERT_GONE', 'CONCERT_BACK') NOT NULL;
