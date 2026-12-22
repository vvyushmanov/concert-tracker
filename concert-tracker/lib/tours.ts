/** Which concerts make one tour. Pure functions, no React. */
import { NO_FLIGHT_KM } from '@/lib/distance';
import { bestFlight, type FlightBrief } from '@/lib/flights/view';
import { normalizeText } from './concertList';
import { isFestival, primaryArtist, rowArtists, type RowConcert } from './concertRow';

export interface TourConcert extends RowConcert {
  id: number;
}

/**
 * The same event name with the same primary artist is one tour. A festival is
 * on its own: next year's edition is another event. Letter case, accents,
 * punctuation and spacing don't matter: "Tour 2027 – Europe" = "TOUR 2027 - EUROPE".
 */
export function tourKey(c: TourConcert): string {
  if (isFestival(c)) return `festival:${c.id}`;
  const plain = (s: string) => normalizeText(s).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  return `${plain(primaryArtist(c)?.name ?? '')}|${plain(c.eventName)}`;
}

/** A concert as the Tours view needs it. */
export interface TourDateConcert extends TourConcert {
  distanceKm: number | null;
  /** Set once the source stopped listing it (lib/delisted.ts). */
  delistedAt?: number | null;
}

export interface Tour<T extends TourDateConcert = TourDateConcert> {
  key: string;
  /** Every upcoming date, soonest first. */
  dates: T[];
  /** The dates that pass the filters; never empty. */
  matching: T[];
}

export const TOUR_SORTS = ['playcount', 'date', 'distance', 'dates'] as const;
export type TourSort = (typeof TOUR_SORTS)[number];

/** Tours with at least one date that passes, each with all its dates. */
export function groupTours<T extends TourDateConcert>(concerts: T[], passes: (c: T) => boolean = () => true): Tour<T>[] {
  const by = new Map<string, T[]>();
  for (const c of concerts) {
    const key = tourKey(c);
    const dates = by.get(key);
    if (dates) dates.push(c);
    else by.set(key, [c]);
  }
  return Array.from(by, ([key, list]) => {
    const dates = list.sort((a, b) => a.dateStart - b.dateStart || a.id - b.id);
    return { key, dates, matching: dates.filter(passes) };
  }).filter((t) => t.matching.length > 0);
}

/** The followed artists of all the dates, in the order of a row: supports change along a tour. */
export function tourArtists(dates: TourConcert[], query = ''): string[] {
  const artists = new Map(dates.flatMap((c) => c.artists ?? []).map((a) => [a.artist.id, a]));
  return rowArtists({ ...dates[0], artists: Array.from(artists.values()) }, query);
}

/** The dates to plan with: one the source no longer lists only when there is no other. */
export function listedDates<T extends TourDateConcert>(dates: T[]): T[] {
  const listed = dates.filter((c) => c.delistedAt == null);
  return listed.length ? listed : dates;
}

/** The date closest to home among `dates`; null when no distance is known. */
export function closestDate<T extends TourDateConcert>(dates: T[]): T | null {
  return dates.reduce<T | null>((best, c) => (c.distanceKm !== null && (best === null || c.distanceKm < best.distanceKm!) ? c : best), null);
}

/**
 * The date that stands for a tour. The closest one may be the hardest to get
 * to: with real flights it is the one with the best flight. Not when the tour
 * comes within a drive from home, or the tours are sorted by distance.
 */
export function leadDate<T extends TourDateConcert & { flight?: FlightBrief | null }>(dates: T[], byDistance: boolean): { date: T; is: 'flight' | 'closest' | 'next' } {
  const closest = closestDate(dates);
  const drive = closest !== null && closest.distanceKm! < NO_FLIGHT_KM;
  const best = byDistance || drive ? null : bestFlight(dates);
  return best ? { date: best, is: 'flight' } : closest ? { date: closest, is: 'closest' } : { date: dates[0], is: 'next' };
}

/** A sorted copy, by the dates that match; ties go by the first of them. */
export function sortTours<T extends TourDateConcert>(tours: Tour<T>[], sort: TourSort): Tour<T>[] {
  const plays = (t: Tour<T>) =>
    Math.max(0, ...t.matching.flatMap((c) => (c.artists ?? []).map((a) => (a.artist.followed ? (a.artist.playcount ?? 0) : 0))));
  const value: Record<TourSort, (t: Tour<T>) => number> = {
    date: () => 0,
    playcount: (t) => -plays(t),
    distance: (t) => closestDate(listedDates(t.matching))?.distanceKm ?? Infinity,
    dates: (t) => -t.matching.length,
  };
  return tours
    .map((t) => ({ t, v: value[sort](t), first: listedDates(t.matching)[0] }))
    // Not a plain subtraction: Infinity - Infinity is NaN.
    .sort((a, b) => (a.v === b.v ? a.first.dateStart - b.first.dateStart || a.first.id - b.first.id : a.v < b.v ? -1 : 1))
    .map(({ t }) => t);
}
