/** Where to look a flight, a train or a bus of a trip up elsewhere, on its day (#216, #357). Pure functions. */
import { searchUrl } from '@/lib/flights/view';
import type { City } from './rides';
import { WINDOW, type Part } from './timetable';

const ddmm = (day: number): string => new Date(day * 1000).toISOString().slice(5, 10).split('-').reverse().join('');

/** A flight on the user's page: airports by their code, days at midnight UTC. */
export interface FlightLeg {
  from: string;
  to: string;
  day: number;
}
/** On Aviasales, for one person: there and back between the same airports, else the first one alone. */
export const flightLink = ([out, back]: FlightLeg[]): string =>
  back && back.from === out.to && back.to === out.from ? searchUrl(out.from, out.to, out.day, back.day) : `https://www.aviasales.com/search/${out.from}${ddmm(out.day)}${out.to}1`;

/** Trains and buses on Google Maps from this part of the day on. The day is in a part of the address Google doesn't describe; without it, it is today. */
export const transitLink = (from: string, to: string, day: number, part: Part): string =>
  `https://www.google.com/maps/dir/${encodeURIComponent(from)}/${encodeURIComponent(to)}/data=!4m6!4m5!2m3!6e0!7e2!8j${day + WINDOW[part].from * 3600}!3e3?hl=en`;

/** "Wien, Austria": there is a Praha in more than one country. */
export const place = (c: Pick<City, 'name' | 'countryName'>): string => [c.name, c.countryName].filter(Boolean).join(', ');
