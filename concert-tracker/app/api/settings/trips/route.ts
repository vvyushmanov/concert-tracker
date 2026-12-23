import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { getTripLimits, setTripLimits } from '@/lib/trips/limits';
import { parseLimits } from '@/lib/trips/rules';

export const dynamic = 'force-dynamic';

/** The user's limits for a trip (#216): `{ rideHours, maxDays, nightEuros }`. */
export async function GET() {
  const session = await auth();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  return NextResponse.json(await getTripLimits(parseInt(session.user.id)));
}

/** All three of them. Answers with what is stored now. */
export async function PUT(request: Request) {
  const session = await auth();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const limits = parseLimits(await request.json().catch(() => null));
  if (!limits) return NextResponse.json({ error: 'These are no limits we offer' }, { status: 400 });
  await setTripLimits(parseInt(session.user.id), limits);
  return NextResponse.json(limits);
}
