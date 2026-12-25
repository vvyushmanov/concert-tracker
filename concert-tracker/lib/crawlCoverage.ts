/**
 * What a crawl has proven (#92). Pure, unit-tested; the database side is lib/delisted.ts.
 *
 * The source lists a country's concerts by start date, PAGE_SIZE to a page. The agent
 * sends page after page and says nothing when it stops, so how far it got is read from
 * the pages themselves: with pages 1..N all here, every listing before page N's first
 * day was on one of them. A page limit, a stopped crawl or a lost page only makes that
 * period shorter. It never makes a concert look missing.
 */

/** Listings on a full page. A shorter one is the last. */
export const PAGE_SIZE = 25;
/** Crawls in a row that must miss a concert before it counts as gone... */
export const MISSED_CRAWLS = 3;
/**
 * ...and how far apart the first and the last of them started, so three crawls during
 * one glitch of the source don't decide it. Three of the two a day are 24 h apart.
 */
export const MISSED_SPAN_SECONDS = 20 * 3600;

/** One ingested page of one crawl. */
export interface CrawlPage {
  runId: string;
  country: string;
  page: number;
  /** When it was scraped, unix seconds. */
  seenAt: number;
  listings: number;
  /** Earliest concert day on it (midnight UTC, unix seconds); null if no record had a date. */
  firstDay: number | null;
}

/** One crawl of one country: everything dated before `until` was looked at. */
export interface Coverage {
  country: string;
  startedAt: number;
  until: number;
}

/** How the batches of a search begin (#344, lib/concertSearch/store.ts): no page of a crawl, and they say nothing about one. */
export const SEARCH_BATCH = 'web-';
/** Where clauses for IngestBatch. */
export const OF_SEARCH = { batchId: { startsWith: SEARCH_BATCH } };
export const OF_CRAWL = { NOT: OF_SEARCH };

/** `<run>-<cc>-p<page>`, the batch id the agent gives a page; null for any other batch. */
export function parsePageBatchId(batchId: string): { runId: string; country: string; page: number } | null {
  const m = /^(.+)-([a-z]{2})-p([1-9]\d{0,5})$/.exec(batchId);
  return m ? { runId: m[1], country: m[2], page: Number(m[3]) } : null;
}

const MAX_INT = 2 ** 31 - 1;

/**
 * Midnight UTC of a YYYY-MM-DD day in unix seconds, as the writer stores dates; null if it
 * isn't one, or is one the database can't hold (a typo like 0207-05-20).
 */
export function dayToUnix(day: unknown): number | null {
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const ms = Date.parse(`${day}T00:00:00Z`);
  // Date.parse rolls 2027-02-30 over to March: not a day the source meant
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== day) return null;
  return Math.abs(ms / 1000) <= MAX_INT ? ms / 1000 : null;
}

/** Whether the writer can tell which listing this is (sourceIdFromUrl in lib/sameShow.ts). */
function isNumbered(record: unknown): boolean {
  const url = (record as { event_url?: unknown } | null)?.event_url;
  if (typeof url !== 'string' || !URL.canParse(url)) return false;
  const { hostname, pathname } = new URL(url);
  return /(^|\.)concerts-metal\.com$/.test(hostname) && /-\d+\.html$/.test(pathname);
}

/** Earliest day among a page's records; null when none has a valid date. */
export function firstDayOf(records: unknown[]): number | null {
  let first: number | null = null;
  for (const r of records) {
    const day = dayToUnix((r as { date_start?: unknown } | null)?.date_start);
    if (day !== null && (first === null || day < first)) first = day;
  }
  return first;
}

/**
 * What to keep of a page besides its concerts. `listings` is null when one of them has no
 * number: it may be any concert, so the page can't show that one is missing and counts as lost.
 */
export function pageFacts(records: unknown[]): { listings: number | null; firstDay: number | null } {
  return { listings: records.every(isNumbered) ? records.length : null, firstDay: firstDayOf(records) };
}

/** What each crawl of each country covered. Crawls that prove nothing are left out. */
export function coverageOf(pages: CrawlPage[]): Coverage[] {
  const crawls = new Map<string, CrawlPage[]>();
  for (const p of pages) {
    const key = `${p.runId}\n${p.country}`;
    const list = crawls.get(key);
    if (list) list.push(p);
    else crawls.set(key, [p]);
  }
  const out: Coverage[] = [];
  for (const list of crawls.values()) {
    list.sort((a, b) => a.page - b.page);
    if (list[0].page !== 1) continue;
    let n = 0;
    while (n + 1 < list.length && list[n + 1].page === list[n].page + 1) n += 1;
    const last = list[n];
    const reachedEnd = n === list.length - 1 && last.listings < PAGE_SIZE;
    const until = reachedEnd ? Infinity : last.firstDay;
    if (until !== null) out.push({ country: last.country, startedAt: list[0].seenAt, until });
  }
  return out;
}

/** Whether enough of the country's crawls looked where this concert should be since it was last seen. */
export function isMissing(crawls: Coverage[], concert: { dateStart: number; lastSeenAt: number }): boolean {
  const missed = crawls
    .filter((c) => c.startedAt > concert.lastSeenAt && concert.dateStart < c.until)
    .map((c) => c.startedAt);
  return missed.length >= MISSED_CRAWLS && Math.max(...missed) - Math.min(...missed) >= MISSED_SPAN_SECONDS;
}

/**
 * It wasn't on a page for some time. Is it perhaps on one that no crawl has come to since? Then two shows
 * at two venues must not pass for one that moved (lib/sameShow.ts). Only crawls before its day count: a
 * past concert is on no page.
 */
export const mayBeListed = (crawls: Coverage[] = [], concert: { dateStart: number; lastSeenAt: number }): boolean =>
  !isMissing(crawls.filter((c) => c.startedAt < concert.dateStart), concert);
