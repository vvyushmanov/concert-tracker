/**
 * Where one sleeps on a trip, and what the user paid for it (#391). The nights of a plan follow from its rides; a
 * price names its city and nights, so one the plan has no such nights for any more is still known. Pure functions,
 * for server and browser. Kept as JSON in Trip.stays.
 */
import { DAY_SECONDS as DAY } from '@/lib/concertDates';
import type { ConcertPlaceFacts } from '@/lib/concertLinks';
import { parseMoney, type Money } from '@/lib/currencies';
import type { City } from './rides';
import { ridesOf, type Plan, type TripConcert, type TripRules } from './rules';

/** The nights in one city, midnight UTC. */
export interface Nights<C = number> {
  /** CityNormalized.id. */
  city: C;
  from: number;
  to: number;
}
/** All of them for one person. */
export type PaidStay<C = number> = Nights<C> & { price: Money };
export interface StayInPlan extends Nights {
  place: City;
  /** Those one sees from there. */
  concerts: TripConcert[];
}

/** More than any trip has. */
export const MAX_STAYS = 20;

const isDay = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0 && v < 2 ** 31 && v % DAY === 0;

/** One as sent by the browser or as stored; `city`: what names a city there. */
export function parseStay<C>(v: unknown, city: (v: unknown) => C | null): PaidStay<C> | null {
  if (typeof v !== 'object' || v === null) return null;
  const s = v as Record<string, unknown>;
  const [where, price] = [city(s.city), parseMoney(s.price)];
  return where !== null && price && isDay(s.from) && isDay(s.to) && s.from < s.to ? { city: where, from: s.from, to: s.to, price } : null;
}
const isCity = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v > 0 && v < 2 ** 31 ? v : null);
/** Null: that is no list of them. */
export function parseStays(v: unknown): PaidStay[] | null {
  if (!Array.isArray(v) || v.length > MAX_STAYS) return null;
  const list = v.map((s) => parseStay(s, isCity));
  return list.some((s) => s === null) ? null : (list as PaidStay[]);
}
export const storeStays = (stays: PaidStay[]): string | null => (stays.length > 0 ? JSON.stringify(stays) : null);
/** As they are stored. */
export function readStays(stored: string | null): PaidStay[] {
  try {
    return parseStays(JSON.parse(stored ?? '[]')) ?? [];
  } catch {
    return [];
  }
}

/** Where one sleeps from the day one leaves to the day one is back. After a ride it is the next city. */
export function staysOf(plan: Plan, rules: Pick<TripRules, 'rideHours'>): StayInPlan[] {
  if (plan.picks.length === 0) return [];
  const rides = ridesOf(plan.picks, rules);
  return [plan.picks[0].city, ...rides.map((r) => r.to)].flatMap((place, i) => {
    const [from, to] = [rides[i - 1]?.day ?? plan.out, rides[i]?.day ?? plan.back];
    const [first, last] = [rides[i - 1]?.before, rides[i]?.after];
    const [a, b] = [first ? plan.picks.indexOf(first) : 0, last ? plan.picks.indexOf(last) : plan.picks.length - 1];
    return from < to ? [{ city: place.key, from, to, place, concerts: plan.picks.slice(a, b + 1) }] : [];
  });
}
export const nightsOf = ({ from, to }: Pick<Nights, 'from' | 'to'>): number => (to - from) / DAY;

const same = (a: Nights, b: Nights): boolean => a.city === b.city && a.from === b.from && a.to === b.to;
export const paidFor = (stay: Nights, paid: PaidStay[]): PaidStay | null => paid.find((p) => same(p, stay)) ?? null;
/** With this price for these nights; null: without one. */
export const withStay = (paid: PaidStay[], { city, from, to }: Nights, price: Money | null): PaidStay[] =>
  [...paid.filter((p) => !same(p, { city, from, to })), ...(price ? [{ city, from, to, price }] : [])];
/** Those the plan has no such nights for any more. */
export const looseStays = (stays: Nights[], paid: PaidStay[]): PaidStay[] => paid.filter((p) => !stays.some((s) => same(s, p)));

/** What the search for a room near it is given: the venue when all its concerts are at one, else the city. */
export function placeOf({ place, concerts }: StayInPlan): ConcertPlaceFacts {
  const venues = new Set(concerts.map((c) => `${c.city.name}|${c.venue}`));
  const at = venues.size === 1 ? concerts[0] : null;
  return { venue: at?.venue ?? '', postalCode: null, cityMapping: { originalCity: at?.city.name ?? place.name }, countryObj: { name: place.countryName, code: place.country } };
}
