/**
 * When two listings are one show, and which of them to believe (#33, #89, #135).
 *
 * The source posts a show again under a new number: once the venue is known, when the show
 * moves, or because somebody else adds it too. The old listing usually stays up beside the
 * new one, so its disappearance can't be waited for. And a band posts its own evening at a
 * festival, or two bands of one bill post it each.
 *
 * Pure functions, no database. Their cases: tests/same-show-cases.json.
 */
import { utcDayStart } from '@/lib/concertDates';
import { NO_VENUE } from '@/lib/concertLinks';
import translit from '@/lib/translit.json';
import { hostOf, urlParts } from '@/lib/urlParts';

// Two venues for one artist on one day: is it a move, or two shows? Whoever posts a tour
// posts all of it in one go, so listings with close numbers are two shows. A move is posted
// later. The source gives out 100 to 200 numbers a day: this is five to ten days.
export const POSTED_LATER = 1000;
/** The source still lists one of them and hasn't listed the other for this long. */
export const GONE_SECONDS = 3 * 86400;

const LATIN: Record<string, string | undefined> = translit;

/**
 * Outside the table only what carries no name goes: pictures, what can't be seen, and whatever
 * lies beyond the first 65536 characters and is no letter in disguise.
 */
function plain(char: string): string {
  const known = LATIN[char];
  if (known !== undefined) return known;
  if (/[\p{So}\p{Cf}\p{Cs}\ufe00-\ufe0f]|[^\0-\uffff]/u.test(char)) {
    const letters = char.normalize('NFKD');
    return /^[\x20-\x7e]+$/.test(letters) ? letters : '';
  }
  return char;
}

/** Without diacritics, and other scripts in Latin letters. */
export const toLatin = (text: string): string => Array.from(text, plain).join('');

/** A name without case, accents and extra spaces, as the database compares names. */
export const fold = (text: string | null | undefined): string =>
  toLatin(text ?? '').toLowerCase().split(/[\s\x1c-\x1f]+/).filter(Boolean).join(' ');

/** Is this no place: empty, TBD, TBC, "Venue TBA"? */
export const noVenue = (venue: string | null | undefined): boolean => NO_VENUE.test(fold(venue));

/** `cm:<number>` of a concerts-metal.com listing: the number survives a rename of the event. Else null. */
export function sourceIdFromUrl(url: string | null | undefined): string | null {
  const parts = urlParts((url ?? '').trim());
  if (!parts || !/(^|\.)concerts-metal\.com$/.test(hostOf(parts))) return null;
  const number = /-(\d+)\.html$/.exec(parts.path)?.[1];
  return number ? `cm:${number}` : null;
}

/** The kind of source the crawl reads: its ids are `cm:<number>`. */
export const LISTING = 'cm:';
export const isListing = (sourceId: string): boolean => sourceId.startsWith(LISTING);

/** Of a concert's sources, the one it follows: the listing its address is of. A page of another kind has no number, so there the mark says it (#345). */
export function leadingOf<S extends { sourceId: string; leads: boolean }>({ eventUrl, sources }: { eventUrl: string; sources: S[] }): S | undefined {
  const listing = sourceIdFromUrl(eventUrl);
  return sources.find((s) => (listing ? s.sourceId === listing : s.leads && !isListing(s.sourceId)));
}

/** Only one whose date is surely its own: before #68 a record with a bad date got the day it was stored on. */
export const canBeMerged = (c: { dateStart: number; createdAt: number }): boolean => c.dateStart !== utcDayStart(c.createdAt);

/** 233624 for "cm:233624"; null for a source of another kind. */
const numberOf = (sourceId: string | null | undefined): number | null => (sourceId && isListing(sourceId) ? Number(sourceId.slice(LISTING.length)) : null);

/** The folded names in a stored JSON list, headliner first. */
export function lineupOf(performers: string | null | undefined): string[] {
  try {
    const names: unknown = JSON.parse(performers || '[]');
    return Array.isArray(names) ? names.map((n) => fold(String(n))) : [];
  } catch {
    return [];
  }
}

/** What a listing, or a stored concert, says about its show. */
export interface Show {
  start: number;
  end: number;
  /** CityNormalized */
  cityId: number;
  venue: string;
  /** Folded, headliner first. */
  lineup: string[];
  /** Of the listing that says so; null: not from the numbered source. */
  number: number | null;
  /** Of all listings of a stored concert. */
  numbers: number[];
  /** When one of them was last on a crawled page. */
  listedAt: number | null;
  /** No crawl has looked for it since: that it wasn't on a page doesn't say that it is gone. */
  mayBeListed?: boolean;
}

/** From stored values: `performers` is the JSON text, source ids are as in ConcertSource. */
export function showOf(stored: {
  start: number;
  end: number;
  cityId: number;
  venue?: string | null;
  performers?: string | null;
  sourceId?: string | null;
  listings?: string[];
  listedAt?: number | null;
}): Show {
  const { start, end, cityId, venue, performers, sourceId, listings = [], listedAt = null } = stored;
  const number = numberOf(sourceId);
  const numbers = [number, ...listings.map(numberOf)].filter((n): n is number => n !== null);
  return { start, end, cityId, venue: venue ?? '', lineup: lineupOf(performers), number, numbers: [...new Set(numbers)], listedAt };
}

