import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { toDeparture } from '@/lib/homeCity';
import { searchAirports } from '@/lib/flights/airports';

export const dynamic = 'force-dynamic';

/** Airports by code, city or name: `?q=lis` → `[{ code, city, name, country }]`. From our own list, no outside service. */
export async function GET(request: Request) {
  const session = await auth();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const q = new URL(request.url).searchParams.get('q') ?? '';
  return NextResponse.json(searchAirports(q.slice(0, 100)).map(toDeparture));
}
