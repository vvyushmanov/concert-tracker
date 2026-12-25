-- An admin has looked at a concert that only a search has found (#348): right, or wrong. What was wrong stays wrong,
-- though its page still has it. The release before doesn't know the columns, and nothing is lost by that.
SET SESSION lock_wait_timeout = 60;

ALTER TABLE `SearchClaim`
  ADD COLUMN `judged` VARCHAR(10) NULL,
  ADD COLUMN `judgedAt` INTEGER NULL,
  ADD COLUMN `judgedWhy` VARCHAR(255) NULL;

CREATE INDEX `SearchClaim_judged_idx` ON `SearchClaim`(`judged`);

ALTER TABLE `ConcertSource` ADD COLUMN `wrongAt` INTEGER NULL;
