-- #32: Armenia was stored with the placeholder code 'xx' (UNIQUE), which blocked
-- every later unknown country. Give it its ISO code, unless an 'am' row exists.
-- The derived table avoids MariaDB's "can't specify target table for update".
UPDATE `Country`
SET `code` = 'am'
WHERE `code` = 'xx'
  AND `name` = 'Armenia'
  AND NOT EXISTS (SELECT 1 FROM (SELECT `id` FROM `Country` WHERE `code` = 'am') AS `existing`);
