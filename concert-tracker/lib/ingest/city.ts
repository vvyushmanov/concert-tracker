/**
 * A city as the source spells it → CityMapping → CityNormalized, one per city and country, with its suburbs. A place
 * the app knows (lib/places.ts) gets its coordinates at once; another one is stored without: they are looked up once
 * the crawl is over (lib/cityCoords.ts), so that no page waits for a geocoder. For the caller's transaction.
 */
import type { CityMapping, Prisma } from '@prisma/client';
import { countryOf } from '@/lib/addCountry';
import { cityForPlace } from '@/lib/cityGroups';
import { OWN_CITY } from '@/lib/concertList';
import { placeOf } from '@/lib/places';
import { resolveCountry } from '@/lib/countryNames';
import { toLatin } from '@/lib/sameShow';

const ABBREVIATIONS = [['St.', 'Saint'], ['St ', 'Saint '], ['Ste.', 'Sainte'], ['Ste ', 'Sainte ']];

/**
 * What "Düsseldorf", "Dusseldorf" and "DÜSSELDORF" have in common: no diacritics, abbreviations or part in
 * brackets at the end, in title case. "Lyon (Décines-Charpieu)" → "Lyon", "St. Pölten" → "Saint Polten".
 * Chinese, Hebrew and the like stay as they are: the
 * source writes its cities in Latin letters, all 1330 spellings it had sent by December 2026.
 */
export function normalizeCity(city: string): string {
  const full = ABBREVIATIONS.reduce((name, [short, long]) => name.replaceAll(short, long), city);
  const name = toLatin(full).replace(/[\s\x1c-\x1f]+/g, ' ').trim();
  if (OWN_CITY.includes(name)) return name;
  const [, beforeBrackets = name] = /^([^(]+?)\s*\([^)]+\)$/.exec(name) ?? [];
  return beforeBrackets.trim().replace(/\p{L}+/gu, (word) => word[0].toUpperCase() + word.slice(1).toLowerCase());
}

/** Not in a suburb and then in the city, though these are stored as one: an old hall isn't in the new town. */
export const sameTown = (a: CityMapping, b: CityMapping): boolean =>
  (a.geonameId !== null && b.geonameId !== null ? a.geonameId === b.geonameId : a.cityNormalizedId === b.cityNormalizedId);

/** The mapping of exactly this spelling (diacritics count), stored if it is new; a new country is said in `log`. Throws UnknownCountryError. */
export async function cityOf(tx: Prisma.TransactionClient, city: string, countryName: string, log: string[]): Promise<CityMapping> {
  const { country, created } = await countryOf(tx, countryName);
  if (created) log.push(`New country ${country.name} (${country.code})`);
  const countryId = country.id;
  const known = await tx.cityMapping.findFirst({ where: { originalCity: city, countryId } });
  if (known) return known;
  const now = Math.floor(Date.now() / 1000);
  const stamps = { createdAt: now, updatedAt: now };
  const place = placeOf(country.code, city);
  if (place) {
    const cityNormalizedId = await cityForPlace(tx, country, place, city);
    const { id: geonameId, latitude, longitude } = place;
    return tx.cityMapping.create({ data: { originalCity: city, countryId, cityNormalizedId, geonameId, latitude, longitude, source: 'geonames', ...stamps } });
  }
  const normalizedCity = normalizeCity(city);
  const { id: cityNormalizedId } = await tx.cityNormalized.findFirst({ where: { normalizedCity, countryId } })
    ?? await tx.cityNormalized.create({ data: { normalizedCity, countryId, ...stamps } });
  return tx.cityMapping.create({ data: { originalCity: city, countryId, cityNormalizedId, source: 'text_normalized', ...stamps } });
}

interface Place {
  city: string;
  country: string;
}
const codeOf = (country: string) => resolveCountry(country)?.code ?? country;

/** Has a source that named `before` moved to another town with `now`, which is stored as `city`? Another spelling is no move. */
export async function leftTown(tx: Prisma.TransactionClient, before: Place, now: Place, city: CityMapping): Promise<boolean> {
  if (codeOf(before.country) !== codeOf(now.country)) return true;
  if (before.city === now.city) return false;
  const spelled = await tx.cityMapping.findMany({ where: { originalCity: before.city, cityNormalizedId: city.cityNormalizedId } });
  return !spelled.some((c) => sameTown(c, city));
}
