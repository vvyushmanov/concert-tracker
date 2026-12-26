/**
 * Trains and buses out of the timetables, for a ride of a trip (#222): which ones to look for, which
 * one is the best, and what is wrong with it. Pure functions, for server and browser. Who is asked: rideTimes.ts.
 */
import { concertDayKey, DAY_SECONDS as DAY } from '@/lib/concertDates';
import { formatHours } from '@/lib/flights/view';
import { clash, EARLY_RIDE_HOURS, type Ride, type TripRules } from './rules';
import { plural } from './view';

/** The part of the day one leaves in. */
export type Part = 'early' | 'day' | 'evening';
/** The first hour one leaves, there, and how many hours are looked at. */
export const WINDOW: Record<Part, { from: number; hours: number }> = {
  early: { from: 5, hours: 4 },
  day: { from: 7, hours: 7 },
  evening: { from: 17, hours: 5 },
};
export const PART: Record<Ride['when'], Part> = { 'early, before work': 'early', 'during the day': 'day', 'after work': 'evening' };
/** The latest one may be there: at one's desk, or in time for a concert that evening; who leaves after work misses the support at worst. */
const DESK = '10:00';
const CONCERT: Record<Part, string> = { early: DESK, day: '18:00', evening: '20:00' };

/** One end of a ride: a city's CityNormalized.id, or where the user lives. */
export type End = number | 'home';
/** A question to the timetables. */
export interface Ask {
  from: End;
  to: End;
  day: number;
  part: Part;
}
export const askKey = ({ from, to, day, part }: Ask): string => `${from}>${to} ${day} ${part}`;

/** From station to station, without the way to the first and from the last one. Times are those of each place. */
export interface Connection {
  /** "18:10". */
  leaves: string;
  arrives: string;
  /** Days later that it arrives. */
  nights: number;
  minutes: number;
  /** From the middle of one city to the middle of the other: a bus from the airport is no quicker one. */
  door: number;
  changes: number;
  from: string;
  to: string;
  /** "RJX 52", "FlixBus 060". */
  lines: string[];
}

/** 'later': the timetables of that day aren't out yet. An empty list: they have nothing. */
export type Times = Connection[] | 'later';
/** What is known for a ride; `times` null: nothing. `like`: the day these times are of, while those of the ride's own day aren't out yet (#386). */
export interface Known {
  times: Times | null;
  like: number | null;
}

/** So far ahead every timetable is out, also those of buses. */
const OUT_DAYS = 42;
/** Christmas and New Year have timetables of their own. */
const isHoliday = (day: number): boolean => { const key = concertDayKey(day).slice(5); return key >= '12-19' || key <= '01-06'; };
/** The same day of the week a few weeks from now, whose trains and buses are about those of `day`. null: `day` is no later. */
export function similarDay(day: number, today: number): number | null {
  let like = day - Math.ceil((day - today - OUT_DAYS * DAY) / (7 * DAY)) * 7 * DAY;
  while (isHoliday(like)) like += 7 * DAY;
  return like < day ? like : null;
}

/** A change is worth so many minutes. */
const PER_CHANGE = 20;
const effort = (c: Connection): number => c.door + PER_CHANGE * c.changes;
export const byEffort = (a: Connection, b: Connection): number => effort(a) - effort(b);
/** As it is shown: 6 h and a minute is not over 6 h. */
const hoursOf = (c: Connection): number => Math.round(c.minutes / 6) / 10;
const inTime = (c: Connection, part: Part, concert: boolean): boolean => {
  const latest = part === 'early' ? DESK : concert ? CONCERT[part] : null;
  return latest === null || (c.nights === 0 && c.arrives <= latest);
};

/** The easiest one that is there in time, before midnight and no longer than the user's limit, or as much of that as there is; else the first to be there. */
export function bestOf(list: Connection[], part: Part, concert: boolean, rideHours = Infinity): Connection | null {
  const good = list.filter((c) => inTime(c, part, concert));
  const short = good.filter((c) => hoursOf(c) <= rideHours);
  const today = short.filter((c) => c.nights === 0);
  if (good.length === 0) return [...list].sort((a, b) => a.nights - b.nights || (a.arrives < b.arrives ? -1 : 1))[0] ?? null;
  return [...[today, short, good].find((l) => l.length > 0)!].sort(byEffort)[0];
}

export const lateText = (c: Connection, part: Part, concert: boolean): string =>
  inTime(c, part, concert) ? '' : `The first one is there at ${c.arrives}${c.nights > 0 ? ' the next day' : ''}${concert ? ', too late for the concert' : ', after work has begun'}`;

/** The best one for a ride between two concerts. Before work there is less time than the user's limit. */
export const bestRide = (ride: Ride, list: Connection[], { rideHours }: Pick<TripRules, 'rideHours'>): Connection | null => {
  const part = PART[ride.when];
  return bestOf(list, part, ride.first && part === 'day', part === 'early' ? Math.min(rideHours, EARLY_RIDE_HOURS) : rideHours);
};

/** What is wrong with a ride, now that its time is known: the estimate may have been too long or too short. */
export function rideProblem(ride: Ride, best: Connection, rules: Pick<TripRules, 'rideHours'>): string {
  const part = PART[ride.when];
  return clash(ride.after, ride.before, rules, hoursOf(best)) || lateText(best, part, ride.first && part === 'day');
}

/** "18:10 – 22:38 · 4.5 h, direct". */
export const connectionText = (c: Connection): string =>
  `${c.leaves} – ${c.arrives}${c.nights > 0 ? ' the next day' : ''} · ${formatHours(c.minutes)}, ${c.changes === 0 ? 'direct' : plural(c.changes, 'change')}`;
/** "RJX 52, Wien Hauptbahnhof → Praha hl.n." */
export const linesText = (c: Connection): string => `${c.lines.join(', ')}: ${c.from} → ${c.to}`;
