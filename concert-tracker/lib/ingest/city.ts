/**
 * A city as the source spells it → CityMapping → CityNormalized, one per city and country. A new one is
 * stored without coordinates: they are looked up once the crawl is over (lib/cityCoords.ts), so that no
 * page waits for a geocoder. For the caller's transaction.
 */
import type { CityMapping, Prisma } from '@prisma/client';
import { countryOf } from '@/lib/addCountry';
import { toLatin } from '@/lib/sameShow';

/** Here the part in brackets says which of two cities it is, not which part of one (#273). */
const OWN_CITY = ['Frankfurt (Oder)', 'Halle (Westfalen)'];
const ABBREVIATIONS = [['St.', 'Saint'], ['St ', 'Saint '], ['Ste.', 'Sainte'], ['Ste ', 'Sainte ']];

/**
 * What "Düsseldorf", "Dusseldorf" and "DÜSSELDORF" have in common: no diacritics, abbreviations or part in
 * brackets at the end, in title case. "Lyon (Décines-Charpieu)" → "Lyon", "St. Pölten" → "Saint Polten".
 * Chinese, Hebrew and the like stay as they are, where the Python writer spells them out ("Bei Jing"): the
 * source writes its cities in Latin letters, all 1330 spellings it had sent by December 2026.
 */
export function normalizeCity(city: string): string {
  const full = ABBREVIATIONS.reduce((name, [short, long]) => name.replaceAll(short, long), city);
  const name = toLatin(full).replace(/[\s\x1c-\x1f]+/g, ' ').trim();
  if (OWN_CITY.includes(name)) return name;
  const [, beforeBrackets = name] = /^([^(]+?)\s*\([^)]+\)$/.exec(name) ?? [];
  return beforeBrackets.trim().replace(/\p{L}+/gu, (word) => word[0].toUpperCase() + word.slice(1).toLowerCase());
}

/** The mapping of exactly this spelling (diacritics count), stored if it is new; a new country is said in `log`. Throws UnknownCountryError. */
export async function cityOf(tx: Prisma.TransactionClient, city: string, countryName: string, log: string[]): Promise<CityMapping> {
  const { country, created } = await countryOf(tx, countryName);
  if (created) log.push(`New country ${country.name} (${country.code})`);
  const countryId = country.id;
  const known = await tx.cityMapping.findFirst({ where: { originalCity: city, countryId } });
  if (known) return known;
  const now = Math.floor(Date.now() / 1000);
  const stamps = { createdAt: now, updatedAt: now };
  const normalizedCity = normalizeCity(city);
  const { id: cityNormalizedId } = await tx.cityNormalized.findFirst({ where: { normalizedCity, countryId } })
    ?? await tx.cityNormalized.create({ data: { normalizedCity, countryId, ...stamps } });
  return tx.cityMapping.create({ data: { originalCity: city, countryId, cityNormalizedId, source: 'text_normalized', ...stamps } });
}
