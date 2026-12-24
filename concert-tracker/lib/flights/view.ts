/** A flight as the pages show it (#39). Pure, for server and browser: no airports list here. */
import { concertDay } from '@/lib/concertDates';
import { isNear } from '@/lib/distance';
import { format } from 'date-fns';

/** What a row needs. */
export interface FlightBrief {
  /** Euros, round trip for one. */
  price: number;
  /** Airport to airport, waits included. */
  outMinutes: number;
  backMinutes: number;
  /** On sale for the concert's days when last checked; false: seen lately by others. */
  live: boolean;
  /** Its days are right for the concert, a few days longer at most. */
  fits: boolean;
  /** From the arrival airport to the concert's city. */
  toKm: number;
  /** The same trip on Aviasales. */
  search: string;
}

export interface Flight extends Omit<FlightBrief, 'search'> {
  from: string;
  fromCity: string;
  to: string;
  toCity: string;
  outStops: number;
  backStops: number;
  /** Departure days, midnight UTC like a concert's. */
  outDay: number;
  backDay: number;
  /** The day of the first night there; null: not known. */
  firstNight: number | null;
  airline: string | null;
  /** When somebody saw the price, unix seconds. */
  pricedAt: number;
}

/** For the panel and the page: the flight, and when a search for the concert's days found none. */
export interface FlightInfo {
  flight: Flight | null;
  noneCheckedAt: number | null;
}

type Times = Pick<Flight, 'outMinutes' | 'backMinutes'>;
/** The longer way decides. */
const longerWay = (f: Times) => Math.max(f.outMinutes, f.backMinutes);

/**
 * "Closer to home" (#38): by the flight the concert shows, where one is known (#39). A city with
 * no direct flight can be further than one twice as far away. Else by the distance. Compares the
 * hours as shown, as isNear() does.
 */
export const isCloser = (km: number | null, flight: Times | null | undefined, nearHours: number): boolean =>
  flight ? Number((longerWay(flight) / 60).toFixed(1)) <= nearHours : isNear(km, nearHours);

export const briefFlight = (f: Flight): FlightBrief => ({
  price: f.price, outMinutes: f.outMinutes, backMinutes: f.backMinutes, live: f.live, fits: f.fits, toKm: f.toKm,
  search: searchUrl(f.from, f.to, f.outDay, f.backDay),
});

/** "4.2 h", from ten hours on "13 h". */
export const formatHours = (minutes: number): string => (minutes < 595 ? `${(minutes / 60).toFixed(1)} h` : `${Math.round(minutes / 60)} h`);
export const flightTime = (f: Times): string => formatHours(longerWay(f));

export const euros = (n: number) => `€${n.toLocaleString('en-US')}`;
/** "€141" on sale for the concert's days, "~€141" seen lately for them, "from €141" for other days. */
export const flightPrice = (f: Pick<Flight, 'price' | 'live' | 'fits'>): string => `${f.live ? '' : f.fits ? '~' : 'from '}${euros(f.price)}`;

/** An hour on the way counts as this many euros, when flights are compared. */
const EURO_PER_HOUR = 15;
/** From the airport to the concert's city, by train or bus. */
const GROUND_KM_PER_HOUR = 80;

/**
 * What an offer costs with the time it takes. The cheapest one is often a
 * 25-hour trip for €20 less, or lands three hours away.
 */
export function offerCost(o: Pick<Flight, 'price' | 'outMinutes' | 'backMinutes'>, airportKm: number): number {
  return o.price + EURO_PER_HOUR * ((o.outMinutes + o.backMinutes) / 60 + (2 * airportKm) / GROUND_KM_PER_HOUR);
}

/** The concert with the best flight for its own days, by price and time; null when no flight is known. */
export function bestFlight<T extends { flight?: FlightBrief | null }>(concerts: T[]): T | null {
  let best: T | null = null;
  let bestCost = Infinity;
  for (const c of concerts) {
    if (!c.flight?.fits) continue;
    const cost = offerCost(c.flight, c.flight.toKm);
    if (cost < bestCost) [best, bestCost] = [c, cost];
  }
  return best;
}

const stops = (n: number) => (n === 0 ? 'non-stop' : `${n} ${n === 1 ? 'stop' : 'stops'}`);
/** "4.2 h there, 3.9 h back, both non-stop". */
export function flightWays(f: Flight): string {
  if (f.outStops === f.backStops) return `${formatHours(f.outMinutes)} there, ${formatHours(f.backMinutes)} back, ${f.outStops === 0 ? 'non-stop' : `${stops(f.outStops)} each way`}`;
  return `${formatHours(f.outMinutes)} there (${stops(f.outStops)}), ${formatHours(f.backMinutes)} back (${stops(f.backStops)})`;
}

/** "22 – 24 Apr", "29 Dec – 1 Jan", for the link to a search. */
export function searchDays(outDay: number, backDay: number): string {
  const [out, back] = [concertDay(outDay), concertDay(backDay)];
  return `${format(out, format(out, 'yyyy-MM') === format(back, 'yyyy-MM') ? 'd' : 'd MMM')} – ${format(back, 'd MMM')}`;
}

/** "Thu 14 – Tue 19 Jan", "Sat 30 Jan – Tue 2 Feb". */
export function flightDays(f: Pick<Flight, 'outDay' | 'backDay'>): string {
  const [out, back] = [concertDay(f.outDay), concertDay(f.backDay)];
  return `${format(out, format(out, 'yyyy-MM') === format(back, 'yyyy-MM') ? 'EEE d' : 'EEE d MMM')} – ${format(back, 'EEE d MMM')}`;
}

const ddmm = (day: number) => {
  const iso = new Date(day * 1000).toISOString();
  return iso.slice(8, 10) + iso.slice(5, 7);
};
/** The same trip on Aviasales, for one person. */
export const searchUrl = (from: string, to: string, outDay: number, backDay: number): string =>
  `https://www.aviasales.com/search/${from}${ddmm(outDay)}${to}${ddmm(backDay)}1`;
