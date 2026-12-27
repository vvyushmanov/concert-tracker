import { NextResponse } from 'next/server';
import { allNumbers } from '@/lib/concertSearch/numbersData';
import { metricsBearerOk } from '../auth';

export const dynamic = 'force-dynamic';

/** A whole number from 1 to `most`, or null. */
function numberOf(value: string | null, usual: number, most: number): number | null {
  if (value === null) return usual;
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= most ? n : null;
}

/**
 * GET /api/ingest/search?days=30&examples=3: the numbers of the concert search (#348) as the admin's page has them, with
 * the newest cases of each way a concert is lost. For whoever improves the search (tools/search-numbers.sh). Read-only,
 * with the bearer of the metrics (METRICS_TOKEN): unset → 503, wrong → 401. Artists and pages are in it, no user.
 */
export async function GET(request: Request) {
  const auth = metricsBearerOk(request);
  if (auth === 'unconfigured') return NextResponse.json({ error: 'METRICS_TOKEN is not set' }, { status: 503 });
  if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { searchParams } = new URL(request.url);
  const days = numberOf(searchParams.get('days'), 30, 400);
  const examples = numberOf(searchParams.get('examples'), 3, 50);
  if (days === null || examples === null) return NextResponse.json({ error: 'days is a number from 1 to 400, examples from 1 to 50' }, { status: 400 });
  return NextResponse.json(await allNumbers(Math.floor(Date.now() / 1000), days, examples), { headers: { 'Cache-Control': 'no-store' } });
}
