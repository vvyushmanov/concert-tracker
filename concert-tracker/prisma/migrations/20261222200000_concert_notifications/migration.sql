-- A user hears when a concert they saved vanishes from the source, or comes back (#92).
ALTER TABLE `Notification` ADD COLUMN `concertId` INTEGER NULL,
    MODIFY `type` ENUM('FRIEND_REQUEST', 'FRIEND_ACCEPTED', 'CONCERT_GONE', 'CONCERT_BACK') NOT NULL;
