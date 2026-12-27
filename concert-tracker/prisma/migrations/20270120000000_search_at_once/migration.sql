-- A new follow and a new country are searched for at once (#350): which questions were asked like that, and for whom, so
-- one user's list doesn't take what is there for all. The release before writes neither, and that is right for its questions.
SET SESSION lock_wait_timeout = 60;

ALTER TABLE `SearchAnswer`
  ADD COLUMN `atOnce` BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN `userId` INTEGER NULL;

CREATE INDEX `SearchAnswer_userId_askedAt_idx` ON `SearchAnswer`(`userId`, `askedAt`);

ALTER TABLE `SearchAnswer` ADD CONSTRAINT `SearchAnswer_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
