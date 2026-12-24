SET SESSION lock_wait_timeout = 60;

-- When the last page of each status was finished (#263): the schedule asks once a minute, and read the
-- whole table for it. It begins with `status`, so it does what the index on that alone did.
ALTER TABLE `IngestBatch`
  ADD INDEX IF NOT EXISTS `IngestBatch_status_finishedAt_idx` (`status`, `finishedAt`),
  DROP INDEX IF EXISTS `IngestBatch_status_idx`;
