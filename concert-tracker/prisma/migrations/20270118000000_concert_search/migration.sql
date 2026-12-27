-- The concert search (#344): who is asked about next, every question with its price, and every concert an answer names
-- with what became of it. A link that a search has brought says to whom it is news, and a batch when its content was
-- seen. New tables and two empty columns: the release before this one knows none of them.
--
-- If it fails halfway, `prisma migrate resolve --rolled-back <name>` and deploy again. Nothing in it minds a second time.
SET SESSION lock_wait_timeout = 60;

-- AlterTable
ALTER TABLE `ArtistConcert` ADD COLUMN IF NOT EXISTS `tellSince` INTEGER NULL;

-- AlterTable
ALTER TABLE `IngestBatch` ADD COLUMN IF NOT EXISTS `observedAt` INTEGER NULL;

-- CreateTable
CREATE TABLE IF NOT EXISTS `ArtistSearch` (
    `artistId` INTEGER NOT NULL,
    `nextAt` INTEGER NOT NULL,
    `askedAt` INTEGER NULL,
    `answeredAt` INTEGER NULL,
    `failures` INTEGER NOT NULL DEFAULT 0,
    `beyond` VARCHAR(255) NOT NULL DEFAULT '',
    `site` VARCHAR(500) NULL,
    `about` VARCHAR(255) NULL,
    `lookedUpAt` INTEGER NULL,

    INDEX `ArtistSearch_nextAt_idx`(`nextAt`),
    PRIMARY KEY (`artistId`),
    CONSTRAINT `ArtistSearch_artistId_fkey` FOREIGN KEY (`artistId`) REFERENCES `Artist`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE IF NOT EXISTS `SearchAnswer` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `artistId` INTEGER NULL,
    `name` VARCHAR(255) NOT NULL,
    `engine` VARCHAR(20) NOT NULL,
    `model` VARCHAR(60) NOT NULL,
    `question` INTEGER NOT NULL,
    `check` INTEGER NOT NULL,
    `why` VARCHAR(20) NOT NULL,
    `beyond` VARCHAR(255) NOT NULL DEFAULT '',
    `crawled` BOOLEAN NOT NULL,
    `leftOut` INTEGER NOT NULL DEFAULT 0,
    `state` ENUM('ASKED', 'ANSWERED', 'CHECKED', 'FAILED') NOT NULL DEFAULT 'ASKED',
    `failure` VARCHAR(20) NULL,
    `detail` VARCHAR(500) NULL,
    `askedAt` INTEGER NOT NULL,
    `seconds` INTEGER NULL,
    `price` INTEGER NOT NULL,
    `guessed` BOOLEAN NOT NULL DEFAULT true,
    `inputTokens` INTEGER NOT NULL DEFAULT 0,
    `cacheWrites` INTEGER NOT NULL DEFAULT 0,
    `cacheReads` INTEGER NOT NULL DEFAULT 0,
    `outputTokens` INTEGER NOT NULL DEFAULT 0,
    `searches` INTEGER NOT NULL DEFAULT 0,
    `fetches` INTEGER NOT NULL DEFAULT 0,
    `known` INTEGER NULL,
    `knownNamed` INTEGER NULL,
    `knownSeen` INTEGER NULL,
    `missed` TEXT NULL,
    `text` LONGTEXT NULL,

    INDEX `SearchAnswer_artistId_askedAt_idx`(`artistId`, `askedAt`),
    INDEX `SearchAnswer_askedAt_idx`(`askedAt`),
    INDEX `SearchAnswer_state_idx`(`state`),
    PRIMARY KEY (`id`),
    CONSTRAINT `SearchAnswer_artistId_fkey` FOREIGN KEY (`artistId`) REFERENCES `Artist`(`id`) ON DELETE SET NULL ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE IF NOT EXISTS `SearchClaim` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `answerId` INTEGER NOT NULL,
    `day` INTEGER NULL,
    `city` VARCHAR(255) NOT NULL,
    `country` VARCHAR(10) NULL,
    `status` VARCHAR(20) NOT NULL,
    `byOthers` BOOLEAN NOT NULL DEFAULT false,
    `said` TEXT NOT NULL,
    `evidence` TEXT NULL,
    `verdict` VARCHAR(20) NULL,
    `why` VARCHAR(100) NULL,
    `again` BOOLEAN NOT NULL DEFAULT false,
    `tries` INTEGER NOT NULL DEFAULT 0,
    `seenAt` INTEGER NULL,
    `pages` TEXT NULL,
    `confirmed` TEXT NULL,
    `batchId` VARCHAR(255) NULL,
    `dry` BOOLEAN NOT NULL DEFAULT false,
    `fate` VARCHAR(20) NULL,
    `changed` VARCHAR(255) NULL,
    `concertId` INTEGER NULL,
    `sourceId` VARCHAR(64) NULL,
    `storedAt` INTEGER NULL,

    INDEX `SearchClaim_answerId_idx`(`answerId`),
    INDEX `SearchClaim_day_idx`(`day`),
    INDEX `SearchClaim_concertId_idx`(`concertId`),
    INDEX `SearchClaim_storedAt_idx`(`storedAt`),
    PRIMARY KEY (`id`),
    CONSTRAINT `SearchClaim_answerId_fkey` FOREIGN KEY (`answerId`) REFERENCES `SearchAnswer`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
