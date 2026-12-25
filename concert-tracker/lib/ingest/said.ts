/**
 * What one source says of a concert, and what is left of what was known before (#68, #345). Pure functions,
 * no database.
 *
 * Each source keeps what it has said itself (ConcertSource.said), beside what the concert shows: so another
 * source can fill a gap without anybody losing what the first one said.
 */
import { concertDayKey } from '@/lib/concertDates';
import { fold, lineupOf } from '@/lib/sameShow';
import { given, parseDay, storedJson, type FoundRecord, type ListingRecord } from './record';

/** The fields as a concert has them, null where the source says nothing. */
export interface Said {
  eventName: string | null;
  dateStart: number;
  dateEnd: number | null;
  venue: string | null;
  postalCode: string | null;
  performers: string;
  imageUrl: string | null;
  organizer: string | null;
  organizerUrl: string | null;
  ticketLinks: string | null;
}

/**
 * As it is stored: a record without its address, which is in ConcertSource.eventUrl. `city_on_pages`: of a search, where
 * its pages put it when that isn't `city`, for lib/lookAgain.ts to find it there.
 */
export type StoredSaid = Omit<ListingRecord, 'event_url'> & { city_on_pages?: string };

/** `warn` hears of a last day that is none: the first one alone says enough to keep the record. */
export function saidBy(record: StoredSaid, warn: (why: string) => void = () => {}): Said {
  const dateStart = parseDay(record.date_start);
  let dateEnd: number | null = null;
  if (given(record.date_end)) {
    try {
      dateEnd = Math.max(dateStart, parseDay(record.date_end));
    } catch (e) {
      warn((e as Error).message);
    }
  }
  return {
    eventName: given(record.event_name),
    dateStart,
    dateEnd,
    venue: given(record.venue),
    postalCode: given(record.postal_code),
    performers: storedJson(record.performers),
    imageUrl: given(record.image_url),
    organizer: given(record.organizer),
    organizerUrl: given(record.organizer_url),
    ticketLinks: record.ticket_links ? storedJson(record.ticket_links) : null,
  };
}

/** As names and venues are compared where only case doesn't matter. */
export const plain = (text: string | null) => (text ?? '').toLowerCase().trim();

/**
 * What the record says, and what was known before where it says nothing (#68).
 *
 * Unless what it belongs to has changed: the old hall isn't in the new city (`moved`), nor the old postal
 * code at the new hall, and the old last day doesn't end the new date. Nor does the organizer of a band's
 * own evening organize the festival it is a part of (#135).
 */
export function keepKnown(before: Said, said: Said, moved: boolean): Said {
  const venue = said.venue ?? (moved ? null : before.venue);
  const sameHall = !moved && plain(before.venue) === plain(venue);
  const sameHeadliner = lineupOf(said.performers)[0] === lineupOf(before.performers)[0];
  const organizer = said.organizer ?? (sameHeadliner ? before.organizer : null);
  return {
    ...said,
    eventName: said.eventName ?? before.eventName,
    dateEnd: said.dateEnd ?? (said.dateStart === before.dateStart ? before.dateEnd : null),
    venue,
    postalCode: said.postalCode ?? (sameHall ? before.postalCode : null),
    imageUrl: said.imageUrl ?? before.imageUrl,
    organizer,
    organizerUrl: said.organizerUrl ?? (organizer === before.organizer ? before.organizerUrl : null),
    ticketLinks: said.ticketLinks ?? before.ticketLinks,
  };
}

/** The same without what its page has taken back. */
export function without(before: StoredSaid, { fields = [], performers = [] }: NonNullable<FoundRecord['dropped']>): StoredSaid {
  const gone = performers.map(fold);
  return { ...before, ...Object.fromEntries(fields.map((field) => [field, null])), performers: before.performers.filter((name) => !gone.includes(fold(name))) };
}

/** For ConcertSource.said. The city and country as the source spells them. */
export function storeSaid(said: Said, { city, country, city_on_pages }: Pick<StoredSaid, 'city' | 'country' | 'city_on_pages'>): string {
  return JSON.stringify({
    event_name: said.eventName,
    date_start: concertDayKey(said.dateStart),
    date_end: said.dateEnd === null ? null : concertDayKey(said.dateEnd),
    venue: said.venue,
    city,
    country,
    postal_code: said.postalCode,
    performers: JSON.parse(said.performers),
    image_url: said.imageUrl,
    organizer: said.organizer,
    organizer_url: said.organizerUrl,
    ticket_links: said.ticketLinks === null ? null : JSON.parse(said.ticketLinks),
    ...(city_on_pages && { city_on_pages }),
  } satisfies StoredSaid);
}

/** Null: nothing is stored, or nothing that can be read. */
export function readSaid(stored: string | null): StoredSaid | null {
  try {
    return JSON.parse(stored ?? 'null') as StoredSaid | null;
  } catch {
    return null;
  }
}
