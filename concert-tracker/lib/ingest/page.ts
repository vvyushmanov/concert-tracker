/**
 * Stores the records of one crawled page, or of one part of a search's answer (#345): concerts, artists, links,
 * cities. They are everybody's; who sees which is decided when a list is read (lib/concerts.ts).
 *
 * A record is one transaction, repeated as a whole when another writer was faster (#68). One that can't
 * be stored doesn't stop the others: it is reported in `rejected`, never dropped (#60). The same page
 * twice changes nothing.
 */
import { UnknownCountryError } from '@/lib/addCountry';
import { prisma } from '@/lib/prisma';
import { retryWrite } from '@/lib/retryWrite';
import { sourceIdFromUrl } from '@/lib/sameShow';
import type { Rejection, RejectionKind } from '@/app/api/ingest/outcome';
import { writeRecord } from './concert';
import { fitted, isFound, lineupsMissing, NO_LINEUP, problemOf, wasLineupMissing, type ListingRecord } from './record';
import { retellAll, TRANSACTION } from './retell';

/** What a run did, as it is stored with the batch. */
export type PageResult = {
  received: number;
  /** Concerts in the database. */
  before: number;
  after: number;
  new: number;
  concerts_created: number;
  concerts_updated: number;
  artists_created: number;
  artist_concert_links_created: number;
  /** Records whose write failed. They are in `rejected` too. */
  errors: number;
  /** Listings without a lineup yet: nothing to write, nothing to try again. */
  skipped: number;
  /** Every other record that wasn't written, and why. */
  rejected: Rejection[];
};

/** A page takes about a second. In seconds: told to stop, and given up if it is still at work then. */
export const PAGE_DEADLINE = { stop: 120, giveUp: 180 };

/**
 * `observedAt`: when the page was scraped. A listing seen later than that keeps its newer data, so a
 * batch that is tried again overwrites nothing. Throws when nothing can be stored, or once `signal` says
 * stop; what was written until then stays.
 */
export async function writePage(records: unknown, { observedAt, tag, signal }: { observedAt: number; tag: string; signal?: AbortSignal }): Promise<PageResult> {
  if (!Array.isArray(records)) throw new Error('the page is no list of concerts');
  const before = await prisma.concert.count();
  const result: PageResult = {
    received: records.length, before, after: before, new: 0, concerts_created: 0, concerts_updated: 0,
    artists_created: 0, artist_concert_links_created: 0, errors: 0, skipped: 0, rejected: [],
  };
  await markListed(records, observedAt, tag);
  const noLineups = lineupsMissing(records);
  if (noLineups) console.error(`${tag} Most of these ${records.length} records have no lineup: is the page parser broken?`);

  for (const [index, record] of records.entries()) {
    signal?.throwIfAborted();
    const reject = (reason: string, kind: RejectionKind) => {
      const { event_url, event_name } = (record ?? {}) as Record<string, unknown>;
      const text = (value: unknown) => (typeof value === 'string' ? value : null);
      result.rejected.push({ index, event_url: text(event_url), event_name: text(event_name), reason, kind });
    };
    const problem = problemOf(record);
    if (problem === NO_LINEUP && !noLineups && !wasLineupMissing(record)) {
      // Nothing to repair: the next crawl brings the listing again, with its lineup once the source has one
      console.log(`${tag} Skipped record ${index}, no lineup yet: ${record.event_name} (${record.event_url})`);
      result.skipped++;
      continue;
    }
    if (problem) {
      console.warn(`${tag} Rejected record ${index}: ${problem}`);
      reject(problem, 'invalid');
      continue;
    }
    const { record: listing, notes } = fitted(record as ListingRecord);
    for (const note of notes) console.warn(`${tag} ${listing.event_url}: ${note}`);
    try {
      const done = await retryWrite(() => prisma.$transaction((tx) => writeRecord(tx, listing, observedAt), TRANSACTION));
      for (const line of done.warnings) console.warn(`${tag} ${line}`);
      for (const line of done.log) console.log(`${tag} ${line}`);
      result.concerts_created += Number(done.created);
      result.concerts_updated += Number(done.updated);
      result.artists_created += done.artists;
      result.artist_concert_links_created += done.links;
    } catch (e) {
      // A country nobody knows is in the data, and trying again won't help until it has an alias (#32)
      const unknown = e instanceof UnknownCountryError;
      const reason = reasonOf(e);
      console.error(`${tag} Not stored: ${listing.event_name} (${listing.event_url}): ${reason}`, ...(unknown ? [] : [e]));
      result.errors++;
      reject(reason, unknown ? 'invalid' : 'failed');
    }
  }
  result.after = await prisma.concert.count();
  result.new = result.after - result.before;
  return result;
}

/**
 * Every listing on the page is still on the source, whether its record gets written or not: one that
 * lost its lineup is skipped, one bad field rejects a record, and neither means that the concert is gone
 * (#92, lib/delisted.ts). Not lastSeenAt: that says whose data is the newest.
 */
async function markListed(records: unknown[], now: number, tag: string): Promise<void> {
  const urls = records.filter((r) => !isFound(r)).map((r) => (r as { event_url?: unknown } | null)?.event_url).filter((url) => typeof url === 'string');
  const sourceIds = [...new Set(urls.map(sourceIdFromUrl))].filter((id) => id !== null);
  const where = { sourceId: { in: sourceIds }, OR: [{ listedAt: null }, { listedAt: { lt: now } }] };
  const back = await prisma.concertSource.findMany({ where: { ...where, goneAt: { not: null } }, select: { concertId: true } });
  await retryWrite(() => prisma.concertSource.updateMany({ where, data: { listedAt: now, goneAt: null } }));
  await retellAll(back.map((s) => s.concertId), tag); // it speaks again, also when its record isn't written
}

/** The one line of an error that says what happened: Prisma puts the call before it. */
function reasonOf(e: unknown): string {
  if (!(e instanceof Error)) return String(e);
  if (e instanceof UnknownCountryError) return e.message;
  const code = (e as { code?: unknown }).code;
  return `${typeof code === 'string' ? code : e.name}: ${e.message.trim().split('\n').pop()}`;
}
