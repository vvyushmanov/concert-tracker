/**
 * Flight offers (#39): what both sources answer, in one shape, and which offer
 * a concert shows. Pure functions.
 */
import type { FlightOffer, Journey } from '@/lib/trips/tickets';
import { timesKey } from './tripDays';
import { offerCost } from './view';

/** A round trip as offered by a source. */
export interface Offer {
  /** Departure and arrival airport of the way there. */
  from: string;
  to: string;
  /** Euros, both ways together. */
  price: number;
  /** Door of the airport to door of the airport, waits included. */
  outMinutes: number;
  backMinutes: number;
  outStops: number;
  backStops: number;
  /** Local departure days, "2027-01-14". */
  outDay: string;
  backDay: string;
  /** Local time of landing there and of leaving again, "2027-01-14T19:20". */
  landsAt?: string;
  leavesAt?: string;
  /** Its name; null when several share the trip, or it is one we can't name. */
  airline: string | null;
  /** When somebody saw the price, unix seconds; null: now, a live offer. */
  pricedAt: number | null;
}

const DAY = /^\d{4}-\d{2}-\d{2}/;
const day = (v: unknown): string | null => (typeof v === 'string' ? (DAY.exec(v)?.[0] ?? null) : null);
const time = (v: unknown): string | undefined => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v) ? v.slice(0, 16) : undefined);
const count = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null);
const minutes = (v: unknown): number | null => (typeof v === 'number' && v > 0 && v < 10_000 ? Math.round(v) : null);
const euros = (v: unknown): number | null => (typeof v === 'number' && v > 0 && v < 100_000 ? Math.round(v) : null);
const code = (v: unknown): string | null => (typeof v === 'string' && /^[A-Z]{3}$/.test(v) ? v : null);
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 64) : null);

/**
 * The real length of each way of an Aviasales offer. `duration_to` and
 * `duration_back` are the time in the air: a trip with a night at an airport
 * reads like a direct one. The ticket in `link` has it: `t=` is the airline,
 * then per way two timestamps, six digits of minutes and the airports.
 */
function aviasalesMinutes(link: unknown): [number, number] | null {
  const ticket = typeof link === 'string' ? /[?&]t=([^&_]+)/.exec(link)?.[1] : undefined;
  if (!ticket) return null;
  const ways = Array.from(ticket.matchAll(/\d{10}\d{10}(\d{6})[A-Z]{6,}/g), (m) => Number(m[1]));
  return ways.length === 2 ? [ways[0], ways[1]] : null;
}

/** Local time `minutes` after a departure, as clocks show it where `zone` ("…+01:00") is. */
function landing(departure: unknown, minutes: number | null, zone: unknown): string | undefined {
  const offset = typeof zone === 'string' ? /([+-])(\d{2}):?(\d{2})$/.exec(zone) : null;
  const left = typeof departure === 'string' ? Date.parse(departure) : NaN;
  if (Number.isNaN(left) || minutes === null || !(offset || String(zone).endsWith('Z'))) return undefined;
  const shift = offset ? (offset[1] === '-' ? -1 : 1) * (Number(offset[2]) * 60 + Number(offset[3])) : 0;
  return new Date(left + (minutes + shift) * 60_000).toISOString().slice(0, 16);
}

/** "search_date=21122026" in the link: the day the price was found. */
function foundOn(link: unknown): number | null {
  const m = typeof link === 'string' ? /[?&]search_date=(\d{2})(\d{2})(\d{4})/.exec(link) : null;
  return m ? Date.UTC(Number(m[3]), Number(m[2]) - 1, Number(m[1])) / 1000 : null;
}

