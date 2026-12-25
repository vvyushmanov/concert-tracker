import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { serverToday } from '@/lib/concertDates';
import { flightsOnSale, parseLegs } from '@/lib/flights/onSale';

/**
 * The flights on sale for a trip (#357): `?legs=LIS-PRG-2027-02-06,VIE-LIS-2027-02-14`, one way or two on one
 * ticket → `{ offers }`, the best first, or `{ why }` there is no list: 'off', 'later', 'limit' or 'failed'. It may take a minute.
 */
export async function GET(request: Request) {
  const session = await auth();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const legs = parseLegs(new URL(request.url).searchParams.get('legs'), serverToday());
  if (!legs) return NextResponse.json({ error: 'Send one flight or two, from today on' }, { status: 400 });
  return NextResponse.json(await flightsOnSale(legs));
}
