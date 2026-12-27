/**
 * The two flight sources (#39), docs/FLIGHTS.md. Only airports, dates and the
 * currency are sent. Server only.
 */
import { linkFrom } from '@/lib/trips/tickets';
import { fromAviasales, fromIgnav, fromIgnavFlights, fromIgnavLegs, type LegsOffer, type Offer, type StoredOffer } from './offers';

export type Source = 'aviasales' | 'ignav';

/** A source that did not answer is not a source that said "nothing" (as in lib/providers/lookup.ts). */
export type Answer<T> =
  | { kind: 'ok'; value: T }
  /** No answer this time: too many requests, an error on their side, a timeout. */
  | { kind: 'retry'; detail: string; afterSeconds?: number }
  /** They refuse us: a wrong key (401, 403) or no requests left (402). */
  | { kind: 'refused'; status: number; detail: string };

const TIMEOUT_MS = { aviasales: 30_000, ignav: 90_000 };

function retryAfter(header: string | null): number | undefined {
  if (!header) return undefined;
  const seconds = /^\d+$/.test(header.trim()) ? Number(header) : (Date.parse(header) - Date.now()) / 1000;
  return Number.isFinite(seconds) && seconds > 0 ? Math.ceil(Math.min(seconds, 86_400)) : undefined;
}

/** Airports Aviasales has no code for, or no flights to: each is asked about once until the next restart. */
const unknownAirports = new Set<string>();

async function ask<T>(source: Source, what: string, url: string, init: RequestInit, read: (body: unknown) => T | null, nothing: T): Promise<Answer<T>> {
  try {
    const r = await fetch(url, { ...init, cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT_MS[source]) });
    const body: unknown = await r.json().catch(() => null);
    if (r.ok) {
      const value = read(body);
      return value === null ? { kind: 'retry', detail: `HTTP ${r.status} without the expected data` } : { kind: 'ok', value };
    }
    // Ignav's error is an object with a code, Aviasales' is a sentence.
    const error = (body as { error?: { code?: unknown } | string | null } | null)?.error;
    const code = typeof error === 'string' ? error : error?.code;
    const detail = `HTTP ${r.status}${typeof code === 'string' ? ` (${code.slice(0, 80)})` : ''}`;
    if ([401, 402, 403].includes(r.status)) return { kind: 'refused', status: r.status, detail };
    // Ignav's 424 is "couldn't complete, try again", except for dates it doesn't sell yet.
    const retryable = r.status === 408 || r.status === 429 || r.status >= 500 || (r.status === 424 && code !== 'unsupported_search');
    if (retryable) return { kind: 'retry', detail, afterSeconds: retryAfter(r.headers.get('retry-after')) };
    // A request they don't take, such as an airport they don't know: the same tomorrow.
    const unknown = typeof error === 'string' && /(?:unknown location code `|airport )([A-Z]{3})\b/.exec(error)?.[1];
    if (unknown) {
      if (unknownAirports.has(unknown)) return { kind: 'ok', value: nothing };
      unknownAirports.add(unknown);
    }
    console.warn(`[job=flights] ${source}: ${detail} for ${what}, taken as "no flights"`);
    return { kind: 'ok', value: nothing };
  } catch (e) {
    return { kind: 'retry', detail: e instanceof Error && e.name === 'TimeoutError' ? 'timeout' : 'connection error' };
  }
}

const listOf = <T>(items: unknown, read: (v: unknown) => T | null): T[] | null =>
  Array.isArray(items) ? items.map(read).filter((x): x is T => x !== null) : null;

/** Round trips other people found lately, for any days of these months ("2027-01"), the cheapest first. */
export function aviasalesMonth(token: string, from: string, to: string, outMonth: string, backMonth: string): Promise<Answer<Offer[]>> {
  if (unknownAirports.has(from) || unknownAirports.has(to)) return Promise.resolve({ kind: 'ok', value: [] });
  const query = new URLSearchParams({
    origin: from, destination: to, departure_at: outMonth, return_at: backMonth,
    one_way: 'false', direct: 'false', sorting: 'price', currency: 'eur', limit: '1000',
  });
  return ask('aviasales', `${from}–${to} ${outMonth}/${backMonth}`, `https://api.travelpayouts.com/aviasales/v3/prices_for_dates?${query}`, { headers: { 'X-Access-Token': token } },
    (body) => listOf((body as { data?: unknown } | null)?.data, fromAviasales), []);
}

