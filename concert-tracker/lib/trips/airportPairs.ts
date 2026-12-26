/**
 * Several airports at once when somebody looks for a flight (#417): which pairs of them are searched, and what an offer
 * costs with the way to and from its airports, so that those of different ones can be compared. Pure functions, for
 * server and browser.
 */
import { offerCost } from '@/lib/flights/view';

/** One to choose from. */
export interface NamedAirport {
  code: string;
  name: string;
  /** From home, or from the city. */
  km: number;
}
/** 'all': of those there are, also before the page knows them. */
export type Picked = string[] | 'all';
export interface AirportPair {
  home: string;
  city: string;
}

/** `own`: the plan's, looked at until the user picks others. */
export function codesOf(picked: Picked | undefined, own: string, list: NamedAirport[]): string[] {
  if (picked !== 'all') return picked ?? [own];
  return Array.from(new Set([own, ...list.map((a) => a.code)]));
}

/** Each one is a paid request. A ticket there and back is looked for from and to the same two, else they would be squared. */
export const pairsOf = (homes: string[], cities: string[]): AirportPair[] =>
  homes.flatMap((home) => cities.filter((city) => city !== home).map((city) => ({ home, city })));

/** By price and time, as the server sorts those of one pair, and with the rides at both ends of each flight. */
export function costOf(offer: { euros: number; legs: { minutes: number | null }[] }, kmEachWay: number): number {
  const minutes = offer.legs.reduce((sum, l) => sum + (l.minutes ?? 0), 0);
  // Its distance is there and back
  return offerCost({ price: offer.euros, outMinutes: minutes, backMinutes: 0 }, (kmEachWay * offer.legs.length) / 2);
}
