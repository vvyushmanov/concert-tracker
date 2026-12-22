/**
 * What people call a country → its name here and its ISO 3166-1 code. The ISO data is the
 * file the Python scripts read, so both sides know the same countries. Pure.
 */
import iso from '@/scripts/database/normalizers/iso3166.json';

/**
 * Names already in use where ISO has another. The scripts have them too, in
 * COUNTRY_NAME_TO_CODE (database/normalizers/country.py); country-names.test.ts compares.
 */
const NAMES: Record<string, string> = { tr: 'Turkey', cz: 'Czech Republic', kr: 'South Korea', ru: 'Russia' };

interface IsoCountry {
  alpha_2: string;
  alpha_3: string;
  name: string;
  official_name?: string;
  common_name?: string;
}

/** Case, accents and spacing don't matter: "Türkiye" is "turkiye". */
const fold = (text: string) => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().trim().replace(/\s+/g, ' ');

const codes = new Map<string, string>();
const names = new Map<string, string>();
for (const c of iso as IsoCountry[]) {
  names.set(c.alpha_2, NAMES[c.alpha_2] ?? c.name);
  for (const text of [c.name, c.official_name, c.common_name, c.alpha_2, c.alpha_3]) {
    if (text && !codes.has(fold(text))) codes.set(fold(text), c.alpha_2);
  }
}
for (const [code, name] of Object.entries(NAMES)) codes.set(fold(name), code);

/** By name, official name, or two- or three-letter code; null if there is no such country. */
export function resolveCountry(text: string): { name: string; code: string } | null {
  const code = codes.get(fold(text));
  return code ? { name: names.get(code)!, code } : null;
}
