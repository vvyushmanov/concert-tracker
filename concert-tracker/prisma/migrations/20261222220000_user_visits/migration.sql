-- When a user last opened the concerts page, and up to when its concerts count
-- as seen (#40, lib/visits.ts). NULL until the first visit after this release:
-- nothing is new then. The previous image ignores both columns.
ALTER TABLE `User`
    ADD COLUMN `lastLoadAt` INTEGER NULL,
    ADD COLUMN `seenUntil` INTEGER NULL;
