/**
 * What the scraper agent delivered and what became of it (#70), for /admin/ingest.
 * GET /api/ingest/status tells the agent about the queue; this is for people.
 */
import type { IngestBatchStatus } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { OF_CRAWL, parsePageBatchId } from '@/lib/crawlCoverage';
import { workerEnabled } from '@/lib/ingestSwitch';

/** The worker deletes finished batches after as long: nothing older is known. */
export const KEPT_DAYS = 30;
/** The agent crawls once or twice a day: a country silent for longer has missed a crawl. */
const LATE_SECONDS = 36 * 3600;
const FAILURES_SHOWN = 5;

/** The newest crawl of a country. `lastAt` is null if none arrived in KEPT_DAYS. */
export interface CountryDelivery {
  code: string;
  name: string;
  lastAt: number | null;
  late: boolean;
  pages: number;
  concerts: number;
}

export interface IngestHealth {
  workerOn: boolean;
  counts: Record<IngestBatchStatus, number>;
  /** The batch of a crawl that the worker finished last, whatever became of it. */
  last: { name: string; status: IngestBatchStatus; finishedAt: number; concerts: number | null; added: number | null } | null;
  /** The newest of the batches that wait for a retry. */
  failures: { batchId: string; name: string; status: IngestBatchStatus; finishedAt: number | null; error: string }[];
  countries: CountryDelivery[];
}

/** A page the agent couldn't deliver within an hour comes as `<its id>-late` (agent/crawlRun.js): here it is the same page. */
const parsePage = (batchId: string) => parsePageBatchId(batchId.replace(/-late$/, ''));

/** "Germany, page 3"; what the sender called it, if it isn't a page of the agent's. */
function batchName(b: { batchId: string; source: string | null }, names: Map<string, string>): string {
  const page = parsePage(b.batchId);
  return page ? `${names.get(page.country) ?? page.country.toUpperCase()}, page ${page.page}` : b.source || b.batchId;
}

/** What the last run of a batch was given and how much of it was new; null if it isn't known. */
function lastRun(result: string | null): { received: number | null; added: number | null } {
  let run: { received?: unknown; new?: unknown } = {};
  try {
    run = JSON.parse(result ?? '{}');
  } catch { /* cut off: as if there was none */ }
  const number = (n: unknown) => (typeof n === 'number' ? n : null);
  return { received: number(run.received), added: number(run.new) };
}

/**
 * How many concerts the page had, and how many of them were new. A retry is given only what the
 * runs before it left, so its numbers say nothing about the page: then `added` is null, and
 * `concerts` too if the page's own number wasn't stored.
 */
function pageCounts(b: { listings: number | null; result: string | null }): { concerts: number | null; added: number | null } {
  const { received, added } = lastRun(b.result);
  return { concerts: b.listings, added: b.listings !== null && received === b.listings ? added : null };
}

export async function ingestHealth(now = Math.floor(Date.now() / 1000)): Promise<IngestHealth> {
  const [grouped, last, failures, pages, countries] = await Promise.all([
    prisma.ingestBatch.groupBy({ by: ['status'], _count: { _all: true } }),
    prisma.ingestBatch.findFirst({
      where: { finishedAt: { not: null }, ...OF_CRAWL },
      orderBy: [{ finishedAt: 'desc' }, { id: 'desc' }], // several can finish within a second
      select: { batchId: true, source: true, status: true, finishedAt: true, received: true, listings: true, result: true },
    }),
    prisma.ingestBatch.findMany({
      where: { status: { in: ['PARTIAL', 'ERROR'] } },
      orderBy: { finishedAt: 'desc' },
      take: FAILURES_SHOWN,
      select: { batchId: true, source: true, status: true, finishedAt: true, error: true },
    }),
    prisma.ingestBatch.findMany({
      where: { createdAt: { gte: now - KEPT_DAYS * 24 * 3600 } },
      select: { batchId: true, createdAt: true, received: true, listings: true, result: true },
    }),
    // One on somebody's list should be coming in, so it is listed even if it never was
    prisma.country.findMany({ select: { code: true, name: true, _count: { select: { userActiveCountries: true } } } }),
  ]);
  const names = new Map(countries.map((c) => [c.code, c.name]));

  const crawls = new Map<string, { runId: string; lastAt: number; pages: Set<number>; concerts: number }>();
  for (const b of [...pages].sort((x, y) => y.createdAt - x.createdAt)) {
    const id = parsePage(b.batchId);
    if (!id) continue;
    const crawl = crawls.get(id.country) ?? { runId: id.runId, lastAt: b.createdAt, pages: new Set<number>(), concerts: 0 };
    crawls.set(id.country, crawl);
    // A page whose answer got lost on the way comes twice: on time and late
    if (crawl.runId !== id.runId || crawl.pages.has(id.page)) continue;
    crawl.pages.add(id.page);
    // `received` of a page written in part is only what is left of it
    crawl.concerts += b.listings ?? Math.max(b.received, lastRun(b.result).received ?? 0);
  }
  const codes = new Set([...crawls.keys(), ...countries.filter((c) => c._count.userActiveCountries > 0).map((c) => c.code)]);

  const counts: IngestHealth['counts'] = { PENDING: 0, PROCESSING: 0, DONE: 0, PARTIAL: 0, ERROR: 0 };
  for (const g of grouped) counts[g.status] = g._count._all;
  return {
    workerOn: workerEnabled(),
    counts,
    last: last && {
      name: batchName(last, names),
      status: last.status,
      finishedAt: last.finishedAt!,
      ...pageCounts(last),
    },
    failures: failures.map((b) => ({ batchId: b.batchId, name: batchName(b, names), status: b.status, finishedAt: b.finishedAt, error: b.error || 'No reason recorded' })),
    countries: [...codes]
      .map((code) => {
        const crawl = crawls.get(code);
        return {
          code, name: names.get(code) ?? code.toUpperCase(),
          lastAt: crawl?.lastAt ?? null, late: !crawl || now - crawl.lastAt > LATE_SECONDS,
          pages: crawl?.pages.size ?? 0, concerts: crawl?.concerts ?? 0,
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
}
