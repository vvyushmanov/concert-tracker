-- #69: more than one image source.
-- Artist.imageSource records where an image came from ('fanart' | 'coverart'),
-- so a better source can replace a fallback later. Every image stored so far
-- came from fanart.tv.
ALTER TABLE `Artist` ADD COLUMN `imageSource` VARCHAR(20) NULL;

UPDATE `Artist` SET `imageSource` = 'fanart' WHERE `imageUrl` IS NOT NULL;

-- "Nothing found" stamps from when fanart.tv was the only source would keep the
-- new one from being asked for up to 30 days: forget them once.
UPDATE `Artist` SET `imageCheckedAt` = NULL
WHERE `imageUrl` IS NULL AND `imageCheckedAt` IS NOT NULL;
