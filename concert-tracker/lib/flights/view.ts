/** A flight as the pages show it (#39). Pure, for server and browser: no airports list here. */
import { concertDay } from '@/lib/concertDates';
import { format } from 'date-fns';

/** What a row needs. */
export interface FlightBrief {
  /** Euros, round trip for one. */
  price: number;
  /** Airport to airport, waits included. */
  outMinutes: number;
  backMinutes: number;
  /** On sale for the concert's days when last checked; false: seen lately by others, perhaps for other days. */
  live: boolean;
}

export interface Flight extends FlightBrief {
  from: string;
  fromCity: string;
  to: string;
  toCity: string;
  /** From the arrival airport to the concert's city. */
  toKm: number;
  outStops: number;
  backStops: number;
  /** Departure days, midnight UTC like a concert's. */
  outDay: number;
  backDay: number;
  /** Its days are right for the concert, a few days longer at most. */
  fits: boolean;
  airline: string | null;
  /** When somebody saw the price, unix seconds. */
  pricedAt: number;
}

/** For the panel and the page: the flight, and when a search for the concert's days found none. */
export interface FlightInfo {
  flight: Flight | null;
  noneCheckedAt: number | null;
}

export const briefFlight = ({ price, outMinutes, backMinutes, live }: Flight): FlightBrief => ({ price, outMinutes, backMinutes, live });

/** "4.2 h", from ten hours on "13 h". */
export const formatHours = (minutes: number): string => (minutes < 595 ? `${(minutes / 60).toFixed(1)} h` : `${Math.round(minutes / 60)} h`);
/** The longer way decides. */
export const flightTime = (f: FlightBrief): string => formatHours(Math.max(f.outMinutes, f.backMinutes));
/** "€141", or "~€141" when it isn't a price for the concert's days. */
export const flightPrice = (f: FlightBrief): string => `${f.live ? '' : '~'}€${f.price.toLocaleString('en-US')}`;

const stops = (n: number) => (n === 0 ? 'non-stop' : `${n} ${n === 1 ? 'stop' : 'stops'}`);
/** "4.2 h there, 3.9 h back, both non-stop". */
export function flightWays(f: Flight): string {
  if (f.outStops === f.backStops) return `${formatHours(f.outMinutes)} there, ${formatHours(f.backMinutes)} back, ${f.outStops === 0 ? 'non-stop' : `${stops(f.outStops)} each way`}`;
  return `${formatHours(f.outMinutes)} there (${stops(f.outStops)}), ${formatHours(f.backMinutes)} back (${stops(f.backStops)})`;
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