/** Aviasales names airlines by code; the ones that fly to concerts. An unknown code says nothing to people: no name then. */
const AIRLINES: Record<string, string> = {
  W6: 'Wizz Air', W4: 'Wizz Air', W9: 'Wizz Air', '5W': 'Wizz Air', FR: 'Ryanair', RK: 'Ryanair', U2: 'easyJet', EC: 'easyJet', DS: 'easyJet', VY: 'Vueling', EW: 'Eurowings',
  PC: 'Pegasus', TK: 'Turkish Airlines', VF: 'AJet', XQ: 'SunExpress', LH: 'Lufthansa', OS: 'Austrian', LX: 'SWISS', SN: 'Brussels Airlines', AF: 'Air France',
  KL: 'KLM', TO: 'Transavia', HV: 'Transavia', BA: 'British Airways', IB: 'Iberia', UX: 'Air Europa', TP: 'TAP', LO: 'LOT', A3: 'Aegean', BT: 'airBaltic', AY: 'Finnair',
  SK: 'SAS', DY: 'Norwegian', D8: 'Norwegian', AZ: 'ITA Airways', LG: 'Luxair', DE: 'Condor', FZ: 'flydubai', EK: 'Emirates', QR: 'Qatar Airways', A9: 'Georgian Airways', RO: 'TAROM', JU: 'Air Serbia', GQ: 'SKY express', QS: 'Smartwings', OU: 'Croatia Airlines',
};

/** One entry of Aviasales' `data`; null when it isn't a usable round trip. */
export function fromAviasales(v: unknown): Offer | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const outStops = count(o.transfers);
  const backStops = count(o.return_transfers);
  const ways = aviasalesMinutes(o.link);
  // Non-stop both ways: the time in the air is the whole trip.
  const direct = outStops === 0 && backStops === 0;
  const offer = {
    from: code(o.origin_airport),
    to: code(o.destination_airport),
    price: euros(o.price),
    outMinutes: minutes(ways ? ways[0] : direct ? o.duration_to : null),
    backMinutes: minutes(ways ? ways[1] : direct ? o.duration_back : null),
    outStops,
    backStops,
    outDay: day(o.departure_at),
    backDay: day(o.return_at),
  };
  if (Object.values(offer).some((x) => x === null)) return null;
  const airline = text(o.airline);
  return {
    ...(offer as Offer),
    airline: (airline && AIRLINES[airline]) || null,
    landsAt: landing(o.departure_at, offer.outMinutes, o.return_at),
    leavesAt: time(o.return_at),
    pricedAt: foundOn(o.link),
  };
}

/** One of Ignav's `itineraries`; null without a price in euros. */
export function fromIgnav(v: unknown): Offer | null {
  if (!v || typeof v !== 'object') return null;
  const { price, outbound, inbound } = v as Record<string, Record<string, unknown> | undefined>;
  const outLegs = outbound?.segments as Record<string, unknown>[] | undefined;
  const backLegs = inbound?.segments as Record<string, unknown>[] | undefined;
  if (price?.currency !== 'EUR' || !outLegs?.length || !backLegs?.length) return null;
  const offer = {
    from: code(outLegs[0].departure_airport),
    to: code(outLegs[outLegs.length - 1].arrival_airport),
    price: euros(price.amount),
    outMinutes: minutes(outbound?.duration_minutes),
    backMinutes: minutes(inbound?.duration_minutes),
    outStops: outLegs.length - 1,
    backStops: backLegs.length - 1,
    outDay: day(outLegs[0].departure_time_local),
    backDay: day(backLegs[0].departure_time_local),
  };
  if (Object.values(offer).some((x) => x === null)) return null;
  const there = text(outbound?.carrier);
  return {
    ...(offer as Offer),
    airline: there === text(inbound?.carrier) ? there : null,
    pricedAt: null,
    landsAt: time(outLegs[outLegs.length - 1].arrival_time_local),
    leavesAt: time(backLegs[0].departure_time_local),
  };
}

/** One ticket for several flights that aren't there and back. */
export interface LegsOffer {
  /** Euros, all of them together. */
  price: number;
  /** Each one, airport to airport, waits included. */
  minutes: number[];
  /** Local time of its landing and of its start, by flight. */
  landsAt: (string | undefined)[];
  leavesAt: (string | undefined)[];
}