/** The market sets the currency: Germany's is the euro. */
const SEARCH = { max_stops: 2, market: 'DE' };
const ignav = <T>(key: string, path: string, route: string, body: object, read: (body: unknown) => T | null, nothing: T) =>
  ask('ignav', `${route} (${path})`, `https://ignav.com/api/fares/${path}`, {
    method: 'POST',
    headers: { 'X-Api-Key': key, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }, read, nothing);

/** Round trips on sale now for these days ("2027-01-23"). One paid request. */
export const ignavRoundTrip = (key: string, from: string, to: string, out: string, back: string): Promise<Answer<Offer[]>> =>
  ignav(key, 'round-trip', `${from}–${to}`, { origin: from, destination: to, departure_date: out, return_date: back, ...SEARCH },
    (body) => listOf((body as { itineraries?: unknown } | null)?.itineraries, fromIgnav), []);

/** One flight of a trip: "LIS", "PRG", "2027-01-23". */
export interface Leg {
  from: string;
  to: string;
  day: string;
}

const routeOf = (legs: Leg[]): string => legs.map((l) => `${l.from}–${l.to}`).join(', ');
const byLegs = (legs: Leg[]) => ({ legs: legs.map((l) => ({ origin: l.from, destination: l.to, departure_date: l.day })) });

/** One ticket for these flights, on sale now: into one city and home from another, or one way. One paid request. */
export const ignavLegs = (key: string, legs: Leg[]): Promise<Answer<LegsOffer[]>> =>
  ignav(key, 'search', routeOf(legs), { ...byLegs(legs), ...SEARCH },
    (body) => listOf((body as { itineraries?: unknown } | null)?.itineraries, (v) => fromIgnavLegs(v, legs.length)), []);

/** The same with all about each flight, for one who chooses. One paid request. */
export const ignavOnSale = (key: string, legs: Leg[]): Promise<Answer<StoredOffer[]>> => {
  const [out, back] = legs;
  const isReturn = legs.length === 2 && out.from === back.to && out.to === back.from;
  return ignav(key, isReturn ? 'round-trip' : 'search', routeOf(legs), { ...(isReturn ? { origin: out.from, destination: out.to, departure_date: out.day, return_date: back.day } : byLegs(legs)), ...SEARCH },
    (body) => listOf((body as { itineraries?: unknown } | null)?.itineraries, (v) => fromIgnavFlights(v, legs.length)), []);
};

/** Where a flight is sold. */
export interface Seller {
  name: string;
  href: string;
  euros: number | null;
  /** The way it sells, when it isn't all of them: 0 or 1. */
  leg: number | null;
}
/** Of each kind of ticket so many sellers. */
const SELLERS = 3;
/** Where what ignavOnSale() found is sold: the airline first, then the cheapest. One paid request. */
export const ignavSellers = (key: string, id: string, legs: number): Promise<Answer<Seller[]>> =>
  ignav(key, 'booking-links', 'a chosen flight', { ignav_id: id }, (body) => {
    const options = (body as { booking_options?: unknown } | null)?.booking_options;
    if (!Array.isArray(options)) return null;
    return options.slice(0, 4).flatMap((o) => {
      const ways: number[] = Array.isArray(o?.leg_indexes) ? o.leg_indexes : Array.isArray(o?.legs) ? o.legs.map((l: unknown) => (l === 'inbound' ? 1 : 0)) : [];
      const all = (Array.isArray(o?.links) ? o.links : []).flatMap((l: any) => {
        const href = linkFrom(l?.url);
        if (!href || typeof l.provider_name !== 'string') return [];
        const euros = l.price?.currency === 'EUR' && typeof l.price.amount === 'number' ? Math.round(l.price.amount) : null;
        return [{ name: l.provider_name.slice(0, 60), href, euros, leg: ways.length === 1 && legs > 1 ? ways[0] : null, airline: l.provider_type === 'airline' }];
      });
      all.sort((a: any, b: any) => Number(b.airline) - Number(a.airline) || (a.euros ?? Infinity) - (b.euros ?? Infinity));
      const once = all.filter((l: any, i: number) => all.findIndex((m: any) => m.name === l.name) === i);
      return once.slice(0, SELLERS).map(({ name, href, euros, leg }: Seller) => ({ name, href, euros, leg }));
    });
  }, []);

/** The lowest price of a single ticket for each day of a range of 31 at most ("2027-01-23"). One paid request. */
export const ignavDays = (key: string, from: string, to: string, first: string, last: string): Promise<Answer<{ day: string; price: number }[]>> =>
  ignav(key, 'cheapest-dates', `${from}–${to}`, { origin: from, destination: to, departure_date_range: { start: first, end: last }, ...SEARCH },
    (body) => listOf((body as { dates?: unknown } | null)?.dates, (v) => {
      const { departure_date: day, price } = v as { departure_date?: string; price?: { amount?: number; currency?: string } | null };
      return day && price?.currency === 'EUR' && typeof price.amount === 'number' ? { day, price: Math.round(price.amount) } : null;
    }), []);

export interface DayPrice {
  out: string;
  back: string;
  price: number;
}

/** The lowest price for each departure day of a range, coming back `nights` later. One paid request. */
export const ignavCheapestDays = (key: string, from: string, to: string, firstOut: string, lastOut: string, nights: number): Promise<Answer<DayPrice[]>> =>
  ignav(key, 'cheapest-dates', `${from}–${to}`, { origin: from, destination: to, departure_date_range: { start: firstOut, end: lastOut }, stay_days: nights, ...SEARCH },
    (body) => listOf((body as { dates?: unknown } | null)?.dates, (v) => {
      const { departure_date: out, return_date: back, price } = v as { departure_date?: string; return_date?: string; price?: { amount?: number; currency?: string } | null };
      return out && back && price?.currency === 'EUR' && typeof price.amount === 'number' ? { out, back, price: price.amount } : null;
    }), []);
