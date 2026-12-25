/**
 * One listing as the agent delivers it (agent/scraper.js), or one concert as a search has found it (#344), and what
 * has to be true of it before it is stored. Pure functions, no database.
 */
import { parseDayKey } from '@/lib/concertDates';
import { cut } from '@/lib/cut';
import { sourceIdFromUrl } from '@/lib/sameShow';

/** A record that problemOf() has nothing against. */
export interface ListingRecord {
  event_url: string;
  event_name?: string | null;
  /** YYYY-MM-DD, as is the last day. */
  date_start: string;
  date_end?: string | null;
  venue?: string | null;
  city: string;
  country: string;
  postal_code?: string | null;
  /** Everybody who plays, the headliner first. */
  performers: string[];
  image_url?: string | null;
  organizer?: string | null;
  organizer_url?: string | null;
  /** []: the page has no offers. null: it doesn't say. */
  ticket_links?: unknown[] | null;
}

/** What a page may name, and later no more. */
const DROPPABLE = ['event_name', 'date_end', 'venue', 'postal_code', 'image_url', 'organizer', 'organizer_url', 'ticket_links'] as const;
type Droppable = (typeof DROPPABLE)[number];

/**
 * A concert that a search has found for one artist, once our own check has seen it on a page (lib/pageCheck). Days are
 * the event's where the page has them: a festival's, not the one the artist plays on. What a page is silent about may be
 * left out: the next answer often leaves out what this one had.
 */
export interface FoundRecord extends ListingRecord {
  /** Whom it was asked about. In `performers` only who else is known to play. */
  artist: string;
  /** All pages our own check has found it on (`Verdict` in lib/pageCheck), event_url first. No others: a page that never had it would soon be taken for one that dropped it (lib/lookAgain.ts). */
  pages?: string[];
  /** Where else the same answer has the artist on one of these days: another show, not this one in other words. */
  also?: { city: string; country: string }[];
  /** What its page had before and no longer has, as our own check has seen. Only this takes something back. */
  dropped?: { fields?: Droppable[]; performers?: string[] };
  /** The SearchClaim it comes from: what became of it is written there. */
  claim?: number;
  /** ArtistConcert.tellSince of the links it adds. */
  tell_since?: number | null;
}
export const isFound = (record: unknown): record is FoundRecord => isObject(record) && record.artist !== undefined;

/** The reason of a record without performers. ./page.ts and app/api/ingest/outcome.ts know it. */
export const NO_LINEUP = 'no performers';
/** An address without a listing's number: nothing would tell which concert the next one is about (#345). */
export const NO_LISTING = 'event_url names no listing';
const MIN_PAGE_FOR_LINEUP_CHECK = 10; // a full page has 25 listings
const MAX_URL_LENGTH = 500; // Concert.eventUrl
/** Characters that their columns take (prisma/schema.prisma), a performer's as Artist.name. tests/ingest-page.test.ts compares them. */
export const MAX_CHARS = {
  event_name: 500, venue: 500, city: 255, postal_code: 20, performers: 255, image_url: 500, organizer: 255, organizer_url: 500,
} as const;
const TEXTS = ['event_name', 'date_start', 'date_end', 'venue', 'city', 'country', 'postal_code', 'image_url', 'organizer', 'organizer_url'] as const;

/** A text field, or null when the source didn't say. */
export const given = (text: string | null | undefined): string | null => (text && /[^\s\x1c-\x1f\x85]/.test(text) ? text : null);

const fits = (text: string | null | undefined, field: keyof typeof MAX_CHARS) => !text || cut(text, MAX_CHARS[field]) === text;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
const isEmpty = (value: unknown) => value === undefined || value === null || (Array.isArray(value) && value.length === 0);

/**
 * A concert day (YYYY-MM-DD) as midnight UTC, in unix seconds. Throws for anything
 * else: a made-up day would overwrite a real one (#68).
 */
export function parseDay(text: string | null | undefined): number {
  if (!text) throw new Error('no date');
  const seconds = parseDayKey(text.replace(/\b\d\b/g, '0$&')); // 2027-3-5 will do
  if (seconds === null) throw new Error(`'${text.slice(0, 40)}' is not a day (YYYY-MM-DD)`);
  if (seconds < 0 || seconds >= 2 ** 31) throw new Error(`'${text}' can't be stored`); // a signed INT
  return seconds;
}

/**
 * Why a record can't be stored as it is, or null if it can. A missing field that a concert can live
 * without (no venue, no last day) is no problem.
 */
