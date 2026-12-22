import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { isNearHours, parsePlace } from '@/lib/distance';
import { kickFlights } from '@/lib/flights/job';
import { getHome, parseDepartures, setDepartures, setHome, setNearHours } from '@/lib/homeCity';

export const dynamic = 'force-dynamic';

/** The user's home city, "closer to home" threshold (#38) and departure airports (#39). */
export async function GET() {
  const session = await auth();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  return NextResponse.json(await getHome(parseInt(session.user.id)));
}

/**
 * Change any of `{ home: { name, lat, lon } | null, nearHours, departures: ["LIS"] | null }`.
 * `home: null` removes the home city, `departures: null` goes back to the
 * suggested airports. Answers with what is stored now.
 */
export async function PUT(request: Request) {
  const session = await auth();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const userId = parseInt(session.user.id);

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== 'object') return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
  const home = body.home === undefined || body.home === null ? body.home : parsePlace(body.home);
  if (body.home && !home) return NextResponse.json({ error: 'home needs a name, lat and lon' }, { status: 400 });
  if (body.nearHours !== undefined && !isNearHours(body.nearHours)) {
    return NextResponse.json({ error: 'nearHours is not one of the offered values' }, { status: 400 });
  }
  const departures = body.departures === undefined || body.departures === null ? body.departures : parseDepartures(body.departures);
  if (departures === null && body.departures !== null) return NextResponse.json({ error: 'departures needs one to four known airport codes' }, { status: 400 });

  if (home !== undefined) await setHome(userId, home);
  if (body.nearHours !== undefined) await setNearHours(userId, body.nearHours);
  if (departures !== undefined) await setDepartures(userId, departures);
  if (home || departures !== undefined) kickFlights();
  return NextResponse.json(await getHome(userId));
}
