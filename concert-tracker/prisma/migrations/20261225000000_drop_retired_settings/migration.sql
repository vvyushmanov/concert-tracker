SET SESSION lock_wait_timeout = 60;

-- Settings of the retired scraper (#70). The image before this one may still run while this
-- does: it takes a missing row as "not set".
DELETE FROM `Setting` WHERE `key` IN ('WEBSHARE_PROXY_URL', 'COUNTRY_CODES', 'MIN_PLAYCOUNT');
