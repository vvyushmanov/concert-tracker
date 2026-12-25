/**
 * Where a city is, and under which one name it goes, whatever the language of the spelling (#346), and whose suburb a
 * place is. The list comes with the app: places.tsv.gz, made by tools/places.ts from GeoNames
 * (https://www.geonames.org, CC BY 4.0). Server only.
 *
 * The file is unpacked into one Buffer on first use and searched as it is: a line per place (country, id, name,
 * inhabitants, latitude, longitude; by country, then id), then a line per name, "de munchen\t<numbers of the places>",
 * sorted by bytes. The first line says how many places there are.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { gunzipSync } from 'zlib';
import { distanceKm } from '@/lib/distance';
import { fold, toLatin } from '@/lib/sameShow';

export interface Point {
  latitude: number;
  longitude: number;
}
export interface Place extends Point {
  /** GeoNames' */
  id: number;
  name: string;
  inhabitants: number;
}

export const PLACES_FILE = 'lib/places.tsv.gz';
/** The biggest of several of one name is meant only if it is this many times the next. */
const TIMES_BIGGER = 10;
/** Else the one about where the spelling's stored coordinates point. */
const NEARBY_KM = 25;
/** Farther than this from a spelling's coordinates, a place is another one than meant. Also how far a city's spellings can be from it. */
export const SAME_AREA_KM = 40;

// Whose suburb a place is. The owner counts Saint-Denis as Paris: one takes the metro there. But neighbouring cities
// stay apart (Bonn and Köln). MAX_RADIUS_KM and OWN_CITY_FROM are those of the old rule, which made today's groups.
/** A city reaches no farther than this, however big it is. */
const MAX_RADIUS_KM = 35;
/** A place this big is nobody's suburb. */
const OWN_CITY_FROM = 400_000;
/** How far a city of so many inhabitants reaches: MAX_RADIUS_KM from about 2 million. */
const radiusKm = (inhabitants: number): number => Math.min(MAX_RADIUS_KM, 25 * Math.sqrt(inhabitants / 1_000_000));
/** A place this big is a city people know: a suburb only within half of the other's reach (Bonn, Potsdam stay apart). */
const BIG_SUBURB_FROM = 100_000;
/** From here on, and farther off than the next town, a place is in another's group only if the rule says so. */
const OWN_GROUP_FROM = 50_000;
const NEXT_TOWN_KM = 15;
/** A suburb of a suburb of a city: more steps than this there are none. */
export const STEPS = 5;
/** Smaller places have no suburbs, and a city is more than twice its suburb. */
const HAS_SUBURBS_FROM = 20_000;
const TIMES_ITS_SUBURB = 2;
/** From here on it has to be bigger still: Oberhausen is Duisburg's neighbour, but Badalona is Barcelona. */
const NEIGHBOUR_FROM = 200_000;
const TIMES_ITS_BIG_SUBURB = 2.5;

/** A name as it is looked up: without case and accents, and nothing but words. "St.", "Sankt" and "Saint" are one word. */
export const placeKey = (name: string): string =>
  fold(name).replace(/(?<![\p{L}\p{N}])(st|ste)(?:\.\s*|\s+)/gu, (_, short) => (short === 'st' ? 'saint ' : 'sainte '))
    .replace(/(?<![\p{L}\p{N}])sankt(?![\p{L}\p{N}])/gu, 'saint')
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();

let list: { text: Buffer; places: Uint32Array; names: number } | undefined;

function load() {
  if (list) return list;
  const text = gunzipSync(readFileSync(join(process.cwd(), PLACES_FILE)));
  let at = text.indexOf(10) + 1;
  const places = new Uint32Array(Number(text.toString('latin1', 0, at - 1)));
  for (let i = 0; i < places.length; i++) {
    places[i] = at;
    at = text.indexOf(10, at) + 1;
  }
  return (list = { text, places, names: at });
}

function place(n: number): Place & { country: string } {
  const { text, places } = load();
  const [country, id, name, inhabitants, latitude, longitude] = text.toString('utf8', places[n], text.indexOf(10, places[n])).split('\t');
  return { country, id: Number(id), name, latitude: Number(latitude), longitude: Number(longitude), inhabitants: Number(inhabitants) };
}
function idOf(n: number): number {
  const { text, places } = load();
  return Number(text.toString('latin1', places[n] + 3, text.indexOf(9, places[n] + 3)));
}
const bare = ({ country: _, ...found }: Place & { country: string }): Place => found;

/** All places of a country that a name can mean, the biggest first. */
export function placesNamed(country: string, name: string): Place[] {
  const key = placeKey(name);
  if (!key) return [];
  const { text, names } = load();
  const wanted = Buffer.from(`${country.toLowerCase()} ${key}`);
  // Both ends are the start of a line
  for (let low = names, high = text.length; low < high; ) {
    const start = text.lastIndexOf(10, ((low + high) >> 1) - 1) + 1;
    const tab = text.indexOf(9, start);
    const next = text.indexOf(10, tab) + 1;
    const order = text.compare(wanted, 0, wanted.length, start, tab);
    if (order < 0) low = next;
    else if (order > 0) high = start;
    else return text.toString('latin1', tab + 1, next - 1).split(',').map((n) => bare(place(Number(n)))).sort((a, b) => b.inhabitants - a.inhabitants || a.id - b.id);
  }
  return [];
}

/** The place with this number, in this country. */
export function placeById(country: string, id: number): Place | undefined {
  const cc = country.toLowerCase();
  for (let low = 0, high = load().places.length; low < high; ) {
    const middle = (low + high) >> 1;
    const found = place(middle);
    if (found.country < cc || (found.country === cc && found.id < id)) low = middle + 1;
    else if (found.country > cc || found.id > id) high = middle;
    else return bare(found);
  }
}

