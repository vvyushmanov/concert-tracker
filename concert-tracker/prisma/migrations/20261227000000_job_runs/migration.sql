SET SESSION lock_wait_timeout = 60;

-- A row for every run of a background job (#65). The image before this doesn't know the table.
CREATE TABLE `JobRun` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `job` VARCHAR(50) NOT NULL,
    `scope` VARCHAR(50) NULL,
    `startedBy` VARCHAR(20) NOT NULL,
    `outcome` ENUM('RUNNING', 'DONE', 'PARTIAL', 'FAILED', 'INTERRUPTED') NOT NULL DEFAULT 'RUNNING',
    `exitCode` INTEGER NULL,
    `startedAt` INTEGER NOT NULL,
    `finishedAt` INTEGER NULL,
    `summary` VARCHAR(500) NULL,
    `error` VARCHAR(1000) NULL,

    INDEX `JobRun_job_startedAt_idx`(`job`, `startedAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
