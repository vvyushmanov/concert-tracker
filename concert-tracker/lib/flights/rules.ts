/** How long a stored flight counts (#39): shared by the job that refreshes it and the pages that show it. */
const DAY = 86_400;

/**
 * 'month': what other people found lately for the concert's month (Aviasales).
 * 'live': what is on sale for the concert's days (Ignav).
 */
export type Kind = 'month' | 'live';

/** Airlines sell about eleven months ahead. */
export const LAST_DAY_AHEAD = 330;
export const MONTH_EVERY = 3 * DAY;
/** The nearer the concert, the more often a live price is worth a request: never later than when the next, shorter interval begins. */
export const liveEvery = (daysAhead: number): number =>
  (daysAhead <= 21 ? 3 : daysAhead <= 60 ? Math.max(3, Math.min(7, daysAhead - 21)) : Math.max(7, Math.min(30, daysAhead - 60))) * DAY;
/** An offer not confirmed for a week after its next search was due is not shown any more. `daysAhead`: when it was searched. */
export const maxAge = (kind: Kind, daysAhead: number): number => (kind === 'month' ? MONTH_EVERY : liveEvery(daysAhead)) + 7 * DAY;

/** The city and days a search was for: a concert that moved is asked again. */
export const tripKey = (c: { cityMappingId: number; dateStart: number; dateEnd: number }) => `${c.cityMappingId}:${c.dateStart}:${c.dateEnd}`;

const isOn = (value: string | undefined): boolean => value?.trim().toLowerCase() !== 'false';
/** FLIGHTS_JOB_ENABLED=false: the job asks nobody, whatever keys are in the settings. For a copy of production, which has production's keys. */
export const flightsEnabled = (): boolean => isOn(process.env.FLIGHTS_JOB_ENABLED);
/** FLIGHT_SEARCH_ENABLED=false: nor is anybody asked when a user looks for a flight of a trip. */
export const searchEnabled = (): boolean => isOn(process.env.FLIGHT_SEARCH_ENABLED);
