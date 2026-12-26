-- What else pages call an artist (#350), from MusicBrainz: "მგზავრები" of Mgzavrebi. The release before neither reads nor writes it.
SET SESSION lock_wait_timeout = 60;

ALTER TABLE `ArtistSearch` ADD COLUMN `names` VARCHAR(1000) NULL;

-- Whom we have of an MBID. With it the look-up locks that one MBID, not the whole table, before it adds an artist.
ALTER TABLE `Artist` ADD INDEX IF NOT EXISTS `Artist_mbid_idx` (`mbid`);
