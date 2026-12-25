/**
 * What a trip takes at the borders (#219): the rules for the user's passport (entryRules.ts), what
 * they say themselves about a country (visaSettings.ts), and out of both a word for the days of a
 * trip, with the day to apply by. Pure functions, for server and browser.
 */
import { format } from 'date-fns';
import { concertDay, DAY_SECONDS as DAY } from '@/lib/concertDates';
import type { TripDays } from './rules';
import { dayText, plural } from './view';

/** What the rules say. evisa: applied for online, but a visa all the same; unknown: nothing, or nothing clear. */
export const WORDS = ['free', 'eta', 'arrival', 'evisa', 'visa', 'refused', 'unknown'] as const;
export type Word = (typeof WORDS)[number];
export interface Rule {
  word: Word;
  /** How long one may stay, when the rules say it. */
  days: number | null;
  /** With a visa for the Schengen countries it may take less. */
  viaSchengen?: true;
}
/** By country: a code as the app has it, "de". */
export type Rules = Record<string, Rule>;

/** What the user says: it is as the rules say, they have a visa, or have applied for one, they need none, they need one, they won't go there. */
export const SAYS = ['rules', 'have', 'applied', 'free', 'visa', 'no'] as const;
export type Say = (typeof SAYS)[number];
export interface Own {
  say: Say;
  /** The last day of the visa they have. */
  until: number | null;
  /** So long before a trip they apply. Null: WEEKS. */
  weeks: number | null;
}
/** By area: a country's code, or SCHENGEN. */
export type OwnRules = Record<string, Own>;

/** The Schengen countries: one visa, and no border between them. */
export const SCHENGEN = 'schengen';
const MEMBERS = new Set('at be bg ch cz de dk ee es fi fr gr hr hu is it li lt lu lv mt nl no pl pt ro se si sk'.split(' '));
/** One gets there only through a Schengen country, so it takes what that one takes. */
const THROUGH: Record<string, string> = { ad: 'es', mc: 'fr', sm: 'it', va: 'it' };

/** Weeks before the trip: an appointment, two to four weeks at the consulate, and the post; online it takes days, and some more when they ask back. */
export const WEEKS = { visa: 6, evisa: 3 } as const;
export const MAX_WEEKS = 52;

/** What counts for one country. */
export interface Entry {
  /** What it is one with: SCHENGEN, or itself. */
  area: string;
  name: string;
  rule: Rule;
  own: Own | null;
  /** The user lives there. */
  home: boolean;
  /** A visa for the Schengen countries that may be enough here: its last day. */
  schengenUntil: number | null;
}

const UNKNOWN: Rule = { word: 'unknown', days: null };
const FREE: Rule = { word: 'free', days: null };
export const isSchengen = (code: string): boolean => MEMBERS.has(code) || code in THROUGH;

/** What counts for each country, for one passport. `home`: the country the user lives in. `alone`: not as one of the Schengen countries. */
export function entries(passport: string, rules: Rules, own: OwnRules, home: string | null): (code: string, name: string, alone?: boolean) => Entry {
  const ruleOf = (code: string): Rule => (code === passport || (MEMBERS.has(passport) && isSchengen(code)) ? FREE : rules[THROUGH[code] ?? code] ?? UNKNOWN);
  const words = Array.from(MEMBERS, (code) => ruleOf(code));
  const count = (rule: Rule) => words.filter((r) => r.word === rule.word).length;
  /** What most of them say. */
  const common = words.reduce((a, b) => (count(b) > count(a) ? b : a));
  const all = own[SCHENGEN] ?? null;
  const until = all?.say === 'have' ? all.until : null;
  return (code, name, alone = false) => {
    const rule = ruleOf(code);
    const lives = code === home || (home !== null && MEMBERS.has(home) && isSchengen(code));
    const itself = { area: code, name, rule, own: own[code] ?? null, home: lives, schengenUntil: rule.viaSchengen ? until : null };
    if (alone || !isSchengen(code)) return itself;
    // One that lets this passport in on other terms than the rest, or of which the user says something else.
    // Their visa for the Schengen countries doesn't help there: a country that is closed to a passport is closed to one with a visa, too
    if (own[code] || (rule.word !== common.word && !lives)) return { ...itself, own: own[code] ?? (all?.say === 'no' ? all : null) };
    return { area: SCHENGEN, name: 'Schengen countries', rule: common, own: all, home: lives, schengenUntil: null };
  };
}

/**
 * What it comes to for a trip, the worst first. no: the user won't go there; late: a visa, and no time for it any more;
 * need: a visa, and there is time; maybe: the one they have for the Schengen countries may do.
 */
