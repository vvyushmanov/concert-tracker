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
import { chosenFor, ticketName, type Stretch, type Ticket } from './tickets';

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

/** Who gets there before this needs a bed for the night that is ending, as lib/flights/tripDays.ts has it. */
const MORNING = '05:00';

/**
 * Where one sleeps from the day one leaves to the day one is back. After a ride it is the next city. A night on the
 * way there needs no bed: known of a flight or train that is chosen (`tickets`).
 */
export function staysOf(plan: Plan, rules: Pick<TripRules, 'rideHours'> & { tickets?: Ticket[] }): StayInPlan[] {
  if (plan.picks.length === 0) return [];
  const rides = ridesOf(plan.picks, rules);
  const { of } = chosenFor(plan, rules, rules.tickets ?? []);
  const firstNight = (way: Stretch): number => {
    const leg = of(way)?.leg;
    return leg && leg.nights > 0 ? leg.day + (leg.nights - (leg.arrives < MORNING ? 1 : 0)) * DAY : way.day;
  };
  return [plan.picks[0].city, ...rides.map((r) => r.to)].flatMap((place, i) => {
    const ride = rides[i - 1];
    const from = firstNight(ride ? { start: ride.from.key, end: ride.to.key, day: ride.day } : { start: 'home', end: place.key, day: plan.out });
    const to = rides[i]?.day ?? plan.back;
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

type Made = { plan: Plan; tickets: Ticket[] };
/** What is chosen or paid for and has a place before a change, but none after it, in words: "Flight TP 1234", "housing in Wien". */
export function leftOut(before: Made, after: Made, rules: Pick<TripRules, 'rideHours'>, paid: PaidStay[]): string[] {
  const loose = ({ plan, tickets }: Made) => chosenFor(plan, rules, tickets).loose;
  const stays = ({ plan, tickets }: Made) => staysOf(plan, { ...rules, tickets });
  const [was, had] = [loose(before), stays(before)];
  return [
    ...loose(after).filter((t) => !was.includes(t)).map(ticketName),
    ...looseStays(stays(after), paid).flatMap((s) => had.find((n) => same(n, s)) ?? []).map((n) => `housing in ${n.place.name}`),
  ];
}

/** What the search for a room near it is given: the venue when all its concerts are at one, else the city. */
export function placeOf({ place, concerts }: StayInPlan): ConcertPlaceFacts {
  const venues = new Set(concerts.map((c) => `${c.city.name}|${c.venue}`));
  const at = venues.size === 1 ? concerts[0] : null;
  return { venue: at?.venue ?? '', postalCode: null, cityMapping: { originalCity: at?.city.name ?? place.name }, countryObj: { name: place.countryName, code: place.country } };
}