/** The later one was taken down again: the source lists the earlier one and no longer this. */
const takenDown = (old: Show, later: Show): boolean =>
  !!old.listedAt && !!later.listedAt && later.listedAt - old.listedAt <= -GONE_SECONDS;

/** Can two listings of one artist's day in one city mean the same venue, or a move? */
export function samePlace(a: Show, b: Show): boolean {
  if (noVenue(a.venue) || noVenue(b.venue) || fold(a.venue) === fold(b.venue)) return true;
  if (a.number === null || b.number === null) return false;
  const [old, later] = a.number <= b.number ? [a, b] : [b, a];
  if (takenDown(old, later)) return false;
  // Of all their listings: a repost of one of two shows doesn't make the other one old
  if (a.numbers.every((m) => b.numbers.every((n) => Math.abs(m - n) >= POSTED_LATER))) return true;
  const longerListed = old.listedAt && later.listedAt ? later.listedAt - old.listedAt : 0;
  return !old.mayBeListed && longerListed >= GONE_SECONDS && Math.max(...old.numbers) < Math.min(...later.numbers);
}

/** Does `a` name nobody that `b` doesn't? */
const within = (a: string[], b: string[]): boolean => a.every((name) => b.includes(name));

/**
 * Two headliners, the same days, one city: does everybody of `part` play at `whole`? (#135)
 *
 * `whole` names the bill, so it must be right about the venue too: one that is unknown, or
 * was announced before, next to a venue only `part` knows, stays another show. As one
 * concert they would lose either the place or the rest of the bill.
 */
export function partOf(part: Show, whole: Show): boolean {
  if (part.lineup.length === 0 || !within(part.lineup, whole.lineup)) return false;
  if (fold(part.venue) === fold(whole.venue) || (noVenue(part.venue) && noVenue(whole.venue))) return true;
  // A weekend has room for two shows of one band, or for two festivals with it
  if (new Set(part.lineup).size === 1 && whole.start !== whole.end) return false;
  if (noVenue(part.venue) || noVenue(whole.venue)) return noVenue(part.venue);
  if (part.number === null || whole.number === null || takenDown(part, whole)) return false;
  // Of `whole` only the listing with the bill counts (another one may name only the other
  // bands), of `part` all the others: the bill's may have been one of its own before
  const others = part.numbers.filter((n) => n !== whole.number);
  return others.length > 0 && whole.number - Math.max(...others) >= POSTED_LATER;
}

/**
 * Same days, same city, and the same headliner at venues that don't say otherwise; or,
 * under two headliners, one of them is a part of the other.
 */
export function sameShow(a: Show, b: Show): boolean {
  if (a.lineup.length === 0 || b.lineup.length === 0) return false;
  if (a.start !== b.start || a.end !== b.end || a.cityId !== b.cityId) return false;
  return a.lineup[0] === b.lineup[0] ? samePlace(a, b) : partOf(a, b) || partOf(b, a);
}

/**
 * Which of the stored shows this listing is another posting of (its index), or null.
 *
 * One with the same headliner comes before the evening of another band on the bill. Of
 * those, the one at its own venue, then one where a venue is unknown. A move from one of
 * two stored shows can't be told from a third show: null.
 */
export function findShow(listing: Show, stored: Show[]): number | null {
  let same = stored.flatMap((s, i) => (sameShow(listing, s) ? [i] : []));
  const headlined = same.filter((i) => stored[i].lineup[0] === listing.lineup[0]);
  if (headlined.length > 0) same = headlined;
  return same.find((i) => fold(stored[i].venue) === fold(listing.venue))
    ?? same.find((i) => noVenue(stored[i].venue) || noVenue(listing.venue))
    ?? (same.length === 1 ? same[0] : null);
}

/**
 * Of two listings of one show: should the concert say what `fresh` says?
 *
 * The one that knows the venue does. At one venue, the one that names everybody the other
 * names, and more; what says the same changes nothing. Else the later one, also when they
 * name the same people under another headliner; and a listing rather than another kind of page.
 */
export function knowsBetter(fresh: Show, stored: Show): boolean {
  if (noVenue(fresh.venue) !== noVenue(stored.venue)) return noVenue(stored.venue);
  if (noVenue(fresh.venue) || fold(fresh.venue) === fold(stored.venue)) {
    const more = !within(fresh.lineup, stored.lineup);
    const less = !within(stored.lineup, fresh.lineup);
    if (more && !less) return true;
    if (less && !more) return false;
    if (!more && !less && fresh.lineup[0] === stored.lineup[0]) return false;
  }
  return fresh.number !== null && (stored.number === null || fresh.number > stored.number);
}