/** One of Ignav's `itineraries` with `legs`; null without a price in euros, or when a flight is missing. */
export function fromIgnavLegs(v: unknown, count: number): LegsOffer | null {
  if (!v || typeof v !== 'object') return null;
  const { price, legs } = v as { price?: Record<string, unknown>; legs?: { duration_minutes?: unknown; segments?: Record<string, unknown>[] }[] };
  if (price?.currency !== 'EUR' || !Array.isArray(legs) || legs.length !== count) return null;
  const amount = euros(price.amount);
  const lengths = legs.map((l) => minutes(l?.duration_minutes));
  if (amount === null || lengths.some((m) => m === null) || legs.some((l) => !l.segments?.length)) return null;
  return {
    price: amount, minutes: lengths as number[],
    landsAt: legs.map((l) => time(l.segments![l.segments!.length - 1].arrival_time_local)), leavesAt: legs.map((l) => time(l.segments![0].departure_time_local)),
  };
}

/** An offer with its flights, and the source's own name for it: with that one asks where it is sold. */
export type StoredOffer = FlightOffer & { id: string | null };

/** "TP 1234, LH 1400": the whole way from one airport to the other. */
function journeyFrom(v: unknown): Journey | null {
  const { duration_minutes, segments } = (v ?? {}) as { duration_minutes?: unknown; segments?: Record<string, unknown>[] };
  if (!Array.isArray(segments) || segments.length === 0) return null;
  const [first, last] = [segments[0], segments[segments.length - 1]];
  const [leaves, arrives] = [time(first.departure_time_local), time(last.arrival_time_local)];
  const [from, to] = [code(first.departure_airport), code(last.arrival_airport)];
  if (!leaves || !arrives || !from || !to) return null;
  const lines = segments.flatMap((s) => (s.marketing_carrier_code && s.flight_number ? `${s.marketing_carrier_code} ${s.flight_number}`.slice(0, 60) : []));
  return {
    leaves: leaves.slice(11), arrives: arrives.slice(11), nights: Math.max(0, (Date.parse(arrives.slice(0, 10)) - Date.parse(leaves.slice(0, 10))) / 86_400_000),
    minutes: minutes(duration_minutes), changes: segments.length - 1, from, to, lines,
  };
}
/** One of Ignav's `itineraries`, there and back or by `legs`, with all one wants to know before choosing it. */
export function fromIgnavFlights(v: unknown, count: number): StoredOffer | null {
  if (!v || typeof v !== 'object') return null;
  const { ignav_id, price, legs, outbound, inbound } = v as Record<string, any>;
  const ways: unknown[] = Array.isArray(legs) ? legs : [outbound, inbound].filter(Boolean);
  const journeys = ways.map(journeyFrom);
  const amount = price?.currency === 'EUR' ? euros(price.amount) : null;
  if (amount === null || journeys.length !== count || journeys.some((j) => j === null)) return null;
  const names = Array.from(new Set(ways.map((w) => text((w as { carrier?: unknown }).carrier)).filter((n) => n !== null)));
  return { id: typeof ignav_id === 'string' && ignav_id.length <= 2000 ? ignav_id : null, euros: amount, name: names.join(', ') || null, legs: journeys as Journey[] };
}

/** An offer for other days of the month is only a hint: it counts as this many euros dearer. */
export const OTHER_DAYS_EURO = 100;

/** The best of some offers; `km`: how far each arrival airport is from the concert, `extra`: euros to add. */
export function bestOffer(offers: Offer[], km: (airport: string) => number, extra: (o: Offer) => number = () => 0): Offer | null {
  let best: Offer | null = null;
  let bestCost = Infinity;
  for (const o of offers) {
    const cost = offerCost(o, km(o.to)) + extra(o);
    if (cost < bestCost) [best, bestCost] = [o, cost];
  }
  return best;
}

/**
 * The best offer for each pair of days: all a route has to say, without the 25-hour trips behind it. Several
 * for the same days when one is there for a concert that another one is too late for.
 */
export function bestPerDays(offers: Offer[]): Offer[] {
  const best = new Map<string, Offer>();
  for (const o of offers) {
    const key = `${o.outDay} ${o.backDay} ${timesKey(o)}`;
    const known = best.get(key);
    if (!known || offerCost(o, 0) < offerCost(known, 0)) best.set(key, o);
  }
  return Array.from(best.values());
}
