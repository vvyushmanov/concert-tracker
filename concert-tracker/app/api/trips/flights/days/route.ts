import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { serverToday } from '@/lib/concertDates';
import { pricesAround } from '@/lib/flights/dayPrices';
import { parseLegs } from '@/lib/flights/onSale';

/**
 * What a flight costs on the days around this one (#392): `?leg=LIS-PRG-2027-02-06` → `{ first, last, prices, seenAt }`,
 * the lowest price of a single ticket by day, `{ "2027-02-06": 80 }`; or `{ why }` there is none: 'off', 'later',
 * 'limit' or 'failed'. It may take a minute.
 */
export async function GET(request: Request) {
  const session = await auth();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const legs = parseLegs(new URL(request.url).searchParams.get('leg'), serverToday());
  if (legs?.length !== 1) return NextResponse.json({ error: 'Send one flight, from today on' }, { status: 400 });
  return NextResponse.json(await pricesAround(legs[0]));
}
