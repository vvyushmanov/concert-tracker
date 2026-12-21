-- Concert dates are calendar days, stored as midnight UTC (#31).
-- The writer parsed "YYYY-MM-DD" in the process's local time zone, so rows
-- ingested by a process at UTC+4 landed on 20:00 UTC of the day before.
-- Round every date to the nearest midnight UTC (right for any offset within
-- ±12h), then make sure no concert ends before it starts.
UPDATE `Concert` SET `dateStart` = ROUND(`dateStart` / 86400) * 86400 WHERE MOD(`dateStart`, 86400) <> 0;
UPDATE `Concert` SET `dateEnd` = ROUND(`dateEnd` / 86400) * 86400 WHERE MOD(`dateEnd`, 86400) <> 0;
UPDATE `Concert` SET `dateEnd` = `dateStart` WHERE `dateEnd` < `dateStart`;
