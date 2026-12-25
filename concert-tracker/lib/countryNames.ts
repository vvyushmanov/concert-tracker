/**
 * What people call a country → its name here and its ISO 3166-1 code. The ISO data is the
 * file the Python scripts read, so both sides know the same countries. Pure.
 */
import iso from '@/scripts/database/normalizers/iso3166.json';

/**
 * Names already in use where ISO has another, and Kosovo, which ISO doesn't have (the source and the
 * crawler call it "xk"). The scripts have them too, in COUNTRY_NAME_TO_CODE
 * (database/normalizers/country.py); country-names.test.ts compares.
 */
const NAMES: Record<string, string> = {
  tr: 'Turkey', cz: 'Czech Republic', kr: 'South Korea', ru: 'Russia', xk: 'Kosovo',
  bn: 'Brunei', cd: 'DR Congo', fm: 'Micronesia', ps: 'Palestine', va: 'Vatican City', vg: 'British Virgin Islands', vi: 'U.S. Virgin Islands',
};

/** What else people say (#361). Only for what somebody types, countryCalled(): both writers of the crawl know the same names. */
const ALSO: Record<string, string[]> = {
  ae: ['UAE', 'Emirates'],
  ba: ['Bosnia', 'Herzegovina', 'Bosnia & Herzegovina'],
  cd: ['DRC', 'Democratic Republic of the Congo', 'Congo-Kinshasa'],
  cg: ['Congo-Brazzaville'],
  ci: ['Ivory Coast'],
  cv: ['Cape Verde'],
  cz: ['Czechia'],
  fk: ['Falklands'],
  gb: ['UK', 'U.K.', 'Great Britain', 'Britain', 'England', 'Scotland', 'Wales', 'Northern Ireland'],
  kr: ['Korea'],
  mk: ['Macedonia', 'FYROM'],
  mm: ['Burma'],
  mo: ['Macau'],
  nl: ['Holland', 'The Netherlands'],
  sz: ['Swaziland'],
  tl: ['East Timor'],
  tr: ['Türkiye'],
  us: ['America', 'U.S.', 'U.S.A.', 'the United States', 'the States'],
  vn: ['Viet Nam'],
};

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
/** What people call a country, its own name first: what a list looks through. The official names would only be in the way ("United Mexican States"). */
const spoken = new Map<string, string[]>();
function learn(code: string, texts: (string | undefined)[]) {
  for (const text of texts) if (text && !codes.has(fold(text))) codes.set(fold(text), code);
}
for (const c of iso as IsoCountry[]) {
  // "Vietnam", not "Viet Nam"; "Bolivia", not "Bolivia, Plurinational State of"
  names.set(c.alpha_2, NAMES[c.alpha_2] ?? c.common_name ?? c.name);
  learn(c.alpha_2, [c.name, c.official_name, c.common_name, c.alpha_2, c.alpha_3]);
  spoken.set(c.alpha_2, [names.get(c.alpha_2)!]);
}
for (const [code, name] of Object.entries(NAMES)) {
  names.set(code, name);
  codes.set(fold(name), code);
  learn(code, [code]);
  if (!spoken.has(code)) spoken.set(code, [name]);
}
const also = new Map<string, string>();
for (const [code, texts] of Object.entries(ALSO)) {
  for (const text of texts) also.set(fold(text), code);
  spoken.get(code)!.push(...texts);
}

/** By name, official name, or two- or three-letter code; null if there is no such country. */
export function resolveCountry(text: string): { name: string; code: string } | null {
  const code = codes.get(fold(text));
  return code ? { name: names.get(code)!, code } : null;
}

/** What somebody typed: also by the other names people use, such as "England". */
export const countryCalled = (text: string) => resolveCountry(also.get(fold(text)) ?? text);

export interface FoundCountry {
  name: string;
  code: string;
  /** The name it was found by, where its own doesn't show why: "England". */
  as?: string;
}

/**
 * The countries that what is typed so far may mean, the likeliest first: a name or code that is just that, then
 * names that begin with it, then those with a word that does. `inOwn` says what a country is called in
 * the reader's own language, by its code.
 */
export function findCountries(text: string, limit: number, inOwn?: (code: string) => string | undefined): FoundCountry[] {
  const typed = fold(text);
  if (!typed) return [];
  const exact = countryCalled(text)?.code;
  const found: (FoundCountry & { rank: number })[] = [];
  for (const [code, known] of spoken) {
    const own = inOwn?.(code);
    let best: { rank: number; as: string } | null = null;
    for (const name of own ? [...known, own] : known) {
      const folded = fold(name);
      const rank = folded === typed ? 0 : folded.startsWith(typed) ? 1 : folded.split(/[^\p{L}\p{N}]+/u).some((word) => word.startsWith(typed)) ? 2 : 3;
      if (rank < (best?.rank ?? 3)) best = { rank, as: name };
    }
    // A code, or an official name
    if (code === exact && best?.rank !== 0) best = { rank: 0, as: known[0] };
    if (best) found.push({ name: known[0], code, rank: best.rank, ...(best.as !== known[0] && { as: best.as }) });
  }
  return found.sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name, 'en')).slice(0, limit).map(({ name, code, as }) => (as ? { name, code, as } : { name, code }));
}