export function problemOf(record: unknown): string | null {
  if (!isObject(record)) return 'the record is no object';
  const { event_url: url, performers, ticket_links: tickets } = record;
  if (typeof url !== 'string' || !given(url)) return 'no event_url';
  if (url.length > MAX_URL_LENGTH) return `event_url longer than ${MAX_URL_LENGTH} characters`;
  const found = isFound(record);
  if (!found && sourceIdFromUrl(url) === null) return NO_LISTING;
  for (const key of TEXTS) {
    const value = record[key];
    if (value !== undefined && value !== null && typeof value !== 'string') return `${key} is not a string`;
  }
  if (!isEmpty(performers) && !(Array.isArray(performers) && performers.every((name) => typeof name === 'string'))) return 'performers is not a list of strings';
  if (tickets !== undefined && tickets !== null && !Array.isArray(tickets)) return 'ticket_links is not a list';
  if (found) {
    const problem = problemOfFound(record);
    if (problem) return problem;
  } else if (isEmpty(performers)) return NO_LINEUP;
  for (const key of ['city', 'country'] as const) if (!given(record[key] as string | null)) return `no ${key}`;
  if (!fits(record.city as string, 'city')) return `city longer than ${MAX_CHARS.city} characters`; // cut, it would be another place
  try {
    parseDay(record.date_start as string | null);
  } catch (e) {
    return `date_start: ${(e as Error).message}`;
  }
  return null;
}

const isAddress = (value: unknown): value is string => typeof value === 'string' && value.length <= MAX_URL_LENGTH && /^https?:\/\/[^/\s]+/i.test(value);
const isListOf = <T>(value: unknown, is: (item: unknown) => item is T): value is T[] => Array.isArray(value) && value.every(is);
const isText = (value: unknown): value is string => typeof value === 'string';
const isWhole = (value: unknown): value is number => Number.isInteger(value);

function problemOfFound(record: Record<string, unknown>): string | null {
  const { artist, event_url: url, pages, also, dropped, claim, tell_since: tellSince } = record;
  if (typeof artist !== 'string' || !given(artist)) return 'no artist';
  if (!fits(artist, 'performers')) return `artist longer than ${MAX_CHARS.performers} characters`; // cut, it would be somebody else
  // The crawl reads that site, and nobody else (#342)
  if (!isAddress(url) || /^https?:\/\/([^/]+\.)?concerts-metal\.com([/:?#]|$)/i.test(url)) return 'event_url is no page of a search';
  if (pages !== undefined && !isListOf(pages, isAddress)) return 'pages is not a list of addresses';
  if (also !== undefined && !isListOf(also, (p): p is { city: string; country: string } => isObject(p) && isText(p.city) && isText(p.country))) return 'also is not a list of places';
  if (dropped !== undefined && !(isObject(dropped) && isListOf(dropped.fields ?? [], (f): f is Droppable => DROPPABLE.includes(f as Droppable)) && isListOf(dropped.performers ?? [], isText))) return 'dropped names what no page can take back';
  if ((claim !== undefined && !isWhole(claim)) || (tellSince !== undefined && tellSince !== null && !isWhole(tellSince))) return 'claim or tell_since is no number';
  return null;
}

/**
 * The record with texts that fit their columns (#274), and what had to go for it. Whatever a concert can
 * live without counts as not given, names are cut.
 */
export function fitted<R extends ListingRecord>(record: R): { record: R; notes: string[] } {
  const fit = { ...record };
  const notes: string[] = [];
  for (const key of ['postal_code', 'image_url', 'organizer', 'organizer_url'] as const) {
    if (fits(record[key], key)) continue;
    fit[key] = null;
    notes.push(`${key} is longer than ${MAX_CHARS[key]} characters, left out`);
  }
  if (!fits(record.organizer, 'organizer')) fit.organizer_url = null; // the organizer that stays stored has another link
  for (const key of ['event_name', 'venue'] as const) {
    if (fits(record[key], key)) continue;
    fit[key] = cut(record[key]!, MAX_CHARS[key]);
    notes.push(`${key} is cut to ${MAX_CHARS[key]} characters`);
  }
  const performers = record.performers ?? []; // a search may know only whom it was asked about
  fit.performers = performers.map((name) => cut(name, MAX_CHARS.performers));
  const names = performers.filter((name) => !fits(name, 'performers')).length;
  if (names > 0) notes.push(`${names} performer(s) cut to ${MAX_CHARS.performers} characters`);
  return { record: fit, notes };
}

/**
 * Most of a page has no lineup: the agent stopped seeing them (#81). A listing without one is normal
 * on the source (a festival announced early, a tribute night), one or two on a page of 25. A small
 * page proves nothing: a country's only listing may well be such a festival.
 */
export function lineupsMissing(records: unknown[]): boolean {
  const listings = records.filter((r) => !isFound(r)); // a search need not know who else plays
  const bare = listings.filter((r) => isObject(r) && isEmpty(r.performers)).length;
  return listings.length >= MIN_PAGE_FOR_LINEUP_CHECK && bare * 2 > listings.length;
}

/** Rejected as a part of such a page before (app/api/ingest/outcome.ts). */
export const wasLineupMissing = (record: unknown): boolean => isObject(record) && !!record._lineups_missing;

/**
 * JSON as it is stored in `performers` and `ticketLinks`: with a space after , and : and everything
 * but ASCII escaped, as the writer before this one (in Python) spelled them. In another way, every
 * concert would look changed.
 */
export function storedJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(storedJson).join(', ')}]`;
  if (isObject(value)) return `{${Object.entries(value).map(([key, v]) => `${storedJson(key)}: ${storedJson(v)}`).join(', ')}}`;
  return JSON.stringify(value).replace(/[\x7f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}
