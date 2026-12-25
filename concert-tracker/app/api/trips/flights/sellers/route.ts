import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { serverToday } from '@/lib/concertDates';
import { parseLegs, sellersOf } from '@/lib/flights/onSale';

/** Where chosen flights are sold (#358): `?legs=` as for ../route.ts, `&lines=TP 1234+LH 1400,LH 1401` → `{ sellers }`, none when they aren't on sale any more, or `{ why }`. */
export async function GET(request: Request) {
  const session = await auth();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const query = new URL(request.url).searchParams;
  const legs = parseLegs(query.get('legs'), serverToday());
  const lines = (query.get('lines') ?? '').split(',');
  if (!legs || lines.length !== legs.length) return NextResponse.json({ error: 'Send one flight or two, with their numbers' }, { status: 400 });
  return NextResponse.json(await sellersOf(legs, lines));
}
