/** How long a stored flight counts (#39): shared by the job that refreshes it and the pages that show it. */
const DAY = 86_400;

/**
 * 'month': what other people found lately for the concert's month (Aviasales).
 * 'live': what is on sale for the concert's days (Ignav).
 */
export type Kind = 'month' | 'live';

export const MONTH_EVERY = 3 * DAY;
/** The nearer the concert, the more often a live price is worth a request. */
export const liveEvery = (daysAhead: number): number => (daysAhead <= 21 ? 3 : daysAhead <= 60 ? 7 : 30) * DAY;
/** An offer not confirmed for a week after its next search was due is not shown any more. */
export const maxAge = (kind: Kind, daysAhead: number): number => (kind === 'month' ? MONTH_EVERY : liveEvery(daysAhead)) + 7 * DAY;

/** The city and days a search was for: a concert that moved is asked again. */
export const tripKey = (c: { cityMappingId: number; dateStart: number; dateEnd: number }) => `${c.cityMappingId}:${c.dateStart}:${c.dateEnd}`;

/** FLIGHTS_JOB_ENABLED=false: no searches, whatever keys are in the settings. For a copy of production, which has production's keys. */
export const flightsEnabled = (env: Record<string, string | undefined> = process.env): boolean =>
  env.FLIGHTS_JOB_ENABLED?.trim().toLowerCase() !== 'false';
