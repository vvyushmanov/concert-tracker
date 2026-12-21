-- A batch whose records were not all written keeps the unwritten ones (#60).
ALTER TABLE `IngestBatch` MODIFY `status` ENUM('PENDING', 'PROCESSING', 'DONE', 'PARTIAL', 'ERROR') NOT NULL DEFAULT 'PENDING';
