import { NextResponse } from 'next/server';
import { OF_CRAWL } from '@/lib/crawlCoverage';
import { prisma } from '@/lib/prisma';
import { metricsBearerOk } from '../auth';
import { jobHealth } from '@/lib/jobHealth';
import { apiLimits } from '@/lib/apiUsage';
import { searchMetrics } from '@/lib/concertSearch/numbersData';
import { inboundStats } from '@/lib/inbound';
import { renderIngestMetrics, renderJobMetrics, renderLimitMetrics, renderRequestMetrics, renderResponseMetrics, renderSearchMetrics } from '@/lib/metricsText';
import { outboundStats } from '@/lib/outbound';
import pkg from '../../../../package.json';

export const dynamic = 'force-dynamic';

/** A part of its own: without it the ones about the queue, and with them the alert that the app is down, still work. */
async function part(what: string, metrics: () => Promise<string>): Promise<string> {
  try {
    return await metrics();
  } catch (e) {
    console.error(`[ingest] ${what} metrics query failed:`, e);
    return '';
  }
}

/**
 * GET /api/ingest/metrics — Prometheus text metrics for the ingest queue, the background jobs,
 * the concert search, the outside services and the app's own responses.
 * Own read-only bearer (METRICS_TOKEN): unset → 503, wrong → 401. Counts and
 * timestamps only; no batch ids, URLs or error text.
 */
export async function GET(request: Request) {
  const auth = metricsBearerOk(request);
  if (auth === 'unconfigured') {
    return NextResponse.json({ error: 'Metrics endpoint not configured (METRICS_TOKEN unset)' }, { status: 503 });
  }
  if (!auth) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const now = Math.floor(Date.now() / 1000);
  try {
    const [grouped, pending, processing, done, failed] = await Promise.all([
      prisma.ingestBatch.groupBy({ by: ['status'], _count: { _all: true } }),
      prisma.ingestBatch.aggregate({ where: { status: 'PENDING' }, _min: { createdAt: true } }),
      prisma.ingestBatch.aggregate({ where: { status: 'PROCESSING' }, _min: { startedAt: true } }),
      // Of the crawl alone: what a search has found mustn't hide that no page comes any more
      prisma.ingestBatch.aggregate({ where: { status: 'DONE', ...OF_CRAWL }, _max: { finishedAt: true } }),
      prisma.ingestBatch.aggregate({ where: { status: { in: ['PARTIAL', 'ERROR'] } }, _max: { finishedAt: true } }),
    ]);
    const counts: Record<string, number> = {};
    for (const g of grouped) counts[g.status] = g._count._all;

    const body = renderIngestMetrics({
      counts,
      oldestPendingCreatedAt: pending._min.createdAt,
      oldestProcessingStartedAt: processing._min.startedAt,
      lastDoneAt: done._max.finishedAt,
      lastFailureAt: failed._max.finishedAt,
      now,
      version: pkg.version,
    });
    const [jobs, search, limits] = await Promise.all([
      part('job', async () => renderJobMetrics(await jobHealth(now), now)),
      part('search', async () => renderSearchMetrics(await searchMetrics(now))),
      part('limit', async () => renderLimitMetrics(await apiLimits(now), now)),
    ]);
    return new NextResponse(body + jobs + search + limits + renderRequestMetrics(outboundStats()) + renderResponseMetrics(inboundStats()), {
      status: 200,
      headers: { 'Content-Type': 'text/plain; version=0.0.4; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  } catch (e) {
    console.error('[ingest] metrics query failed:', e); // WebDown fires on this: say why
    return NextResponse.json({ error: 'metrics query failed' }, { status: 500 });
  }
}