/** Whatever it is called, in any language, as placeKey() writes it. A walk through all names of the country: some 10 ms. */
export function namesOf(country: string, { id }: Place): string[] {
  const { text, names } = load();
  const cc = `${country.toLowerCase()} `;
  const from = text.indexOf(`\n${cc}`, names - 1) + 1;
  if (from === 0) return [];
  const found: string[] = [];
  for (let at = from; text.toString('latin1', at, at + cc.length) === cc; ) {
    const tab = text.indexOf(9, at);
    const end = text.indexOf(10, tab);
    if (text.toString('latin1', tab + 1, end).split(',').some((n) => idOf(Number(n)) === id)) found.push(text.toString('utf8', at + cc.length, tab));
    at = end + 1;
  }
  return found;
}

/** The one of them, the biggest first, that is meant, or null. `near`: the coordinates stored for the spelling. */
function meant(all: Place[], spelling: string, near?: Point): Place | null {
  const [first, second] = all;
  if (!second || (first.inhabitants > 0 && first.inhabitants >= TIMES_BIGGER * second.inhabitants)) return first;
  // Löhne and Lohne are two places with one key
  const exact = all.filter((p) => p.name.toLowerCase() === spelling.trim().toLowerCase());
  if (exact.length === 1 && exact[0].name !== toLatin(exact[0].name)) return exact[0];
  return (near && all.find((p) => kmBetween(near, p) <= NEARBY_KM)) ?? null;
}

export const kmBetween = (a: Point, b: Point): number => distanceKm({ lat: a.latitude, lon: a.longitude }, { lat: b.latitude, lon: b.longitude });

/**
 * The place a spelling of the source means; undefined: the list doesn't know it, or several have the name and nothing
 * tells them apart.
 *
 * A part in brackets, after a slash or a comma may say which of several places is meant: the full spelling counts
 * first, and only what the list doesn't know is shortened. Two sides of a slash that mean two places mean none, and
 * neither does a shortened spelling whose stored coordinates point elsewhere ("Hahn / Hunsrück").
 */
export function placeOf(country: string, city: string, near?: Point): Place | undefined {
  const pick = (all: Place[]) => meant(all, city, near);
  const whole = placesNamed(country, city);
  if (whole.length) return pick(whole) ?? undefined;
  const found = shortened(country, city, pick);
  return found && (!near || kmBetween(near, found) <= SAME_AREA_KM) ? found : undefined;
}

/** By a shorter spelling, for one the list doesn't know as it is. */
function shortened(country: string, city: string, pick: (all: Place[]) => Place | null): Place | undefined {
  const bare = placesNamed(country, city.replace(/\s*\([^)]*\)\s*$/, ''));
  if (bare.length) return pick(bare) ?? undefined;
  const sides = city.split(/\s*\/\s*/);
  if (sides.length > 1) {
    const picks = sides.map((side) => placesNamed(country, side)).filter((all) => all.length).map(pick);
    if (picks.length) return picks.every((p) => p && p.id === picks[0]!.id) ? picks[0]! : undefined;
  }
  const comma = city.indexOf(',');
  const all = comma > 0 ? placesNamed(country, city.slice(0, comma)) : [];
  return all.length ? pick(all) ?? undefined : undefined;
}

/** The places of each country that can have suburbs, read once. */
let cities: Map<string, Place[]> | undefined;

function citiesOf(country: string): Place[] {
  if (!cities) {
    cities = new Map();
    for (let n = 0; n < load().places.length; n++) {
      const found = place(n);
      if (found.inhabitants < HAS_SUBURBS_FROM) continue;
      cities.get(found.country)?.push(bare(found)) ?? cities.set(found.country, [bare(found)]);
    }
  }
  return cities.get(country.toLowerCase()) ?? [];
}

/**
 * The city a place is a suburb of: the biggest one in whose circle it lies. `of`: a place of the list, or a village
 * that it doesn't know (no id, no inhabitants).
 */
export function suburbOf(country: string, of: Point & { id?: number; inhabitants?: number }): Place | undefined {
  const own = of.inhabitants ?? 0;
  if (own >= OWN_CITY_FROM) return;
  const reach = own >= BIG_SUBURB_FROM ? 0.5 : 1;
  const times = own >= NEIGHBOUR_FROM ? TIMES_ITS_BIG_SUBURB : TIMES_ITS_SUBURB;
  let best: Place | undefined;
  for (const city of citiesOf(country)) {
    if (city.id === of.id || city.inhabitants <= times * own || (best && city.inhabitants <= best.inhabitants)) continue;
    // A degree of latitude is 111 km: most are far enough away to see that without a sine
    if (Math.abs(city.latitude - of.latitude) * 110 <= MAX_RADIUS_KM && kmBetween(of, city) <= reach * radiusKm(city.inhabitants)) best = city;
  }
  return best;
}

/** The city a place is in by the rule alone, whatever is stored: itself, if it is nobody's suburb. */
function cityByRule(country: string, place: Place): Place {
  let city = place;
  for (let step = 0; step < STEPS; step++) {
    const next = suburbOf(country, city);
    if (!next || kmBetween(place, next) > SAME_AREA_KM) break;
    city = next;
  }
  return city;
}

/**
 * Two cities, though they are stored as one. Until 2026 whatever lay within 35 km was grouped, and so Bochum was in
 * Dortmund, Wiesbaden in Frankfurt. The owner wants such neighbours apart. Smaller places and those next door
 * (Tourcoing in Lille) stay where they are.
 */
export const areTwoCities = (country: string, place: Place, city: Place): boolean =>
  place.id !== city.id && place.inhabitants >= OWN_GROUP_FROM && kmBetween(place, city) > NEXT_TOWN_KM && cityByRule(country, place).id !== city.id;
