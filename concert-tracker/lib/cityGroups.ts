/**
 * Which city (CityNormalized) a place belongs to: a city is stored with its suburbs (#346). For the caller's
 * transaction.
 */
import type { Prisma } from '@prisma/client';
import { kmBetween, placeKey, placeOf, SAME_AREA_KM, suburbOf, type Place } from '@/lib/places';
import { toLatin } from '@/lib/sameShow';

/** A suburb of a suburb of a city: more steps than this there are none. */
export const STEPS = 5;

interface In {
  id: number;
  code: string;
}
const stamps = () => {
  const now = Math.floor(Date.now() / 1000);
  return { createdAt: now, updatedAt: now };
};

/** The city that already has this place: by another spelling of it, or by its own name. */
async function storedFor(tx: Prisma.TransactionClient, country: In, place: Place): Promise<number | undefined> {
  const countryId = country.id;
  const linked = await tx.cityMapping.findFirst({ where: { countryId, geonameId: place.id }, orderBy: { id: 'asc' } })
    ?? await tx.cityNormalized.findFirst({ where: { countryId, geonameId: place.id }, orderBy: { id: 'asc' } });
  if (linked) return 'cityNormalizedId' in linked ? linked.cityNormalizedId : linked.id;

  // Stored before places were known, and not looked at since (lib/regroup.ts)
  const cities = await tx.cityNormalized.findMany({ where: { countryId, geonameId: null }, orderBy: { id: 'asc' } });
  const name = placeKey(toLatin(place.name));
  const named = cities.find((c) => placeOf(country.code, c.normalizedCity)?.id === place.id)
    ?? cities.find((c) => placeKey(c.normalizedCity) === name && !placeOf(country.code, c.normalizedCity));
  if (named) {
    await tx.cityNormalized.update({ where: { id: named.id }, data: { geonameId: place.id } });
    return named.id;
  }
  // Another spelling of it under another city's name: only where that city can be its city
  const mappings = await tx.cityMapping.findMany({ where: { countryId, geonameId: null }, include: { cityNormalized: true }, orderBy: { id: 'asc' } });
  return mappings.find((m) => {
    const near = m.latitude === null || m.longitude === null ? undefined : { latitude: m.latitude, longitude: m.longitude };
    if (placeOf(country.code, m.originalCity, near)?.id !== place.id) return false;
    const city = placeOf(country.code, m.cityNormalized.normalizedCity, near);
    return city !== undefined && city.inhabitants >= place.inhabitants && kmBetween(city, place) <= SAME_AREA_KM;
  })?.cityNormalizedId;
}

/**
 * A new city named after a place. `else`: what it is called when another city of the country has the name.
 * `own`: a spelling of the place itself is about to be stored; without one the city gets its name as a spelling,
 * so that it has its own point on the map and not a suburb's.
 */
export async function createCity(tx: Prisma.TransactionClient, country: In, place: Place, spelling: string | null, own: boolean): Promise<number> {
  const countryId = country.id;
  const name = toLatin(place.name);
  let normalizedCity = `${name} (${place.id})`;
  for (const wanted of [name, ...(spelling ? [toLatin(spelling)] : [])]) {
    if (!(await tx.cityNormalized.findFirst({ where: { countryId, normalizedCity: wanted } }))) {
      normalizedCity = wanted;
      break;
    }
  }
  const { id } = await tx.cityNormalized.create({ data: { normalizedCity, countryId, geonameId: place.id, ...stamps() } });
  if (!own && !(await tx.cityMapping.findFirst({ where: { countryId, originalCity: place.name } }))) {
    const { id: geonameId, latitude, longitude } = place;
    await tx.cityMapping.create({ data: { originalCity: place.name, countryId, cityNormalizedId: id, geonameId, latitude, longitude, source: 'geonames', ...stamps() } });
  }
  return id;
}

/**
 * The city of a new spelling of a place: the one another spelling of it has, else the city it is a suburb of
 * (which may be a suburb itself), else a city of its own.
 */
export async function cityForPlace(tx: Prisma.TransactionClient, country: In, place: Place, spelling: string): Promise<number> {
  let city = place;
  for (let step = 0; ; step++) {
    const stored = await storedFor(tx, country, city);
    if (stored !== undefined) return stored;
    const next = step < STEPS ? suburbOf(country.code, city) : undefined;
    if (!next || kmBetween(place, next) > SAME_AREA_KM) break;
    city = next;
  }
  return createCity(tx, country, city, city.id === place.id ? spelling : null, city.id === place.id);
}
