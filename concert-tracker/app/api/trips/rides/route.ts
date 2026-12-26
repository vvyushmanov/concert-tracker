import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { concertDayKey, parseDayKey } from '@/lib/concertDates';
import { rideTimes } from '@/lib/trips/rideTimes';
import { WINDOW, type End, type Part } from '@/lib/trips/timetable';

const end = (value: string | null): End | null => (value === 'home' ? value : /^[1-9]\d{0,8}$/.test(value ?? '') ? Number(value) : null);

/**
 * The trains and buses of one ride of a trip (#222): `?from=12&to=34&day=2027-02-06&part=evening`, two cities
 * (CityNormalized.id) or `home`, and when one leaves → `{ connections, similar }`: a list, 'later' when the timetables aren't out yet, null when nobody knows;
 * `similar`: with 'later', `{ day, connections }` of another day like it, or null. It may take a while: others may be asking, too.
 */
export async function GET(request: Request) {
  const session = await auth();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const query = new URL(request.url).searchParams;
  const [from, to, day, part] = [end(query.get('from')), end(query.get('to')), parseDayKey(query.get('day') ?? ''), query.get('part') ?? ''];
  if (from === null || to === null || day === null || !Object.hasOwn(WINDOW, part)) return NextResponse.json({ error: 'from, to, day and part are required' }, { status: 400 });
  const { times, like } = await rideTimes(parseInt(session.user.id), { from, to, day, part: part as Part });
  // Apart, so that nobody takes them for those of this day
  return NextResponse.json(like === null ? { connections: times, similar: null } : { connections: 'later', similar: { day: concertDayKey(like), connections: times } });
}
