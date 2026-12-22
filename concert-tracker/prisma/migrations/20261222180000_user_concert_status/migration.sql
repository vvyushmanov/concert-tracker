-- #35: Interested / Going instead of a yes/no star.
-- Additive for the running app: `interested` stays, and the new code keeps
-- writing it (status <> 'NONE'), so the previous image can still read and
-- write this table while the new pod starts, and after a rollback.
--
-- The previous image writes `interested` only. After running it for a while
-- (a rollback), bring `status` back in step before going forward again:
--   UPDATE `UserConcert` SET `status` = CASE
--     WHEN NOT `interested` THEN 'NONE'
--     WHEN `status` = 'GOING' THEN 'GOING' ELSE 'INTERESTED' END;

-- AlterTable
ALTER TABLE `UserConcert` ADD COLUMN `status` ENUM('NONE', 'INTERESTED', 'GOING') NOT NULL DEFAULT 'NONE';

-- Every star becomes "interested". updatedAt stays: the user changed nothing.
UPDATE `UserConcert` SET `status` = 'INTERESTED' WHERE `interested` = true;

-- CreateIndex
CREATE INDEX `UserConcert_userId_status_idx` ON `UserConcert`(`userId`, `status`);

-- DropIndex
DROP INDEX `UserConcert_interested_idx` ON `UserConcert`;

-- DropIndex
DROP INDEX `UserConcert_userId_interested_idx` ON `UserConcert`;
