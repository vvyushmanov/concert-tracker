/**
 * From one city to another by train or bus, estimated from the distance (#216): how long and how
 * much. A timetable comes later (#222), so every page that shows this says "~". Pure functions.
 */
import { distanceKm } from '@/lib/distance';

export interface City {
  /** CityNormalized.id: two spellings are one city. */
  key: number;
  name: string;
  /** Country code, lower case. */
  country: string;
  /** "Austria", for a search. */
  countryName: string;
  lat: number;
  lon: number;
}

/** A concert as near to home as this is an evening out, not a trip: about an hour by train. */
const EVENING_KM = 50;
export const isEveningOut = (km: number): boolean => km < EVENING_KM;

/** The way is longer than the straight line, and a train or bus stops. */
const DETOUR = 1.25;
const KM_PER_HOUR = 90;
/** Getting in and out of the station. */
const FIXED_HOURS = 0.3;
const EURO_PER_KM = 0.13;
const FIXED_EURO = 6;

/** Mountains, borders and slow railways: Sofia to Bucureşti is a day, not four hours. */
const SLOW = new Set(['al', 'am', 'az', 'ba', 'bg', 'ge', 'hr', 'md', 'me', 'mk', 'ro', 'rs', 'ua', 'xk']);
const SLOW_KM_PER_HOUR = 60;

type Point = { lat: number; lon: number };

/** Where the straight line may cross water. A country as a whole… */
const ZONES: Record<string, string> = {
  cy: 'cyprus', is: 'iceland', mt: 'malta', ie: 'ireland', fi: 'finland', gb: 'britain', se: 'scandinavia', no: 'scandinavia', dk: 'jutland',
};
/** …or a part of one: country, zone, south, north, west, east. The first that holds a city counts. */
const PARTS: [string, string, number, number, number, number][] = [
  ['gb', 'ireland', 54, 55.35, -8.3, -5.4],
  ['dk', 'zealand', 54.5, 56.2, 10.9, 12.8],
  ['se', 'gotland', 56.9, 58.1, 18, 19.5],
  ['fr', 'corsica', 41.3, 43.1, 8.4, 9.7],
  ['it', 'sardinia', 38.8, 41.4, 8, 10],
  ['it', 'sicily', 35, 38.35, 11.5, 15.62],
  ['es', 'balearics', 38.5, 40.2, 1.1, 4.5],
  ['es', 'canaries', 27, 30, -19, -13],
  ['pt', 'azores', 30, 41, -32, -15],
  ['gr', 'crete', 34.7, 35.8, 23.4, 26.5],
  ['gr', 'aegean', 35.2, 39.5, 24.7, 30],
  ['gr', 'corfu', 39.3, 39.9, 19.3, 20.15],
];
/** The bridges, tunnels and train ferries out of a zone, and where each leads. A zone without one is reached by ship or plane only. */
const EXITS: Record<string, { to: string; at: Point; hours?: number }> = {
  britain: { to: 'mainland', at: { lat: 51, lon: 1.5 } },
  sicily: { to: 'mainland', at: { lat: 38.22, lon: 15.62 }, hours: 1 },
  scandinavia: { to: 'zealand', at: { lat: 55.6, lon: 12.8 } },
  zealand: { to: 'jutland', at: { lat: 55.34, lon: 11 } },
  jutland: { to: 'mainland', at: { lat: 54.82, lon: 9.36 } },
};
/** Several islands each: no ride between two of them. */
const ARCHIPELAGOS = new Set(['aegean', 'azores', 'balearics', 'canaries']);
const ONE_ISLAND_KM = 60;
/** Around the Adriatic, by Trieste. */
const ACROSS_ADRIATIC = new Set(['al', 'ba', 'gr', 'hr', 'me', 'mk', 'rs', 'xk']);
const TRIESTE: Point = { lat: 45.65, lon: 13.77 };
const CLOSED_BORDERS = new Set(['am-az', 'am-tr', 'by-ua', 'ru-ua']);

const zoneOf = ({ country, lat, lon }: City): string =>
  PARTS.find(([c, , south, north, west, east]) => c === country && lat >= south && lat <= north && lon >= west && lon <= east)?.[1] ?? ZONES[country] ?? 'mainland';
/** The zones on the way to the mainland, its own first. */
const wayOut = (zone: string): string[] => [zone, ...(EXITS[zone] ? wayOut(EXITS[zone].to) : [])];

/** Kilometres over land, and hours lost on the way; null: there is no such way. */
function overland(a: City, b: City): { km: number; hours: number } | null {
  if (CLOSED_BORDERS.has([a.country, b.country].sort().join('-'))) return null;
  const [from, to] = [wayOut(zoneOf(a)), wayOut(zoneOf(b))];
  const meet = from.find((z) => to.includes(z));
  if (!meet) return null;
  if (ARCHIPELAGOS.has(meet) && distanceKm(a, b) > ONE_ISLAND_KM) return null;
  const exits = (way: string[]) => way.slice(0, way.indexOf(meet)).map((z) => EXITS[z]);
  const [out, back] = [exits(from), exits(to).reverse()];
  const adriatic = (a.country === 'it' && ACROSS_ADRIATIC.has(b.country)) || (b.country === 'it' && ACROSS_ADRIATIC.has(a.country));
  const points: Point[] = [a, ...out.map((e) => e.at), ...(adriatic ? [TRIESTE] : []), ...back.map((e) => e.at), b];
  return {
    km: points.slice(1).reduce((sum, p, i) => sum + distanceKm(points[i], p), 0),
    hours: [...out, ...back].reduce((sum, e) => sum + (e.hours ?? 0), 0),
  };
}

/** Hours, to a tenth; 0 within one city, Infinity where no train or bus goes. */
export function rideHours(a: City, b: City): number {
  if (a.key === b.key) return 0;
  const way = overland(a, b);
  if (!way) return Infinity;
  const speed = SLOW.has(a.country) || SLOW.has(b.country) ? SLOW_KM_PER_HOUR : KM_PER_HOUR;
  return Math.round(((way.km * DETOUR) / speed + FIXED_HOURS + way.hours) * 10) / 10;
}

/** Euros for one person, one way. */
export function rideEuros(a: City, b: City): number {
  if (a.key === b.key) return 0;
  const way = overland(a, b);
  return way ? Math.round(way.km * EURO_PER_KM + FIXED_EURO) : Infinity;
}
