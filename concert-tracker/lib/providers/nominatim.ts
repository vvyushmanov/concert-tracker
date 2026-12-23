/**
 * Nominatim, the geocoder of OpenStreetMap: where a city is, and which places a name may mean (#38).
 * It allows one request a second. Everything goes through takeTurn(), whoever asks.
 */
import { distanceKm, type Place } from '@/lib/distance';
import { takeTurn } from './clock';
import { ask, askAgain, failed, found, notFound, type Lookup } from './lookup';

export const NOMINATIM = 'nominatim';
const APART_MS = 1100;

/** `read` gets the places it knows, at least one. */
function query<T>(params: Record<string, string>, timeoutS: number, read: (places: unknown[]) => Lookup<T>, signal?: AbortSignal): Promise<Lookup<T>> {
  // NOMINATIM_URL: the tests' own
  const url = new URL('/search', process.env.NOMINATIM_URL || 'https://nominatim.openstreetmap.org');
  url.search = new URLSearchParams(params).toString();
  return takeTurn(NOMINATIM, APART_MS, signal).then(() => ask(url, timeoutS, (body) => {
    if (!Array.isArray(body)) throw new Error('not a list');
    return body.length > 0 ? read(body) : notFound('no match');
  }, signal));
}

type Coordinates = Pick<Place, 'lat' | 'lon'>;

/** It sends them as text. Throws when they are none. */
function coordinatesOf(place: any): Coordinates {
  const [lat, lon] = [place?.lat, place?.lon].map((v) => (typeof v === 'string' && v.trim() !== '' ? Number(v) : typeof v === 'number' ? v : NaN));
  if (!(Math.abs(lat) <= 90 && Math.abs(lon) <= 180)) throw new Error(`no coordinates in ${JSON.stringify(place)?.slice(0, 80)}`);
  return { lat, lon };
}

/** Where a city is. `not_found`: Nominatim has no such city. Three attempts. */
export async function geocode(city: string, country: string, tag: string, signal?: AbortSignal): Promise<Lookup<Coordinates>> {
  const q = `${city}, ${country}`;
  const result = await askAgain(
    () => query({ q, format: 'json', limit: '1' }, 30, ([first]) => found(coordinatesOf(first)), signal),
    { attempts: 3, signal, onRetry: ({ detail }, wait, next) => console.warn(`${tag} '${q}': ${detail}; try ${next} of 3 in ${Math.ceil(wait)} s`) },
  );
  if (result.kind === 'not_found') console.log(`${tag} Nominatim has no '${q}': it stays without coordinates`);
  if (failed(result)) console.warn(`${tag} '${q}': ${result.detail}. A later run asks again`);
  return result;
}

const AREAS = ['country', 'state', 'region', 'province'];

interface Option extends Place {
  country: string;
  county: string | null;
  area: boolean;
}

function optionOf(place: any): Option {
  const { lat, lon } = coordinatesOf(place);
  const address = place.address ?? {};
  const name = place.name || String(place.display_name ?? '').split(',')[0].trim();
  if (!name) throw new Error('a place without a name');
  // The state tells apart cities of the same name; it is left out when it repeats the city
  const parts = [...new Set<string>([name, address.state, address.country].filter(Boolean))];
  return {
    name: parts.join(', '), lat: Number(lat.toFixed(5)), lon: Number(lon.toFixed(5)),
    country: parts[parts.length - 1], county: address.county || null, area: AREAS.includes(place.addresstype),
  };
}
const cityOf = (o: Option) => o.name.split(',')[0];

/** Cities, towns and villages a person may mean, the best match first: "Paris, Texas, United States". */
export function choicesOf(places: unknown[], limit: number): Place[] {
  const options = places.map(optionOf);
  // "settlement" goes from a state down to a suburb. New York is both a state and a city, Quebec has
  // Quebec City: only the city is offered. A state stays when its country has no city among the
  // matches: Tokyo is a province only.
  const withCity = new Set(options.filter((o) => !o.area).map((o) => o.country));
  const kept: Option[] = [];
  for (const o of options) {
    if (o.area && withCity.has(o.country)) continue;
    // A city is there as a boundary and again as a point, or with its wider area: equal names nearby
    // are no choice to offer, unless each is in a county of its own
    const again = kept.some((k) => distanceKm(o, k) < (k.name === o.name ? 100 : 15) && cityOf(k) === cityOf(o) && !(o.county && k.county && o.county !== k.county));
    if (!again) kept.push(o);
  }
  // Two of a name in one state: the county tells them apart
  const twice = (o: Option) => kept.filter((k) => k.name === o.name).length > 1;
  return kept.slice(0, limit).map((o) => {
    const [city, ...rest] = o.name.split(', ');
    return { name: o.county && twice(o) ? [city, o.county, ...rest].join(', ') : o.name, lat: o.lat, lon: o.lon };
  });
}

/** One attempt only: someone is waiting for the answer, and can press Search again. */
export const searchNominatim = (text: string, limit = 5): Promise<Lookup<Place[]>> =>
  query({ q: text, format: 'jsonv2', limit: String(limit * 2), addressdetails: '1', featureType: 'settlement', 'accept-language': 'en' }, 15, (places) => found(choicesOf(places, limit)));
