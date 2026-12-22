import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { bearerOk } from '../auth';

export const dynamic = 'force-dynamic';

/**
 * GET /api/ingest/countries — which countries the scraper agent should crawl: every
 * country at least one user has active in Settings (#11), as `{ "countries": ["de", "fr"] }`.
 * The agent asks at the start of each run, and crawls its own list instead when it gets no
 * answer or an empty one.
 *
 * A user without active countries adds nothing here. For what they see, that still means no
 * country filter at all (lib/concerts.ts): every concert there is. It can't mean "crawl every
 * country there is", so they see what the others' choices bring in.
 *
 * Country.active doesn't count: it is the admin's default, and a user may pick a country that
 * is off there.
 */
export async function GET(request: Request) {
  const auth = bearerOk(request);
  if (auth === 'unconfigured') {
    return NextResponse.json({ error: 'Ingest endpoint not configured (INGEST_TOKEN unset)' }, { status: 503 });
  }
  if (!auth) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const countries = await prisma.country.findMany({
      where: { userActiveCountries: { some: {} } },
      orderBy: { code: 'asc' },
      select: { code: true },
    });
    return NextResponse.json({ countries: countries.map((c) => c.code) });
  } catch (e) {
    console.error('[ingest] countries query failed:', e);
    return NextResponse.json({ error: 'Countries query failed' }, { status: 500 });
  }
}
