/**
 * Countries whose concerts are still on their way (#361). Only those on somebody's list are crawled, and
 * the crawler asks for them at the start of each run (app/api/ingest/countries): one that nobody had
 * before is empty until then. Server only.
 */
import { earliestToday } from '@/lib/concertDates';
import { parsePageBatchId } from '@/lib/crawlCoverage';
import { prisma } from '@/lib/prisma';

/**
 * The crawler runs twice a day. A country it had this long to visit is not on its way any more: it has no
 * concerts (such a country sends no page that would say so), or the crawler is down, and "soon" would be wrong.
 */
const LONGEST = 36 * 3600;

export interface NewCountry {
  code: string;
  name: string;
}

/** Those on this user's list that no crawl has brought anything from yet. */
export async function newCountries(userId: number, now = Math.floor(Date.now() / 1000)): Promise<NewCountry[]> {
  const today = earliestToday(now);
  const empty = await prisma.country.findMany({
    where: {
      userActiveCountries: { some: { userId }, none: { createdAt: { lt: now - LONGEST } } },
      // What a search has found there is no crawl: it knows the artists somebody follows, not the country
      concerts: { none: { delistedAt: null, sources: { some: { sourceId: { startsWith: 'cm:' } } }, OR: [{ dateEnd: { gte: today } }, { dateStart: { gte: today } }] } },
    },
    select: { code: true, name: true },
    orderBy: { name: 'asc' },
  });
  if (empty.length === 0) return [];
  // Its pages are kept for 30 days once they are stored. One that isn't stored yet is still on its way
  const pages = await prisma.ingestBatch.findMany({ where: { finishedAt: { not: null }, OR: empty.map(({ code }) => ({ batchId: { contains: `-${code}-p` } })) }, select: { batchId: true } });
  const crawled = new Set(pages.map((p) => parsePageBatchId(p.batchId.replace(/-late$/, ''))?.country));
  return empty.filter((c) => !crawled.has(c.code));
}
