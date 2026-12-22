import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { getRelevantConcerts } from '@/lib/concerts';
import { DAY_SECONDS } from '@/lib/concertDates';
import { toPageConcert } from '@/lib/pageConcert';

const MAX_LIMIT = 100;

/**
 * GET /api/concerts/past?before=<day>&offset=<n>&limit=<n>
 *
 * The user's past concerts, newest first, one page at a time. `before` is the
 * viewer's today (unix seconds, midnight UTC; see lib/concertDates.ts): a
 * concert is past when its last day is before it. The browser sends it because
 * only the browser knows the viewer's time zone.
 */
export async function GET(request: Request) {
  const session = await auth();
  if (!session) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const beforeRaw = searchParams.get('before')?.trim();
  const before = beforeRaw ? Number(beforeRaw) : NaN;
  const offset = Number(searchParams.get('offset') ?? '0');
  const limit = Number(searchParams.get('limit') ?? '50');
  if (!Number.isInteger(before) || before % DAY_SECONDS !== 0) {
    return NextResponse.json({ error: 'before must be a day (midnight UTC, unix seconds)' }, { status: 400 });
  }
  if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    return NextResponse.json({ error: `offset must be >= 0 and limit 1..${MAX_LIMIT}` }, { status: 400 });
  }

  try {
    // One extra row tells whether there is another page.
    const { concerts } = await getRelevantConcerts(parseInt(session.user.id), {
      endedBefore: before,
      skip: offset,
      take: limit + 1,
    });
    return NextResponse.json({
      concerts: concerts.slice(0, limit).map((c) => toPageConcert(c)),
      hasMore: concerts.length > limit,
    });
  } catch (error) {
    console.error('Error fetching past concerts:', error);
    return NextResponse.json({ error: 'Failed to fetch past concerts' }, { status: 500 });
  }
}
