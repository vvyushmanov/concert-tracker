SET SESSION lock_wait_timeout = 60;

-- The message about new concerts in Telegram too (#9).
CREATE TABLE `TelegramChat` (
    `userId` INTEGER NOT NULL,
    `chatId` VARCHAR(32) NULL,
    `name` VARCHAR(100) NULL,
    `codeHash` CHAR(64) NULL,
    `codeUntil` INTEGER NULL,
    `createdAt` INTEGER NOT NULL,
    `updatedAt` INTEGER NOT NULL,

    UNIQUE INDEX `TelegramChat_codeHash_key`(`codeHash`),
    PRIMARY KEY (`userId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `TelegramChat` ADD CONSTRAINT `TelegramChat_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- The image before this shows a message in the bell that was meant for Telegram only. No harm done.
ALTER TABLE `Notification` ADD COLUMN `inApp` BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN `telegramAt` INTEGER NULL,
    ADD COLUMN `telegramTries` INTEGER NOT NULL DEFAULT 0;
