/**
 * One listing as the agent delivers it (agent/scraper.js), and what has to be true of it before it is
 * stored. Pure functions, no database.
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

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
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
  if (sourceIdFromUrl(url) === null) return NO_LISTING;
  for (const key of TEXTS) {
    const value = record[key];
    if (value !== undefined && value !== null && typeof value !== 'string') return `${key} is not a string`;
  }
  if (!isEmpty(performers) && !(Array.isArray(performers) && performers.every((name) => typeof name === 'string'))) return 'performers is not a list of strings';
  if (tickets !== undefined && tickets !== null && !Array.isArray(tickets)) return 'ticket_links is not a list';
  if (isEmpty(performers)) return NO_LINEUP;
  for (const key of ['city', 'country'] as const) if (!given(record[key] as string | null)) return `no ${key}`;
  if (!fits(record.city as string, 'city')) return `city longer than ${MAX_CHARS.city} characters`; // cut, it would be another place
  try {
    parseDay(record.date_start as string | null);
  } catch (e) {
    return `date_start: ${(e as Error).message}`;
  }
  return null;
}

/**
 * The record with texts that fit their columns (#274), and what had to go for it. Whatever a concert can
 * live without counts as not given, names are cut.
 */
export function fitted(record: ListingRecord): { record: ListingRecord; notes: string[] } {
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
  fit.performers = record.performers.map((name) => cut(name, MAX_CHARS.performers));
  const names = record.performers.filter((name) => !fits(name, 'performers')).length;
  if (names > 0) notes.push(`${names} performer(s) cut to ${MAX_CHARS.performers} characters`);
  return { record: fit, notes };
}

/**
 * Most of a page has no lineup: the agent stopped seeing them (#81). A listing without one is normal
 * on the source (a festival announced early, a tribute night), one or two on a page of 25. A small
 * page proves nothing: a country's only listing may well be such a festival.
 */
export function lineupsMissing(records: unknown[]): boolean {
  const bare = records.filter((r) => isObject(r) && isEmpty(r.performers)).length;
  return records.length >= MIN_PAGE_FOR_LINEUP_CHECK && bare * 2 > records.length;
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
