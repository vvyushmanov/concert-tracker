SET SESSION lock_wait_timeout = 60;

-- What a user did stays in the log when they are deleted, under their name (#286).
-- The default is for the release before, which doesn't write the name; deleting a user fills in what it left out.
ALTER TABLE `SettingAuditLog` ADD COLUMN `username` VARCHAR(100) NOT NULL DEFAULT '';
UPDATE `SettingAuditLog` JOIN `User` ON `User`.`id` = `SettingAuditLog`.`userId` SET `SettingAuditLog`.`username` = `User`.`username`;

ALTER TABLE `SettingAuditLog` DROP FOREIGN KEY `SettingAuditLog_userId_fkey`;
ALTER TABLE `SettingAuditLog` MODIFY `userId` INTEGER NULL;
ALTER TABLE `SettingAuditLog` ADD CONSTRAINT `SettingAuditLog_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
