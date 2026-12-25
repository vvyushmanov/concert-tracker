-- What else pages call an artist (#350), from MusicBrainz: "მგზავრები" of Mgzavrebi. The release before neither reads nor writes it.
SET SESSION lock_wait_timeout = 60;

ALTER TABLE `ArtistSearch` ADD COLUMN `names` VARCHAR(1000) NULL;
