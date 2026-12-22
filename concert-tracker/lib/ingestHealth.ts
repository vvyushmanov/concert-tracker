/**
 * What the scraper agent delivered and what became of it (#70), for /admin/ingest.
 * GET /api/ingest/status tells the agent about the queue; this is for people.
 */
import type { IngestBatchStatus } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { parsePageBatchId } from '@/lib/crawlCoverage';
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
  /** The batch the worker finished last, whatever became of it. */
  last: { name: string; status: IngestBatchStatus; finishedAt: number; concerts: number; added: number | null } | null;
  /** The newest of the batches that wait for a retry. */
  failures: { batchId: string; name: string; status: IngestBatchStatus; finishedAt: number | null; error: string }[];
  countries: CountryDelivery[];
}

/** "Germany, page 3"; what the sender called it, if it isn't a page of the agent's. */
function batchName(b: { batchId: string; source: string | null }, names: Map<string, string>): string {
  const page = parsePageBatchId(b.batchId);
  return page ? `${names.get(page.country) ?? page.country.toUpperCase()}, page ${page.page}` : b.source || b.batchId;
}

/**
 * How many concerts the page had and how many of them were new: null if that isn't known,
 * as `result` is of the last run, and a retry is given only what the runs before it left.
 */
function written(b: { listings: number | null; received: number; result: string | null }): { concerts: number; added: number | null } {
  let run: { received?: unknown; new?: unknown } = {};
  try {
    run = JSON.parse(b.result ?? '{}');
  } catch { /* cut off: as if there was none */ }
  const received = typeof run.received === 'number' ? run.received : 0;
  const concerts = b.listings ?? Math.max(b.received, received);
  return { concerts, added: typeof run.new === 'number' && received >= concerts ? run.new : null };
}

export async function ingestHealth(now = Math.floor(Date.now() / 1000)): Promise<IngestHealth> {
  const [grouped, last, failures, pages, countries] = await Promise.all([
    prisma.ingestBatch.groupBy({ by: ['status'], _count: { _all: true } }),
    prisma.ingestBatch.findFirst({
      where: { finishedAt: { not: null } },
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
      select: { batchId: true, createdAt: true, received: true, listings: true },
    }),
    // One on somebody's list should be coming in, so it is listed even if it never was
    prisma.country.findMany({ select: { code: true, name: true, _count: { select: { userActiveCountries: true } } } }),
  ]);
  const names = new Map(countries.map((c) => [c.code, c.name]));

  const crawls = new Map<string, { runId: string; lastAt: number; pages: number; concerts: number }>();
  for (const b of [...pages].sort((x, y) => y.createdAt - x.createdAt)) {
    const id = parsePageBatchId(b.batchId);
    if (!id) continue;
    const crawl = crawls.get(id.country) ?? { runId: id.runId, lastAt: b.createdAt, pages: 0, concerts: 0 };
    crawls.set(id.country, crawl);
    if (crawl.runId !== id.runId) continue;
    crawl.pages += 1;
    crawl.concerts += b.listings ?? b.received;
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
      ...written(last),
    },
    failures: failures.map((b) => ({ batchId: b.batchId, name: batchName(b, names), status: b.status, finishedAt: b.finishedAt, error: b.error || 'No reason recorded' })),
    countries: [...codes]
      .map((code) => {
        const crawl = crawls.get(code);
        return {
          code, name: names.get(code) ?? code.toUpperCase(),
          lastAt: crawl?.lastAt ?? null, late: !crawl || now - crawl.lastAt > LATE_SECONDS,
          pages: crawl?.pages ?? 0, concerts: crawl?.concerts ?? 0,
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
}
