/**
 * The days of a trip to a concert (#39). A concert's days are midnight UTC
 * (lib/concertDates.ts), a flight's are local calendar days: here both are
 * "2027-01-24". Pure functions.
 */
import { lastDay } from '@/lib/concertDates';
import type { Offer } from './offers';

const DAY = 86400;

export interface ConcertDays {
  dateStart: number;
  dateEnd: number;
}

export const dayOf = (unix: number, plusDays = 0): string => new Date((unix + plusDays * DAY) * 1000).toISOString().slice(0, 10);
/** Midnight UTC of a calendar day, as the database keeps days. */
export const unixOf = (day: string): number => Date.parse(`${day}T00:00:00Z`) / 1000;

/** Fly in the day before, leave the day after. */
export const tripDays = (c: ConcertDays) => ({ out: dayOf(c.dateStart, -1), back: dayOf(lastDay(c), 1) });

/**
 * The other days worth a look: in up to three days before, out up to three days
 * after. The source takes one length of stay and a range of departure days, so
 * one and two nights more than tripDays() are two searches, with five trips.
 * `earliest`: the first day one can still leave.
 */
export function otherDays(c: ConcertDays, earliest: number): { nights: number; firstOut: string; lastOut: string }[] {
  const nights = Math.round((lastDay(c) - c.dateStart) / DAY) + 2;
  return [1, 2].map((more) => ({ nights: nights + more, firstOut: dayOf(Math.max(c.dateStart - (1 + more) * DAY, earliest)), lastOut: dayOf(c.dateStart, -1) }));
}

/** A trip's days in one word, to compare: "2027-01-23 2027-01-25". */
export const daysKey = (out: string, back: string) => `${out} ${back}`;

/** Every trip such a search covers. */
export function tripsOf(stay: { nights: number; firstOut: string; lastOut: string }): string[] {
  const trips: string[] = [];
  for (let out = unixOf(stay.firstOut); out <= unixOf(stay.lastOut); out += DAY) trips.push(daysKey(dayOf(out), dayOf(out, stay.nights)));
  return trips;
}

/**
 * The trips a live search covered, with what it knows of each: Infinity when nothing is on sale
 * or its flights are known, else the lowest price on sale (its flights were not asked for).
 */
export type Searched = Map<string, number>;
/** For the database: "2027-01-23 2027-01-25,2027-01-22 2027-01-25 110". */
export const writeSearched = (s: Searched) => Array.from(s, ([days, price]) => (price === Infinity ? days : `${days} ${price}`)).join(',') || null;
export const readSearched = (text: string | null): Searched =>
  new Map((text ?? '').split(',').filter(Boolean).map((trip) => {
    const [out, back, price] = trip.split(' ');
    return [daysKey(out, back), price === undefined ? Infinity : Number(price)];
  }));

/** On the ground by early afternoon of the first day, and not leaving right after the last show. */
const LANDS_BY = 'T15:00';
const LEAVES_FROM = 'T05:00';

/** All that fitsConcert() asks of an offer's times, in one word: the same for two offers that suit the same concerts. */
export function timesKey(o: Pick<Offer, 'landsAt' | 'leavesAt'>): string {
  const [lands, leaves] = [o.landsAt ?? '', o.leavesAt ?? ''];
  return [lands.slice(0, 10), lands.slice(10) <= LANDS_BY, leaves.slice(0, 10), leaves.slice(10) >= LEAVES_FROM].join(' ');
}

/** The day one needs a bed from: who lands in the small hours needs one for the night that is ending. */
export const firstNight = (landsAt: string): string => dayOf(Date.parse(`${landsAt}Z`) / 1000 - 5 * 3600);

/** At most this many days before the first day and after the last one. */
const SPARE_DAYS = 3;

/** Is this a trip to the whole concert? A 25-hour one that leaves the day before may be too late. */
export function fitsConcert(o: Pick<Offer, 'outDay' | 'backDay' | 'landsAt' | 'leavesAt'>, c: ConcertDays): boolean {
  if (o.outDay < dayOf(c.dateStart, -SPARE_DAYS) || o.backDay > dayOf(lastDay(c), SPARE_DAYS)) return false;
  return landsFor(o, c.dateStart) && leavesAfter(o, lastDay(c));
}
/** Is one there for a concert on this day? */
export const landsFor = (o: Pick<Offer, 'outDay' | 'landsAt'>, day: number): boolean => (o.landsAt ?? `${o.outDay}T23:59`) <= dayOf(day) + LANDS_BY;
/** Is this after the evening of that day, and the night? */
export const leavesAfter = (o: Pick<Offer, 'backDay' | 'leavesAt'>, day: number): boolean => (o.leavesAt ?? o.backDay) >= dayOf(day, 1) + LEAVES_FROM;
