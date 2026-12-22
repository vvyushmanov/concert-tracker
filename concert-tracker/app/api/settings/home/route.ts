import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { isNearHours, parsePlace } from '@/lib/distance';
import { getHome, setHome, setNearHours } from '@/lib/homeCity';

export const dynamic = 'force-dynamic';

/** The user's home city and "closer to home" threshold (#38). */
export async function GET() {
  const session = await auth();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  return NextResponse.json(await getHome(parseInt(session.user.id)));
}

/**
 * Change either or both: `{ home: { name, lat, lon } | null, nearHours }`.
 * `home: null` removes the home city. Answers with what is stored now.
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

  if (home !== undefined) await setHome(userId, home);
  if (body.nearHours !== undefined) await setNearHours(userId, body.nearHours);
  return NextResponse.json(await getHome(userId));
}
