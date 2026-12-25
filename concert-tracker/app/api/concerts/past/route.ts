import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { getRelevantConcerts } from '@/lib/concerts';
import { DAY_SECONDS } from '@/lib/concertDates';
import { toCalendarConcert, toPageConcert } from '@/lib/pageConcert';

const MAX_LIMIT = 100;
/** Six weeks: the most a month takes on the calendar. */
const MAX_DAYS = 42;

const badRequest = (error: string) => NextResponse.json({ error }, { status: 400 });

/**
 * GET /api/concerts/past?before=<day>&offset=<n>&limit=<n>
 *
 * The user's past concerts, newest first, one page at a time. `before` is the
 * viewer's today (unix seconds, midnight UTC; see lib/concertDates.ts): a
 * concert is past when its last day is before it. The browser sends it because
 * only the browser knows the viewer's time zone.
 *
 * GET /api/concerts/past?from=<day>&before=<day>
 *
 * A month of the calendar: every concert with a day from `from` on and before
 * `before`, oldest first, all at once. One that began in these days and goes on
 * after them is there too.
 */
export async function GET(request: Request) {
  const session = await auth();
  if (!session) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const userId = parseInt(session.user.id);

  const { searchParams } = new URL(request.url);
  /** NaN for anything but a day, also when it is missing. */
  const day = (name: string) => {
    const raw = searchParams.get(name)?.trim();
    const value = raw ? Number(raw) : NaN;
    return Number.isInteger(value) && value % DAY_SECONDS === 0 ? value : NaN;
  };
  const before = day('before');
  if (Number.isNaN(before)) return badRequest('before must be a day (midnight UTC, unix seconds)');

  try {
    if (searchParams.has('from')) {
      const from = day('from');
      if (!(from < before && before - from <= MAX_DAYS * DAY_SECONDS)) {
        return badRequest(`from must be a day, 1..${MAX_DAYS} days before "before"`);
      }
      const { concerts, home } = await getRelevantConcerts(userId, { startDate: from, endDate: before - 1 });
      return NextResponse.json({ concerts: concerts.map((c) => toCalendarConcert(c, home)), hasMore: false });
    }

    const offset = Number(searchParams.get('offset') ?? '0');
    const limit = Number(searchParams.get('limit') ?? '50');
    if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
      return badRequest(`offset must be >= 0 and limit 1..${MAX_LIMIT}`);
    }
    // One extra row tells whether there is another page.
    const { concerts, home } = await getRelevantConcerts(userId, {
      endedBefore: before,
      skip: offset,
      take: limit + 1,
    });
    return NextResponse.json({
      concerts: concerts.slice(0, limit).map((c) => toPageConcert(c, home)),
      hasMore: concerts.length > limit,
    });
  } catch (error) {
    console.error('Error fetching past concerts:', error);
    return NextResponse.json({ error: 'Failed to fetch past concerts' }, { status: 500 });
  }
}
