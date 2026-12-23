SET SESSION lock_wait_timeout = 60;

-- Spotify has photos too (#181): ask again about artists whose ID there is known already and who
-- have a release cover or nothing. Those who get their ID later are asked about then.
UPDATE `Artist` SET `imageCheckedAt` = NULL
WHERE `spotifyId` IS NOT NULL AND `imageCheckedAt` IS NOT NULL AND (`imageUrl` IS NULL OR `imageSource` = 'coverart');