const STATES = ['no', 'refused', 'late', 'unknown', 'need', 'applied', 'maybe', 'eta', 'arrival', 'have', 'free'] as const;
export type State = (typeof STATES)[number];
/** Is it `least`, or better? */
export const atLeast = (state: State, least: State): boolean => STATES.indexOf(state) >= STATES.indexOf(least);
/** The app plans a trip by itself only to where one can still get in. */
export const SURE: State = 'need';
/** No visa to apply for. */
export const EASY: State = 'applied';
export interface Visa {
  entry: Entry;
  state: State;
  /** need, late: the last day to apply. */
  by: number | null;
}

/** So long before a trip they apply. Null: there is nothing to apply for. */
export function weeksFor({ rule: { word }, own }: Pick<Entry, 'rule' | 'own'>): number | null {
  const kind = own?.say === 'visa' ? 'visa' : word;
  return kind === 'visa' || kind === 'evisa' ? own?.weeks ?? WEEKS[kind] : null;
}

/** What it takes to go there on these days. */
export function visaOf(entry: Entry, { out, back }: TripDays, today: number): Visa {
  const { rule, own, home, schengenUntil } = entry;
  const is = (state: State, by: number | null = null): Visa => ({ entry, state, by });
  const say = own?.say ?? 'rules';
  if (say === 'no') return is('no');
  if (home || say === 'free') return is('free');
  if (say === 'applied') return is('applied');
  if (say === 'have' && own!.until! >= back) return is('have');
  const weeks = weeksFor(entry);
  if (weeks === null) return is(rule.word as Exclude<Word, 'visa' | 'evisa'>);
  if (say === 'rules' && schengenUntil !== null && schengenUntil >= back) return is('maybe');
  const by = out - weeks * 7 * DAY;
  return is(by < today ? 'late' : 'need', by);
}

/** What a trip takes in these countries, the worst first. Nothing for one that has begun. */
export function visasOf(known: Record<string, Entry> | null, countries: Iterable<string>, days: TripDays, today: number): Visa[] {
  if (!known || days.out <= today) return [];
  const areas = new Map<string, Entry>();
  for (const code of countries) if (known[code]) areas.set(known[code].area, known[code]);
  return Array.from(areas.values(), (entry) => visaOf(entry, days, today))
    .sort((a, b) => STATES.indexOf(a.state) - STATES.indexOf(b.state) || (a.by ?? 0) - (b.by ?? 0));
}

const RULE: Record<Word, string> = {
  free: 'No visa needed', eta: 'No visa, but an online permit before you leave', arrival: 'You get a visa when you arrive', evisa: 'You need an online visa',
  visa: 'You need a visa', refused: 'Closed to tourists with your passport', unknown: 'The rules say nothing clear about it',
};
/** What the rules say, whatever the user does. */
export const ruleText = ({ word, days }: Rule): string => `${RULE[word]}${days ? `, for up to ${plural(days, 'day')}` : ''}`;

/** In a sentence, without the period. */
export function visaText({ entry, state, by }: Visa): string {
  const { area, rule, own, home } = entry;
  const until = own?.say === 'have' ? format(concertDay(own.until!), 'd MMM yyyy') : '';
  const weeks = weeksFor(entry);
  const kind = own?.say !== 'visa' && rule.word === 'evisa' ? 'an online visa' : 'a visa';
  const ends = until && `Your visa ends on ${until}, before the trip does. `;
  switch (state) {
    case 'no': return 'You don’t want to go there';
    case 'refused': case 'unknown': case 'eta': case 'arrival': return ruleText(rule);
    case 'late': return `${ends}Too late for ${kind}: the last day to apply was ${dayText(by!)}, ${plural(weeks!, 'week')} before the trip`;
    case 'need': return `${ends}You need ${kind}: apply by ${dayText(by!)}, ${plural(weeks!, 'week')} before the trip`;
    case 'applied': return 'You have applied for a visa';
    case 'maybe': return 'You need a visa, but the one for the Schengen countries may do';
    case 'have': return `Your visa is valid until ${until}`;
    case 'free':
      if (home) return area === SCHENGEN ? 'You live in one of them' : 'You live there';
      return own?.say === 'free' ? 'You need no visa, as you set it' : ruleText(rule);
  }
}

const TAG: Record<Exclude<State, 'need'>, string> = {
  no: 'Where you don’t want to go', refused: 'Closed to your passport', late: 'Too late for a visa', unknown: 'Check the entry rules', applied: 'Applied for a visa',
  maybe: 'Check your Schengen visa', eta: 'Online permit', arrival: 'Visa on arrival', have: 'You have a visa', free: 'No visa needed',
};
/** In a few words. */
export const visaTag = ({ state, by }: Pick<Visa, 'state' | 'by'>): string => (state === 'need' ? `Visa: apply by ${format(concertDay(by!), 'd MMM')}` : TAG[state]);
