/**
 * The entry rules for one passport, as github.com/Riedel-David/Visa-requirements reads them every week
 * from Wikipedia's "Visa requirements for … citizens" (CC BY-SA 4.0), in the few words the app needs
 * (#219). Its schema: DATA_FORMAT.md there. Pure functions.
 */
import { isSchengen, type Rule, type Rules, type Word } from './visas';

export const SOURCE = 'https://riedel-david.github.io/Visa-requirements/';

/** One line of the source's list. */
export interface Listed {
  /** "de". */
  passport: string;
  /** Wikipedia's address. */
  article: string;
  /** Of the article. */
  revision: string;
  /** When that was made. */
  asOf: number;
}

const seconds = (text: string): number => {
  const at = Math.floor(Date.parse(text) / 1000);
  if (!Number.isFinite(at)) throw new Error(`no time: ${text}`);
  return at;
};

/** Out of `index.json`; `readAt`: when the articles were read last. Throws when that isn't what is expected. */
export function readIndex(file: any): { readAt: number; passports: Listed[] } {
  return {
    readAt: seconds(file.generated_at),
    passports: Object.entries<any>(file.passports).map(([code, p]) => {
      // It becomes a link on a page
      if (!/^https:\/\/en\.wikipedia\.org\/wiki\/[^\s"<>]+$/.test(p.source_url)) throw new Error(`no article for ${code}`);
      return { passport: code.toLowerCase(), article: p.source_url, revision: String(p.source_revision), asOf: seconds(p.source_timestamp) };
    }),
  };
}

const STATUS: Record<string, Word> = {
  visa_free: 'free', eta: 'eta', visa_on_arrival: 'arrival', evisa: 'evisa', visa_required: 'visa', permit_required: 'visa',
  admission_refused: 'refused', travel_ban: 'refused', special: 'unknown',
};
/** Each asks for more than the one before. */
const EFFORT: Word[] = ['free', 'eta', 'arrival', 'evisa', 'visa', 'refused'];
const effort = (word: Word) => EFFORT.indexOf(word);
/** Their online visa is an ordinary one: forms, papers, weeks. */
const SLOW_ONLINE = new Set(['gb', 'ie', 'au', 'nz', 'jp']);
/** They let many in without a visa, but not without a permit one asks for online, and the table doesn't always say so. But for these passports. */
const PERMIT: Record<string, string[]> = { us: ['ca', 'bs', 'fm', 'mh'], ca: ['us'], kr: [] };
/** Free for a while only, "visa-free until 31 December 2026": it may be over by then. */
const FOR_NOW = /\buntil\b[^.\n]{0,40}\b20\d\d\b/i;
/** Fewer than any passport has: the page wasn't read as a whole. */
const LEAST = 150;

interface Line {
  destination: string;
  /** Null: the whole country. */
  area: string | null;
  status: string;
  /** What it says besides: another way in, or what it takes when a condition isn't met. */
  alternative_statuses: string[];
  allowed_stay_days: number | null;
  notes: string | null;
}

function ruleOf({ status, alternative_statuses: others, allowed_stay_days: days, notes }: Line, code: string, passport: string): Rule {
  let word = STATUS[status] ?? 'unknown';
  const more = others.map((s) => STATUS[s] ?? 'unknown');
  // Free only for some, or on some ways: the user hears of what it takes else. On arrival is a way in for all who may have it online, too
  if (word !== 'unknown') for (const w of more) if (effort(w) > effort(word) && !(word === 'arrival' && w === 'evisa')) word = w;
  if (word === 'free' && PERMIT[code] && !PERMIT[code].includes(passport)) word = 'eta';
  if (word === 'free' && !isSchengen(code) && FOR_NOW.test(notes ?? '')) word = 'unknown';
  if (word === 'evisa' && SLOW_ONLINE.has(code)) word = 'visa';
  const viaSchengen = (word === 'visa' || word === 'evisa') && !isSchengen(code) && /\bSchengen\b/i.test(notes ?? '');
  return { word, days: word === 'free' && Number.isInteger(days) && days! > 0 ? days : null, ...(viaSchengen && { viaSchengen }) };
}

/** Out of `passports/<passport>.json`. Throws when that isn't what is expected. */
export function readPassport(file: { source_revision: string; records: Line[] }, { passport, revision }: Pick<Listed, 'passport' | 'revision'>): Rules {
  // The list and this were read at two moments: a new version may have come between them, or only one of them have arrived everywhere
  if (String(file.source_revision) !== revision) throw new Error(`from revision ${file.source_revision}, not ${revision}`);
  const rules: Rules = {};
  for (const line of file.records) {
    if (line.area !== null) continue;
    const code = line.destination.toLowerCase();
    if (!/^[a-z]{2}$/.test(code)) throw new Error(`no country: ${line.destination}`);
    rules[code] = ruleOf(line, code, passport);
  }
  const count = Object.keys(rules).length;
  if (count < LEAST) throw new Error(`only ${count} countries`);
  return rules;
}

/** The countries of each word, to store: `{ "free90": "al ar …", "visa": "at au …", "visa+s": "me mk" }`. */
export type Packed = Record<string, string>;
export type Stored = Omit<Listed, 'passport'> & { rules: Packed };
export function pack(rules: Rules): Packed {
  const lists: Record<string, string[]> = {};
  for (const code of Object.keys(rules).sort()) {
    const { word, days, viaSchengen } = rules[code];
    (lists[`${word}${days ?? ''}${viaSchengen ? '+s' : ''}`] ??= []).push(code);
  }
  return Object.fromEntries(Object.keys(lists).sort().map((key) => [key, lists[key].join(' ')]));
}
export function unpack(packed: Packed): Rules {
  return Object.fromEntries(Object.entries(packed).flatMap(([key, codes]) => {
    const [, word, days, plus] = /^([a-z]+)(\d*)(\+s)?$/.exec(key)!;
    const rule: Rule = { word: word as Word, days: days ? Number(days) : null, ...(plus && { viaSchengen: true }) };
    return codes.split(' ').map((code) => [code, rule]);
  }));
}
