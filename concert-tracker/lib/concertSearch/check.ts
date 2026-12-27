/**
 * What an answer names, held against the pages it gives (#344): by our own check (lib/pageCheck), which believes nobody.
 * And what is stored of a concert that stands it: only what the check has seen, not what the answer says besides.
 * No database; it opens pages.
 */
import { concertDayKey } from '@/lib/concertDates';
import { resolveCountry } from '@/lib/countryNames';
import type { FoundRecord } from '@/lib/ingest/record';
import type { Claim } from '@/lib/pageCheck/check';
import { isShop, siteOf } from '@/lib/pageCheck/sites';
import { MOST_PAGES, verify, type Reader, type Verdict } from '@/lib/pageCheck/verify';
import { isUsual, type Named } from './question';
import { countedSite } from './sites';

/** Goes up with every change of lib/pageCheck, or of this file, that changes what is confirmed: the numbers are told apart by it (#348). */
export const CHECK_VERSION = 2;

/** How it went with one page. */
export interface PageSeen {
  site: string;
  url: string;
  opened: boolean;
  /** It shows days: a page that a program can read. */
  days: boolean;
  /** It has the concert. */
  has: boolean;
  /** Why it didn't open. */
  why?: string;
  /** It may work later. */
  again?: boolean;
}

/** What the check has seen of a concert, as it is stored. */
export type Seen = Pick<FoundRecord, 'event_url' | 'date_start' | 'date_end' | 'venue' | 'event_name' | 'performers' | 'pages' | 'ticket_links'>;

export interface Checked {
  verdict: Verdict['kind'];
  why: string | null;
  again: boolean;
  pages: PageSeen[];
  confirmed: Seen | null;
}

export const isAskedFor = (country: string, beyond: string[]): boolean => isUsual(country) || beyond.includes(country);

/** Why it is no concert for us, whatever its pages say. They aren't opened then. */
export function heldBack({ day, to, city, country, status, byOthers, urls }: Named, { today, beyond }: { today: number; beyond: string[] }): string | null {
  if (status !== 'on') return status;
  if (byOthers) return 'by others';
  if (day === null) return 'no day';
  if ((to ?? day) < today) return 'over';
  if (!country) return 'no country';
  if (!city) return 'no city';
  if (!isAskedFor(country, beyond)) return 'not asked for';
  return urls.length === 0 ? 'no page' : null;
}

export interface OfArtist {
  artist: string;
  names?: string[];
  longerNames: string[];
  /** All names of the claim's city. */
  cities: string[];
}

export async function checkOne(named: Named & { day: number }, { artist, names, longerNames, cities }: OfArtist, read: Reader): Promise<Checked> {
  const { day, from, to, venue, event, urls } = named;
  const claim: Claim = { artist, names, longerNames, cities, venue, eventName: event, lineup: named.with, day: concertDayKey(day) };
  // The days of a festival where its page has them all, else the artist's own
  let days = from !== undefined && to !== undefined ? { from: concertDayKey(from), to: concertDayKey(to) } : null;
  let verdict = days && await verify({ ...claim, day: days.from, lastDay: days.to }, urls, read);
  if (verdict?.kind !== 'confirmed' || !verdict.said.lastDay) {
    days = null;
    verdict = await verify(claim, urls, read);
  }
  const has = verdict.kind === 'confirmed' ? verdict.pages : [];
  const pages = await Promise.all(urls.slice(0, MOST_PAGES).map(async (url): Promise<PageSeen> => {
    const page = await read(url);
    if ('kind' in page) return { site: countedSite(url), url, opened: false, days: false, has: false, why: page.why, ...(page.again && { again: true }) };
    return { site: countedSite(url), url, opened: true, days: page.days.length > 0, has: has.includes(page.url) };
  }));
  if (verdict.kind !== 'confirmed') {
    return { verdict: verdict.kind, why: verdict.kind === 'unopened' ? verdict.why : verdict.missing, again: verdict.kind === 'unopened' && verdict.again, pages, confirmed: null };
  }
  const { said, ticketUrl } = verdict;
  return {
    verdict: 'confirmed', why: null, again: false, pages,
    confirmed: {
      event_url: verdict.pages[0], pages: verdict.pages,
      date_start: days?.from ?? concertDayKey(day), date_end: days?.to ?? null,
      venue: (said.venue && venue) || null, event_name: (said.eventName && event) || null, performers: said.lineup,
      ticket_links: ticketUrl ? [{ vendor: vendorOf(ticketUrl), url: ticketUrl }] : null,
    },
  };
}

function vendorOf(url: string): string {
  const { hostname } = new URL(url);
  const { name, site } = siteOf(hostname);
  return isShop(hostname) ? name[0].toUpperCase() + name.slice(1) : site;
}

/** A confirmed concert of an answer, as the writer takes it. `others`: the rest that is confirmed of the same answer. */
export function recordOf(claim: Placed & { id: number }, artist: string, others: Placed[], tellSince: number | null): FoundRecord {
  const { seen, city, country } = claim;
  const last = (s: Seen) => s.date_end ?? s.date_start;
  const elsewhere = others.filter((o) => (o.city !== city || o.country !== country) && o.seen.date_start <= last(seen) && seen.date_start <= last(o.seen));
  return {
    artist, ...seen, city, country: nameOf(country), claim: claim.id, tell_since: tellSince,
    ...(elsewhere.length > 0 && { also: elsewhere.map((o) => ({ city: o.city, country: nameOf(o.country) })) }),
  };
}
export interface Placed {
  city: string;
  country: string;
  seen: Seen;
}
const nameOf = (code: string): string => resolveCountry(code)?.name ?? code;
