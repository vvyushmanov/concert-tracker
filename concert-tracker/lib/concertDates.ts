/**
 * Concert dates are calendar days, not instants.
 *
 * The sources give a day without a start time, so `Concert.dateStart` and
 * `Concert.dateEnd` hold that day as midnight UTC (unix seconds). The day is the
 * local day at the venue; the timestamp is only its encoding. Never format it
 * in the viewer's time zone (a viewer west of UTC would see the day before),
 * and never compare it with "now" (the concert would vanish at 00:00 UTC on its
 * own day). Use the helpers below instead.
 *
 * Pure functions, safe on the server and in the browser.
 */

export const DAY_SECONDS = 86400;

/** Midnight UTC of the UTC day that contains `unixSeconds`. */
export function utcDayStart(unixSeconds: number): number {
  return Math.floor(unixSeconds / DAY_SECONDS) * DAY_SECONDS;
}

/** The calendar day that `date` is on in the local zone, in the encoding of concert days: the way back from concertDay(). */
export function localDay(date: Date): number {
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 1000;
}

/**
 * The viewer's "today" in the same encoding as concert days: their local
 * calendar date, as midnight UTC. Pass `now` for tests.
 */
export function viewerToday(now: Date = new Date()): number {
  return localDay(now);
}

/**
 * The earliest "today" any viewer on Earth can have right now (UTC−12 is at most
 * one calendar day behind UTC). The server can't know the viewer's time zone, so
 * it keeps everything from this day on and the browser trims with viewerToday().
 */
export function earliestToday(nowSeconds: number = Math.floor(Date.now() / 1000)): number {
  return utcDayStart(nowSeconds) - DAY_SECONDS;
}

/** A concert's last day; falls back to its first day when dateEnd is missing or before it. */
export function lastDay(concert: { dateStart: number; dateEnd?: number | null }): number {
  const end = concert.dateEnd ?? concert.dateStart;
  return end >= concert.dateStart ? end : concert.dateStart;
}

/** Upcoming means the concert's last day is today or later (for the given today). */
export function isUpcoming(
  concert: { dateStart: number; dateEnd?: number | null },
  today: number
): boolean {
  return lastDay(concert) >= today;
}

/**
 * A Date in the viewer's local zone that shows the concert's calendar day, for
 * date-fns `format()` and `toLocaleDateString()`. Only use it for display.
 */
export function concertDay(unixSeconds: number): Date {
  const d = new Date(unixSeconds * 1000);
  return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

/** `yyyy-MM-dd` of the concert's calendar day (for grouping by day). */
export function concertDayKey(unixSeconds: number): string {
  return new Date(unixSeconds * 1000).toISOString().slice(0, 10);
}

/** Midnight UTC of a `yyyy-MM-dd` day; null when it isn't one ("2027-02-30"). */
export function parseDayKey(key: string): number | null {
  const seconds = /^\d{4}-\d{2}-\d{2}$/.test(key) ? Date.parse(`${key}T00:00:00Z`) / 1000 : NaN;
  return Number.isFinite(seconds) && concertDayKey(seconds) === key ? seconds : null;
}

/** `yyyy-MM` of the calendar month that `date` is in, in the local zone. */
export function monthKey(date: Date): string {
  return concertDayKey(localDay(date)).slice(0, 7);
}

/** The first day of a `yyyy-MM` month, for display as concertDay(); null when it isn't one, or is centuries away from any concert. */
export function parseMonthKey(key: string | null): Date | null {
  const first = /^(19[7-9]|2\d\d)\d-\d\d$/.test(key ?? '') ? parseDayKey(`${key}-01`) : null;
  return first === null ? null : concertDay(first);
}

/** True when the concert starts and ends on the same calendar day. */
export function isSingleDay(concert: { dateStart: number; dateEnd?: number | null }): boolean {
  return utcDayStart(lastDay(concert)) === utcDayStart(concert.dateStart);
}

/**
 * Today as the server sees it: the current UTC day. For counts computed on the
 * server (no browser to trim the earliestToday() buffer) and as the first
 * render's day of client lists, so server and browser render the same markup.
 */
export function serverToday(nowSeconds: number = Math.floor(Date.now() / 1000)): number {
  return utcDayStart(nowSeconds);
}
