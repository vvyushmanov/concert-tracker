/**
 * The price of the flights of a saved trip, as it went since (#220): which prices are compared, and when they
 * fell enough to tell the user. lib/flights/savedTrips.ts looks them up. Pure functions, for server and browser.
 */
import { DAY_SECONDS as DAY } from '@/lib/concertDates';
import { wayProblems, waysOf, type Plan } from './rules';
import { flightChosen, type Ticket } from './tickets';

/** One look for the flights of a trip. */
export interface Look {
  /** Midnight UTC. */
  day: number;
  /** On sale that day; false: what others found lately. */
  live: boolean;
  /** Null: none was found. */
  euros: number | null;
  /** All the way, waits included. */
  minutes: number | null;
  /** "LIS-PRG VIE-LIS". */
  route: string;
  /** The user had a message about this price. */
  told: boolean;
}
type Found = Look & { euros: number };

export interface Fare {
  /** The flights it is for: fareKey(). */
  key: string;
  live: boolean;
  /** A price a day, the first one is what the others are compared with. May be empty. */
  prices: { day: number; euros: number }[];
  /** The last look, also one that found nothing; null: nobody has looked yet. */
  looked: number | null;
}

/** So long a price counts as today's. */
const FRESH = 21 * DAY;

/** Which flights a plan needs: its days, and the first and the last concert, where they are and when. What is in between changes nothing. */
export function fareKey({ out, back, picks }: Plan): string {
  if (picks.length === 0) return '';
  const [first, last] = [picks[0], picks[picks.length - 1]];
  return [out / DAY, back / DAY, first.city.key, first.day / DAY, last.city.key, last.last / DAY].join(':');
}
/** The same flights when their cities have other numbers. `now`: a city's, for who gets there for a concert on `day`, or leaves after it. Also of a stored key. */
export function rekeyed(key: string, now: (city: number, day: number, there: boolean) => number): string {
  const [flights, ...rest] = key.split(' ');
  const parts = flights.split(':').map(Number);
  if (parts.length !== 6 || parts.some(Number.isNaN)) return key;
  const [out, back, first, firstDay, last, lastDay] = parts;
  return [[out, back, now(first, firstDay * DAY, true), firstDay, now(last, lastDay * DAY, false), lastDay].join(':'), ...rest].join(' ');
}
/** The ways of it by air. */
export const byAir = (plan: Plan): { there: boolean; back: boolean } => {
  const ways = waysOf(plan);
  return { there: ways?.there.by === 'air', back: ways?.back.by === 'air' };
};

const found = (looks: Look[], live: boolean): Found[] => looks.filter((l): l is Found => l.live === live && l.euros !== null);
const isFresh = (list: Found[], today: number): boolean => list.length > 0 && list[list.length - 1].day >= today - FRESH;

/** Prices of one kind only, or a change of the source would look like a cheaper flight: those on sale, while there are any. `looks`: by day, of one key. */
function shown(looks: Look[], today: number): { live: boolean; prices: Found[] } {
  const [onSale, seen] = [found(looks, true), found(looks, false)];
  const live = isFresh(onSale, today) || (onSale.length > 0 && !isFresh(seen, today));
  return { live, prices: live ? onSale : seen };
}

export function fareOf(key: string, looks: Look[], today: number): Fare {
  const { live, prices } = shown(looks, today);
  return { key, live, prices: prices.map(({ day, euros }) => ({ day, euros })), looked: looks.length > 0 ? Math.max(...looks.map((l) => l.day)) : null };
}

/** What the flights of this plan cost now; null: not known, or only for other days or cities. */
export function fareNow(plan: Plan, fare: Fare | null | undefined, today: number): number | null {
  const last = fare?.prices[fare.prices.length - 1];
  return last && fare.key === fareKey(plan) && last.day >= today - FRESH ? last.euros : null;
}

/** Which of the two sources is set up: what others found, and what is on sale. */
export type FareSources = Record<'free' | 'live', boolean>;
/** The free one knows flights there and back only, by the same airports. */
export const isReturn = (plan: Plan): boolean => {
  const { there, back } = byAir(plan);
  return there && back && plan.picks[0].city.key === plan.picks[plan.picks.length - 1].city.key;
};
/** The flights are looked up until so long before the trip. */
export const LAST_LOOK = 2 * DAY;
/** Does anybody look the flights of this plan up? Not for a trip that can't be made as it is planned, nor once a flight is chosen. */
export function isWatched(plan: Plan, { free, live }: FareSources, today: number, tickets: Ticket[] = []): boolean {
  const problems = wayProblems(plan);
  if (plan.out < today + LAST_LOOK || problems.there || problems.back || flightChosen(plan, tickets)) return false;
  const { there, back } = byAir(plan);
  return (live && (there || back)) || (free && isReturn(plan));
}

/** So much cheaper is worth a message, and so near the first price the next drop is a new one. */
const CHEAPER = 0.85;
const UP_AGAIN = 0.95;
/** A flight that takes so much longer is another one, not a cheaper one. */
const LONGER_MINUTES = 180;

export interface Drop {
  /** The first price, and today's. */
  from: number;
  to: number;
}
/**
 * Is today's price one to tell the user about? Once per drop: again only when it had gone up in between, or fell as
 * much once more. By the same airports, and about as fast.
 */
export function dropOf(looks: Look[], today: number): Drop | null {
  const { live, prices } = shown(looks, today);
  const [first, now] = [prices[0], prices[prices.length - 1]];
  if (!first || now === first || now.day !== today || now.told || now.route !== first.route) return null;
  if (now.minutes === null || first.minutes === null || now.minutes > first.minutes + LONGER_MINUTES) return null;
  let from = first.euros;
  // What was told while the prices of the other kind were shown counts, too
  for (const l of looks) {
    if (l === now || l.euros === null) continue;
    if (l.told) from = Math.min(from, l.euros);
    else if (l.live === live && l.euros >= UP_AGAIN * first.euros) from = first.euros;
  }
  return now.euros <= CHEAPER * from ? { from: first.euros, to: now.euros } : null;
}
